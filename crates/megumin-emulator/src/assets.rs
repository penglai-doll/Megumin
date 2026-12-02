use super::*;
use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use std::{fs, io::Read, path::Component};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
#[derive(serde::Deserialize)]
pub struct Entry {
    pub path: String,
    pub bytes: u64,
    pub sha256: String,
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub schema_version: u32,
    pub components: Vec<Value>,
    pub files: Vec<Entry>,
}
pub fn manifest(base: &Path) -> Result<Manifest> {
    let m: Manifest = serde_json::from_slice(&fs::read(base.join("sandbox-manifest.json"))?)?;
    ensure!(
        m.schema_version == 1 && m.files.len() <= 100000,
        "invalid sandbox inventory"
    );
    Ok(m)
}
fn confined(base: &Path, name: &str) -> Result<PathBuf> {
    let rel = Path::new(name);
    ensure!(
        !name.contains(['\\', ':']) && rel.components().all(|p| matches!(p, Component::Normal(_))),
        "invalid component path"
    );
    let p = base.join(rel).canonicalize()?;
    ensure!(
        p.starts_with(base.canonicalize()?),
        "component outside the sandbox"
    );
    Ok(p)
}
fn check(base: &Path, entry: &Entry) -> Result<()> {
    let path = confined(base, &entry.path)?;
    let mut file = fs::File::open(path)?;
    ensure!(
        file.metadata()?.len() == entry.bytes,
        "size mismatch for {}",
        entry.path
    );
    let mut hash = Sha256::new();
    let mut buf = vec![0; 1024 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n])
    }
    ensure!(
        format!("{:x}", hash.finalize()).eq_ignore_ascii_case(&entry.sha256),
        "checksum mismatch for {}",
        entry.path
    );
    Ok(())
}
pub fn verified_file(base: &Path, name: &str) -> Result<PathBuf> {
    let m = manifest(base)?;
    let e = m
        .files
        .iter()
        .find(|e| e.path == name)
        .context("missing inventory entry")?;
    check(base, e)?;
    confined(base, name)
}
pub async fn verify(base: PathBuf, events: Events) -> Result<Value> {
    tokio::task::spawn_blocking(move || {
        let m = manifest(&base)?;
        let total = m.files.len();
        ensure!(total > 0, "empty inventory");
        let mut bytes = 0;
        for (i, f) in m.files.iter().enumerate() {
            check(&base, f)?;
            bytes += f.bytes;
            if i % 40 == 0 {
                emit(
                    &events,
                    "emulator.progress",
                    json!({"step":"verify","done":i+1,"total":total}),
                )
            }
        }
        Ok(json!({"verified":true,"files":total,"bytes":bytes,"components":m.components}))
    })
    .await?
}
const ASSETS: [(&str, &str, &str, &str, u64); 3] = [
    (
        "magisk",
        "Magisk-v31.1.apk",
        "https://github.com/topjohnwu/Magisk/releases/download/v31.1/",
        "89cefac0a318afa39fb3880c45c87b036c05bc1ebf02a7a715b7f8d7c26ac6e7",
        10679283,
    ),
    (
        "lsposed",
        "LSPosed-v1.9.2-7024-zygisk-release.zip",
        "https://github.com/LSPosed/LSPosed/releases/download/v1.9.2/",
        "0ebc6bcb465d1c4b44b7220ab5f0252e6b4eb7fe43da74650476d2798bb29622",
        2462055,
    ),
    (
        "frida",
        "frida-server-17.9.5-android-x86_64.xz",
        "https://github.com/frida/frida/releases/download/17.9.5/",
        "ee704ccd869d4bec611c83b696fb2b3253362c861dff8b7906b636fdeaa0fe60",
        31629420,
    ),
];
pub async fn download(
    dir: &Path,
    id: &str,
    mirror: Option<&str>,
    events: &Events,
) -> Result<Value> {
    let &(_, name, prefix, hash, size) = ASSETS
        .iter()
        .find(|r| r.0 == id)
        .context("unknown release component")?;
    let dir = dir.join("downloads");
    tokio::fs::create_dir_all(&dir).await?;
    let entry = Entry {
        path: name.into(),
        bytes: size,
        sha256: hash.into(),
    };
    let dest = dir.join(name);
    if dest.is_file() {
        check(&dir, &entry)?;
        return Ok(json!({"path":dest,"sha256":hash,"cached":true}));
    }
    let part = dir.join(format!("{name}.part"));
    let mut n = tokio::fs::metadata(&part)
        .await
        .map(|m| m.len())
        .unwrap_or(0);
    ensure!(n <= size, "partial file oversized");
    if n < size {
        let url = reqwest::Url::parse(mirror.unwrap_or(prefix))?.join(name)?;
        ensure!(
            url.scheme() == "https" && url.username().is_empty() && url.password().is_none(),
            "use an HTTPS release mirror"
        );
        let client = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(12))
            .read_timeout(std::time::Duration::from_secs(40))
            .build()?;
        let res = client
            .get(url)
            .header("range", format!("bytes={n}-"))
            .send()
            .await?
            .error_for_status()?;
        let resumed = res.status() == reqwest::StatusCode::PARTIAL_CONTENT;
        if resumed {
            ensure!(
                res.headers()
                    .get("content-range")
                    .and_then(|v| v.to_str().ok())
                    .is_some_and(|v| v.starts_with(&format!("bytes {n}-"))),
                "server returned wrong range"
            )
        } else {
            n = 0
        }
        let mut f = tokio::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .append(resumed)
            .truncate(!resumed)
            .open(&part)
            .await?;
        let mut stream = res.bytes_stream();
        let mut last = n;
        while let Some(buf) = stream.next().await {
            let buf = buf?;
            n += buf.len() as u64;
            ensure!(n <= size, "unexpected asset size");
            f.write_all(&buf).await?;
            if n - last >= 1024 * 1024 {
                emit(
                    events,
                    "emulator.progress",
                    json!({"component":id,"done":n,"total":size}),
                );
                last = n
            }
        }
        f.sync_all().await?;
    }
    ensure!(n == size, "incomplete release file");
    let mut f = tokio::fs::File::open(&part).await?;
    let mut h = Sha256::new();
    let mut buf = vec![0; 1024 * 1024];
    loop {
        let n = f.read(&mut buf).await?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n])
    }
    if format!("{:x}", h.finalize()) != hash {
        drop(f);
        tokio::fs::remove_file(&part).await?;
        bail!("download checksum mismatch")
    };
    drop(f);
    tokio::fs::rename(part, &dest).await?;
    Ok(json!({"path":dest,"sha256":hash,"bytes":size}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_content_and_confines_inventory() {
        let d = tempfile::tempdir().unwrap();
        fs::write(d.path().join("fixture"), b"fixture").unwrap();
        let e = Entry {
            path: "fixture".into(),
            bytes: 7,
            sha256: format!("{:x}", Sha256::digest(b"fixture")),
        };
        assert!(check(d.path(), &e).is_ok());
        fs::write(d.path().join("fixture"), b"changed").unwrap();
        assert!(check(d.path(), &e).is_err());
        assert!(confined(d.path(), "../fixture").is_err());
        assert!(confined(d.path(), "/dev/null").is_err());
    }
}
