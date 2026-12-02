use super::*;
use axum::body::Body;
use base64::{Engine, engine::general_purpose::STANDARD};
use http_body_util::BodyExt;
use hyper::{
    HeaderMap, Request, StatusCode, Uri,
    body::{Bytes, Frame, Incoming},
};
use tokio_tungstenite::tungstenite::Message;
#[derive(Default)]
struct Sample {
    bytes: Vec<u8>,
    total: usize,
    last: Option<std::time::Instant>,
}
type Buffer = Arc<RwLock<Sample>>;
fn preview(buf: &Buffer, encoding: &str) -> Value {
    use flate2::read::{DeflateDecoder, MultiGzDecoder, ZlibDecoder};
    use std::io::Read;
    let b = buf.read();
    let limit = 65536;
    let decode = |reader: &mut dyn Read| {
        let mut bytes = Vec::new();
        let result = reader.take(limit + 1).read_to_end(&mut bytes);
        (bytes, result)
    };
    let decoded = match encoding.trim().to_ascii_lowercase().as_str() {
        "gzip" => Some(decode(&mut MultiGzDecoder::new(&b.bytes[..]))),
        "deflate" => {
            let z = decode(&mut ZlibDecoder::new(&b.bytes[..]));
            Some(if z.1.is_err() && z.0.is_empty() {
                decode(&mut DeflateDecoder::new(&b.bytes[..]))
            } else {
                z
            })
        }
        _ => None,
    };
    let text_truncated = decoded
        .as_ref()
        .is_some_and(|(bytes, _)| bytes.len() > limit as usize)
        || b.total > b.bytes.len();
    let raw = match &decoded {
        Some((bytes, result)) if result.is_ok() || (text_truncated && !bytes.is_empty()) => {
            Some(&bytes[..bytes.len().min(limit as usize)])
        }
        Some(_) => None,
        None => Some(b.bytes.as_slice()),
    };
    let text = raw.and_then(|v| match std::str::from_utf8(v) {
        Ok(text) => Some(text),
        Err(e) if text_truncated && e.error_len().is_none() => {
            std::str::from_utf8(&v[..e.valid_up_to()]).ok()
        }
        _ => None,
    });
    json!({"textTruncated":text_truncated,"bytes":b.total,"truncated":b.total>b.bytes.len(),"base64":STANDARD.encode(&b.bytes),"text":text})
}
fn tap(body: Incoming, b: Buffer) -> Body {
    Body::new(body.map_frame(move |frame: Frame<Bytes>| {
        if let Some(data) = frame.data_ref() {
            let mut s = b.write();
            s.last = Some(std::time::Instant::now());
            let n = data.len().min(16384usize.saturating_sub(s.bytes.len()));
            s.total = s.total.saturating_add(data.len());
            s.bytes.extend_from_slice(&data[..n]);
        }
        frame
    }))
}
fn headers(h: &HeaderMap) -> Vec<Value> {
    h.iter().map(|(name,v)|json!({"name":name.as_str(),"value":if ["authorization","proxy-authorization","cookie","set-cookie"].contains(&name.as_str()){"[redacted]"}else{v.to_str().unwrap_or("[binary]")}})).collect()
}
#[derive(Clone)]
pub(super) struct Captured {
    pub meta: Value,
    started: std::time::Instant,
    req: Buffer,
    res: Buffer,
}
impl Captured {
    pub fn error(&mut self, protocol: &str, status: u16, reason: &str) {
        self.meta["waitMs"] = json!(self.started.elapsed().as_secs_f64() * 1000.0);
        self.meta["protocol"] = json!(protocol);
        self.meta["status"] = json!(status);
        self.meta["responseHeaders"] = json!([]);
        self.meta["mime"] = json!("");
        self.meta["note"] = json!(reason);
    }
    pub fn detail(&self) -> Value {
        let mut v = self.meta.clone();
        v["requestBody"] = preview(&self.req, "");
        v["responseBody"] = preview(&self.res, v["contentEncoding"].as_str().unwrap_or(""));
        let wait = v["waitMs"].as_f64().unwrap_or(0.0);
        v["durationMs"] = json!(
            self.res
                .read()
                .last
                .map(|t| t.saturating_duration_since(self.started).as_secs_f64() * 1000.0)
                .unwrap_or(wait)
                .max(wait)
        );
        v
    }
    pub fn request_body(&self, b: Incoming) -> Body {
        tap(b, self.req.clone())
    }
    pub fn response(&mut self, status: StatusCode, h: &HeaderMap, b: Incoming) -> Body {
        self.meta["waitMs"] = json!(self.started.elapsed().as_secs_f64() * 1000.0);
        self.meta["status"] = json!(status.as_u16());
        self.meta["responseHeaders"] = json!(headers(h));
        self.meta["mime"] = json!(
            h.get("content-type")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
        );
        self.meta["contentEncoding"] =
            json!(h.get("content-encoding").and_then(|v| v.to_str().ok()));
        tap(b, self.res.clone())
    }
}
#[derive(Clone)]
pub struct Capture {
    streams: Arc<RwLock<VecDeque<Captured>>>,
    events: Events,
    link: SynergyCoordinator,
    session: Arc<RwLock<String>>,
    workspace: String,
    kernel: std::sync::Weak<megumin_core::MeguminKernel>,
    active: CancellationToken,
}
impl Capture {
    pub fn new(
        traffic: &Traffic,
        ctx: &ToolContext,
        session: Arc<RwLock<String>>,
        active: CancellationToken,
    ) -> Self {
        Self {
            streams: traffic.flows.clone(),
            events: ctx.events.clone(),
            link: traffic.link.clone(),
            session,
            workspace: workspace_id(ctx),
            kernel: traffic.kernel.clone(),
            active,
        }
    }
    fn workspace_id(&self) -> String {
        if self.session.read().is_empty()
            && let Some(k) = self.kernel.upgrade()
        {
            return k
                .active()
                .map(|w| w.snapshot.read().id.clone())
                .unwrap_or_default();
        }
        self.workspace.clone()
    }
    pub fn request(&self, req: &Request<Incoming>, uri: &Uri) -> Captured {
        Captured {
            started: std::time::Instant::now(),
            meta: json!({"id":id("flow"),"timestamp":now(),"workspaceId":self.workspace_id(),"sessionId":&*self.session.read(),"method":req.method().as_str(),"url":uri.to_string(),"host":uri.host().unwrap_or(""),"path":uri.path(),"requestHeaders":headers(req.headers()),"protocol":uri.scheme_str().unwrap_or("http")}),
            req: Default::default(),
            res: Default::default(),
        }
    }
    pub fn publish(&self, flow: Captured) {
        if self.active.is_cancelled() {
            return;
        }
        let meta = flow.meta.clone();
        let mut list = self.streams.write();
        if self.active.is_cancelled() {
            return;
        }
        list.push_front(flow);
        list.truncate(512);
        drop(list);
        self.link.record_flow(meta.clone(), &self.events);
        emit(&self.events, "traffic.flow", meta)
    }
    pub fn websocket(&self, uri: &Uri, dir: &str, msg: &Message) {
        let bytes: &[u8] = match msg {
            Message::Text(t) => t.as_bytes(),
            Message::Binary(b) => b.as_ref(),
            _ => return,
        };
        let buf = Arc::new(RwLock::new(Sample {
            total: bytes.len(),
            last: None,
            bytes: bytes.iter().take(16384).copied().collect(),
        }));
        let meta = json!({"id":id("ws"),"workspaceId":self.workspace_id(),"sessionId":&*self.session.read(),"timestamp":now(),"protocol":"websocket","url":uri.to_string(),"method":"WS","direction":dir,"status":101,"host":uri.host().unwrap_or(""),"path":uri.path(),"mime":if msg.is_text(){"text/plain"}else{"application/octet-stream"}});
        self.publish(Captured {
            started: std::time::Instant::now(),
            meta,
            req: if dir == "send" {
                buf.clone()
            } else {
                Default::default()
            },
            res: if dir == "receive" {
                buf
            } else {
                Default::default()
            },
        })
    }
}

#[test]
fn compressed_previews_are_bounded_and_preserve_raw_bytes() {
    use flate2::{
        Compression,
        write::{DeflateEncoder, GzEncoder, ZlibEncoder},
    };
    use std::io::Write;
    fn test<W: Write>(
        mut encoder: W,
        finish: impl FnOnce(W) -> Vec<u8>,
        encoding: &str,
        source: &[u8],
    ) {
        encoder.write_all(source).unwrap();
        let raw = finish(encoder);
        let buf = Arc::new(RwLock::new(Sample {
            total: raw.len(),
            bytes: raw.clone(),
            last: None,
        }));
        let got = preview(&buf, encoding);
        assert_eq!(
            got["text"].as_str().unwrap().as_bytes(),
            &source[..source.len().min(65536)]
        );
        assert_eq!(got["textTruncated"], source.len() > 65536);
        assert_eq!(got["base64"], STANDARD.encode(&raw));
    }
    test(
        GzEncoder::new(Vec::new(), Compression::fast()),
        |w| w.finish().unwrap(),
        "gzip",
        &vec![b'x'; 160000],
    );
    test(
        ZlibEncoder::new(Vec::new(), Compression::fast()),
        |w| w.finish().unwrap(),
        "deflate",
        b"hello",
    );
    test(
        DeflateEncoder::new(Vec::new(), Compression::fast()),
        |w| w.finish().unwrap(),
        "deflate",
        b"hello",
    );
}
