//! Evidence-based Android configuration and bytecode checks.
use megumin_plugin_api::*;
use regex::Regex;
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::LazyLock,
};
const ID: &str = "plugin.crimson-rules";
struct Check(
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    &'static str,
);
const CHECKS: &[Check] = &[
    Check(
        "MANIFEST-DEBUG",
        "发行配置允许调试",
        "medium",
        "Manifest",
        "请在发行构建中关闭 android:debuggable。",
    ),
    Check(
        "MANIFEST-BACKUP",
        "应用允许备份",
        "low",
        "Storage",
        "核对备份规则，排除含敏感信息的文件。",
    ),
    Check(
        "MANIFEST-CLEAR",
        "清单允许明文通信",
        "medium",
        "Network",
        "在网络安全配置中限定明文通信范围。",
    ),
    Check(
        "MANIFEST-EXPORT",
        "对外组件未声明访问权限",
        "medium",
        "Manifest",
        "核对预期调用者，在执行敏感操作前校验权限。",
    ),
    Check(
        "MANIFEST-PERMS",
        "声明了多项敏感权限",
        "low",
        "Manifest",
        "逐项核对功能需要的权限。",
    ),
    Check(
        "CRYPTO-ECB",
        "AES 使用 ECB 或未指定模式",
        "high",
        "Crypto",
        "选用带认证的加密模式，并为每次加密生成新的随机数。",
    ),
    Check(
        "CRYPTO-DIGEST",
        "使用较弱的消息摘要算法",
        "medium",
        "Crypto",
        "核对用途，为安全敏感的校验选择现代摘要算法。",
    ),
    Check(
        "CRYPTO-MATERIAL",
        "密钥或初始向量附近出现常量",
        "medium",
        "Crypto",
        "检查数据流，使用生成的密钥和适当的初始向量。",
    ),
    Check(
        "CRYPTO-TRUST",
        "证书或主机名校验过于宽松",
        "high",
        "Crypto",
        "使用平台信任管理器并校验主机名。",
    ),
    Check(
        "WEBVIEW-SETTINGS",
        "网页组件同时使用桥接接口和宽松设置",
        "high",
        "WebView",
        "限制内容来源、文件访问和 JavaScript 桥接接口。",
    ),
    Check(
        "NETWORK-HTTP",
        "发现明文 HTTP 地址",
        "low",
        "Network",
        "核对调用位置并将服务迁移到 HTTPS。",
    ),
    Check(
        "SECRET-LITERAL",
        "发现疑似内嵌凭据",
        "high",
        "Secrets",
        "核实后撤销已暴露的凭据，并从安装包中移除。",
    ),
    Check(
        "NATIVE-HARDEN",
        "原生库缺少部分防护标记",
        "low",
        "Native",
        "核对链接器防护配置和原生库构建参数。",
    ),
];
static SECRET: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|sk-[A-Za-z0-9_-]{24,})").unwrap()
});
fn rank(s: &str) -> usize {
    ["info", "low", "medium", "high", "critical"]
        .iter()
        .position(|v| *v == s)
        .unwrap_or(0)
}
pub fn validate_rule(r: &Rule) -> Result<()> {
    ensure!(
        !r.id.is_empty()
            && !r.pattern.is_empty()
            && ["info", "low", "medium", "high", "critical"].contains(&r.severity.as_str()),
        "invalid rule {}",
        r.id
    );
    ensure!(
        [
            "Manifest", "Crypto", "Network", "Storage", "WebView", "Native", "Secrets"
        ]
        .contains(&r.category.as_str()),
        "invalid rule category"
    );
    Regex::new(&r.pattern)?;
    Ok(())
}
const EXPLANATIONS: &[&str] = &[
    "启用调试后，已获调试权限的进程可以观察应用运行状态。",
    "备份规则决定哪些应用数据可随备份导出。",
    "允许明文传输时，链路上的第三方可能读到内容。",
    "其他应用可能调用此组件，实际可达范围取决于组件内的身份校验。",
    "这些权限可能涉及个人数据，实际访问仍取决于授权和执行路径。",
    "ECB 会使相同的明文块产生相同的密文块。只写 AES 时，实际模式取决于提供方。",
    "用于安全校验时，旧摘要算法可能无法可靠识别被替换的内容。",
    "若该常量确实作为密钥或初始向量使用，多个安装可能共享相同材料。",
    "宽松的校验可能使应用信任错误的服务器。",
    "加载不受信任的内容时，网页可能接触原生接口。",
    "静态地址表明存在候选通信端点，实际使用需要运行证据。",
    "安装包中的常量可被读取，需核实其用途及是否仍有效。",
    "该 ELF 缺少一项或多项常见防护标记，需要结合构建参数核实。",
];
fn add(out: &mut Vec<SecurityFinding>, i: usize, evidence: String, loc: FindingLocation) {
    let Check(rule, title, severity, cat, fix) = CHECKS[i];
    out.push(SecurityFinding {
        rule_id: rule.into(),
        title: title.into(),
        severity: severity.into(),
        category: cat.into(),
        description: EXPLANATIONS[i].into(),
        remediation: fix.into(),
        evidence,
        location: loc,
        ..Default::default()
    });
}
fn location(file: &str) -> FindingLocation {
    FindingLocation {
        file: file.into(),
        ..Default::default()
    }
}
fn scan(
    w: &WorkspaceState,
    c: &ToolContext,
) -> Result<(Vec<SecurityFinding>, Vec<String>, Option<String>)> {
    let stamp = w.snapshot.read();
    let s = &*stamp;
    let mut out = vec![];
    let man = &s.manifest;
    let loc = || location("AndroidManifest.xml");
    for (i, on, n) in [
        (0, man.debuggable, "debuggable"),
        (1, man.allow_backup, "allowBackup"),
        (2, man.uses_cleartext_traffic, "usesCleartextTraffic"),
    ] {
        if on {
            add(
                &mut out,
                i,
                format!("应用清单生效值 android:{n}=true"),
                loc(),
            );
        }
    }
    for comp in &man.components {
        if comp.exported && comp.permission.is_none() {
            add(
                &mut out,
                3,
                format!("{} {} 对外暴露", comp.kind, comp.name),
                loc(),
            );
        }
    }
    let perms = man
        .permissions
        .iter()
        .filter(|p| p.protection_level == "dangerous")
        .map(|p| p.name.as_str())
        .collect::<Vec<_>>();
    if perms.len() >= 3 {
        add(&mut out, 4, perms.join(", "), loc());
    }
    let dex_files: BTreeMap<_, _> = s
        .classes
        .iter()
        .map(|cl| (cl.class_name.as_str(), cl.dex_file.as_str()))
        .collect();
    let external = c
        .extensions
        .rules
        .iter()
        .map(|r| Ok((r, Regex::new(&r.pattern)?)))
        .collect::<Result<Vec<_>>>()?;
    let code = w.get::<CodeEvidence>()?;
    let locate = |r: &Reference| FindingLocation {
        file: dex_files
            .get(r.owner.as_str())
            .copied()
            .unwrap_or("DEX")
            .into(),
        class_name: Some(r.owner.clone()),
        method_name: Some(r.method.clone()),
        line: None,
    };
    let mut web: BTreeMap<(&str, &str, &str), BTreeSet<&str>> = BTreeMap::new();
    for (r, arg) in &code.observations {
        let literal = arg.as_str().unwrap_or("");
        let val = literal.to_ascii_uppercase();
        let pc = r.pc.unwrap_or_default();
        let hit = if r.target.starts_with("javax.crypto.Cipher.getInstance(")
            && (val == "AES" || val.starts_with("AES/ECB"))
        {
            Some((
                5,
                format!("{} 传入 {literal}，DEX 指令偏移 0x{pc:x}", r.target),
            ))
        } else if r
            .target
            .starts_with("java.security.MessageDigest.getInstance(")
            && ["MD5", "SHA1", "SHA-1"].contains(&val.as_str())
        {
            Some((
                6,
                format!("{} 传入 {literal}，DEX 指令偏移 0x{pc:x}", r.target),
            ))
        } else if (r.target.contains("SecretKeySpec.<init>(")
            || r.target.contains("IvParameterSpec.<init>("))
            && arg.is_object()
        {
            Some((
                7,
                format!(
                    "Literal byte material passed to {} at DEX PC 0x{pc:x} (redacted)",
                    r.target
                ),
            ))
        } else if r.target.starts_with("empty X509") {
            Some((8, r.target.clone()))
        } else {
            None
        };
        if let Some((rule, evidence)) = hit {
            add(&mut out, rule, evidence, locate(r));
        }
        let key = (r.owner.as_str(), r.method.as_str(), r.signature.as_str());
        if r.target.contains("WebView.addJavascriptInterface(") {
            web.entry(key).or_default().insert("bridge");
        }
        if arg.as_i64().is_some_and(|x| x != 0) {
            if r.target.contains(".setJavaScriptEnabled(") {
                web.entry(key).or_default().insert("js");
            } else if r.target.contains(".setAllowFileAccessFromFileURLs(") {
                web.entry(key).or_default().insert("file");
            }
        }
    }
    for lit in &s.strings {
        let class = lit.class_name.as_str();
        let method = lit.method_name.as_str();
        let location = FindingLocation {
            file: dex_files
                .get(class)
                .copied()
                .unwrap_or("DEX string pool")
                .into(),
            class_name: (!class.is_empty()).then(|| class.into()),
            method_name: (!method.is_empty()).then(|| method.into()),
            line: (lit.line != 0).then_some(lit.line),
        };
        let v = lit.value.as_str();
        if v.starts_with("http://") {
            let host = v.split(['?', '#']).next().unwrap_or(v);
            add(
                &mut out,
                10,
                host.chars().take(256).collect(),
                location.clone(),
            );
        }
        if SECRET.is_match(v) {
            add(
                &mut out,
                11,
                format!("疑似凭据常量（{} 字节，内容已隐藏）", v.len()),
                location.clone(),
            );
        }
        for (r, re) in &external {
            if re.is_match(v) {
                out.push(SecurityFinding {
                    id: String::new(),
                    rule_id: r.id.clone(),
                    title: r.title.clone(),
                    severity: r.severity.clone(),
                    category: r.category.clone(),
                    description: r.title.clone(),
                    remediation: r.remediation.clone(),
                    evidence: if r.category == "Secrets" {
                        "Matched literal (redacted)".into()
                    } else {
                        v.chars().take(200).collect()
                    },
                    location: location.clone(),
                });
            }
        }
    }
    for r in &code.fields {
        if r.target.contains(".ALLOW_ALL_HOSTNAME_VERIFIER:") {
            let mut l = location(dex_files.get(r.owner.as_str()).copied().unwrap_or("DEX"));
            l.class_name = Some(r.owner.clone());
            l.method_name = Some(r.method.clone());
            add(&mut out, 8, r.target.clone(), l);
        }
    }
    for ((class, method, _), facts) in web {
        if facts.len() == 3 {
            let mut l = location(dex_files.get(class).copied().unwrap_or("DEX"));
            l.class_name = Some(class.into());
            l.method_name = Some(method.into());
            add(
                &mut out,
                9,
                "JavaScript and file-URL access enabled with an installed bridge in this method."
                    .into(),
                l,
            );
        }
    }
    for lib in &s.native_libs {
        let mut missing = vec![];
        if !lib.pie {
            missing.push("ET_DYN")
        }
        if !lib.nx {
            missing.push("non-executable GNU_STACK")
        }
        if lib.relro != "Full" {
            missing.push("full RELRO")
        }
        if !lib.stack_canary {
            missing.push("canary symbol")
        }
        if !missing.is_empty() {
            add(&mut out, 12, missing.join(", "), location(&lib.path));
        }
    }
    let sdks = [
        ("OkHttp", "okhttp3.", ""),
        ("Retrofit", "retrofit2.", ""),
        ("Flutter", "io.flutter.", "libflutter.so"),
        ("React Native", "com.facebook.react.", "libreactnative.so"),
        ("Unity", "com.unity3d.", "libunity.so"),
        ("Firebase", "com.google.firebase.", ""),
    ]
    .into_iter()
    .filter(|(_, cl, lib)| {
        s.classes.iter().any(|c| c.class_name.starts_with(cl))
            || !lib.is_empty() && s.native_libs.iter().any(|l| l.name == *lib)
    })
    .map(|(n, _, _)| n.to_owned())
    .collect();
    let packer = [
        ("libjiagu.so", "360 Jiagu"),
        ("libDexHelper.so", "SecNeo"),
        ("libshella.so", "Tencent Legu"),
    ]
    .iter()
    .find(|(n, _)| s.native_libs.iter().any(|l| l.name == *n))
    .map(|(_, n)| n.to_string());
    drop(stamp);
    let mut seen = BTreeSet::new();
    out.retain(|f| seen.insert(format!("{:?}{}{}", f.location, f.rule_id, f.evidence)));
    megumin_dex::lines::findings(w, &mut out);
    for (i, f) in out.iter_mut().enumerate() {
        f.id = format!("finding_{}", i + 1);
        let mut value = json!(f);
        c.hook(HookPoint::OnFindingCreated, &mut value)?;
        *f = serde_json::from_value(value)?;
    }
    out.sort_by_key(|f| std::cmp::Reverse(rank(&f.severity)));
    Ok((out, sdks, packer))
}
pub struct RulesPlugin;
#[async_trait]
impl MeguminPlugin for RulesPlugin {
    fn manifest(&self) -> PluginInfo {
        builtin(
            ID,
            "ChunchunmaruAudit",
            "Security configuration, bytecode evidence and SDK fingerprints",
        )
    }
    fn tools(&self) -> Vec<ToolDescriptor> {
        ["rules.run_audit", "rules.list_findings", "rules.list_rules"]
            .into_iter()
            .map(|i| {
                tool(
                    ID,
                    i,
                    i,
                    "audit",
                    "ReadStatic",
                    json!({"minSeverity":{"type":"string"}}),
                    &[],
                )
            })
            .collect()
    }
    fn explosion_stages(&self) -> Vec<ExplosionStageSpec> {
        vec![stage(
            ID,
            "stage.static_rules",
            "静态安全审计",
            "核查静态证据",
            &["stage.manifest", "stage.dex_index", "stage.elf_audit"],
        )]
    }
    fn run_explosion_stage(&self, _: &str, c: &ToolContext) -> Result<String> {
        let w = c.workspace()?;
        let (findings, sdks, packer) = scan(w, c)?;
        let n = findings.len();
        let mut s = w.snapshot.write();
        let marked: BTreeSet<_> = findings
            .iter()
            .filter_map(|f| f.location.class_name.as_ref())
            .collect();
        for cl in &mut s.classes {
            cl.has_findings = Some(marked.contains(&cl.class_name));
        }
        s.findings = findings;
        s.summary.detected_sdks = sdks;
        s.summary.packer_hint = packer;
        Ok(format!("检出 {n} 条静态发现"))
    }
    async fn invoke_tool(&self, id: &str, args: Value, c: &ToolContext) -> Result<Value> {
        if id == "rules.list_rules" {
            let mut defs=CHECKS.iter().map(|r|json!({"id":r.0,"title":r.1,"severity":r.2,"category":r.3,"remediation":r.4})).collect::<Vec<_>>();
            defs.extend(c.extensions.rules.iter().map(|r| json!(r)));
            return Ok(json!(defs));
        }
        let w = c.workspace()?;
        let minimum = rank(args["minSeverity"].as_str().unwrap_or("info"));
        let list = match id {
            "rules.run_audit" => scan(w, c)?.0,
            "rules.list_findings" => w.snapshot.read().findings.clone(),
            _ => bail!("unknown rules tool"),
        };
        json_value(
            list.into_iter()
                .filter(|f| rank(&f.severity) >= minimum)
                .collect::<Vec<_>>(),
        )
    }
}
