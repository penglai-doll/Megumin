use super::*;
use axum::body::Body;
use futures_util::{SinkExt, StreamExt};
use hyper::{
    Request, Response, StatusCode, Uri, body::Incoming, http::uri::Authority as Host,
    server::conn::http1, service::service_fn, upgrade,
};
use hyper_rustls::HttpsConnector;
use hyper_util::client::{
    legacy::connect::proxy::Tunnel,
    proxy::matcher::{Intercept, Matcher},
};
use std::{
    pin::Pin,
    task::{Context as TaskContext, Poll},
    time::Duration,
};
use tower_service::Service;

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

#[derive(Clone)]
struct Route {
    matcher: Arc<Matcher>,
    listeners: [u16; 2],
    dial_authority: Option<Host>,
}
fn loopback(host: &str) -> bool {
    let h = host.trim_matches(['[', ']']).trim_end_matches('.');
    h.eq_ignore_ascii_case("localhost")
        || h.parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}
impl Route {
    fn new(explicit: Option<&str>, listeners: [u16; 2]) -> Result<Self> {
        let matcher = if let Some(value) = explicit {
            let url = reqwest::Url::parse(value).context("上游代理地址无效")?;
            ensure!(
                url.scheme() == "http"
                    && url.host().is_some()
                    && url.path() == "/"
                    && url.query().is_none()
                    && url.fragment().is_none(),
                "上游代理需要 HTTP 地址"
            );
            Matcher::builder().all(value).build()
        } else {
            Matcher::from_env()
        };
        Ok(Self {
            matcher: Arc::new(matcher),
            listeners,
            dial_authority: None,
        })
    }
    fn via_proxy(&self, uri: &Uri) -> Result<Option<Intercept>> {
        if uri.host().is_some_and(loopback) {
            return Ok(None);
        }
        let proxy = self.matcher.intercept(uri);
        if let Some(p) = &proxy {
            let dst = p.uri();
            ensure!(dst.scheme_str() == Some("http"), "仅支持 HTTP 上游代理");
            ensure!(
                !dst.host().is_some_and(loopback)
                    || !self.listeners.contains(&dst.port_u16().unwrap_or(80)),
                "上游代理指向当前抓包端口"
            );
        }
        Ok(proxy)
    }
    async fn connect(&self, mut uri: Uri) -> Result<TcpStream> {
        if let Some(dst) = &self.dial_authority {
            let mut parts = uri.into_parts();
            parts.authority = Some(dst.clone());
            uri = Uri::from_parts(parts)?;
        }
        let host = uri.host().context("missing upstream host")?;
        let port = uri
            .port_u16()
            .unwrap_or(if uri.scheme_str() == Some("http") {
                80
            } else {
                443
            });
        let open = async {
            if let Some(proxy) = self.via_proxy(&uri)? {
                let dst = proxy.uri();
                let mut tunnel = Tunnel::new(dst.clone(), HttpConnector::new());
                if let Some(auth) = proxy.basic_auth() {
                    tunnel = tunnel.with_auth(auth.clone());
                }
                let target = Uri::builder()
                    .scheme("http")
                    .authority(format!("{host}:{port}"))
                    .path_and_query("/")
                    .build()?;
                return Ok(tunnel.call(target).await?.into_inner());
            }
            ensure!(
                !loopback(host) || !self.listeners.contains(&port),
                "目标指向当前抓包端口"
            );
            Ok(TcpStream::connect((host.trim_matches(['[', ']']), port)).await?)
        };
        tokio::time::timeout(Duration::from_secs(15), open)
            .await
            .context("连接上游超时")?
    }
}
impl Service<Uri> for Route {
    type Response = TokioIo<TcpStream>;
    type Error = std::io::Error;
    type Future = Pin<Box<dyn Future<Output = std::io::Result<Self::Response>> + Send>>;
    fn poll_ready(&mut self, _: &mut TaskContext<'_>) -> Poll<std::io::Result<()>> {
        Poll::Ready(Ok(()))
    }
    fn call(&mut self, uri: Uri) -> Self::Future {
        let route = self.clone();
        Box::pin(async move {
            route
                .connect(uri)
                .await
                .map(TokioIo::new)
                .map_err(std::io::Error::other)
        })
    }
}
fn host_header(uri: &Uri) -> Result<&str> {
    let authority = uri.authority().context("missing upstream authority")?;
    Ok(match (uri.scheme_str(), authority.port_u16()) {
        (Some("https"), Some(443)) | (Some("http"), Some(80)) => authority.host(),
        _ => authority.as_str(),
    })
}

struct Proxy {
    scope: HashSet<String>,
    upstream: Arc<Upstream>,
    tunnel_mitm: bool,
    tls: Arc<ClientConfig>,
    ca: Authority,
    leaves: RwLock<HashMap<String, Arc<ServerConfig>>>,
    capture: Capture,
    stop: CancellationToken,
}
struct Upstream {
    client: Client<HttpsConnector<Route>, Body>,
    route: Route,
}

impl Upstream {
    fn new(route: Route, tls: &ClientConfig) -> Self {
        let connector = hyper_rustls::HttpsConnectorBuilder::new()
            .with_tls_config(tls.clone())
            .https_or_http()
            .enable_http1()
            .wrap_connector(route.clone());
        Self {
            route,
            client: Client::builder(TokioExecutor::new()).build(connector),
        }
    }

    async fn request(
        &self,
        mut out: Request<Body>,
        stop: &CancellationToken,
    ) -> Result<Response<Incoming>> {
        if self.route.dial_authority.is_none()
            && out.uri().scheme_str() == Some("http")
            && let Some(proxy) = self.route.via_proxy(out.uri())?
        {
            let dst = proxy.uri();
            let io = TcpStream::connect((
                dst.host()
                    .context("上游代理缺少主机名")?
                    .trim_matches(['[', ']']),
                dst.port_u16().unwrap_or(80),
            ))
            .await?;
            let (mut sender, connection) =
                hyper::client::conn::http1::handshake(TokioIo::new(io)).await?;
            if let Some(auth) = proxy.basic_auth() {
                out.headers_mut()
                    .insert(hyper::header::PROXY_AUTHORIZATION, auth.clone());
            }
            let stop = stop.clone();
            tokio::spawn(async move {
                tokio::select! {_=stop.cancelled()=>{},_=connection=>{}}
            });
            return Ok(sender.send_request(out).await?);
        }
        Ok(self.client.request(out).await?)
    }
}
pub fn prepare(
    listener: TcpListener,
    tunnels: TcpListener,
    upstream: Option<&str>,
    ca: Authority,
    tls: ClientConfig,
    scope: &Value,
    tunnel_mitm: bool,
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
    let route = Route::new(
        upstream,
        [listener.local_addr()?.port(), tunnels.local_addr()?.port()],
    )?;
    let p = Arc::new(Proxy {
        scope: hosts,
        upstream: Arc::new(Upstream::new(route, &tls)),
        tunnel_mitm,
        tls: Arc::new(tls),
        ca,
        leaves: Default::default(),
        capture,
        stop: stop.clone(),
    });
    Ok(async move {
        loop {
            let (conn, transparent) = tokio::select! {
                _ = stop.cancelled() => break,
                conn = listener.accept() => (conn, false),
                conn = tunnels.accept() => (conn, true),
            };
            let Ok((io, _)) = conn else { break };
            tokio::spawn(serve(io, p.clone(), None, transparent));
        }
    })
}
fn authorized(scope: &HashSet<String>, host: &str) -> bool {
    scope.is_empty() || scope.contains(&host.trim_matches(['[', ']']).to_ascii_lowercase())
}

#[derive(Clone)]
struct HttpTunnel {
    origin: Uri,
    upstream: Arc<Upstream>,
}

async fn connect_tunnel(
    p: Arc<Proxy>,
    mut req: Request<Incoming>,
    transparent: bool,
) -> Result<Response<Body>> {
    let dst = req.uri().authority().context("CONNECT missing authority")?;
    ensure!(!dst.as_str().contains('@'), "invalid CONNECT authority");
    let port = dst.port_u16().unwrap_or(443);
    let origin = Uri::builder()
        .scheme("https")
        .authority(format!("{}:{port}", dst.host()))
        .path_and_query("/")
        .build()?;
    let observe = authorized(&p.scope, dst.host());
    let up = upgrade::on(&mut req);
    let stop = p.stop.clone();
    if !transparent && !observe {
        let mut remote = p.upstream.route.connect(origin).await?;
        tokio::spawn(async move {
            let relay = async {
                if let Ok(io) = up.await {
                    let _ = copy_bidirectional(&mut TokioIo::new(io), &mut remote).await;
                }
            };
            tokio::select! { _ = stop.cancelled() => {}, _ = relay => {} }
        });
        return Ok(Response::new(Body::empty()));
    }
    let req = req.map(|_| ());
    tokio::spawn(async move {
        let handle = async {
            let io = match up.await {
                Ok(io) => TokioIo::new(io),
                Err(e) => {
                    let mut flow = p.capture.request(&req, &origin);
                    flow.error(
                        if transparent {
                            "tcp-tunnel"
                        } else {
                            "https-tls-error"
                        },
                        0,
                        &format!("CONNECT 升级前连接关闭：{e}"),
                    );
                    p.capture.publish(flow);
                    return;
                }
            };
            if transparent {
                inspect_tunnel(io, p, origin, &req).await;
            } else {
                let flow = p.capture.request(&req, &origin);
                let tunnel = HttpTunnel {
                    origin,
                    upstream: p.upstream.clone(),
                };
                serve_tls(io, p, tunnel, flow).await;
            }
        };
        tokio::select! { _ = stop.cancelled() => {}, _ = handle => {} }
    });
    Ok(Response::new(Body::empty()))
}

async fn inspect_tunnel(
    io: TokioIo<upgrade::Upgraded>,
    p: Arc<Proxy>,
    dst: Uri,
    req: &Request<()>,
) {
    use tunnel::Protocol;
    let (proto, mut io) = tunnel::inspect(io).await;
    let mut origin = dst.clone().into_parts();
    if let Protocol::Tls(Some(name)) = &proto {
        // rustls has validated the SNI as a DNS name.
        origin.authority = Some(
            format!("{name}:{}", dst.port_u16().unwrap())
                .parse()
                .expect("DNS name and port"),
        );
    } else if matches!(proto, Protocol::Http) {
        origin.scheme = Some(hyper::http::uri::Scheme::HTTP);
    }
    let origin = Uri::from_parts(origin).expect("absolute tunnel origin");
    let inspect_tls = matches!(proto, Protocol::Tls(_))
        && p.tunnel_mitm
        && authorized(&p.scope, origin.host().unwrap());
    if inspect_tls || matches!(proto, Protocol::Http) {
        // The guest may use private DNS. Keep its original destination for TCP,
        // and use the application hostname for HTTP Host and TLS verification.
        let upstream = if matches!(proto, Protocol::Http) || dst.authority() != origin.authority() {
            let mut route = p.upstream.route.clone();
            route.dial_authority = dst.authority().cloned();
            Arc::new(Upstream::new(route, &p.tls))
        } else {
            p.upstream.clone()
        };
        let flow = inspect_tls.then(|| p.capture.request(req, &origin));
        let tunnel = HttpTunnel { origin, upstream };
        if let Some(flow) = flow {
            serve_tls(io, p, tunnel, flow).await;
        } else {
            serve(io, p, Some(tunnel), false).await;
        }
        return;
    }
    let mut flow = p.capture.request(req, &origin);
    match p.upstream.route.connect(dst).await {
        Ok(mut remote) => {
            flow.error("tcp-tunnel", 200, "TCP 隧道已建立，记录连接元数据");
            p.capture.publish(flow);
            let _ = copy_bidirectional(&mut io, &mut remote).await;
        }
        Err(e) => {
            flow.error("tcp-tunnel", 502, &format!("上游连接失败：{e:#}"));
            p.capture.publish(flow);
        }
    }
}

impl Proxy {
    fn leaf(&self, host: &str) -> Result<Arc<ServerConfig>> {
        if let Some(cfg) = self.leaves.read().get(host).cloned() {
            return Ok(cfg);
        }
        let cfg = self.ca.tls(host)?;
        let mut cache = self.leaves.write();
        if cache.len() >= 128 {
            cache.clear();
        }
        cache.insert(host.to_owned(), cfg.clone());
        Ok(cfg)
    }
}

async fn serve_tls<I: AsyncRead + AsyncWrite + Unpin + Send + 'static>(
    io: I,
    p: Arc<Proxy>,
    tunnel: HttpTunnel,
    mut flow: Captured,
) {
    let accept = async {
        let config = p.leaf(tunnel.origin.host().context("TLS 目标缺少主机名")?)?;
        let result = tokio::time::timeout(
            Duration::from_secs(15),
            TlsAcceptor::from(config).accept(io),
        )
        .await
        .context("TLS 握手等待客户端超时")?;
        result.map_err(|e| {
            let kind = if e.to_string().contains("UnknownCA") {
                "客户端不信任签发 CA"
            } else if matches!(
                e.kind(),
                std::io::ErrorKind::UnexpectedEof | std::io::ErrorKind::ConnectionReset
            ) {
                "客户端关闭 TLS 连接"
            } else {
                "TLS 握手失败"
            };
            anyhow::anyhow!("{kind}：{e}")
        })
    };
    match accept.await {
        Ok(tls) => serve(tls, p, Some(tunnel), false).await,
        Err(e) => {
            flow.error("https-tls-error", 0, &format!("{e:#}"));
            p.capture.publish(flow);
        }
    }
}
fn serve<I: AsyncRead + AsyncWrite + Unpin + Send + 'static>(
    io: I,
    p: Arc<Proxy>,
    tunnel: Option<HttpTunnel>,
    transparent: bool,
) -> std::pin::Pin<Box<dyn Future<Output = ()> + Send>> {
    Box::pin(async move {
        let stop = p.stop.clone();
        let service = service_fn(move |req| {
            let p = p.clone();
            let tunnel = tunnel.clone();
            async move {
                Ok::<_, Infallible>(match dispatch(p, req, tunnel, transparent).await {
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
    req: Request<Incoming>,
    tunnel: Option<HttpTunnel>,
    transparent: bool,
) -> Result<Response<Body>> {
    if req.method() == hyper::Method::CONNECT {
        ensure!(tunnel.is_none(), "nested CONNECT");
        return connect_tunnel(p, req, transparent).await;
    }
    let upstream = tunnel.as_ref().map_or(&p.upstream, |t| &t.upstream);
    let uri = match &tunnel {
        Some(t) => {
            let mut parts = t.origin.clone().into_parts();
            if t.origin.scheme_str() == Some("http")
                && let Some(host) = req.headers().get(hyper::header::HOST)
            {
                let authority: Host = host.to_str()?.parse()?;
                ensure!(!authority.as_str().contains('@'), "invalid HTTP Host");
                parts.authority = Some(authority);
            }
            parts.path_and_query = req.uri().path_and_query().cloned();
            Uri::from_parts(parts)?
        }
        None => req.uri().clone(),
    };
    let host = uri.host().context("proxy expects an absolute URI")?;
    let observe = authorized(&p.scope, host);
    if req
        .headers()
        .get("upgrade")
        .is_some_and(|h| h.as_bytes().eq_ignore_ascii_case(b"websocket"))
    {
        let flow = observe.then(|| p.capture.request(&req, &uri));
        let result = websocket(p.clone(), &upstream.route, req, uri, observe).await;
        if let (Err(e), Some(mut flow)) = (&result, flow) {
            flow.error(
                "websocket-upstream-error",
                502,
                &format!("WebSocket 上游失败：{e:#}"),
            );
            p.capture.publish(flow);
        }
        return result;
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
        .insert("host", host_header(&uri)?.parse()?);
    let response = tokio::time::timeout(Duration::from_secs(60), upstream.request(out, &p.stop))
        .await
        .context("等待上游响应超时")
        .and_then(|r| r);
    let (mut parts, b) = match response {
        Ok(response) => response.into_parts(),
        Err(e) => {
            if let Some(mut f) = flow {
                f.error(
                    &format!("{}-upstream-error", uri.scheme_str().unwrap_or("http")),
                    502,
                    &format!("上游请求失败：{e:#}"),
                );
                p.capture.publish(f);
            }
            return Err(e);
        }
    };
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
    dial: &Route,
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
    let route = Uri::builder()
        .scheme(if secure { "https" } else { "http" })
        .authority(authority.clone())
        .path_and_query("/")
        .build()?;
    let io = dial.connect(route).await?;
    let (mut remote, res) = tokio::time::timeout(
        Duration::from_secs(15),
        client_async_tls_with_config(upstream, io, None, Some(Connector::Rustls(p.tls.clone()))),
    )
    .await
    .context("WebSocket 上游握手超时")??;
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

#[test]
fn normalizes_default_host_ports_and_preserves_ipv6_brackets() {
    for (url, host) in [
        ("https://a.test:443/", "a.test"),
        ("http://a.test:80/", "a.test"),
        ("https://a.test:80/", "a.test:80"),
        ("http://[::1]:80/", "[::1]"),
        ("https://[::1]:9443/", "[::1]:9443"),
    ] {
        assert_eq!(host_header(&url.parse().unwrap()).unwrap(), host);
    }
}
