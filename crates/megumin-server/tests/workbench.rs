mod support;
use futures_util::StreamExt;
use megumin_plugin_api::*;
use megumin_server::start_embedded_server;
use std::sync::{Condvar, Mutex};
use std::{sync::Arc, time::Duration};
use tokio::time::timeout;

fn new_kernel() -> Result<Arc<megumin_server::MeguminKernel>> {
    let config = AiConfig {
        provider: "deepseek".into(),
        base_url: "http://127.0.0.1".into(),
        model: "test".into(),
        max_tool_rounds: 2,
        has_api_key: false,
    };
    megumin_server::new_kernel_with_harness(Arc::new(megumin_ai::Harness::with_config(
        config, None,
    )?))
}

#[tokio::test]
async fn binary_apk_explosion_and_cross_dex_evidence() {
    let k = new_kernel().unwrap();
    let b = support::apk();
    if let Some(path) = std::env::var_os("MEGUMIN_TEST_APK_OUT") {
        std::fs::write(path, &b).unwrap();
    }
    let w = k.load("test.apk", b).await.unwrap();
    assert_eq!(w.summary.package_name, "io.megumin.fixture");
    assert_eq!(w.summary.app_name, "Fixture App");
    assert_eq!(
        (
            w.summary.min_sdk,
            w.summary.target_sdk,
            w.summary.version_code
        ),
        (23, 33, 7)
    );
    assert_eq!(w.summary.version_name, "1.0");
    assert!(w.manifest.xml.contains("android:debuggable=\"true\""));
    assert_eq!(w.manifest.permissions[0].protection_level, "dangerous");
    assert!(w.manifest.components[0].exported);
    assert_eq!(w.manifest.components[0].name, "io.megumin.fixture.Main");
    assert!(w.explosion.is_none());
    assert_eq!(
        (
            w.summary.dex_count,
            w.summary.class_count,
            w.summary.method_count
        ),
        (2, 2, 2)
    );
    let report = k.explosion(true).await.unwrap();
    assert_eq!(report.status, "completed", "{}", report.executive_summary);
    let canonical: Value =
        serde_json::from_str(include_str!("../../../shared/protocol.json")).unwrap();
    let expected: Vec<_> = canonical["explosionDag"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|stage|stage["optional"]!=true)
        .map(|stage| stage["id"].as_str().unwrap())
        .collect();
    assert_eq!(
        report
            .stages
            .iter()
            .map(|stage| stage.id.as_str())
            .collect::<Vec<_>>(),
        expected
    );
    assert!(report.stages.iter().all(|s| s.status == "completed"));
    assert_eq!(report.mana_remaining, 0);
    let get = |name, args| k.invoke(ToolCallSource::Cli, name, args);
    let cls = get(
        "dex.decompile_class",
        json!({"className":"io.megumin.fixture.Main"}),
    )
    .await;
    assert!(cls.ok, "{}", cls.summary);
    let cls = cls.data.unwrap();
    assert!(cls["javaSource"].as_str().unwrap().contains("getInstance("));
    assert!(
        cls["smaliSource"]
            .as_str()
            .unwrap()
            .contains("invoke-static")
    );
    let helper = get(
        "dex.decompile_class",
        json!({"className":"io.megumin.fixture.Helper"}),
    )
    .await
    .data
    .unwrap();
    assert!(
        helper["javaSource"]
            .as_str()
            .unwrap()
            .contains("@string/app_name"),
        "{}",
        helper["javaSource"]
    );
    assert!(
        helper["xrefsIn"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["className"] == "io.megumin.fixture.Main" && r["methodName"] == "audit")
    );
    assert_eq!(
        get("apk.resolve_resource", json!({"id":"0x7f010000"}))
            .await
            .data
            .unwrap()["name"],
        "@string/app_name"
    );
    assert_eq!(
        get("dex.search_strings", json!({"q":"^AES/ECB","regex":true}))
            .await
            .data
            .unwrap()[0]["className"],
        "io.megumin.fixture.Main"
    );
    assert_eq!(
        get("apk.read_file_text", json!({"path":"assets/readme.txt"}))
            .await
            .data
            .unwrap()["text"],
        "embedded fixture"
    );
    let l = &w.native_libs[0];
    assert!(l.pie && l.nx && l.stack_canary);
    assert_eq!(l.relro, "Full");
    assert_eq!(l.abi, "x86_64");
    assert_eq!(l.dependencies, ["libc.so"]);
    assert_eq!(l.jni_exports, ["JNI_OnLoad"]);
    let crypto = w
        .findings
        .iter()
        .find(|f| f.rule_id == "CRYPTO-ECB" && f.location.method_name.as_deref() == Some("audit"))
        .unwrap();
    let source_line = crypto.location.line.unwrap();
    assert!(
        source_line > 0
            && cls["javaSource"]
                .as_str()
                .unwrap()
                .lines()
                .nth(source_line - 1)
                .unwrap()
                .contains("getInstance(")
    );
    assert!(w.findings.iter().any(|f| f.rule_id == "MANIFEST-EXPORT"));
    let saved = k.active().unwrap().snapshot.read().id.clone();
    assert!(k.load("bad.apk", vec![0; 32]).await.is_err());
    assert_eq!(k.active().unwrap().snapshot.read().id, saved);
    assert_eq!(k.explosion(false).await.unwrap().stages.len(), 5);
}

#[tokio::test]
async fn detects_each_signature_scheme_and_extracts_the_signing_certificate() {
    // The same synthetic APK was signed by Android SDK apksigner using a test key.
    let bytes = include_bytes!("fixtures/signed-v1-v2-v3.apk");
    let k = new_kernel().unwrap();
    let snapshot = k.load("signed.apk", bytes.to_vec()).await.unwrap();
    assert_eq!(
        snapshot.sha256,
        "8c661c240d60999a8b501c1d0966df3f9cd4eeac56921571de364be2fac3fb05"
    );
    assert_eq!(snapshot.summary.signature_schemes, ["v1", "v2", "v3"]);
    assert_eq!(
        snapshot.summary.cert_sha256,
        "6155aea8c2e706127890fa8c524ac606e15086fed6666dc3ff4f4f84ed4bbb56"
    );
    assert!(
        snapshot
            .summary
            .cert_subject
            .contains("CN=Megumin Test Fixture")
    );
}

struct Hooks(Arc<std::sync::atomic::AtomicUsize>);
#[async_trait]
impl MeguminPlugin for Hooks {
    fn manifest(&self) -> PluginInfo {
        builtin("test.hook", "Hook", "Integration hook")
    }
    fn tools(&self) -> Vec<ToolDescriptor> {
        vec![tool(
            "test.hook",
            "test.echo",
            "Echo",
            "static",
            "ReadStatic",
            json!({"value":{"type":"string"}}),
            &["value"],
        )]
    }
    async fn invoke_tool(&self, _: &str, v: Value, _: &ToolContext) -> Result<Value> {
        Ok(v)
    }
    fn hook_points(&self) -> Vec<HookPoint> {
        vec![HookPoint::PreToolCall, HookPoint::PostToolCall]
    }
    fn on_hook(&self, at: HookPoint, v: &mut Value, _: &ToolContext) -> Result<()> {
        self.0.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        if at == HookPoint::PreToolCall && v.get("value").is_some() {
            v["value"] = json!("observed");
        }
        Ok(())
    }
}
#[tokio::test]
async fn shared_catalog_hooks_permission_and_source_audit() {
    let k = new_kernel().unwrap();
    let canonical: Value =
        serde_json::from_str(include_str!("../../../shared/protocol.json")).unwrap();
    for p in canonical["builtinPlugins"].as_array().unwrap() {
        let actual = k
            .tools()
            .into_iter()
            .filter(|t| t.plugin_id == p["id"])
            .map(|t| t.id)
            .collect::<std::collections::BTreeSet<_>>();
        let expected = p["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x.as_str().unwrap().to_owned())
            .collect();
        assert_eq!(actual, expected);
    }
    let n = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    k.register(Arc::new(Hooks(n.clone()))).unwrap();
    let r = k
        .invoke(ToolCallSource::Cli, "test.echo", json!({"value":"before"}))
        .await;
    assert_eq!(r.data.unwrap()["value"], "observed");
    assert_eq!(n.load(std::sync::atomic::Ordering::Relaxed), 2);
    k.toggle("test.hook", false).unwrap();
    assert!(
        !k.invoke(ToolCallSource::McpClient, "test.echo", json!({}))
            .await
            .ok
    );
    k.set_mode(PermissionMode::SafeAudit);
    let a = json!({"sessionId":"missing","probeId":"probe.storage"});
    let r = k
        .invoke(ToolCallSource::Ui, "dynamic.deploy_probe", a.clone())
        .await;
    assert!(!r.ok && r.summary.contains("permission denied"));
    k.set_mode(PermissionMode::Interactive);
    assert!(
        k.invoke(ToolCallSource::BuiltinAi, "dynamic.deploy_probe", a)
            .await
            .summary
            .contains("permission denied")
    );
    assert_eq!(k.invocations(2)[0].source, ToolCallSource::BuiltinAi);
    assert!(!k.invocations(100).iter().any(|r| r.data.is_some()));
}

#[tokio::test]
async fn streamable_http_mcp_websocket_upload_and_policy() {
    let k = new_kernel().unwrap();
    let reserved = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let p = reserved.local_addr().unwrap().port();
    let addr = start_embedded_server(k.clone(), p).await.unwrap();
    assert_ne!(addr.port(), p);
    let base = format!("http://{addr}");
    let http = reqwest::Client::new();
    let h: Value = http
        .get(format!("{base}/api/health"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(h["permissionMode"], "interactive");
    assert_eq!(h["mcpEndpoint"], format!("{base}/mcp"));
    assert!(h["activeWorkspaceId"].is_null());
    let current: Value = http
        .get(format!("{base}/api/workspace/current"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(current, json!({"workspace":null}));
    let forbidden = http
        .post(format!("{base}/api/settings/permission-mode"))
        .header("Origin", "https://outside.example")
        .json(&json!({"mode":"autonomous"}))
        .send()
        .await
        .unwrap();
    assert_eq!(forbidden.status(), 403);
    assert_eq!(k.mode(), PermissionMode::Interactive);
    for path in ["/api/plugins", "/api/tools", "/api/dynamic/probes"] {
        let l: Vec<Value> = http
            .get(format!("{base}{path}"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(!l.is_empty());
    }
    let (mut ws, _) = tokio_tungstenite::connect_async(format!("ws://{addr}/ws"))
        .await
        .unwrap();
    let boundary = "megumin-test-boundary";
    let mut body=format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"audit.apk\"\r\nContent-Type: application/octet-stream\r\n\r\n").into_bytes();
    body.extend(support::apk());
    body.extend(format!("\r\n--{boundary}--\r\n").bytes());
    let upload = http
        .post(format!("{base}/api/workspace/upload"))
        .header(
            "content-type",
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(body)
        .send()
        .await
        .unwrap();
    let status = upload.status();
    let v: Value = upload.json().await.unwrap();
    assert!(status.is_success(), "{v}");
    let snap: WorkspaceSnapshot = serde_json::from_value(v).unwrap();
    assert_eq!(snap.file_name, "audit.apk");
    let report: ExplosionReport = http
        .post(format!("{base}/api/explosion/run"))
        .json(&json!({"includeAiSynthesis":true}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(report.status, "completed");
    let mut progress = false;
    for _ in 0..30 {
        let msg = timeout(Duration::from_secs(3), ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let e: Value = serde_json::from_str(msg.to_text().unwrap()).unwrap();
        if e["type"] == "explosion.stage" {
            assert!(e["payload"]["stages"].is_array());
            assert!(e["timestamp"].is_string());
            progress = true;
            break;
        }
    }
    assert!(progress);
    for (method, args, key) in [
        (
            "initialize",
            json!({"protocolVersion":"2025-06-18"}),
            "capabilities",
        ),
        ("tools/list", json!({}), "tools"),
        (
            "tools/call",
            json!({"name":"apk.get_summary","arguments":{}}),
            "content",
        ),
        ("resources/list", json!({}), "resources"),
        (
            "resources/read",
            json!({"uri":"megumin://workspace/current/class/io.megumin.fixture.Helper"}),
            "contents",
        ),
        ("prompts/list", json!({}), "prompts"),
        (
            "prompts/get",
            json!({"name":"crypto-hygiene-review"}),
            "messages",
        ),
    ] {
        let r: Value = http
            .post(format!("{base}/mcp"))
            .json(&json!({"jsonrpc":"2.0","id":77,"method":method,"params":args}))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(r["id"], 77);
        assert!(r["result"].get(key).is_some(), "{method}: {r}");
    }
    let r = http
        .post(format!("{base}/mcp"))
        .json(&json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 202);
    let bad_version = http
        .get(format!("{base}/mcp"))
        .header("mcp-protocol-version", "unsupported")
        .send()
        .await
        .unwrap();
    assert_eq!(bad_version.status(), 400);
    let mut events = http.get(format!("{base}/mcp/sse")).send().await.unwrap();
    assert_eq!(events.headers()["content-type"], "text/event-stream");
    http.post(format!("{base}/api/plugins/reload"))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    let changes = timeout(Duration::from_secs(3), async {
        let mut wire = String::new();
        while !wire.contains("notifications/prompts/list_changed") {
            wire.push_str(std::str::from_utf8(&events.chunk().await.unwrap().unwrap()).unwrap());
        }
        wire
    })
    .await
    .unwrap();
    assert!(changes.contains("notifications/tools/list_changed"));
    let page = http.get(&base).send().await.unwrap().text().await.unwrap();
    assert!(page.contains("id=\"root\""));
    let file = tempfile::Builder::new().suffix(".apk").tempfile().unwrap();
    std::fs::write(file.path(), support::apk()).unwrap();
    let v: Value = http
        .post(format!("{base}/api/workspace/upload"))
        .json(&json!({"path":file.path()}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(v["classes"].as_array().unwrap().len(), 2);
}
#[tokio::test]
async fn replay_attach_deploy_telemetry_and_detach() {
    let k = new_kernel().unwrap();
    k.set_mode(PermissionMode::Interactive);
    let mut rx = k.events.subscribe();
    let r=k.invoke(ToolCallSource::Ui,"dynamic.attach",json!({"deviceId":megumin_dynamic::REPLAY,"packageName":"io.megumin.replay","mode":"attach"})).await;
    assert!(r.ok, "{}", r.summary);
    let session = r.data.unwrap()["sessionId"].clone();
    assert!(
        k.invoke(
            ToolCallSource::Ui,
            "dynamic.deploy_probe",
            json!({"sessionId":session,"probeId":"probe.crypto"})
        )
        .await
        .ok
    );
    let evt = timeout(Duration::from_secs(4), async {
        loop {
            let e = rx.recv().await.unwrap();
            if e.kind == "dynamic.event" {
                break e.payload;
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(evt["payload"]["source"], "replay_sandbox");
    assert_eq!(evt["payload"]["algorithm"], "AES/GCM/NoPadding");
    assert!(
        k.invoke(
            ToolCallSource::Ui,
            "dynamic.detach",
            json!({"sessionId":session})
        )
        .await
        .ok
    );
    assert!(
        !k.invoke(
            ToolCallSource::Ui,
            "dynamic.deploy_probe",
            json!({"sessionId":session,"probeId":"probe.crypto"})
        )
        .await
        .ok
    );
}
/// The first stage must still be running when the second starts. A serial scheduler
/// times out instead of hanging the suite.
#[derive(Default)]
struct PairedStages {
    entered: Mutex<usize>,
    ready: Condvar,
    cyclic: std::sync::atomic::AtomicBool,
}

#[async_trait]
impl MeguminPlugin for PairedStages {
    fn manifest(&self) -> PluginInfo {
        builtin("test.schedule", "Scheduling", "DAG scheduling fixture")
    }
    fn tools(&self) -> Vec<ToolDescriptor> {
        Vec::new()
    }
    async fn invoke_tool(&self, _: &str, _: Value, _: &ToolContext) -> Result<Value> {
        bail!("stage-only plugin")
    }
    fn explosion_stages(&self) -> Vec<ExplosionStageSpec> {
        let cyclic = self.cyclic.load(std::sync::atomic::Ordering::SeqCst);
        vec![
            stage(
                "test.schedule",
                "test.left",
                "Left",
                "",
                &[if cyclic { "test.right" } else { "stage.unseal" }],
            ),
            stage(
                "test.schedule",
                "test.right",
                "Right",
                "",
                &[if cyclic { "test.left" } else { "stage.unseal" }],
            ),
        ]
    }
    fn run_explosion_stage(&self, _: &str, _: &ToolContext) -> Result<String> {
        let mut entered = self.entered.lock().unwrap();
        *entered += 1;
        self.ready.notify_all();
        let (entered, _) = self
            .ready
            .wait_timeout_while(entered, Duration::from_secs(3), |n| *n < 2)
            .unwrap();
        ensure!(*entered >= 2, "independent stages did not overlap");
        Ok("concurrent".into())
    }
}

#[tokio::test]
async fn dag_overlaps_independent_stages_and_detects_cycles() {
    let kernel = new_kernel().unwrap();
    let stages = Arc::new(PairedStages::default());
    kernel.register(stages.clone()).unwrap();
    kernel.load("dag.apk", support::apk()).await.unwrap();
    assert_eq!(*stages.entered.lock().unwrap(), 2);
    stages
        .cyclic
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let report = kernel.explosion(false).await.unwrap();
    assert_eq!(report.status, "failed");
    let blocked: Vec<_> = report
        .stages
        .iter()
        .filter(|s| s.status == "failed")
        .collect();
    assert_eq!(blocked.len(), 2);
    assert!(
        blocked
            .iter()
            .all(|s| s.summary.contains("unavailable dependencies"))
    );
    assert_eq!(
        kernel.active().unwrap().snapshot.read().summary.class_count,
        2
    );
}

#[tokio::test]
async fn explicit_workspace_lifetime_and_dossier() {
    let k=new_kernel().unwrap();
    let a=k.load("one.apk",support::apk()).await.unwrap();
    let b=k.load("two.apk",support::with_helper("const/4 v0, 0x1\\n    ")).await.unwrap();
    let c=k.load("three.apk",support::apk()).await.unwrap();
    assert_eq!(k.open_workspaces().len(),3);
    assert_eq!(k.activate_workspace(&a.id).await.unwrap().file_name,"one.apk");
    let data=k.invoke(ToolCallSource::Cli,"dossier.get_full_profile",json!({})).await.data.unwrap();
    assert_eq!(data["sha256"],a.sha256);
    assert_eq!(data["md5"].as_str().unwrap().len(),32);
    assert_eq!(data["sha1"].as_str().unwrap().len(),40);
    assert!(data["summary"]["stringCount"].as_u64().unwrap()>0);
    assert_eq!(data["permissions"][0]["protectionLevel"],"dangerous");
    assert_eq!(k.close_workspace(&b.id).await.unwrap().unwrap().id,a.id);
    assert!(k.activate_workspace(&b.id).await.is_err());
    assert_eq!(k.close_workspace(&a.id).await.unwrap().unwrap().id,c.id);
    assert!(k.close_workspace(&c.id).await.unwrap().is_none());
}

#[tokio::test]
async fn aarch64_native_symbol_context_and_bounds() {
    let k=new_kernel().unwrap();
    k.load("aarch64.apk",support::arm_apk()).await.unwrap();
    let path="lib/arm64-v8a/libfixture.so";
    let args=json!({"path":path,"address":"0x400","engine":"rust"});
    let invoke=|id,a|k.invoke(ToolCallSource::Ui,id,a);
    let list=invoke("elf.list_functions",args.clone()).await.data.unwrap();
    assert_eq!(list["functions"][0]["name"],"Java_io_megumin_fixture_Main_metric");
    let d=invoke("elf.decompile_function",args.clone()).await.data.unwrap();
    assert_eq!(d["instructions"][1]["instruction"],"ret");
    assert_eq!(d["decodedBytes"],8);
    assert_eq!(d["javaDeclarations"][0]["signature"],"()I");
    #[cfg(windows)]
    {
        let enhanced=invoke("elf.decompile_function",json!({"path":path,"address":"0x400"})).await.data.unwrap();
        if enhanced["rizinAvailable"] == true {
            assert_eq!(enhanced["engine"],"Rizin + rz-ghidra","{}",enhanced["engineError"]);
            assert!(enhanced["pseudoC"].as_str().is_some_and(|s|s.contains("return")));
        }
    }
    let result=invoke("ai.generate_native_probe",args).await;
    assert!(result.ok,"{}",result.summary);
    let plan=result.data.unwrap();
    assert!(plan["script"].as_str().unwrap().contains("Interceptor.attach"));
    assert!(d["pseudoC"].as_str().unwrap().contains("return x0;"));
    assert_eq!(plan["javaDeclaration"]["method"],"metric");
    assert_eq!(plan["metrics"][1],"elapsed_ns");
    assert_eq!(plan["javaDeclarations"][0]["className"],"io.megumin.fixture.Main");
    assert!(!invoke("elf.get_function_context",json!({"path":path,"address":"0x409"})).await.ok);
}

#[tokio::test]
async fn large_arm64_listing_and_disasm_latency() {
    use std::time::{Duration, Instant};
    let k = megumin_server::new_kernel_with_harness(Arc::new(megumin_ai::Harness::new().unwrap()))
        .unwrap();
    k.load("large.apk", support::sized_arm_apk(28_101_836))
        .await
        .unwrap();
    let path = "lib/arm64-v8a/libfixture.so";
    let start = Instant::now();
    let list = k
        .invoke(
            ToolCallSource::Ui,
            "elf.list_functions",
            json!({"path":path}),
        )
        .await
        .data
        .unwrap();
    let list_time = start.elapsed();
    assert_eq!(list["engine"], "goblin");
    assert_eq!(list["functions"][0]["address"], "0x400");
    let start = Instant::now();
    let d = k
        .invoke(
            ToolCallSource::Ui,
            "elf.decompile_function",
            json!({"path":path,"address":"0x400","engine":"disasm"}),
        )
        .await
        .data
        .unwrap();
    let disasm_time = start.elapsed();
    eprintln!("28,101,836-byte ELF list {list_time:?}, disasm {disasm_time:?}");
    assert!(list_time < Duration::from_millis(500), "{list_time:?}");
    assert!(disasm_time < Duration::from_millis(250), "{disasm_time:?}");
    assert_eq!(d["rizinDeferred"], true);
    assert_eq!(d["pseudoCEngine"], "skeleton");
    assert_eq!(d["decodedBytes"], 8);
}

#[tokio::test]
async fn enabling_elf_after_load_builds_native_cache_on_demand() {
    let k = megumin_server::MeguminKernel::default();
    k.register(Arc::new(megumin_apk::ApkPlugin)).unwrap();
    k.register(Arc::new(megumin_elf::ElfPlugin)).unwrap();
    k.toggle("plugin.elf-inspector", false).unwrap();
    k.load("late.apk", support::arm_apk()).await.unwrap();
    k.toggle("plugin.elf-inspector", true).unwrap();
    let list = k
        .invoke(
            ToolCallSource::Ui,
            "elf.list_functions",
            json!({"path":"lib/arm64-v8a/libfixture.so"}),
        )
        .await;
    assert!(list.ok, "{}", list.summary);
    assert_eq!(list.data.unwrap()["functions"][0]["address"], "0x400");
}

#[tokio::test]
async fn proxy_started_before_load_tracks_the_active_tab() -> Result<()> {
    let k = new_kernel()?;
    k.set_mode(PermissionMode::Interactive);
    let start = k
        .invoke(ToolCallSource::Ui, "traffic.start_proxy", json!({"port":0}))
        .await;
    let port = start.data.context("start capture")?["port"]
        .as_u64()
        .unwrap();
    let client = reqwest::Client::builder()
        .no_proxy()
        .proxy(reqwest::Proxy::all(format!("http://127.0.0.1:{port}"))?)
        .build()?;
    let tcp = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?;
    let url = format!("http://{}/", tcp.local_addr()?);
    let origin = tokio::spawn(async move {
        axum::serve(
            tcp,
            axum::Router::new().route("/", axum::routing::get(|| async { "ok" })),
        )
        .await
    });
    assert_eq!(client.get(&url).send().await?.text().await?, "ok");
    let first = k.load("first.apk", support::apk()).await?;
    assert_eq!(client.get(&url).send().await?.text().await?, "ok");
    let second = k.load("second.apk", support::apk()).await?;
    assert_ne!(first.id, second.id);
    assert_eq!(client.get(&url).send().await?.text().await?, "ok");
    let all = k
        .invoke(
            ToolCallSource::Ui,
            "traffic.list_flows",
            json!({"allWorkspaces":true}),
        )
        .await
        .data
        .unwrap();
    assert_eq!(all.as_array().unwrap().len(), 3);
    let early = &all
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["workspaceId"] == "")
        .unwrap()["id"];
    assert!(
        k.invoke(
            ToolCallSource::Ui,
            "traffic.get_flow",
            json!({"id":early,"allWorkspaces":true})
        )
        .await
        .ok
    );
    assert!(
        !k.invoke(ToolCallSource::Ui, "traffic.get_flow", json!({"id":early}))
            .await
            .ok
    );
    for id in [first.id, second.id] {
        k.activate_workspace(&id).await?;
        let rows = k
            .invoke(ToolCallSource::Ui, "traffic.list_flows", json!({}))
            .await
            .data
            .unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert_eq!(rows[0]["workspaceId"], id);
    }
    megumin_server::shutdown_dynamic(&k).await?;
    origin.abort();
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated empty ADB server and the full Android SDK sandbox"]
async fn private_lab_boot_tunnel_and_owned_shutdown() -> Result<()> {
    let port = std::env::var("ANDROID_ADB_SERVER_PORT")?.parse::<u16>()?;
    ensure!(
        port != 5037 && std::env::var_os("MEGUMIN_PRIVATE_LAB_TEST").is_some(),
        "需要独立测试 ADB 服务"
    );
    let adb = megumin_dynamic::adb::AdbClient::default();
    ensure!(adb.devices().await?.is_empty(), "测试 ADB 必须为空");
    let k = new_kernel()?;
    k.set_mode(PermissionMode::Interactive);
    let cfg = k.settings.get().unwrap().directory();
    let status = k
        .invoke(ToolCallSource::Ui, "emulator.sandbox_status", json!({}))
        .await;
    ensure!(
        status.data.is_some_and(|v| v["bundled"] == true),
        "私有 QA 需要先发现便携沙箱"
    );
    let r = k
        .invoke(ToolCallSource::Ui, "traffic.start_proxy", json!({"port":0}))
        .await;
    ensure!(r.ok, "{}", r.summary);
    let r = k
        .invoke(
            ToolCallSource::Ui,
            "emulator.quick_launch",
            json!({"startProxy":true}),
        )
        .await;
    let result = async {
        ensure!(
            r.ok,
            "{}: {}",
            r.summary,
            std::fs::read_to_string(cfg.join("emulator.log"))
                .unwrap_or_default()
                .lines()
                .rev()
                .take(8)
                .collect::<Vec<_>>()
                .join(" / ")
        );
        let run = r.data.unwrap();
        let serial = string_arg(&run, "deviceId")?;
        let p: u16 = serial
            .strip_prefix("emulator-")
            .context("AVD serial")?
            .parse()?;
        ensure!(
            (5580..=5680).contains(&p)
                && run["started"] == true
                && run["installed"] == false
                && run["proxyPort"].is_number(),
            "unexpected launch {run}"
        );
        let info = k
            .invoke(
                ToolCallSource::Ui,
                "emulator.sandbox_status",
                json!({"deviceId":serial}),
            )
            .await;
        let v = info.data.context(info.summary)?;
        ensure!(
            v["device"]["booted"] == true
                && v["device"]["abi"] == "x86_64"
                && v["device"]["abilist"]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|x| x == "arm64-v8a")),
            "guest properties {v}"
        );
        let reused = k
            .invoke(
                ToolCallSource::Ui,
                "emulator.quick_launch",
                json!({"startProxy":true}),
            )
            .await;
        let reused = reused.data.context(reused.summary)?;
        ensure!(
            reused["deviceId"] == serial
                && reused["started"] == false
                && reused["proxyPort"] == run["proxyPort"],
            "failed to reuse {reused}"
        );
        let setup = k
            .invoke(
                ToolCallSource::Ui,
                "emulator.setup_sandbox",
                json!({"deviceId":serial}),
            )
            .await;
        let setup = setup.data.context(setup.summary)?;
        ensure!(
            setup["owned"] == true,
            "guest ownership could not be confirmed: {setup}"
        );
        let after = k
            .invoke(
                ToolCallSource::Ui,
                "emulator.sandbox_status",
                json!({"deviceId":serial}),
            )
            .await;
        let after = after.data.context(after.summary)?;
        ensure!(
            after["device"]["adbRoot"] == true && after["device"]["fridaBinaryStaged"] == true,
            "sandbox setup: {setup}"
        );
        if after["readySnapshot"] != true {
            let saved = k
                .invoke(
                    ToolCallSource::Ui,
                    "emulator.snapshot",
                    json!({"deviceId":serial,"action":"save","name":"Megumin-Ready"}),
                )
                .await;
            ensure!(saved.ok, "{}", saved.summary);
        }
        println!(
            "guest {}, ABI {}, tunnel port {}, booted {}, reused",
            serial, v["device"]["abilist"], run["proxyPort"], v["device"]["booted"]
        );
        Ok::<_, anyhow::Error>(p)
    }
    .await;
    megumin_server::shutdown_dynamic(&k).await?;
    let p = result?;
    ensure!(
        tokio::net::TcpStream::connect(("127.0.0.1", p))
            .await
            .is_err(),
        "owned emulator still listening"
    );
    let restored = async {
        let boot = k.invoke(ToolCallSource::Ui, "emulator.launch", json!({"profile":"Megumin-Lab","headless":true})).await;
        let boot = boot.data.context(boot.summary).context("重新启动专属沙箱")?;
        ensure!(boot["status"] == "booted" && boot["snapshotLoaded"] == true, "warm boot result: {boot}");
        let serial = string_arg(&boot, "deviceId")?;
        let start = k.invoke(ToolCallSource::Ui, "traffic.start_proxy", json!({"port":0,"deviceId":serial,"autoConfigureAdbProxy":true})).await;
        let start = start.data.context(start.summary).context("配置沙箱代理")?;
        ensure!(start["adbProxyConfigured"] == true, "system proxy: {start}");
        let status = k.invoke(ToolCallSource::Ui, "traffic.diagnose", json!({"deviceId":serial})).await;
        let status = status.data.context(status.summary)?;
        let port = u16::try_from(start["port"].as_u64().context("代理端口")?)?;
        ensure!(status["adbReverseActive"] == true && status["deviceHttpProxy"] == format!("127.0.0.1:{port}"), "diagnostics: {status}");

        let origin = tokio::net::TcpListener::bind(("127.0.0.1",0)).await?;
        let host = origin.local_addr()?;
        let replies = axum::Router::new()
            .route("/private-qa", axum::routing::get(|| async { "megumin-local-ok" }))
            .route("/audit", axum::routing::get(|| async { "megumin-local-ok" }));
        let server = tokio::spawn(async move { axum::serve(origin, replies).await });
        let dir = k.invoke(ToolCallSource::Ui, "emulator.sandbox_status", json!({})).await.data.context("sandbox directory")?;
        let adb = std::path::Path::new(string_arg(&dir, "sandboxDir")?)
            .join("sdk/platform-tools").join(if cfg!(windows) { "adb.exe" } else { "adb" });
        if let Some(fixture) = std::env::var_os("MEGUMIN_LAB_QA_APK") {
            exercise_android_fixture(&k, serial, &adb, host.port(), port, std::path::Path::new(&fixture)).await.context("Java 样本验收")?;
        } else {
            let shell = format!("(printf 'GET http://{host}/private-qa HTTP/1.1\\r\\nHost: {host}\\r\\nConnection: close\\r\\n\\r\\n'; sleep 1) | toybox timeout 8 toybox nc -w 8 127.0.0.1 {port}");
            let probe = tokio::process::Command::new(&adb).args(["-s", serial, "shell", &shell]).kill_on_drop(true).output();
            let reply = tokio::time::timeout(Duration::from_secs(15), probe).await.context("等待设备 HTTP 请求完成")??;
            let body = String::from_utf8_lossy(&reply.stdout);
            ensure!(body.contains("megumin-local-ok"), "guest HTTP: {body} {}", String::from_utf8_lossy(&reply.stderr));
            let flows = k.invoke(ToolCallSource::Ui, "traffic.list_flows", json!({})).await.data.context("guest flows")?;
            ensure!(flows.as_array().unwrap().iter().any(|f| f["path"] == "/private-qa" && f["status"] == 200), "missing guest flow");
        }
        server.abort();
        let stop = k.invoke(ToolCallSource::Ui, "traffic.stop_proxy", json!({})).await;
        ensure!(stop.data.is_some_and(|d| d["restoreWarning"].is_null()), "{}", stop.summary);
        let actual = tokio::process::Command::new(adb).args(["-s",serial,"shell","settings","get","global","http_proxy"]).output().await?;
        ensure!(matches!(String::from_utf8_lossy(&actual.stdout).trim(), "" | "null" | ":0"), "guest proxy not restored");
        println!("verified Ready snapshot restore, guest HTTP 200 and Android proxy recovery");
        Ok::<_, anyhow::Error>(())
    }.await;
    megumin_server::shutdown_dynamic(&k).await?;
    let closed = tokio::time::timeout(Duration::from_secs(5), async {
        while tokio::net::TcpStream::connect(("127.0.0.1", p))
            .await
            .is_ok()
        {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await;
    ensure!(closed.is_ok(), "QEMU 仍占用专属端口");
    restored
}

async fn exercise_android_fixture(
    k: &megumin_server::MeguminKernel,
    serial: &str,
    adb: &std::path::Path,
    origin: u16,
    proxy: u16,
    apk: &std::path::Path,
) -> Result<()> {
    let ws = k.load("device-fixture.apk", std::fs::read(apk)?).await?;
    ensure!(
        ws.summary.package_name == "io.megumin.qa",
        "需要 scripts/test-sandbox-device.py 生成的 QA 样本"
    );
    let installed = k
        .invoke(
            ToolCallSource::Ui,
            "emulator.quick_launch",
            json!({"deviceId":serial,"workspaceId":ws.id}),
        )
        .await;
    let installed = installed.data.context(installed.summary)?;
    ensure!(
        installed["installed"] == true && installed["started"] == false,
        "install: {installed}"
    );
    println!("Installed QA APK {}", ws.summary.package_name);
    // This fixture exposes Sample directly and deliberately has no launcher filter.
    let started = tokio::process::Command::new(adb)
        .args([
            "-s",
            serial,
            "shell",
            "am",
            "start",
            "-W",
            "-n",
            "io.megumin.qa/.Sample",
            "--ei",
            "origin",
            &origin.to_string(),
            "--ei",
            "proxy",
            &proxy.to_string(),
        ])
        .output()
        .await?;
    ensure!(
        started.status.success() && String::from_utf8_lossy(&started.stdout).contains("Status: ok"),
        "QA activity: {}",
        String::from_utf8_lossy(&started.stdout)
    );
    let attached = k
        .invoke(
            ToolCallSource::Ui,
            "dynamic.attach",
            json!({"deviceId":serial}),
        )
        .await;
    let attached = attached.data.context(attached.summary)?;
    ensure!(
        attached["packageName"] == "io.megumin.qa"
            && attached["pid"].as_u64().is_some_and(|p| p > 0),
        "attach: {attached}"
    );
    println!("Attached QA PID {}", attached["pid"]);
    let mut last_observation = String::new();
    let polling =
        tokio::time::timeout(Duration::from_secs(20), async {
            loop {
                let rows = k
                    .invoke(ToolCallSource::Ui, "traffic.list_flows", json!({}))
                    .await
                    .data
                    .context("capture")?;
                let logs = k
                    .invoke(
                        ToolCallSource::Ui,
                        "sysmon.stream_logcat",
                        json!({"sessionId":attached["sessionId"],"tag":"MeguminFixture"}),
                    )
                    .await;
                let logs = logs.data.context(logs.summary)?;
                if rows.as_array().unwrap().iter().any(|f| {
                    f["path"] == "/audit" && f["status"] == 200 && f["workspaceId"] == ws.id
                }) && logs.as_array().unwrap().iter().any(|r| {
                    r["message"]
                        .as_str()
                        .is_some_and(|m| m.contains("accepted http megumin-local-ok"))
                }) {
                    break;
                }
                last_observation =
                    format!("flows={} logcat={}", rows.as_array().unwrap().len(), logs);
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
            Ok::<_, anyhow::Error>(())
        })
        .await;
    polling.with_context(|| {
        format!("QA Java HTTP 和目标 PID 日志未能同时核对 {last_observation}")
    })??;
    let detached = k
        .invoke(
            ToolCallSource::Ui,
            "dynamic.detach",
            json!({"sessionId":attached["sessionId"]}),
        )
        .await;
    ensure!(detached.ok, "{}", detached.summary);
    println!(
        "QA APK {}, installed, workspace-inferred attach PID {}, Java HTTP 200 confirmed by capture and filtered logcat",
        ws.summary.package_name, attached["pid"]
    );
    Ok(())
}
