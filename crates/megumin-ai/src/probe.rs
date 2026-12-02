use megumin_plugin_api::*;

pub(super) fn owner(a: &Value) -> Result<&str> {
    if let Some(symbol) = a["symbol"].as_str().filter(|s| s.contains('(')) {
        return symbol
            .split('(')
            .next()
            .and_then(|s| s.rsplit_once('.'))
            .map(|p| p.0)
            .context("无效方法符号");
    }
    a["className"]
        .as_str()
        .or_else(|| a["symbol"].as_str())
        .context("请选择类或方法")
}
pub(super) fn method<'a>(a: &Value, data: &'a Value) -> Result<&'a Value> {
    let methods = data["methods"].as_array().context("类缺少方法信息")?;
    if let Some((head, proto)) = a["symbol"].as_str().and_then(|s| s.split_once('(')) {
        let name = head.rsplit('.').next().unwrap_or(head);
        return methods
            .iter()
            .find(|m| {
                m["name"] == name
                    && m["signature"].as_str().and_then(|s| s.strip_prefix('(')) == Some(proto)
            })
            .context("工作区中没有此重载");
    }
    let candidates: Vec<_> = methods
        .iter()
        .filter(|m| {
            a["methodName"]
                .as_str()
                .is_none_or(|name| m["name"] == name)
        })
        .collect();
    if let Some(line) = a["line"].as_u64()
        && let Some(m) = candidates
            .iter()
            .filter(|m| m["lineStart"].as_u64().is_some_and(|s| s > 0 && s <= line))
            .max_by_key(|m| m["lineStart"].as_u64())
    {
        return Ok(*m);
    }
    candidates
        .iter()
        .copied()
        .find(|m| {
            m["name"].as_str().is_some_and(|s| !s.starts_with('<'))
                && !m["accessFlags"]
                    .as_array()
                    .is_some_and(|flags| flags.iter().any(|f| f == "abstract" || f == "synthetic"))
        })
        .or_else(|| candidates.first().copied())
        .context("类中没有可选取的方法")
}
fn parameters(sig: &str) -> Result<Vec<String>> {
    let mut raw = sig
        .strip_prefix('(')
        .and_then(|s| s.split_once(')'))
        .context("无效 DEX 方法签名")?
        .0;
    let mut types = vec![];
    while !raw.is_empty() {
        let tail = raw.trim_start_matches('[');
        let dims = raw.len() - tail.len();
        let ch = tail.chars().next().context("缺少数组元素类型")?;
        let (n, base) = match ch {
            'L' => {
                let end = tail.find(';').context("无效对象类型")?;
                (end + 1, tail[1..end].replace('/', "."))
            }
            'Z' => (1, "boolean".into()),
            'B' => (1, "byte".into()),
            'C' => (1, "char".into()),
            'S' => (1, "short".into()),
            'I' => (1, "int".into()),
            'J' => (1, "long".into()),
            'F' => (1, "float".into()),
            'D' => (1, "double".into()),
            _ => bail!("无效 DEX 参数类型"),
        };
        types.push(if dims == 0 {
            base
        } else {
            raw[..dims + n].replace('/', ".")
        });
        raw = &tail[n..];
    }
    Ok(types)
}
pub(super) fn java(owner: &str, name: &str, signature: &str) -> Result<String> {
    ensure!(name != "<clinit>", "静态初始化器没有可替换的方法入口");
    let config = json!({"owner":owner,"name":if name=="<init>"{"$init"}else{name},"parameters":parameters(signature)?});
    Ok(format!("const target = {config};\n")
        + r#"Java.perform(function () {
    const method = Java.use(target.owner)[target.name].overload(...target.parameters);
    const clock = Java.use('android.os.SystemClock');
    function describe(value, type) {
        if (value == null) return null;
        if (['boolean','byte','char','short','int','long','float','double'].includes(type)) return String(value);
        return { type: type };
    }
    method.implementation = function (...args) {
        const start = Number(clock.elapsedRealtime());
        let returned = false;
        let result;
        try {
            result = method.call(this, ...args);
            returned = true;
            return result;
        } finally {
            try {
                send({ method: target.name, className: target.owner,
                    args: args.map((v,i) => describe(v,target.parameters[i])),
                    returned: returned, result: describe(result,method.returnType.className),
                    elapsedMs: Number(clock.elapsedRealtime()) - start,
                    stack: Java.backtrace({limit: 12}).frames.map(f => f.className + '.' + f.methodName) });
            } catch (_) {}
        }
    };
});
"#)
}
pub(super) fn native(e: &Value) -> Result<String> {
    let library = e["library"]
        .as_str()
        .and_then(|p| p.rsplit('/').next())
        .context("缺少库名")?;
    let f = &e["function"];
    let target = json!({"library":library,"name":f["name"],"exported":f["exported"],"offset":e["moduleOffset"],"thumb":f["thumb"],"javaDeclaration":e["javaDeclarations"].get(0)});
    Ok(format!("const target = {target};\n")
        + r#"function observe(module) {
    if (module.name !== target.library) return;
    let entry;
    if (target.exported) {
        entry = module.findExportByName(target.name);
    } else {
        const offset = ptr(target.offset);
        if (offset.compare(ptr(module.size)) >= 0) throw new Error('Function outside selected module');
        entry = module.base.add(offset);
        if (target.thumb) entry = entry.or(1);
    }
    if (entry === null) throw new Error('Export unavailable in selected module');
    Interceptor.attach(entry, {
        onEnter() {
            this.started = Date.now();
            this.stack = Thread.backtrace(this.context, Backtracer.ACCURATE).slice(0,12).map(DebugSymbol.fromAddress).map(String);
        },
        onLeave(value) {
            const type = target.javaDeclaration && target.javaDeclaration.returnType;
            send({ symbol: target.name, elapsedMs: Date.now()-this.started, stack: this.stack,
                returnType: type, result: ['I','B','S','C','Z'].includes(type) ? value.toInt32() : undefined });
        }
    });
}
if (typeof Process.attachModuleObserver === 'function') {
    Process.attachModuleObserver({ onAdded: observe });
} else {
    const timer = setInterval(function () {
        const module = Process.findModuleByName(target.library);
        if (module !== null) { clearInterval(timer); observe(module); }
    }, 100);
}
"#)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_overload_types_and_method_fallback() {
        assert_eq!(
            parameters("(I[[Ljava/lang/String;[B)V").unwrap(),
            vec!["int", "[[Ljava.lang.String;", "[B"]
        );
        let data = json!({"methods":[{"name":"<init>","lineStart":4},{"name":"start","lineStart":10},{"name":"stop","lineStart":18}]});
        assert_eq!(method(&json!({"line":16}), &data).unwrap()["name"], "start");
        assert_eq!(method(&json!({}), &data).unwrap()["name"], "start");
        assert_eq!(
            method(&json!({"methodName":"stop"}), &data).unwrap()["name"],
            "stop"
        );
        assert!(
            java("x.Main", "start", "(I)V")
                .unwrap()
                .contains("method.call(this, ...args)")
        );
    }
}
