use clap::ValueEnum;
use megumin_plugin_api::*;
use std::{
    fs,
    path::{Path, PathBuf},
};
#[derive(Clone, Copy, ValueEnum)]
pub enum Kind {
    Rust,
    Wasm,
    Pack,
}
const ROOT: &str = include_str!("../../../Cargo.toml");
fn write(at: &Path, path: &str, bytes: impl AsRef<[u8]>) -> Result<()> {
    let full = at.join(path);
    fs::create_dir_all(full.parent().context("文件路径无效")?)?;
    fs::write(full, bytes)?;
    Ok(())
}
fn sdk_source(out: &Path) -> Result<String> {
    let manifest = include_str!("../../megumin-plugin-api/Cargo.toml");
    let mut content = format!(
        "[package]\nname = \"megumin-plugin-api\"\nversion = \"{}\"\nedition = \"2024\"\n\n[dependencies]\n",
        env!("CARGO_PKG_VERSION")
    );
    for key in manifest
        .split("[dependencies]")
        .nth(1)
        .context("SDK 依赖缺失")?
        .lines()
        .filter_map(|l| l.split_once(".workspace").map(|(key, _)| key))
    {
        let decl = ROOT
            .lines()
            .find(|l| l.starts_with(&format!("{key} = ")))
            .context("SDK 依赖未声明")?;
        content.push_str(decl);
        content.push('\n');
    }
    write(out, "sdk/Cargo.toml", content)?;
    write(
        out,
        "sdk/src/lib.rs",
        include_str!("../../megumin-plugin-api/src/lib.rs"),
    )?;
    write(
        out,
        "sdk/src/protocol.rs",
        include_str!("../../megumin-plugin-api/src/protocol.rs"),
    )?;
    write(
        out,
        "sdk/src/settings.rs",
        include_str!("../../megumin-plugin-api/src/settings.rs").replace(
            "../../../shared/settings-defaults.json",
            "../settings-defaults.json",
        ),
    )?;
    write(
        out,
        "sdk/settings-defaults.json",
        include_str!("../../../shared/settings-defaults.json"),
    )?;
    Ok("sdk".into())
}
pub fn create(name: &str, kind: Kind, out: &Path, sdk: Option<&Path>) -> Result<PathBuf> {
    ensure!(
        !name.is_empty()
            && name.len() <= 48
            && name.as_bytes()[0].is_ascii_lowercase()
            && name
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'),
        "名称请使用小写字母、数字和连字符"
    );
    fs::create_dir_all(out)?;
    let dest = out.join(name);
    ensure!(!dest.exists(), "目标目录已存在");
    let staging = tempfile::Builder::new()
        .prefix(".megumin-plugin-")
        .tempdir_in(out)?;
    let at = staging.path();
    let text = |p: &str, template: &str, needle: &str| {
        write(at, p, template.replace(needle, &format!("example.{name}")))
    };
    match kind {
        Kind::Rust => {
            let local = std::env::current_dir()?
                .ancestors()
                .map(|p| p.join("crates/megumin-plugin-api"))
                .find(|p| p.join("Cargo.toml").exists());
            let sdk = match sdk.map(Path::to_owned).or(local) {
                Some(p) => {
                    let path = p.canonicalize()?;
                    ensure!(path.join("Cargo.toml").is_file(), "找不到 SDK");
                    path.to_string_lossy()
                        .replace('\\', "/")
                        .trim_start_matches("//?/")
                        .into()
                }
                None => sdk_source(at)?,
            };
            let cargo = include_str!("../../../examples/plugins/rust-entropy-scanner/Cargo.toml")
                .replace("rust-entropy-scanner", name)
                .replace(
                    "\"../../../crates/megumin-plugin-api\"",
                    &serde_json::to_string(&sdk)?,
                );
            write(at, "Cargo.toml", cargo)?;
            text(
                "src/lib.rs",
                include_str!("../../../examples/plugins/rust-entropy-scanner/src/lib.rs"),
                "example.rust-entropy",
            )?;
        }
        Kind::Pack => {
            text(
                "plugin.toml",
                include_str!("../../../examples/plugins/pack-forensic-starter/plugin.toml"),
                "example.forensic",
            )?;
            write(
                at,
                "rules/crypto.toml",
                include_str!("../../../examples/plugins/pack-forensic-starter/rules/crypto.toml")
                    .replace(
                        "FORENSIC-ECB",
                        &format!("{}-ECB", name.to_ascii_uppercase()),
                    ),
            )?;
            text(
                "probes/duration.js",
                include_str!("../../../examples/plugins/pack-forensic-starter/probes/duration.js"),
                "example.forensic",
            )?;
            write(
                at,
                "skills/evidence-review.md",
                include_str!(
                    "../../../examples/plugins/pack-forensic-starter/skills/evidence-review.md"
                ),
            )?;
        }
        Kind::Wasm => {
            text(
                "plugin.toml",
                include_str!("../../../examples/plugins/wasm-ioc-extractor/plugin.toml"),
                "example.wasm-ioc",
            )?;
            write(
                at,
                "hosts.c",
                include_bytes!("../../../examples/plugins/wasm-ioc-extractor/hosts.c"),
            )?;
            write(
                at,
                "plugin.wasm",
                include_bytes!("../../../examples/plugins/wasm-ioc-extractor/plugin.wasm"),
            )?;
        }
    }
    ensure!(!dest.exists(), "目标已被其他操作创建");
    fs::rename(at, &dest)?;
    Ok(dest)
}
