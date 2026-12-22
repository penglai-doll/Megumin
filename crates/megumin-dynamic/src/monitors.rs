use super::*;
use crate::jdwp::Vm;
mod sqlite;
pub struct Monitor {
    pub engine: Arc<HybridDynamicEngine>,
    pub inspector: bool,
}
fn sql_query(a: &Value) -> Result<String> {
    let page = a["page"].as_u64().unwrap_or(0).min(10000) * 100;
    let query = if let Some(sql) = a["sql"].as_str().filter(|v| !v.trim().is_empty()) {
        let sql = sql.trim().trim_end_matches(';').trim_end();
        ensure!(
            sql.len() <= 4000 && !sql.chars().any(char::is_control),
            "查询过长或含控制字符"
        );
        let low = sql.to_ascii_lowercase();
        if low.starts_with("pragma ") {
            ensure!(sqlite::read_pragma(&low), "仅允许只读的 SQLite 元数据查询");
            sql.to_owned()
        } else {
            ensure!(
                low.starts_with("select ")
                    && ![
                        ";",
                        "--",
                        "/*",
                        "readfile",
                        "writefile",
                        "load_extension",
                        "pragma_"
                    ]
                    .iter()
                    .any(|t| low.contains(t)),
                "请输入单条只读 SELECT 查询"
            );
            format!("SELECT * FROM ({sql}) LIMIT 100 OFFSET {page}")
        }
    } else if let Some(table) = a["table"].as_str() {
        if a["includeSchema"] == true || a.get("databaseBase64").is_some() {
            ensure!(
                !table.is_empty() && table.len() <= 512 && !table.chars().any(char::is_control),
                "无效的表名"
            );
            format!(
                "SELECT * FROM \"{}\" LIMIT 100 OFFSET {page}",
                table.replace('"', "\"\"")
            )
        } else {
            ensure!(
                identifier(table)
                    && table
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_'),
                "invalid table"
            );
            format!("SELECT * FROM [{table}] LIMIT 100 OFFSET {page}")
        }
    } else {
        "SELECT name,type FROM sqlite_master ORDER BY name LIMIT 500".into()
    };

    if (a["includeSchema"] == true || a.get("databaseBase64").is_some())
        && query.ends_with(&format!("LIMIT 100 OFFSET {page}"))
    {
        return Ok(format!(
            "{}LIMIT 101 OFFSET {page}",
            query.trim_end_matches(&format!("LIMIT 100 OFFSET {page}"))
        ));
    }
    Ok(query)
}

fn identifier(s: &str) -> bool {
    !s.is_empty()
        && s.len() < 220
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        && !s.starts_with('.')
        && !s.starts_with('-')
}
impl HybridDynamicEngine {
    pub async fn checked_app(&self, id: &str, ctx: &ToolContext) -> Result<DynamicSessionInfo> {
        Ok(self.checked_process(id, ctx).await?.0)
    }
    fn scoped_session(&self, id: &str, ctx: &ToolContext) -> Result<DynamicSessionInfo> {
        let session = self.current(id)?;
        Self::check_scope(session, ctx)
    }
    fn check_scope(session: DynamicSessionInfo, _ctx: &ToolContext) -> Result<DynamicSessionInfo> {
        ensure!(session.device_id != REPLAY, "请选择在线 ADB 设备");
        ensure!(valid_package(&session.package_name), "无效应用包名");
        Ok(session)
    }
    async fn checked_process(
        &self,
        id: &str,
        ctx: &ToolContext,
    ) -> Result<(DynamicSessionInfo, bool)> {
        let session = self.scoped_session(id, ctx)?;
        let processes = self.adb.processes(&session.device_id).await?;
        let process = process_for(&processes, &session.package_name, Some(session.pid))
            .with_context(|| {
                format!(
                    "原 PID {} 已退出，当前 PID {}，请重新附加",
                    session.pid,
                    process_for(&processes, &session.package_name, None)
                        .map(|p| p.pid.to_string())
                        .unwrap_or_else(|| "未运行".into())
                )
            })?;
        Ok((session, process.debuggable))
    }
    pub async fn trace_method(&self, args: Value, ctx: &ToolContext) -> Result<Value> {
        let id = string_arg(&args, "sessionId")?;
        let info = self.checked_app(id, ctx).await?;
        let symbol = string_arg(&args, "symbol")?;
        let cancel = self
            .sessions
            .lock()
            .get(id)
            .context("session ended")?
            .cancel
            .clone();
        let line = args["line"].as_u64().unwrap_or(0) as usize;
        let every = args["sampleEvery"].as_u64().unwrap_or(1);
        ensure!((1..=1000).contains(&every), "invalid sampling rate");
        Vm::open(&self.adb, &info.device_id, info.pid)
            .await?
            .trace(info, symbol, line, every, ctx.clone(), cancel)
            .await
    }
}
#[async_trait]
impl MeguminPlugin for Monitor {
    fn manifest(&self) -> PluginInfo {
        if self.inspector {
            builtin(
                "plugin.dynamic-inspector",
                "内存与模块",
                "Debug-process module maps and JDWP class metadata",
            )
        } else {
            builtin(
                "plugin.dynamic-sysmon",
                "系统与存储监控",
                "App-scoped logcat, components and run-as storage inspection",
            )
        }
    }
    fn tools(&self) -> Vec<ToolDescriptor> {
        let s = json!({"type":"string"});
        let sid = json!({"sessionId":s});
        let rows = if self.inspector {
            vec![
                (
                    "inspector.list_modules",
                    "Native library mappings",
                    sid.clone(),
                ),
                (
                    "inspector.search_loaded_classes",
                    "Loaded class names",
                    json!({"sessionId":s,"prefix":s}),
                ),
                (
                    "inspector.describe_class",
                    "读取调试类的加载器类型与方法签名",
                    json!({"sessionId":s,"className":s}),
                ),
                (
                    "inspector.inspect_instances",
                    "Read-only VM instance count",
                    json!({"sessionId":s,"className":s}),
                ),
            ]
        } else {
            vec![
                (
                    "sysmon.stream_logcat",
                    "Read structured PID-scoped log records",
                    json!({"sessionId":s,"tag":s,"level":s,"filter":s}),
                ),
                (
                    "sysmon.list_sandbox_files",
                    "List debug app storage",
                    sid.clone(),
                ),
                (
                    "sysmon.read_shared_prefs",
                    "Read a selected preferences file",
                    json!({"sessionId":s,"name":s}),
                ),
                (
                    "sysmon.query_export",
                    "查看用户主动导出的 SQLite 文件（本地只读）",
                    json!({"databaseBase64":s,"table":s,"sql":s,"page":{"type":"integer"}}),
                ),
                (
                    "sysmon.query_sqlite",
                    "List tables or read rows in a selected debug database",
                    json!({"sessionId":s,"name":s,"table":s,"sql":s,"page":{"type":"integer"},"includeSchema":{"type":"boolean"}}),
                ),
                (
                    "sysmon.dump_activity_stack",
                    "Read activity and service state for the debug package",
                    sid,
                ),
            ]
        };
        rows.into_iter()
            .map(|(id, d, p)| {
                tool(
                    &self.manifest().id,
                    id,
                    d,
                    "dynamic",
                    "DynamicObserve",
                    p,
                    if id == "sysmon.query_export" {
                        &["databaseBase64"]
                    } else {
                        &["sessionId"]
                    },
                )
            })
            .collect()
    }
    async fn invoke_tool(&self, id: &str, a: Value, c: &ToolContext) -> Result<Value> {
        if !self.inspector && id == "sysmon.query_export" {
            let query = sql_query(&a)?;
            let bytes = string_arg(&a, "databaseBase64")?.to_owned();
            return tokio::task::spawn_blocking(move || sqlite::import(&bytes, &query)).await?;
        }
        let sid = string_arg(&a, "sessionId")?;
        let (s, debuggable) = if id == "sysmon.stream_logcat" {
            let Ok(session) = self.engine.current(sid) else {
                return Ok(json!([]));
            };
            let session = HybridDynamicEngine::check_scope(session, c)?;
            let processes = self.engine.adb.processes(&session.device_id).await?;
            if process_for(&processes, &session.package_name, Some(session.pid)).is_none() {
                if self.engine.detach(sid).await.is_ok() {
                    emit(
                        &c.events,
                        "dynamic.session_ended",
                        json!({"sessionId":sid,"deviceId":session.device_id,
                        "packageName":session.package_name,"pid":session.pid,"currentPid":process_for(&processes,&session.package_name,None).map(|p|p.pid),
                        "reason":"原进程已退出，请重新附加到当前应用"}),
                    );
                }
                return Ok(json!([]));
            }
            (session, false)
        } else {
            self.engine.checked_process(sid, c).await?
        };
        if matches!(
            id,
            "sysmon.list_sandbox_files" | "sysmon.read_shared_prefs" | "sysmon.query_sqlite"
        ) {
            if let Some(ws) = &c.active {
                let snapshot = ws.snapshot.read();
                ensure!(
                    snapshot.summary.package_name == s.package_name,
                    "当前应用与活动样本不一致，请切换样本或导入自有 SQLite 文件"
                );
            }
        }
        let adb = &self.engine.adb;
        let cmd = match id {
            "inspector.search_loaded_classes" => {
                let prefix = a["prefix"].as_str().unwrap_or("");
                if debuggable
                    && let Ok(mut vm) = Vm::open(adb, &s.device_id, s.pid).await
                    && let Ok(mut result) = vm.classes(prefix).await
                {
                    result["source"] = json!("jdwp");
                    result["debuggable"] = json!(true);
                    return Ok(result);
                }
                if let Some(ws) = c.active.as_ref() {
                    let snapshot = ws.snapshot.read();
                    let classes: Vec<_> = snapshot
                        .classes
                        .iter()
                        .map(|s| &s.class_name)
                        .filter(|name| name.starts_with(prefix))
                        .take(2000)
                        .collect();
                    let note = if debuggable {
                        "JDWP 当前不可用，已回退展示 APK DEX 类索引"
                    } else {
                        "当前进程未发布 JDWP，已回退展示 APK DEX 类索引"
                    };
                    return Ok(
                        json!({"source":"dex_fallback","debuggable":debuggable,"classes":classes,"indexedCount":snapshot.classes.len(),"note":note}),
                    );
                }
                return Ok(
                    json!({"source":"dex_fallback","debuggable":debuggable,"classes":[],"indexedCount":0,"note":"当前未载入工作区 APK，且进程未发布 JDWP"}),
                );
            }
            "inspector.describe_class" => {
                return Vm::open(adb, &s.device_id, s.pid)
                    .await?
                    .describe_class(string_arg(&a, "className")?)
                    .await;
            }
            "inspector.inspect_instances" => {
                return Vm::open(adb, &s.device_id, s.pid)
                    .await?
                    .instances(string_arg(&a, "className")?)
                    .await;
            }
            "inspector.list_modules" => {
                format!(
                    "cat /proc/{0}/maps 2>/dev/null || run-as {1} cat /proc/{0}/maps",
                    s.pid, s.package_name
                )
            }
            "sysmon.stream_logcat" => {
                format!("logcat -d -t 400 --pid={} -v threadtime -v epoch", s.pid)
            }
            "sysmon.dump_activity_stack" => format!("dumpsys activity package {}", s.package_name),
            "sysmon.list_sandbox_files" => {
                format!(
                    "run-as {} find . -type f -exec stat -c '%s|%Y|%A|%n' {{}} \\;",
                    s.package_name
                )
            }
            "sysmon.read_shared_prefs" => {
                let name = string_arg(&a, "name")?;
                ensure!(
                    identifier(name) && name.ends_with(".xml"),
                    "invalid preference file"
                );

                format!("run-as {} cat shared_prefs/{name}", s.package_name)
            }
            "sysmon.query_sqlite" => {
                let name = string_arg(&a, "name")?;
                ensure!(identifier(name), "invalid database name");
                let query = sql_query(&a)?;
                if a["includeSchema"] == true {
                    return sqlite::copy_result(adb, &s, name, query, true).await;
                }
                if adb
                    .shell(&s.device_id, "shell:command -v sqlite3")
                    .await?
                    .trim()
                    .is_empty()
                {
                    return sqlite::query_copy(adb, &s, name, query).await;
                }
                let query = query.replace('\'', "'\\''");

                format!(
                    "run-as {} sqlite3 -readonly -header -csv databases/{name} '{query}'",
                    s.package_name
                )
            }
            _ => bail!("unknown monitoring operation"),
        };
        let text = match adb.shell(&s.device_id, &format!("shell:{cmd}")).await {
            Err(e)
                if id == "sysmon.stream_logcat"
                    && e.downcast_ref::<tokio::time::error::Elapsed>().is_some() =>
            {
                return Ok(json!([]));
            }
            result => result?,
        };
        if text.trim_start().starts_with("run-as:") {
            if text.contains("not debuggable") {
                bail!("Android 拒绝读取，应用不是可调试版本。存储可改用自有应用导出的 SQLite 文件");
            }
            bail!(
                "Android 未授权调试读取，请检查应用是否已安装。{}",
                text.chars().take(140).collect::<String>()
            );
        }
        let diagnostic = text.trim_start();
        ensure!(
            !["run-as:", "cat:", "find:", "/system/bin/sh:", "sh:"]
                .iter()
                .any(|p| diagnostic.starts_with(p)),
            "设备未能完成读取：{}",
            diagnostic.chars().take(240).collect::<String>()
        );
        if id == "sysmon.read_shared_prefs" {
            let values = prefs(&text)?;
            let mut sessions = self.engine.sessions.lock();
            let session = sessions.get_mut(&s.session_id).context("session ended")?;
            let name = string_arg(&a, "name")?;
            if !session.preferences.contains_key(name) && session.preferences.len() >= 32 {
                session.preferences.pop_first();
            }
            let previous = session.preferences.insert(name.to_owned(), values.clone());
            let mut changed = Vec::new();
            if let (Some(old), Some(new)) = (
                previous.as_ref().and_then(Value::as_object),
                values.as_object(),
            ) {
                let keys: std::collections::BTreeSet<_> = old.keys().chain(new.keys()).collect();
                changed.extend(
                    keys.into_iter()
                        .filter(|k| old.get(*k) != new.get(*k))
                        .cloned(),
                );
            }
            if !changed.is_empty() {
                let ws_id = c
                    .active
                    .as_ref()
                    .map(|w| w.snapshot.read().id.clone())
                    .unwrap_or_default();
                emit(
                    &c.events,
                    "sysmon.storage",
                    json!({"workspaceId":ws_id,"sessionId":s.session_id,"name":name,"changed":changed.len(),"timestamp":now()}),
                );
            }
            return Ok(
                json!({"name":name,"values":values,"changesSinceLastRead":changed,"hasBaseline":previous.is_some()}),
            );
        }
        if id == "sysmon.stream_logcat" {
            let regex = a["filter"].as_str().map(regex::Regex::new).transpose()?;
            let mut rows = vec![];
            for l in text.lines() {
                let mut tok = l.split_whitespace();
                let (Some(epoch), Some(pid), Some(tid), Some(level), Some(tag)) =
                    (tok.next(), tok.next(), tok.next(), tok.next(), tok.next())
                else {
                    continue;
                };
                let Some((seconds, fraction)) = epoch.split_once('.') else {
                    continue;
                };
                let Some(instant) = seconds
                    .parse::<i64>()
                    .ok()
                    .zip(fraction.get(..3).and_then(|v| v.parse::<u32>().ok()))
                    .and_then(|(sec, ms)| chrono::DateTime::from_timestamp(sec, ms * 1_000_000))
                else {
                    continue;
                };
                let tag = tag.trim_end_matches(':');
                if pid != s.pid.to_string()
                    || a["tag"].as_str().is_some_and(|x| x != tag)
                    || a["level"].as_str().is_some_and(|x| x != level)
                    || regex.as_ref().is_some_and(|r| !r.is_match(l))
                {
                    continue;
                }
                rows.push(json!({"time":instant.format("%m-%d %H:%M:%S%.3f").to_string(),"timestamp":instant.to_rfc3339_opts(chrono::SecondsFormat::Millis,true),"pid":pid,"tid":tid,"level":level,"tag":tag,"message":tok.collect::<Vec<_>>().join(" ")}));
            }
            let ws_id = c
                .active
                .as_ref()
                .map(|w| w.snapshot.read().id.clone())
                .unwrap_or_default();
            emit(
                &c.events,
                "sysmon.logcat",
                json!({"workspaceId":ws_id,"sessionId":s.session_id,"records":rows}),
            );
            return Ok(json!(rows));
        }
        if id == "sysmon.list_sandbox_files" {
            let rows=text.lines().filter_map(|l|{let mut f=l.splitn(4,'|');Some(json!({"bytes":f.next()?.parse::<u64>().ok()?,"mtime":f.next()?.parse::<i64>().ok()?,"permissions":f.next()?,"path":f.next()?.trim_start_matches("./")}))}).collect::<Vec<_>>();
            ensure!(
                text.trim().is_empty() || !rows.is_empty(),
                "设备返回的文件清单格式无法识别，未确认是否为空"
            );
            return Ok(json!({"sessionId":s.session_id,"text":text,"files":rows}));
        }
        if id == "inspector.list_modules" {
            return Ok(json!(text.lines().filter_map(|l|{
                let mut cols=l.split_whitespace();let range=cols.next()?;let perms=cols.next()?;let offset=cols.next()?;
                let (b,e)=range.split_once('-')?;let size=u64::from_str_radix(e,16).ok()?.checked_sub(u64::from_str_radix(b,16).ok()?)?;
                let path=cols.skip(2).collect::<Vec<_>>().join(" ");
                let group=if perms.starts_with("rwx"){"RWX"}else if path.starts_with("/data/")&&path.contains(".so"){"App .so"}else if path.contains(".dex")||path.contains(".art")||path.contains(".oat"){"ART / DEX"}else if path.starts_with('/'){"系统"}else{"匿名"};
                Some(json!({"range":range,"start":b,"end":e,"bytes":size,"permissions":perms,"offset":offset,"path":path,"group":group}))
            }).collect::<Vec<_>>()));
        }
        if id == "sysmon.query_sqlite" {
            return csv_rows(&text);
        }
        Ok(json!({"sessionId":s.session_id,"text":text}))
    }
}

// SQLite on older Android images supports CSV output and quoted multiline fields.
fn csv_rows(text: &str) -> Result<Value> {
    if text.trim().is_empty() {
        return Ok(json!([]));
    }
    ensure!(
        !text.starts_with("Error:")
            && !text.starts_with("sqlite3:")
            && !text.to_ascii_lowercase().contains("unknown option:"),
        "SQLite: {}",
        text.chars().take(200).collect::<String>()
    );
    let mut input = text.chars().peekable();
    let mut quoted = false;
    let mut field = String::new();
    let mut row = Vec::new();
    let mut rows = Vec::new();
    while let Some(ch) = input.next() {
        match ch {
            '"' if quoted && input.peek() == Some(&'"') => {
                input.next();
                field.push('"')
            }
            '"' if quoted || field.is_empty() => quoted = !quoted,
            ',' if !quoted => row.push(std::mem::take(&mut field)),
            '\n' | '\r' if !quoted => {
                if ch == '\r' && input.peek() == Some(&'\n') {
                    input.next();
                }
                row.push(std::mem::take(&mut field));
                rows.push(std::mem::take(&mut row));
            }
            other => field.push(other),
        }
    }
    ensure!(!quoted, "truncated SQLite CSV");
    if !row.is_empty() || !field.is_empty() {
        row.push(field);
        rows.push(row);
    }
    let mut records = rows.into_iter();
    let headers = records.next().context("missing SQLite header")?;
    let mut result = Vec::new();
    for row in records {
        ensure!(row.len() == headers.len(), "truncated SQLite row");
        let record: serde_json::Map<String, Value> = headers
            .iter()
            .cloned()
            .zip(row.into_iter().map(Value::String))
            .collect();
        result.push(Value::Object(record));
    }
    Ok(Value::Array(result))
}
#[test]
fn sqlite_rows_preserve_quoted_values() {
    assert_eq!(
        csv_rows("id,value\r\n1,\"a,b\nc\"\r\n").unwrap()[0]["value"],
        "a,b\nc"
    );
}

fn prefs(xml: &str) -> Result<Value> {
    use quick_xml::{Reader, events::Event};
    let mut doc = Reader::from_str(xml.trim());
    let mut values = serde_json::Map::new();
    let mut key = None;
    let mut set = None;
    let mut string = String::new();
    loop {
        match doc.read_event()? {
            Event::Empty(e) | Event::Start(e) => {
                let tag = e.name();
                let tag = tag.as_ref();
                let mut name = None;
                let mut value = None;
                for a in e.attributes() {
                    let a = a?;
                    let s = a.unescape_value()?.into_owned();
                    match a.key.as_ref() {
                        b"name" => name = Some(s),
                        b"value" => value = Some(s),
                        _ => {}
                    }
                }
                match tag {
                    b"set" => {
                        set = name;
                        if let Some(k) = &set {
                            values.insert(k.clone(), json!([]));
                        }
                    }
                    b"string" => {
                        key = name;
                        string.clear();
                        if let Some(k) = &key {
                            values.insert(k.clone(), json!(""));
                        }
                    }
                    b"int" | b"long" | b"boolean" | b"float" => {
                        if let (Some(k), Some(v)) = (name, value) {
                            values.insert(k, serde_json::from_str(&v).unwrap_or(json!(v)));
                        }
                    }
                    _ => {}
                }
            }
            Event::Text(t) => string.push_str(&t.unescape()?),
            Event::CData(t) => string.push_str(std::str::from_utf8(&t)?),
            Event::End(e) => match e.name().as_ref() {
                b"string" => {
                    if let Some(k) = key.take() {
                        values.insert(k, json!(string));
                    } else if let Some(k) = &set {
                        if let Some(arr) = values.get_mut(k).and_then(Value::as_array_mut) {
                            arr.push(json!(string))
                        }
                    }
                    string.clear()
                }
                b"set" => set = None,
                _ => {}
            },
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(Value::Object(values))
}
