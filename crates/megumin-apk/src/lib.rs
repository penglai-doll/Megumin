pub mod dossier;
mod manifest;
mod resources;
mod signature;
use asc_arsc::ResTable;
use megumin_plugin_api::*;
use std::{
    io::{Cursor, Read},
    sync::Arc,
};
use zip::ZipArchive;

const ID: &str = "plugin.apk-core";
pub const MAX_APK_BYTES: usize = 512 * 1024 * 1024;
const MAX_ENTRY: u64 = 256 * 1024 * 1024;

enum Source {
    Apk(ZipArchive<Cursor<Arc<[u8]>>>),
    Dex(Arc<[u8]>),
}
pub struct Archive {
    source: Source,
    pub files: Vec<ApkFileNode>,
    pub resources: Option<ResTable>,
    warnings: Vec<String>,
    certificates: Vec<Value>,
    schemes: Vec<String>,
}
impl Archive {
    fn standalone(name: &str, bytes: Arc<[u8]>) -> Result<Self> {
        ensure!(name.len() <= 255 && !name.contains(['/', '\\', ':']) && !name.chars().any(char::is_control), "请选择单个标准 DEX 文件");
        ensure!((112..=64*1024*1024).contains(&bytes.len()),"独立 DEX 文件不完整或超过 64 MiB");
        ensure!(matches!(&bytes[..8], b"dex\n035\0"|b"dex\n037\0"|b"dex\n038\0"|b"dex\n039\0"|b"dex\n040\0"|b"dex\n041\0"),
             "无法识别标准 DEX。格式不受支持、已加密或已损坏，仅接收可直接读取的普通文件");
        let len = bytes.len();
        Ok(Self {
            source: Source::Dex(bytes),
            files: vec![ApkFileNode { path:name.into(), name:name.into(), kind:"dex".into(), size_bytes:len.try_into()?, compressed_bytes:len.try_into()? }],
            resources:None, warnings:vec![], certificates:vec![], schemes:vec![],
        })
    }

    pub fn open(bytes: Arc<[u8]>) -> Result<Self> {
        ensure!(bytes.len() <= MAX_APK_BYTES, "APK exceeds 512 MiB");
        let mut zip = ZipArchive::new(Cursor::new(bytes.clone()))?;
        ensure!(zip.len() <= 150_000, "too many archive members");
        let mut files = Vec::new();
        let mut total = 0u64;
        for i in 0..zip.len() {
            let f = zip.by_index_raw(i)?;
            if f.is_dir() {
                continue;
            }
            total = total
                .checked_add(f.size())
                .context("archive size overflow")?;
            ensure!(
                total <= 3 * 1024 * 1024 * 1024,
                "expanded APK exceeds 3 GiB"
            );
            let path = f.name();
            let name = path.rsplit('/').next().unwrap_or(path);
            let kind = if path == "AndroidManifest.xml" {
                "manifest"
            } else if is_dex(path) {
                "dex"
            } else if path.starts_with("lib/") && path.ends_with(".so") {
                "native"
            } else if path == "resources.arsc" || path.starts_with("res/") {
                "resource"
            } else if path.starts_with("assets/") {
                "asset"
            } else if path.starts_with("META-INF/") {
                "signature"
            } else {
                "other"
            };
            files.push(ApkFileNode {
                path: path.into(),
                name: name.into(),
                kind: kind.into(),
                size_bytes: f.size().try_into()?,
                compressed_bytes: f.compressed_size().try_into()?,
            });
        }
        let mut a = Self {
            source: Source::Apk(zip),
            files,
            resources: None,
            warnings: vec![],
            certificates: vec![],
            schemes: vec![],
        };
        ensure!(
            a.files.iter().any(|f| f.path == "AndroidManifest.xml"),
            "missing AndroidManifest.xml"
        );
        if a.files.iter().any(|f| f.path == "resources.arsc") {
            match a
                .read("resources.arsc")
                .and_then(|b| Ok(ResTable::parse(b)?))
            {
                Ok(t) => a.resources = Some(t),
                Err(e) => a.warnings.push(format!("resources.arsc: {e}")),
            }
        }
        let (schemes, certs) = signature::inspect(&a, &bytes)?;
        a.schemes = schemes;
        a.certificates = certs;
        Ok(a)
    }
    pub fn read(&self, name: &str) -> Result<Vec<u8>> {
        let mut z = match &self.source {
            Source::Apk(z) => z.clone(),
            Source::Dex(data) => {
                ensure!(name == self.files[0].path, "该文件不含 APK 资源");
                return Ok(data.to_vec());
            }
        };
        let f = z.by_name(name)?;
        let size = f.size();
        ensure!(size <= MAX_ENTRY, "entry {name} exceeds limit");
        let mut bytes = Vec::with_capacity(size.min(1024 * 1024) as usize);
        f.take(size + 1).read_to_end(&mut bytes)?;
        ensure!(
            bytes.len() as u64 == size,
            "invalid expanded size for {name}"
        );
        Ok(bytes)
    }
    pub fn resolve(&self, id: u32) -> Option<String> {
        Some(format!("@{}", self.resources.as_ref()?.name(id)?.short()))
    }
}
fn is_dex(n: &str) -> bool {
    n.strip_prefix("classes")
        .and_then(|s| s.strip_suffix(".dex"))
        .is_some_and(|s| s.is_empty() || s.parse::<usize>().is_ok_and(|v| v >= 2))
}
pub struct ApkPlugin;
#[async_trait]
impl MeguminPlugin for ApkPlugin {
    fn manifest(&self) -> PluginInfo {
        builtin(
            ID,
            "ApkUnsealer",
            "APK archive, binary manifest, resource table and signing certificates",
        )
    }
    fn tools(&self) -> Vec<ToolDescriptor> {
        let s = json!({"type":"string"});
        let n = json!({"type":"integer"});
        [("static.resources","Browse decoded resource table or preview an archive member",json!({"path":s,"q":s,"type":s,"limit":n,"offset":n}),vec![]),("apk.get_summary","APK metadata and signer certificate fingerprints",json!({}),vec![]),
        ("apk.get_manifest","Decoded Android application manifest",json!({"includeXml":{"type":"boolean"}}),vec![]),
        ("apk.list_files","List archive members",json!({"q":s,"limit":n}),vec![]),
        ("apk.read_file_text","Read a UTF-8 archive member or decoded manifest",json!({"path":s}),vec!["path"]),
        ("apk.resolve_resource","Resolve a numeric resource ID",json!({"id":{"type":["string","integer"]},"resourceId":{"type":["string","integer"]}}),vec![])]
        .into_iter().map(|(i,d,p,r)|tool(ID,i,d,"static","ReadStatic",p,&r)).collect()
    }
    async fn invoke_tool(&self, id: &str, a: Value, c: &ToolContext) -> Result<Value> {
        let w = c.workspace()?;
        let snap = w.snapshot.read();
        match id {
            "static.resources" => {
                let archive = w.get::<Archive>()?;
                if let Some(path) = a["path"].as_str() {
                    return archive.preview(path);
                }
                let q = a["q"].as_str().unwrap_or("").to_lowercase();
                let ty = a["type"].as_str().unwrap_or("");
                let rows: Vec<_> = archive
                    .resource_rows()
                    .into_iter()
                    .filter(|r| {
                        (ty.is_empty() || r["type"] == ty)
                            && r.to_string().to_lowercase().contains(&q)
                    })
                    .collect();
                Ok(
                    json!({"total":rows.len(),"items":rows.iter().skip(a["offset"].as_u64().unwrap_or(0) as usize).take(limit(&a,500)).collect::<Vec<_>>()}),
                )
            }
            "apk.get_summary" => {
                let mut out = json!(snap.summary);
                let archive = w.get::<Archive>()?;
                out["certificates"] = json!(archive.certificates);
                out["warnings"] = json!(archive.warnings);
                Ok(out)
            }
            "apk.get_manifest" => {
                let mut m = snap.manifest.clone();
                if a["includeXml"] == false {
                    m.xml.clear();
                }
                json_value(m)
            }
            "apk.list_files" => {
                let q = a["q"].as_str().unwrap_or("");
                json_value(
                    snap.files
                        .iter()
                        .filter(|f| f.path.contains(q))
                        .take(limit(&a, 1000))
                        .collect::<Vec<_>>(),
                )
            }
            "apk.read_file_text" => {
                let path = string_arg(&a, "path")?;
                if path == "AndroidManifest.xml" {
                    return Ok(json!({"path":path,"text":snap.manifest.xml}));
                }
                let member = snap
                    .files
                    .iter()
                    .find(|f| f.path == path)
                    .context("unknown archive member")?;
                ensure!(
                    member.size_bytes <= 2 * 1024 * 1024,
                    "text preview exceeds 2 MiB"
                );
                let b = w.get::<Archive>()?.read(path)?;
                Ok(json!({"path":path,"text":std::str::from_utf8(&b)?}))
            }
            "apk.resolve_resource" => {
                let v = a.get("id").or(a.get("resourceId")).context("missing id")?;
                let n = if let Some(n) = v.as_u64() {
                    u32::try_from(n)?
                } else {
                    let t = v.as_str().context("invalid id")?;
                    if let Some(h) = t.strip_prefix("0x") {
                        u32::from_str_radix(h, 16)?
                    } else {
                        t.parse()?
                    }
                };
                let archive = w.get::<Archive>()?;
                let name = archive.resolve(n).context("unknown resource ID")?;
                Ok(json!({"id":n,"name":name}))
            }
            _ => bail!("unknown APK tool"),
        }
    }
    fn explosion_stages(&self) -> Vec<ExplosionStageSpec> {
        vec![
            stage(
                ID,
                "stage.unseal",
                "解封归档",
                "解封 APK 归档与签名",
                &[],
            ),
            stage(
                ID,
                "stage.manifest",
                "解析清单与资源",
                "解析组件、权限与资源",
                &["stage.unseal"],
            ),
        ]
    }
    fn run_explosion_stage(&self, id: &str, c: &ToolContext) -> Result<String> {
        let w = c.workspace()?;
        match id {
            "stage.unseal" => {
                let meta=w.snapshot.read();
                let standalone=meta.standalone_dex();
                let name=meta.file_name.clone();
                drop(meta);
                let a = if standalone { Archive::standalone(&name,w.bytes.clone())? } else { Archive::open(w.bytes.clone())? };
                let n = a.files.len();
                let mut snap = w.snapshot.write();
                if standalone { snap.summary.app_name = name; }
                snap.files = a.files.clone();
                snap.summary.file_count = n;
                snap.summary.signature_schemes = a.schemes.clone();
                if let Some(cert) = a.certificates.first() {
                    snap.summary.cert_subject = cert["subject"].as_str().unwrap_or("").into();
                    snap.summary.cert_sha256 = cert["sha256"].as_str().unwrap_or("").into();
                }
                let msg = format!(
                    "归档含 {n} 个文件，签名方案 {:?} {}",
                    a.schemes,
                    a.warnings.join(", ")
                );
                drop(snap);
                w.put(a);
                Ok(if standalone { "已读取独立标准 DEX".into() } else { msg })
            }
            "stage.manifest" => {
                let a = w.get::<Archive>()?;
                let (s, m) =
                    manifest::decode(&a.read("AndroidManifest.xml")?, a.resources.as_ref())?;
                let mut snap = w.snapshot.write();
                let sum = &mut snap.summary;
                sum.app_name = s.app_name;
                sum.package_name = s.package_name;
                sum.version_name = s.version_name;
                sum.version_code = s.version_code;
                sum.min_sdk = s.min_sdk;
                sum.target_sdk = s.target_sdk;
                sum.compile_sdk = s.compile_sdk;
                sum.icon_path = s.icon_path.as_deref().and_then(|p|a.raster_icon(p));
                let msg = format!(
                    "{} 项权限、{} 个组件",
                    m.permissions.len(),
                    m.components.len()
                );
                snap.manifest = m;
                Ok(msg)
            }
            _ => bail!("unknown APK stage"),
        }
    }
}
