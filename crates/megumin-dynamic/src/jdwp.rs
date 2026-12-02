//! JDWP metadata and non-suspending method-entry observations in a selected debug process.
use super::*;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    time::timeout,
};
struct Packet {
    id: u32,
    flags: u8,
    code: u16,
    body: Vec<u8>,
}
struct Reader<'a>(&'a [u8]);
impl Reader<'_> {
    fn take(&mut self, n: usize) -> Result<&[u8]> {
        ensure!(n <= self.0.len(), "truncated JDWP reply");
        let (a, b) = self.0.split_at(n);
        self.0 = b;
        Ok(a)
    }
    fn num(&mut self, n: usize) -> Result<u64> {
        ensure!((1..=8).contains(&n), "invalid JDWP ID size");
        Ok(self.take(n)?.iter().fold(0u64, |a, b| (a << 8) | *b as u64))
    }
    fn string(&mut self) -> Result<String> {
        let n = self.num(4)? as usize;
        Ok(std::str::from_utf8(self.take(n)?)?.to_owned())
    }
}
pub(crate) struct Vm {
    s: TcpStream,
    seq: u32,
    method: usize,
    object: usize,
    class: usize,
}
impl Vm {
    pub async fn open(adb: &AdbClient, dev: &str, pid: usize) -> Result<Self> {
        let mut s = adb.service(Some(dev), &format!("jdwp:{pid}")).await?;
        s.write_all(b"JDWP-Handshake").await?;
        let mut b = [0; 14];
        timeout(Duration::from_secs(4), s.read_exact(&mut b)).await??;
        ensure!(&b == b"JDWP-Handshake", "invalid JDWP handshake");
        let mut me = Self {
            s,
            seq: 0,
            method: 0,
            object: 0,
            class: 0,
        };
        let sizes = me.cmd(1, 7, vec![]).await?;
        let mut r = Reader(&sizes);
        let _field = r.num(4)?;
        me.method = r.num(4)? as usize;
        me.object = r.num(4)? as usize;
        me.class = r.num(4)? as usize;
        ensure!(
            [me.method, me.object, me.class]
                .into_iter()
                .all(|n| (1..=8).contains(&n)),
            "unsupported JDWP widths"
        );
        Ok(me)
    }
    async fn read(&mut self) -> Result<Packet> {
        let n = self.s.read_u32().await? as usize;
        ensure!((11..=32 * 1024 * 1024).contains(&n), "bad JDWP packet");
        let id = self.s.read_u32().await?;
        let flags = self.s.read_u8().await?;
        let code = self.s.read_u16().await?;
        let mut body = vec![0; n - 11];
        self.s.read_exact(&mut body).await?;
        Ok(Packet {
            id,
            flags,
            code,
            body,
        })
    }
    async fn cmd(&mut self, set: u8, cmd: u8, body: Vec<u8>) -> Result<Vec<u8>> {
        self.seq += 1;
        self.s.write_u32((11 + body.len()) as u32).await?;
        self.s.write_u32(self.seq).await?;
        self.s.write_all(&[0, set, cmd]).await?;
        self.s.write_all(&body).await?;
        timeout(Duration::from_secs(5), async {
            loop {
                let p = self.read().await?;
                if p.flags == 0x80 && p.id == self.seq {
                    ensure!(p.code == 0, "JDWP command {set}/{cmd} failed ({})", p.code);
                    return Ok(p.body);
                }
            }
        })
        .await?
    }
    async fn class_id(&mut self, name: &str) -> Result<u64> {
        let sig = format!("L{};", name.replace('.', "/"));
        let mut b = (sig.len() as u32).to_be_bytes().to_vec();
        b.extend(sig.as_bytes());
        let data = self.cmd(1, 2, b).await?;
        let mut r = Reader(&data);
        ensure!(
            r.num(4)? == 1,
            "class unavailable or ambiguous across class loaders"
        );
        r.num(1)?;
        r.num(self.class)
    }
    fn id_bytes(id: u64, n: usize) -> Vec<u8> {
        id.to_be_bytes()[8 - n..].to_vec()
    }
    pub async fn classes(&mut self, prefix: &str) -> Result<Value> {
        let data = self.cmd(1, 3, vec![]).await?;
        let mut r = Reader(&data);
        let count = r.num(4)?;
        let mut names = vec![];
        for _ in 0..count {
            r.num(1)?;
            r.num(self.class)?;
            let s = r.string()?;
            r.num(4)?;
            let s = s
                .trim_start_matches('L')
                .trim_end_matches(';')
                .replace('/', ".");
            if s.starts_with(prefix) && names.len() < 2000 {
                names.push(s)
            }
        }
        Ok(json!({"loadedCount":count,"classes":names}))
    }
    /// Read loader identity and declared method signatures without suspending the VM.
    pub async fn describe_class(&mut self, name: &str) -> Result<Value> {
        let class_id = self.class_id(name).await?;
        let class_ref = Self::id_bytes(class_id, self.class);
        let reply = self.cmd(2, 2, class_ref.clone()).await?;
        let loader_id = Reader(&reply).num(self.object)?;
        let loader_type = if loader_id == 0 {
            "Bootstrap".to_owned()
        } else {
            let reply = self
                .cmd(9, 1, Self::id_bytes(loader_id, self.object))
                .await?;
            let mut reader = Reader(&reply);
            reader.num(1)?;
            let type_id = reader.num(self.class)?;
            let signature = self.cmd(2, 1, Self::id_bytes(type_id, self.class)).await?;
            Reader(&signature)
                .string()?
                .trim_start_matches('L')
                .trim_end_matches(';')
                .replace('/', ".")
        };
        let reply = self.cmd(2, 5, class_ref).await?;
        let mut r = Reader(&reply);
        let count = r.num(4)?;
        let mut methods = Vec::new();
        for _ in 0..count.min(4096) {
            r.num(self.method)?;
            let method = r.string()?;
            let signature = r.string()?;
            r.num(4)?;
            methods.push(json!({"name":method,"signature":signature}));
        }
        Ok(json!({"className":name,"loaderType":loader_type,"methodCount":count,"methods":methods}))
    }
    pub async fn instances(&mut self, class: &str) -> Result<Value> {
        let id = self.class_id(class).await?;
        let mut req = 1u32.to_be_bytes().to_vec();
        req.extend(Self::id_bytes(id, self.class));
        let data = self.cmd(1, 21, req).await?;
        let mut r = Reader(&data);
        ensure!(r.num(4)? == 1, "invalid instance response");
        Ok(json!({"className":class,"instanceCount":r.num(8)?}))
    }
    pub async fn trace(
        mut self,
        info: DynamicSessionInfo,
        symbol: &str,
        line: usize,
        every: u64,
        ctx: ToolContext,
        cancel: CancellationToken,
    ) -> Result<Value> {
        let (head, proto) = symbol.split_once('(').context("select an overload")?;
        let (cls, name) = head.rsplit_once('.').context("missing class")?;
        let proto = format!("({proto}");
        let class = self.class_id(cls).await?;
        let cid = Self::id_bytes(class, self.class);
        let data = self.cmd(2, 5, cid.clone()).await?;
        let mut r = Reader(&data);
        let mut method = None;
        for _ in 0..r.num(4)? {
            let id = r.num(self.method)?;
            let n = r.string()?;
            let sig = r.string()?;
            r.num(4)?;
            if n == name && sig == proto {
                method = Some(id)
            }
        }
        let method = method.context("loaded overload not found")?;
        let mut req = vec![40, 0, 0, 0, 0, 1, 4];
        req.extend(cid);
        let reply = self.cmd(15, 1, req).await?;
        let request = Reader(&reply).num(4)?;
        let cls = cls.to_owned();
        let name = name.to_owned();
        let symbol = symbol.to_owned();
        let sid = info.session_id.clone();
        tokio::spawn(async move {
            let mut count = 0u64;
            let probe = ProbeTemplate {
                id: "probe.method_entry".into(),
                name: "方法进入".into(),
                category: "trace".into(),
                ..Default::default()
            };
            loop {
                let packet = tokio::select! {_=cancel.cancelled()=>break,p=self.read()=>match p{Ok(v)=>v,Err(_)=>break}};
                if packet.flags != 0 || packet.code != 0x4064 {
                    continue;
                }
                let result = (|| -> Result<()> {
                    let mut r = Reader(&packet.body);
                    r.num(1)?;
                    for _ in 0..r.num(4)? {
                        if r.num(1)? != 40 {
                            break;
                        }
                        let rid = r.num(4)?;
                        let thread = r.num(self.object)?;
                        r.num(1)?;
                        let c = r.num(self.class)?;
                        let m = r.num(self.method)?;
                        let pc = r.num(8)?;
                        if rid == request && c == class && m == method {
                            count = count.wrapping_add(1);
                            if count.wrapping_sub(1) % every != 0 {
                                continue;
                            }
                            event(
                                &ctx,
                                &info,
                                &probe,
                                json!({"source":"jdwp","threadId":thread,"className":cls,"methodName":name,"signature":proto,"line":line,"pc":pc}),
                            )
                        }
                    }
                    Ok(())
                })();
                if result.is_err() {
                    break;
                }
            }
        });
        Ok(json!({"sessionId":sid,"symbol":symbol,"state":"observing","suspendPolicy":"none"}))
    }
}
