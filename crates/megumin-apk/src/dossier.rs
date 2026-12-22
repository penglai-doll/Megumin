use super::*;
use goblin::elf::Elf;
use md5::Md5;
use regex::Regex;
use sha1::Sha1;
use sha2::Digest;
use std::{
    collections::{BTreeMap, BTreeSet},
    net::IpAddr,
    sync::LazyLock,
};
use url::Url;

const ID: &str = "plugin.apk-dossier";
static TOKENS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r#"(?ix)(?:https?|wss?)://[^\s"'<>\\\x00-\x1f]+|(?:[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})|(?:\b(?:[a-z0-9-]+\.)+(?:com|org|net|cn|io|dev|app|edu|gov|co|test|local|invalid|info|xyz)\b)|(?:\b(?:[0-9]{1,3}\.){3}[0-9]{1,3}\b)|(?:\b1[3-9][0-9]{9}\b)|(?:AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{35}|sk-[A-Za-z0-9_-]{24,}|-----BEGIN(?:\s+[A-Z0-9]+)*\s+PRIVATE\s+KEY-----)"#
).expect("built-in IOC patterns")
});
struct Indicator {
    count: usize,
    sources: BTreeSet<String>,
    location: Value,
}
#[derive(Default)]
struct Index {
    rows: BTreeMap<(String, String), Indicator>,
    limited: bool,
}

fn address_scope(s: &str) -> &'static str {
    match s.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip))
            if ip.is_private()
                || ip.is_loopback()
                || ip.is_link_local()
                || ip.is_unspecified()
                || ip.is_documentation()
                || ip.is_broadcast()
                || ip.is_multicast()
                || ip.octets()[0] >= 240
                || ip.octets()[0] == 0
                || (ip.octets()[0] == 100 && (64..128).contains(&ip.octets()[1])) =>
        {
            "内网或保留地址"
        }
        Ok(IpAddr::V6(ip))
            if ip.is_unique_local()
                || ip.is_unicast_link_local()
                || ip.is_loopback()
                || ip.is_unspecified()
                || ip.is_multicast()
                || ip.segments()[0..2] == [0x2001, 0xdb8] =>
        {
            "内网或保留地址"
        }
        Ok(_) => "公网候选",
        _ if s == "localhost"
            || s.ends_with(".local")
            || s.ends_with(".test")
            || s.ends_with(".invalid")
            || s == "example.com"
            || s.ends_with(".example.com") =>
        {
            "本地或测试域名"
        }
        _ => "静态线索",
    }
}
fn valid_host(host: &str) -> bool {
    if host == "localhost" || host.parse::<IpAddr>().is_ok() { return true; }
    let Some((_, tld)) = host.rsplit_once('.') else {return false};
    host.len() <= 253 && (2..=24).contains(&tld.len()) && tld.bytes().all(|b|b.is_ascii_alphabetic())
        && !matches!(tld,"css"|"js"|"png"|"xml"|"so"|"dex"|"jpg"|"jpeg"|"gif"|"svg"|"json"|"html"|"htm"|"apk"|"dll"|"txt"|"woff"|"webp"|"class")
        && host.split('.').all(|s| !s.is_empty() && s.len()<=63 && !s.starts_with('-') && !s.ends_with('-') &&
            s.bytes().all(|b|b.is_ascii_lowercase() || b.is_ascii_digit() || b==b'-'))
}
fn xml_namespace(host:&str,path:&str)->bool {
    matches!(host,"www.w3.org"|"schemas.android.com"|"schemas.xmlsoap.org"|"ns.adobe.com")
        || matches!(host,"apache.org"|"www.apache.org") && (path=="/xml" || path.starts_with("/xml/"))
}
fn literal_host(token:&str)->Option<&str>{
    let authority=token.split_once("://")?.1.split(['/', '?', '#']).next()?;
    let raw=authority.rsplit('@').next()?;
    if let Some(ip)=raw.strip_prefix('['){Some(ip.split_once(']')?.0)}
    else {raw.split(':').next()}
}
impl Index {
    fn add(
        &mut self,
        kind: &str,
        value: String,
        file: &str,
        class: &str,
        method: &str,
        line: usize,
    ) {
        let key = (kind.to_owned(), value);
        if self.rows.len() >= 25000 && !self.rows.contains_key(&key) {
            self.limited = true;
            return;
        }
        let row = self.rows.entry(key).or_insert_with(|| Indicator {
            count: 0,
            sources: BTreeSet::new(),
            location: json!({"file":file,"className":class,"methodName":method,"line":line}),
        });
        row.count += 1;
        if row.sources.len() < 12 {
            row.sources.insert(if class.is_empty() {
                file.into()
            } else {
                format!("{file} · {class}.{method}")
            });
        }
    }
    fn scan(&mut self, text: &str, file: &str, class: &str, method: &str, line: usize) {
        for m in TOKENS.find_iter(text) {
            let token = m.as_str().trim_end_matches(['.', ',', ')', ']', ';']);
            let mut add = |kind: &str, v: String| self.add(kind, v, file, class, method, line);
            if token.contains("://") {
                let token=m.as_str().trim_end_matches([',', ')',';']);
                if literal_host(token).is_some_and(|h|valid_host(&h.to_ascii_lowercase()))
                    && let Ok(mut url) = Url::parse(token)
                    && let Some(host) = url
                        .host_str()
                        .map(|s| s.trim_matches(['[', ']']).to_owned())
                {
                    if !valid_host(&host) { continue; }
                    // Preserve the destination while redacting embedded authentication material.
                    let _ = url.set_username("");
                    let _ = url.set_password(None);
                    let query: Vec<_> = url
                        .query_pairs()
                        .map(|(k, v)| {
                            let sensitive = [
                                "token",
                                "secret",
                                "password",
                                "key",
                                "signature",
                                "credential",
                                "auth",
                            ]
                            .iter()
                            .any(|hint| k.to_lowercase().contains(hint));
                            (
                                k.into_owned(),
                                if sensitive {
                                    "[已遮盖]".to_owned()
                                } else {
                                    v.into_owned()
                                },
                            )
                        })
                        .collect();
                    if !query.is_empty() {
                        url.query_pairs_mut().clear().extend_pairs(query);
                    }
                    if xml_namespace(&host,url.path()) {
                        add("XML 命名空间",url.to_string());
                        continue;
                    }
                    add("URL", url.to_string());
                    if host.contains(".s3.") || host.ends_with(".storage.googleapis.com") {
                        add("云存储桶", host.clone());
                    }
                    add(
                        if host.parse::<IpAddr>().is_ok() {
                            "IP"
                        } else {
                            "域名"
                        },
                        host,
                    );
                }
            } else if token.contains('@') {
                add("电子邮箱", token.into())
            } else if token.parse::<IpAddr>().is_ok() {
                add("IP", token.into())
            } else if token.contains('.') && !token.bytes().all(|b| b.is_ascii_digit() || b == b'.')
            {
                let host=token.to_ascii_lowercase();
                if valid_host(&host) {
                    add(if xml_namespace(&host,"") {"XML 命名空间"} else {"域名"},host);
                }
            } else if token.len() == 11 && token.bytes().all(|b| b.is_ascii_digit()) {
                add("疑似手机号", token.into())
            } else if !token.contains('.') {
                add(
                    "疑似凭据",
                    format!(
                        "已遮盖 · {} 字节 · 指纹 {:.12}",
                        token.len(),
                        format!("{:x}", sha2::Sha256::digest(token.as_bytes()))
                    ),
                )
            }
        }
    }
}
#[cfg(test)]
mod host_tests {
    use super::*;
    #[test]
    fn excludes_artifacts_and_separates_xml_namespaces() {
        let mut index=Index::default();
        index.scan("http://.css/ http://an/ http://according/ http://${t}.localhost/x http://host.png/p http://a%2eb.com/ http://example.com./ http://a..com/ http://-a.org/","dex","","",1);
        assert!(index.rows.is_empty());
        index.scan("https://schemas.android.com/apk/res/android http://apache.org/xml/abc http://www.w3.org/2001/XMLSchema http://ns.adobe.com/x http://schemas.xmlsoap.org/y http://[::1] http://localhost/x https://api.example.com:8443/t","dex","","",1);
        assert_eq!(index.rows.keys().filter(|(k,_)|k=="XML 命名空间").count(),5);
        assert_eq!(index.rows.keys().filter(|(k,_)|k=="URL").count(),3);
        assert!(index.rows.contains_key(&("IP".into(),"::1".into())));
    }
}
pub struct DossierPlugin;
struct CachedProfile(Value);
fn profile(w: &WorkspaceState) -> Result<Value> {
    if let Ok(cache) = w.get::<CachedProfile>() {
        return Ok(cache.0.clone());
    }
    let archive = w.get::<Archive>()?;
    let s = w.snapshot.read();
    let mut index = Index::default();
    let mut skipped = Vec::new();
    for item in &s.strings {
        index.scan(
            &item.value,
            "DEX",
            &item.class_name,
            &item.method_name,
            item.line,
        );
    }
    for resource in archive.resource_rows() {
        if let Some(text) = resource["value"].as_str() {
            index.scan(text, "resources.arsc", "", "", 0)
        }
    }
    for file in archive
        .files
        .iter()
        .filter(|f| matches!(f.kind.as_str(), "asset" | "native"))
    {
        if file.size_bytes > 32 * 1024 * 1024 {
            skipped.push(file.path.clone());
            continue;
        }
        let bytes = archive.read(&file.path)?;
        let data = if file.kind == "native" {
            let Ok(elf) = Elf::parse(&bytes) else {
                skipped.push(file.path.clone());
                continue;
            };
            let Some(sec) = elf
                .section_headers
                .iter()
                .find(|h| elf.shdr_strtab.get_at(h.sh_name) == Some(".rodata"))
            else {
                continue;
            };
            let Some(data) = sec.file_range().and_then(|range| bytes.get(range)) else {
                skipped.push(file.path.clone());
                continue;
            };
            data
        } else {
            &bytes
        };
        for piece in data.split(|b| !b.is_ascii_graphic() && *b != b' ') {
            if piece.len() >= 5 {
                index.scan(
                    std::str::from_utf8(piece).unwrap_or_default(),
                    &file.path,
                    "",
                    "",
                    0,
                )
            }
        }
    }
    let rows:Vec<_>=index.rows.into_iter().map(|((kind,value),r)|json!({"kind":kind,"scope":address_scope(&value),"value":value,"count":r.count,"sources":r.sources,"location":r.location})).collect();
    // Report only existing archive entries and the standard classes already indexed.
    let mut by_dex = std::collections::BTreeMap::<&str,usize>::new();
    for class in &s.classes { *by_dex.entry(&class.dex_file).or_default() += 1; }
    let dex:Vec<_>=s.files.iter().filter(|f|f.kind=="dex").map(|f|json!({
        "path":f.path,"bytes":f.size_bytes,"indexed":by_dex.get(f.path.as_str()).copied().unwrap_or(0)
    })).collect();
    let signals:Vec<_>=s.files.iter().filter(|f|f.path.starts_with("lib/"))
        .filter(|f|matches!(f.name.as_str(),"libjiagu.so"|"libDexHelper.so"|"libshella.so"))
        .map(|f|f.path.as_str()).take(16).collect();
    let assessment=if s.standalone_dex() {"unknown"} else if !signals.is_empty()||s.summary.packer_hint.is_some() {"hint"}
        else if dex.is_empty()||dex.iter().any(|entry|entry["indexed"]==0) {"unknown"} else {"none"};
    let value = json!({"workspaceId":s.id,"fileName":s.file_name,"sizeBytes":s.file_size_bytes,"summary":s.summary,
        "md5":format!("{:x}",Md5::digest(&w.bytes)),"sha1":format!("{:x}",Sha1::digest(&w.bytes)),"sha256":s.sha256,
        "certificates":archive.certificates,"signatureSchemes":archive.schemes,"v4":"需独立 .idsig 文件",
        "permissions":s.manifest.permissions,"components":s.manifest.components,"indicators":rows,
        "dexInventory":dex,"protection":{"assessment":assessment,"signals":signals},"skippedFiles":skipped,"indicatorLimitReached":index.limited});
    drop(s);
    w.put(CachedProfile(value.clone()));
    Ok(value)
}
#[async_trait]
impl MeguminPlugin for DossierPlugin {
    fn manifest(&self) -> PluginInfo {
        builtin(ID, "基础档案", "身份、证书、权限、加壳迹象与 DEX 浏览")
    }
    fn tools(&self) -> Vec<ToolDescriptor> {
        vec![tool(
            ID,
            "dossier.get_full_profile",
            "读取基础档案、加壳迹象与 DEX 索引",
            "static",
            "ReadStatic",
            json!({}),
            &[],
        )]
    }
    async fn invoke_tool(&self, id: &str, _: Value, c: &ToolContext) -> Result<Value> {
        ensure!(id == "dossier.get_full_profile", "未知档案工具");
        let w = c.active.clone().context("请先打开 APK")?;
        tokio::task::spawn_blocking(move || profile(&w)).await?
    }
}
