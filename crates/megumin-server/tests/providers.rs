mod support;
use axum::{Json, Router, response::IntoResponse, routing::post};
use megumin_ai::{Chat, Harness};
use megumin_plugin_api::*;
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};
#[tokio::test]
async fn offline_and_streaming_provider_use_the_real_router() {
    let config = AiConfig {
        provider: "deepseek".into(),
        base_url: "https://example.invalid/v1".into(),
        model: "test".into(),
        max_tool_rounds: 2,
        has_api_key: false,
    };
    let req = || {
        serde_json::from_value::<Chat>(json!({"messages":[{"role":"user","content":"检查 APK"}],"context":{"activeView":"overview"}})).unwrap()
    };
    let ai = Arc::new(Harness::with_config(config, None).unwrap());
    let k = megumin_server::new_kernel_with_harness(ai.clone()).unwrap();
    k.load("agent.apk", support::apk()).await.unwrap();
    let local = ai.chat(&k, req()).await.unwrap();
    assert_eq!(local.mode.as_deref(), Some("local-deterministic"));
    assert!(local.content.contains("io.megumin.fixture"));
    assert!(
        local
            .tool_calls
            .unwrap()
            .iter()
            .all(|t| t.status == "completed")
    );
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let url = format!("http://{}/v1", listener.local_addr().unwrap());
    let requests = Arc::new(AtomicUsize::new(0));
    let rounds = requests.clone();
    let app=Router::new().route("/v1/chat/completions",post(move|Json(v):Json<Value>|{let rounds=rounds.clone();async move{
        let n=rounds.fetch_add(1,Ordering::SeqCst);assert_eq!(v["stream"],true);
        let deltas=if n%2==0{
            let tools=v["tools"].as_array().unwrap();assert!(!tools.iter().any(|t|t.to_string().contains("dynamic_attach")));
            let name=tools.iter().find_map(|t|t["function"]["name"].as_str().filter(|n|n.ends_with("_apk_get_summary"))).unwrap();
            vec![json!({"tool_calls":[{"index":0,"id":"provider1","function":{"name":name,"arguments":"{"}}]}),json!({"tool_calls":[{"index":0,"function":{"arguments":"}"}}]})]
        }else{let result=v["messages"].as_array().unwrap().last().unwrap();assert_eq!(result["tool_call_id"],"provider1");assert!(result["content"].as_str().unwrap().contains("io.megumin.fixture"));vec![json!({"content":"本地协议桩已读取样本。"} )]};
        let mut data=String::new();for d in deltas{data.push_str(&format!("data: {}\n\n",json!({"choices":[{"delta":d,"finish_reason":null}]})));}
        data.push_str("data: [DONE]\n\n");([("content-type","text/event-stream")],data).into_response()
    }}));
    let task = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let server = megumin_server::start_embedded_server(k.clone(), 0)
        .await
        .unwrap();
    let client = reqwest::Client::new();
    let public: AiConfig = client
        .post(format!("http://{server}/api/ai/config"))
        .json(&json!({"baseUrl":url,"apiKey":"local-test-value"}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(public.has_api_key);
    let ans = ai.chat(&k, req()).await.unwrap();
    assert_eq!(ans.mode.as_deref(), Some("llm"));
    assert_eq!(requests.load(Ordering::SeqCst), 2);
    assert_eq!(ans.tool_calls.unwrap()[0].tool_id, "apk.get_summary");
    assert!(ans.content.contains("已读取样本"));
    let report: ExplosionReport = client
        .post(format!("http://{server}/api/explosion/run"))
        .json(&json!({"includeAiSynthesis":true}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(report.status, "completed", "{}", report.executive_summary);
    assert!(report.executive_summary.contains("已读取样本"));
    assert_eq!(requests.load(Ordering::SeqCst), 4);
    assert!(
        !ai.update(&json!({"baseUrl":"https://example.invalid/changed"}))
            .unwrap()
            .has_api_key
    );
    assert!(!json!(ai.config()).to_string().contains("local-test-value"));
    task.abort();
}

#[tokio::test]
async fn plugin_packs_reload_rules_skills_probes_and_validate_wasm() {
    let dir = tempfile::tempdir().unwrap();
    let pack = dir.path().join("audit");
    for n in ["rules", "skills", "probes"] {
        std::fs::create_dir_all(pack.join(n)).unwrap();
    }
    std::fs::write(
        pack.join("plugin.toml"),
        "id='team.audit'\nname='Evidence rules'\nkind='declarative_pack'\nversion='1.0'\n",
    )
    .unwrap();
    std::fs::write(pack.join("rules").join("sample.json"),json!({"id":"TEAM-ECB","title":"Algorithm marker","severity":"low","category":"Crypto","pattern":"^AES/ECB/","remediation":"Review cipher choice."}).to_string()).unwrap();
    std::fs::write(
        pack.join("skills").join("team-review.md"),
        "# Review\nCheck the manifest.",
    )
    .unwrap();
    std::fs::write(
        pack.join("probes").join("duration.js"),
        r#"export default {"id":"team.duration","name":"Duration","category":"trace"};"#,
    )
    .unwrap();
    let wasm = dir.path().join("wasm");
    std::fs::create_dir(&wasm).unwrap();
    std::fs::write(wasm.join("plugin.toml"),"id='team.wasm'\nname='Metadata'\nkind='wasm'\nversion='1'\n[[tools]]\nid='team.inspect'\ndescription='Return static metadata'\n").unwrap();
    let mut bytes = b"\0asm\x01\0\0\0".to_vec();
    fn section(bytes: &mut Vec<u8>, id: u8, data: &[u8]) {
        bytes.extend([id, data.len() as u8]);
        bytes.extend(data);
    }
    section(
        &mut bytes,
        1,
        &[2, 0x60, 1, 0x7f, 1, 0x7f, 0x60, 2, 0x7f, 0x7f, 1, 0x7e],
    );
    section(&mut bytes, 3, &[2, 0, 1]);
    section(&mut bytes, 5, &[1, 0, 1]);
    section(
        &mut bytes,
        7,
        b"\x03\x06memory\x02\x00\x05alloc\x00\x00\x06invoke\x00\x01",
    );
    section(
        &mut bytes,
        10,
        &[2, 5, 0, 0x41, 0x80, 1, 0x0b, 4, 0, 0x42, 2, 0x0b],
    );
    section(&mut bytes, 11, b"\x01\x00\x41\x00\x0b\x02{}");
    let module_path = wasm.join("plugin.wasm");
    std::fs::write(&module_path, &bytes).unwrap();
    let k = megumin_server::new_kernel().unwrap();
    let load = || megumin_wasm_host::reload_external_plugins(&[dir.path().to_owned()]);
    k.replace_external(load().unwrap()).unwrap();
    let s = k.load("rules.apk", support::apk()).await.unwrap();
    assert!(s.findings.iter().any(|f| f.rule_id == "TEAM-ECB"));
    assert!(
        k.context()
            .extensions
            .skills
            .iter()
            .any(|s| s.name == "team-review")
    );
    assert!(
        k.invoke(ToolCallSource::Ui, "dynamic.list_probes", json!({}))
            .await
            .data
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["id"] == "team.duration")
    );
    let wasm = k
        .invoke(ToolCallSource::Cli, "team.inspect", json!({}))
        .await;
    #[cfg(feature = "wasm-runtime")]
    assert_eq!(wasm.data.unwrap(), json!({}));
    #[cfg(not(feature = "wasm-runtime"))]
    assert!(!wasm.ok && wasm.summary.contains("wasm-runtime"));
    k.toggle("team.audit", false).unwrap();
    k.replace_external(load().unwrap()).unwrap();
    assert!(
        !k.context()
            .extensions
            .rules
            .iter()
            .any(|r| r.id == "TEAM-ECB")
    );
    let invoke_index = bytes
        .windows(8)
        .position(|p| p == b"invoke\x00\x01")
        .unwrap()
        + 7;
    bytes[invoke_index] = 0;
    std::fs::write(module_path, bytes).unwrap();
    assert!(
        load()
            .err()
            .map(|e| format!("{e:#}"))
            .unwrap()
            .contains("invalid WASM ABI signature for invoke")
    );
    assert!(k.plugins().iter().any(|p| p.id == "team.wasm"));
}

#[tokio::test]
async fn shipped_plugin_examples() {
    let root=std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples/plugins");
    let k=megumin_server::new_kernel_with_harness(Arc::new(megumin_ai::Harness::new().unwrap())).unwrap();
    k.register(Arc::new(rust_entropy_scanner::EntropyScanner)).unwrap();
    k.replace_external(megumin_wasm_host::reload_external_plugins(&[root]).unwrap()).unwrap();
    let w=k.load("pack-test.apk",support::apk()).await.unwrap();
    assert!(w.findings.iter().any(|f|f.rule_id=="FORENSIC-ECB"));
    let c=k.context();
    assert!(c.extensions.skills.iter().any(|s|s.name=="evidence-review"));
    assert!(c.extensions.probes.iter().any(|p|p.id=="example.forensic.duration"));
    let native=k.invoke(ToolCallSource::Cli,"example.rust-entropy.scan",json!({})).await;
    assert_eq!(native.data.unwrap()["workspaceId"],w.id);
    let wasm=k.invoke(ToolCallSource::Cli,"example.wasm-ioc.hosts",json!({"text":"https://api.example.test/path"})).await;
    #[cfg(feature="wasm-runtime")]
    assert_eq!(wasm.data.unwrap()["hosts"],json!(["api.example.test"]));
    #[cfg(not(feature="wasm-runtime"))]
    assert!(wasm.summary.contains("wasm-runtime"));
}
