use std::{
    io::{self, Cursor},
    pin::Pin,
    task::{Context, Poll},
    time::Duration,
};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, ReadBuf};
use tokio_rustls::rustls::server::Acceptor;

pub(super) enum Protocol {
    Tls(Option<String>),
    Http,
    Raw,
}

pub(super) struct PrefixedStream<S> {
    prefix: Cursor<Vec<u8>>,
    inner: S,
}

impl<S: AsyncRead + Unpin> AsyncRead for PrefixedStream<S> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        if self.prefix.position() < self.prefix.get_ref().len() as u64 {
            return Pin::new(&mut self.prefix).poll_read(cx, buf);
        }
        Pin::new(&mut self.inner).poll_read(cx, buf)
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for PrefixedStream<S> {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.inner).poll_write(cx, buf)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

/// Keep all consumed bytes outside the timeout future, including an incomplete last record.
pub(super) async fn inspect<S: AsyncRead + Unpin>(mut inner: S) -> (Protocol, PrefixedStream<S>) {
    let mut bytes = Vec::new();
    let protocol = tokio::time::timeout(Duration::from_secs(2), identify(&mut inner, &mut bytes))
        .await
        .unwrap_or(Protocol::Raw);
    (
        protocol,
        PrefixedStream {
            prefix: Cursor::new(bytes),
            inner,
        },
    )
}

async fn identify<S: AsyncRead + Unpin>(inner: &mut S, bytes: &mut Vec<u8>) -> Protocol {
    const METHODS: &[&[u8]] = &[
        b"GET ",
        b"POST ",
        b"PUT ",
        b"DELETE ",
        b"HEAD ",
        b"OPTIONS ",
        b"PATCH ",
        b"TRACE ",
    ];
    let mut parser = Acceptor::default();
    let mut parsed = 0;
    let mut block = [0; 4096];
    const LIMIT: usize = 64 * 1024;
    while bytes.len() < LIMIT {
        let available = block.len().min(LIMIT - bytes.len());
        let Ok(n) = inner.read(&mut block[..available]).await else {
            break;
        };
        if n == 0 {
            break;
        }
        bytes.extend_from_slice(&block[..n]);
        if bytes[0] == 0x16 {
            if bytes.len() < 2 {
                continue;
            }
            if bytes[1] != 0x03 {
                break;
            }
            let mut unread = &bytes[parsed..];
            while !unread.is_empty() {
                match parser.read_tls(&mut unread) {
                    Ok(0) | Err(_) => return Protocol::Raw,
                    Ok(count) => parsed += count,
                }
                match parser.accept() {
                    Ok(Some(hello)) => {
                        return Protocol::Tls(
                            hello.client_hello().server_name().map(str::to_owned),
                        );
                    }
                    Ok(None) => {}
                    Err(_) => return Protocol::Raw,
                }
            }
        } else {
            if !METHODS
                .iter()
                .any(|m| bytes.starts_with(m) || m.starts_with(bytes))
            {
                break;
            }
            if let Some(offset) = block[..n].iter().position(|b| *b == b'\n') {
                let line = &bytes[..bytes.len() - n + offset];
                let mut fields = line.split(|b| *b == b' ');
                let _method = fields.next();
                let target = fields.next();
                if matches!(fields.next(), Some(b"HTTP/1.1\r" | b"HTTP/1.0\r"))
                    && fields.next().is_none()
                    && target.is_some_and(|v| !v.is_empty() && hyper::Uri::try_from(v).is_ok())
                {
                    return Protocol::Http;
                }
                break;
            }
            if bytes.len() >= 8192 {
                break;
            }
        }
    }
    Protocol::Raw
}
