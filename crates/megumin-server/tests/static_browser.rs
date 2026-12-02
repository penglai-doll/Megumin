mod support;
use megumin_plugin_api::*;
use std::sync::Arc;
#[tokio::test]
async fn multi_dex_navigation_annotations_search_and_agent_context() {
    let dir = tempfile::tempdir().unwrap();
    let ai = Arc::new(
        megumin_ai::Harness::with_config(
            AiConfig {
                provider: "deepseek".into(),
                base_url: "https://example.invalid/v1".into(),
                model: "offline".into(),
                max_tool_rounds: 2,
                ..Default::default()
            },
            None,
        )
        .unwrap(),
    );
    let open = || megumin_server::build_kernel(ai.clone(), Some(dir.path().into())).unwrap();
    let k = open();
    let bytes = support::with_helper("invoke-static {}, Ljava/lang/System;->gc()V\n    ");
    k.load("fixture.apk", bytes.clone()).await.unwrap();
    let call = |id, a| k.invoke(ToolCallSource::Ui, id, a);
    let main = "io.megumin.fixture.Main";
    let symbol = format!("{main}.audit()I");
    let search = call(
        "static.search",
        json!({"q":"AuD[Ii]T","regex":true,"scopes":["method"]}),
    )
    .await;
    assert_eq!(search.data.unwrap()["total"], 1);
    let tree = call("static.call_hierarchy", json!({"symbol":symbol,"depth":4}))
        .await
        .data
        .unwrap();
    assert!(
        tree["children"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["children"].to_string().contains("java.lang.System.gc()V")),
        "{tree}"
    );
    let usages = call(
        "static.usages",
        json!({"symbol":"io.megumin.fixture.Helper.resource()I"}),
    )
    .await
    .data
    .unwrap();
    assert_eq!(usages[main][0]["kind"], "call");
    assert!(usages[main][0]["line"].as_u64().unwrap() > 0);
    let d = call("dex.decompile_class", json!({"className":main}))
        .await
        .data
        .unwrap();
    let line = d["methods"][0]["lineStart"].as_u64().unwrap();
    for (kind, text) in [
        ("rename", "AuditEntry"),
        ("comment", "人工复核"),
        ("bookmark", "复核点"),
    ] {
        let rec = call(
            "static.annotate",
            json!({"kind":kind,"text":text,"className":main,"line":line,"symbol":symbol}),
        )
        .await;
        assert!(rec.ok, "{}", rec.summary);
    }
    let k = open();
    k.load("renamed.apk", bytes).await.unwrap();
    let d = k
        .invoke(
            ToolCallSource::BuiltinAi,
            "dex.decompile_class",
            json!({"className":main}),
        )
        .await
        .data
        .unwrap();
    assert!(d["javaSource"].as_str().unwrap().contains("AuditEntry("));
    assert!(d["javaSource"].as_str().unwrap().contains("// 人工复核"));
    assert!(
        d["symbolSpans"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s["target"] == "io.megumin.fixture.Helper.resource()I")
    );
    let chat=ai.chat(&k,serde_json::from_value(json!({"messages":[{"role":"user","content":"当前类"}],"context":{"activeClass":main}})).unwrap()).await.unwrap();
    assert!(chat.content.contains("人工复核"));
    let rows = k
        .invoke(
            ToolCallSource::McpClient,
            "static.resources",
            json!({"type":"string"}),
        )
        .await
        .data
        .unwrap();
    assert_eq!(rows["items"][0]["value"], "Fixture App");
    let addr = megumin_server::start_embedded_server(k.clone(), 0)
        .await
        .unwrap();
    let http = reqwest::Client::new();
    let base = format!("http://{addr}");
    let mut pref: Value = http
        .get(format!("{base}/api/settings"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    pref["settings"]["plugins"]["excludedPackages"] = json!(["io.megumin.fixture.*"]);
    http.put(format!("{base}/api/settings"))
        .json(&pref)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    let zero: Value = http
        .get(format!("{base}/api/static/search?q=audit&scopes=method"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(zero["total"], 0);
    let visible: Value = http
        .get(format!(
            "{base}/api/static/search?q=audit&scopes=method&ignoreExcluded=false"
        ))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(visible["total"], 1);
    let probe = k
        .invoke(
            ToolCallSource::Ui,
            "ai.generate_trace_probe",
            json!({"symbol":symbol}),
        )
        .await
        .data
        .unwrap();
    assert_eq!(probe["signature"], "()I");
    assert!(probe["script"].as_str().unwrap().contains("Java.perform"));
    let fallback=k.invoke(ToolCallSource::Ui,"ai.generate_trace_probe",json!({"className":"io.megumin.fixture.Main","line":probe["line"]})).await.data.unwrap();
    assert_eq!(fallback["symbol"],probe["symbol"]);
}

#[tokio::test]
async fn configured_model_generates_only_a_validated_sampling_spec() {
    use axum::{Json, Router, routing::post};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let provider = tokio::spawn(async move {
        let app=Router::new().route("/v1/chat/completions",post(|Json(v):Json<Value>|async move{
        assert!(v["tools"].is_null());assert!(v["messages"][1]["content"].as_str().unwrap().contains("audit()I"));
        Json(json!({"choices":[{"message":{"role":"assistant","content":"{\"sampleEvery\":3,\"explanation\":\"每三次采样一次。\"}"}}]}))}));
        axum::serve(listener, app).await.unwrap();
    });
    let harness = megumin_ai::Harness::with_config(
        AiConfig {
            provider: "custom".into(),
            base_url: format!("http://{addr}/v1"),
            model: "test".into(),
            max_tool_rounds: 2,
            ..Default::default()
        },
        None,
    )
    .unwrap();
    let k = megumin_server::new_kernel_with_harness(Arc::new(harness)).unwrap();
    k.load("fixture.apk", support::apk()).await.unwrap();
    let r = k
        .invoke(
            ToolCallSource::Ui,
            "ai.generate_trace_probe",
            json!({"symbol":"io.megumin.fixture.Main.audit()I"}),
        )
        .await;
    assert!(r.ok, "{}", r.summary);
    let data = r.data.unwrap();
    assert_eq!(data["sampleEvery"], 3);
    assert_eq!(data["engine"], "jdwp");
    assert_eq!(data["source"], "model");
    provider.abort();
}

#[tokio::test]
async fn dalvik_control_flow_uses_only_actual_method_bodies() {
    let harness = megumin_ai::Harness::with_config(
        AiConfig {
            provider: "deepseek".into(),
            base_url: "https://example.invalid".into(),
            model: "offline".into(),
            max_tool_rounds: 2,
            ..Default::default()
        },
        None,
    )
    .unwrap();
    let k = megumin_server::new_kernel_with_harness(Arc::new(harness)).unwrap();
    k.load(
        "branches.apk",
        support::with_helper(
            "const/4 v0, 0x0\n    if-eqz v0, :after\n    const/4 v0, 0x1\n    :after\n    ",
        ),
    )
    .await
    .unwrap();
    let read = |symbol| {
        k.invoke(
            ToolCallSource::Ui,
            "dex.control_flow",
            json!({"symbol":symbol}),
        )
    };
    let cfg = read("io.megumin.fixture.Helper.resource()I").await;
    assert!(cfg.ok, "{}", cfg.summary);
    let data = cfg.data.unwrap();
    let blocks = data["blocks"].as_array().unwrap();
    assert_eq!(blocks.len(), 3);
    assert!(
        blocks
            .iter()
            .any(|b| b["successors"].as_array().unwrap().len() == 2)
    );
    assert!(blocks.iter().any(|b| {
        b["instructions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["mnemonic"] == "if-eqz")
    }));
    assert!(!read("io.megumin.fixture.Helper.missing()V").await.ok);
}
