use super::*;
use axum::{
    extract::ws::{Message, WebSocketUpgrade},
    http::{HeaderValue, Uri},
    middleware::Next,
    response::sse::{Event, KeepAlive, Sse},
};
use futures_util::StreamExt;
use std::convert::Infallible;
use tokio_stream::wrappers::BroadcastStream;

pub(super) fn trusted_origin(h: &HeaderValue, addr: SocketAddr) -> bool {
    let Ok(s) = h.to_str() else { return false };
    if matches!(
        s,
        "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost"
    ) {
        return true;
    }
    let Ok(u) = s.parse::<Uri>() else {
        return false;
    };
    if u.scheme_str() != Some("http") || u.path() != "/" {
        return false;
    }
    let host = u.host().unwrap_or("");
    let port = u.port_u16().unwrap_or(80);
    (matches!(host, "127.0.0.1" | "localhost" | "[::1]") && (port == addr.port() || port == 5173))
        || s == format!("http://{addr}")
}
pub(super) async fn origin_guard(State(s): State<App>, r: Request, next: Next) -> Response {
    if matches!(r.uri().path(), "/mcp" | "/mcp/sse") {
        if !s.kernel.preferences().agent.mcp_enabled {
            return StatusCode::SERVICE_UNAVAILABLE.into_response();
        }
        if let Some(version) = r.headers().get("mcp-protocol-version") {
            if !version.to_str().is_ok_and(megumin_mcp::supported_version) {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(megumin_mcp::error(
                        Value::Null,
                        -32600,
                        "unsupported MCP protocol version",
                    )),
                )
                    .into_response();
            }
        }
    }
    if let Some(o) = r.headers().get(header::ORIGIN) {
        if !trusted_origin(o, s.addr) {
            return StatusCode::FORBIDDEN.into_response();
        }
    }
    if let Some(h) = r.headers().get(header::HOST) {
        let authority = h
            .to_str()
            .ok()
            .and_then(|s| s.parse::<axum::http::uri::Authority>().ok());
        let valid = authority.is_some_and(|a| {
            let host = a.host().trim_matches(['[', ']']);
            let ip = host.parse::<IpAddr>().ok();
            (host.eq_ignore_ascii_case("localhost")
                || ip.is_some_and(|v| {
                    v.is_loopback() || v == s.addr.ip() || s.addr.ip().is_unspecified()
                }))
                && a.port_u16().unwrap_or(80) == s.addr.port()
        });
        if !valid {
            return StatusCode::FORBIDDEN.into_response();
        }
    }
    next.run(r).await
}
pub(super) async fn rpc(State(s): State<App>, req: Request) -> Response {
    let bytes = match to_bytes(req.into_body(), 2 * 1024 * 1024).await {
        Ok(b) => b,
        Err(_) => return StatusCode::PAYLOAD_TOO_LARGE.into_response(),
    };
    let v = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(_) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(megumin_mcp::error(Value::Null, -32700, "parse error")),
            )
                .into_response();
        }
    };
    match megumin_mcp::dispatch(&s.kernel, v).await {
        Some(out) => Json(out).into_response(),
        None => StatusCode::ACCEPTED.into_response(),
    }
}
pub(super) async fn sse(State(s): State<App>) -> impl IntoResponse {
    let events = BroadcastStream::new(s.kernel.events.subscribe())
        .filter(|e| std::future::ready(e.as_ref().is_ok_and(|e| e.kind == "plugins.updated")))
        .flat_map(|_| futures_util::stream::iter(["tools","prompts"].map(|list| {
            Ok::<_, Infallible>(Event::default().event("message").data(
                json!({"jsonrpc":"2.0","method":format!("notifications/{list}/list_changed")}).to_string()
            ))
        })));
    Sse::new(events).keep_alive(KeepAlive::default())
}
pub(super) async fn ws(State(s): State<App>, upgrade: WebSocketUpgrade) -> Response {
    let mut rx = s.kernel.events.subscribe();
    upgrade.on_upgrade(move|mut socket|async move{
        loop{tokio::select!{v=rx.recv()=>match v{Ok(e)=>{if socket.send(Message::Text(json!(e).to_string().into())).await.is_err(){break}},Err(tokio::sync::broadcast::error::RecvError::Lagged(_))=>continue,Err(_)=>break},
            msg=socket.recv()=>match msg{Some(Ok(Message::Close(_)))|None|Some(Err(_))=>break,_=>()}}}
    })
}
static UI: include_dir::Dir<'_> =
    include_dir::include_dir!("$CARGO_MANIFEST_DIR/../../frontend/dist");
pub(super) async fn assets(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    let Some(file) = UI.get_file(path) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    (
        [(header::CONTENT_TYPE, mime.as_ref())],
        Body::from(file.contents()),
    )
        .into_response()
}
