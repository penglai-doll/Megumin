use super::*;
use axum::body::Body;
use futures_util::{SinkExt, StreamExt};
use hyper::{
    Request, Response, StatusCode, Uri, body::Incoming, http::uri::Authority as Host,
    server::conn::http1, service::service_fn, upgrade,
};
use hyper_rustls::HttpsConnector;
use hyper_util::{
    client::legacy::{Client, connect::HttpConnector},
    rt::{TokioExecutor, TokioIo},
};
use std::{
    collections::{HashMap, HashSet},
    convert::Infallible,
};
use tokio::{
    io::{AsyncRead, AsyncWrite, copy_bidirectional},
    net::TcpStream,
};
use tokio_rustls::{
    TlsAcceptor,
    rustls::{ClientConfig, ServerConfig},
};
use tokio_tungstenite::{
    Connector, WebSocketStream, client_async_tls_with_config,
    tungstenite::{client::IntoClientRequest, handshake::derive_accept_key, protocol::Role},
};
struct Proxy {
    scope: HashSet<String>,
    client: Client<HttpsConnector<HttpConnector>, Body>,
    tls: Arc<ClientConfig>,
    ca: Authority,
    leaves: RwLock<HashMap<String, Arc<ServerConfig>>>,
    capture: Capture,
    stop: CancellationToken,
}
pub fn prepare(
    listener: TcpListener,
    ca: Authority,
    tls: ClientConfig,
    scope: &Value,
    capture: Capture,
    stop: CancellationToken,
) -> Result<impl Future<Output = ()> + use<>> {
    let mut hosts = HashSet::new();
    ensure!(scope.is_null() || scope.is_array(), "抓包域名必须是数组");
    if let Some(values) = scope.as_array() {
        ensure!(values.len() <= 64, "up to 64 test hosts");
        for value in values {
            let name = value
                .as_str()
                .context("expected test host name")?
                .trim()
                .to_ascii_lowercase();
            let h = name.parse::<Host>()?;
            ensure!(
                h.port().is_none() && h.host() == name && !name.contains('@'),
                "enter a host without a port"
            );
            hosts.insert(name.trim_matches(['[', ']']).to_owned());
        }
    }
    let connector = hyper_rustls::HttpsConnectorBuilder::new()
        .with_tls_config(tls.clone())
        .https_or_http()
        .enable_http1()
        .build();
    let p = Arc::new(Proxy {
        scope: hosts,
        client: Client::builder(TokioExecutor::new()).build(connector),
        tls: Arc::new(tls),
        ca,
        leaves: Default::default(),
        capture,
        stop: stop.clone(),
    });
    Ok(async move {
        loop {
            tokio::select! {_=stop.cancelled()=>break,conn=listener.accept()=>{let Ok((io,_))=conn else{break};tokio::spawn(serve(io,p.clone(),None));}}
        }
    })
}
fn authorized(scope: &HashSet<String>, host: &str) -> bool {
    scope.is_empty() || scope.contains(&host.trim_matches(['[', ']']).to_ascii_lowercase())
}
fn serve<I: AsyncRead + AsyncWrite + Unpin + Send + 'static>(
    io: I,
    p: Arc<Proxy>,
    tunnel: Option<Host>,
) -> std::pin::Pin<Box<dyn Future<Output = ()> + Send>> {
    Box::pin(async move {
        let stop = p.stop.clone();
        let service = service_fn(move |req| {
            let p = p.clone();
            let tunnel = tunnel.clone();
            async move {
                Ok::<_, Infallible>(match dispatch(p, req, tunnel).await {
                    Ok(r) => r,
                    Err(e) => Response::builder()
                        .status(StatusCode::BAD_GATEWAY)
                        .body(Body::from(e.to_string()))
                        .unwrap(),
                })
            }
        });
        tokio::select! {_=stop.cancelled()=>{},_=http1::Builder::new().serve_connection(TokioIo::new(io),service).with_upgrades()=>{}}
    })
}
async fn dispatch(
    p: Arc<Proxy>,
    mut req: Request<Incoming>,
    tunnel: Option<Host>,
) -> Result<Response<Body>> {
    if req.method() == hyper::Method::CONNECT {
        ensure!(tunnel.is_none(), "nested CONNECT");
        let dst = req
            .uri()
            .authority()
            .context("CONNECT missing authority")?
            .clone();
        let up = upgrade::on(&mut req);
        let stop = p.stop.clone();
        if authorized(&p.scope, dst.host()) {
            let cached = p.leaves.read().get(dst.host()).cloned();
            let cfg = match cached {
                Some(v) => v,
                None => {
                    let cfg = p.ca.tls(dst.host())?;
                    let mut cache = p.leaves.write();
                    if cache.len() >= 128 {
                        cache.clear();
                    }
                    cache.insert(dst.host().into(), cfg.clone());
                    cfg
                }
            };
            let authority = if dst.port().is_some() {
                dst.to_string()
            } else {
                format!("{}:443", dst.host())
            };
            let uri = Uri::builder()
                .scheme("https")
                .authority(authority)
                .path_and_query("/")
                .build()?;
            let mut failed = p.capture.request(&req, &uri);
            tokio::spawn(async move {
                let observe = async {
                    let tcp = TokioIo::new(up.await?);
                    match tokio::time::timeout(
                        std::time::Duration::from_secs(15),
                        TlsAcceptor::from(cfg).accept(tcp),
                    )
                    .await
                    {
                        Ok(Ok(tls)) => serve(tls, p, Some(dst)).await,
                        _ => {
                            failed.tls_error();
                            p.capture.publish(failed);
                        }
                    }
                    Ok::<_, anyhow::Error>(())
                };
                tokio::select! {_=stop.cancelled()=>{},_=observe=>{}}
            });
        } else {
            let mut remote = TcpStream::connect((
                dst.host().trim_matches(['[', ']']),
                dst.port_u16().unwrap_or(443),
            ))
            .await?;
            tokio::spawn(async move {
                if let Ok(io) = up.await {
                    let mut downstream = TokioIo::new(io);
                    tokio::select! {_=stop.cancelled()=>{},_=copy_bidirectional(&mut downstream,&mut remote)=>{}}
                }
            });
        }
        return Ok(Response::new(Body::empty()));
    }
    let uri = match &tunnel {
        Some(dst) => Uri::builder()
            .scheme("https")
            .authority(dst.clone())
            .path_and_query(
                req.uri()
                    .path_and_query()
                    .map(|s| s.as_str())
                    .unwrap_or("/"),
            )
            .build()?,
        None => req.uri().clone(),
    };
    let host = uri.host().context("proxy expects an absolute URI")?;
    let observe = authorized(&p.scope, host);
    if req
        .headers()
        .get("upgrade")
        .is_some_and(|h| h.as_bytes().eq_ignore_ascii_case(b"websocket"))
    {
        return websocket(p, req, uri, observe).await;
    }
    ensure!(
        matches!(uri.scheme_str(), Some("http" | "https")),
        "unsupported proxy scheme"
    );
    let mut flow = observe.then(|| p.capture.request(&req, &uri));
    let (parts, body) = req.into_parts();
    let body = match &flow {
        Some(f) => f.request_body(body),
        None => Body::new(body),
    };
    let mut out = Request::from_parts(parts, body);
    *out.uri_mut() = uri.clone();
    strip_hop(out.headers_mut());
    out.headers_mut()
        .insert("host", uri.authority().unwrap().as_str().parse()?);
    let (mut parts, b) = p.client.request(out).await?.into_parts();
    strip_hop(&mut parts.headers);
    let body = if let Some(mut f) = flow.take() {
        let body = f.response(parts.status, &parts.headers, b);
        p.capture.publish(f);
        body
    } else {
        Body::new(b)
    };
    Ok(Response::from_parts(parts, body))
}
fn strip_hop(h: &mut hyper::HeaderMap) {
    let others: Vec<_> = h
        .get_all("connection")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|s| s.split(','))
        .map(|s| s.trim().to_owned())
        .collect();
    for k in others {
        h.remove(k);
    }
    for k in [
        "connection",
        "proxy-connection",
        "proxy-authorization",
        "keep-alive",
        "transfer-encoding",
        "upgrade",
        "te",
        "trailer",
    ] {
        h.remove(k);
    }
}
async fn websocket(
    p: Arc<Proxy>,
    mut req: Request<Incoming>,
    uri: Uri,
    observe: bool,
) -> Result<Response<Body>> {
    let secure = matches!(uri.scheme_str(), Some("https" | "wss"));
    let authority = uri.authority().context("missing WS host")?;
    let target: Uri = format!(
        "{}://{}{}",
        if secure { "wss" } else { "ws" },
        authority,
        uri.path_and_query().map(|p| p.as_str()).unwrap_or("/")
    )
    .parse()?;
    let key = req
        .headers()
        .get("sec-websocket-key")
        .context("missing WebSocket key")?;
    let accept = derive_accept_key(key.as_bytes());
    let mut upstream = target.to_string().into_client_request()?;
    for (k, v) in req.headers() {
        if !matches!(
            k.as_str(),
            "host"
                | "connection"
                | "upgrade"
                | "proxy-authorization"
                | "proxy-connection"
                | "sec-websocket-key"
                | "sec-websocket-version"
                | "sec-websocket-extensions"
        ) {
            upstream.headers_mut().append(k, v.clone());
        }
    }
    let io = TcpStream::connect((
        authority.host().trim_matches(['[', ']']),
        authority
            .port_u16()
            .unwrap_or(if secure { 443 } else { 80 }),
    ))
    .await?;
    let (mut remote, res) =
        client_async_tls_with_config(upstream, io, None, Some(Connector::Rustls(p.tls.clone())))
            .await?;
    let mut response = Response::builder()
        .status(101)
        .header("upgrade", "websocket")
        .header("connection", "Upgrade")
        .header("sec-websocket-accept", accept);
    if let Some(protocol) = res.headers().get("sec-websocket-protocol") {
        response = response.header("sec-websocket-protocol", protocol)
    }
    let up = upgrade::on(&mut req);
    tokio::spawn(async move {
        let bridge = async {
            let Ok(io) = up.await else { return };
            let mut local =
                WebSocketStream::from_raw_socket(TokioIo::new(io), Role::Server, None).await;
            loop {
                tokio::select! {
                    v = local.next() => {
                        let Some(Ok(v)) = v else { break };
                        if observe { p.capture.websocket(&target,"send",&v) }
                        if remote.send(v).await.is_err() { break }
                    }
                    v = remote.next() => {
                        let Some(Ok(v)) = v else { break };
                        if observe { p.capture.websocket(&target,"receive",&v) }
                        if local.send(v).await.is_err() { break }
                    }
                }
            }
        };
        tokio::select! { _ = p.stop.cancelled() => {}, _ = bridge => {} }
    });
    Ok(response.body(Body::empty())?)
}

#[test]
fn host_scope_defaults_to_all_and_explicit_hosts_match_exactly() {
    let mut scope = HashSet::new();
    assert!(authorized(&scope, "app.example"));
    scope.insert("app.example".into());
    assert!(authorized(&scope, "App.Example"));
    assert!(!authorized(&scope, "unlisted.example"));
    assert!(!authorized(&scope, "localhost"));
}
