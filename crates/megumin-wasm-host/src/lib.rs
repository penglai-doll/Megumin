//! External packs contribute read-only rules, prompts, telemetry filters and sandboxed tools.
use megumin_plugin_api::*;
use serde::Deserialize;
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};
#[cfg(feature = "wasm-runtime")]
mod runtime;
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    id: String,
    name: String,
    version: String,
    kind: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    author: String,
    #[serde(default = "enabled")]
    enabled: bool,
    #[serde(default)]
    tools: Vec<Decl>,
    #[serde(default, alias = "module")]
    wasm: Option<String>,
}
fn enabled() -> bool {
    true
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Decl {
    id: String,
    description: String,
    #[serde(default = "schema")]
    input_schema: Value,
}
fn schema() -> Value {
    json!({"type":"object","properties":{}})
}
pub fn directories() -> Vec<PathBuf> {
    let mut dirs = vec![];
    if let Some(d) = directories::ProjectDirs::from("", "", "Megumin") {
        dirs.push(d.config_dir().join("plugins"))
    }
    if let Some(d) = directories::BaseDirs::new() {
        dirs.push(d.home_dir().join(".megumin").join("plugins"));
        dirs.push(d.config_dir().join("megumin").join("plugins"));
    }
    if let Ok(dir) = std::env::current_dir() {
        dirs.push(dir.join("plugins"));
    }
    dirs
}
fn local(root: &Path, path: &Path, max: u64) -> Result<Vec<u8>> {
    let p = path.canonicalize()?;
    ensure!(
        p.starts_with(root) && p.is_file(),
        "plugin member outside its directory"
    );
    ensure!(fs::metadata(&p)?.len() <= max, "plugin member too large");
    Ok(fs::read(p)?)
}
fn text(root: &Path, p: &Path) -> Result<String> {
    Ok(String::from_utf8(local(root, p, 2 * 1024 * 1024)?)?)
}
fn members(root: &Path, kind: &str) -> Result<Vec<PathBuf>> {
    let dir = root.join(kind);
    if !dir.exists() {
        return Ok(vec![]);
    }
    ensure!(
        dir.canonicalize()?.starts_with(root),
        "invalid pack directory"
    );
    let mut v = fs::read_dir(dir)?
        .map(|e| Ok(e?.path()))
        .collect::<Result<Vec<_>>>()?;
    v.sort();
    Ok(v)
}
fn valid_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 72
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}
fn validate_abi(bytes: &[u8]) -> Result<()> {
    use wasmparser::{
        ExternalKind, Parser, Payload,
        ValType::{I32, I64},
        Validator,
    };
    Validator::new().validate_all(bytes)?;
    let mut types = vec![];
    let mut functions = vec![];
    let mut memories = vec![];
    let mut exports = std::collections::BTreeMap::new();
    for payload in Parser::new(0).parse_all(bytes) {
        match payload? {
            Payload::TypeSection(s) => {
                for f in s.into_iter_err_on_gc_types() {
                    types.push(f?);
                }
            }
            Payload::ImportSection(s) => {
                ensure!(s.count() == 0, "sandbox module must be self-contained")
            }
            Payload::FunctionSection(s) => {
                for t in s {
                    functions.push(t?);
                }
            }
            Payload::MemorySection(s) => {
                for m in s {
                    memories.push(m?);
                }
            }
            Payload::ExportSection(s) => {
                for e in s {
                    let e = e?;
                    exports.insert(e.name, (e.kind, e.index));
                }
            }
            _ => (),
        }
    }
    ensure!(
        exports.get("memory") == Some(&(ExternalKind::Memory, 0)) && memories.len() == 1,
        "WASM ABI requires one exported memory"
    );
    let mem = memories[0];
    ensure!(
        !mem.memory64 && !mem.shared && mem.page_size_log2.is_none() && mem.initial <= 512,
        "unsupported WASM memory"
    );
    for (name, params, results) in [
        ("alloc", &[I32][..], &[I32][..]),
        ("invoke", &[I32, I32][..], &[I64][..]),
    ] {
        let (kind, idx) = exports
            .get(name)
            .with_context(|| format!("missing WASM ABI export {name}"))?;
        ensure!(*kind == ExternalKind::Func, "{name} must be a function");
        let ty = functions
            .get(*idx as usize)
            .and_then(|i| types.get(*i as usize))
            .context("invalid function index")?;
        ensure!(
            ty.params() == params && ty.results() == results,
            "invalid WASM ABI signature for {name}"
        );
    }
    Ok(())
}
struct Pack {
    manifest: Manifest,
    ext: Extensions,
    module: Option<Arc<[u8]>>,
}
impl Pack {
    fn load(dir: &Path) -> Result<Self> {
        let root = dir.canonicalize()?;
        let manifest: Manifest = toml::from_str(&text(&root, &root.join("plugin.toml"))?)?;
        ensure!(
            valid_id(&manifest.id) && matches!(manifest.kind.as_str(), "wasm" | "declarative_pack"),
            "invalid plugin id or kind"
        );
        let mut ext = Extensions::default();
        for path in members(&root, "rules")? {
            let v: Value = match path.extension().and_then(|s| s.to_str()) {
                Some("toml") => json!(toml::from_str::<toml::Value>(&text(&root, &path)?)?),
                Some("json") => serde_json::from_str(&text(&root, &path)?)?,
                _ => continue,
            };
            for item in v
                .get("rules")
                .unwrap_or(&v)
                .as_array()
                .cloned()
                .unwrap_or_else(|| vec![v])
            {
                let rule: Rule = serde_json::from_value(item)?;
                megumin_rules::validate_rule(&rule)?;
                ext.rules.push(rule);
            }
        }
        for path in members(&root, "skills")? {
            if path.extension().and_then(|e| e.to_str()) == Some("md") {
                let prompt = text(&root, &path)?;
                let name = path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .context("invalid skill name")?;
                ext.skills.push(Skill {
                    name: name.into(),
                    description: prompt
                        .lines()
                        .next()
                        .unwrap_or(name)
                        .trim_start_matches('#')
                        .trim()
                        .into(),
                    text: prompt,
                });
            }
        }
        for path in members(&root, "probes")? {
            if !matches!(
                path.extension().and_then(|e| e.to_str()),
                Some("js" | "json")
            ) {
                continue;
            }
            let script = text(&root, &path)?;
            let source = script
                .trim()
                .strip_prefix("export default ")
                .unwrap_or(script.trim())
                .trim_end_matches(';')
                .trim();
            let v: Value =
                serde_json::from_str(source).context("a probe exports a JSON telemetry filter")?;
            let cat = string_arg(&v, "category")?;
            ensure!(
                matches!(
                    cat,
                    "lifecycle" | "network" | "crypto" | "storage" | "trace"
                ),
                "unknown telemetry category"
            );
            let id = string_arg(&v, "id")?;
            ensure!(
                valid_id(id) && !id.starts_with("probe."),
                "external probe IDs must be namespaced"
            );
            ext.probes.push(ProbeTemplate {
                id: id.into(),
                category: cat.into(),
                name: v["name"].as_str().unwrap_or(id).into(),
                description: v["description"].as_str().unwrap_or("").into(),
                plugin_id: manifest.id.clone(),
                default_enabled: false,
                script_preview: script,
            });
        }
        let module = if manifest.kind == "wasm" {
            let bytes = local(
                &root,
                &root.join(manifest.wasm.as_deref().unwrap_or("plugin.wasm")),
                16 * 1024 * 1024,
            )?;
            validate_abi(&bytes)?;
            Some(Arc::from(bytes))
        } else {
            ensure!(
                manifest.tools.is_empty(),
                "executable tools require a WASM module"
            );
            None
        };
        for t in &manifest.tools {
            ensure!(
                valid_id(&t.id) && t.input_schema["type"] == "object",
                "invalid WASM tool schema"
            );
        }
        Ok(Self {
            manifest,
            ext,
            module,
        })
    }
}
#[async_trait]
impl MeguminPlugin for Pack {
    fn manifest(&self) -> PluginManifest {
        let m = &self.manifest;
        PluginInfo {
            id: m.id.clone(),
            name: m.name.clone(),
            version: m.version.clone(),
            kind: m.kind.clone(),
            description: m.description.clone(),
            author: m.author.clone(),
            enabled: m.enabled,
            ..Default::default()
        }
    }
    fn extensions(&self) -> Extensions {
        self.ext.clone()
    }
    fn tools(&self) -> Vec<ToolDescriptor> {
        let mut out = self
            .manifest
            .tools
            .iter()
            .map(|d| {
                let mut t = tool(
                    &self.manifest.id,
                    &d.id,
                    &d.description,
                    "static",
                    "ReadStatic",
                    json!({}),
                    &[],
                );
                t.input_schema = d.input_schema.clone();
                t
            })
            .collect::<Vec<_>>();
        if !self.ext.rules.is_empty() {
            out.push(tool(
                &self.manifest.id,
                &format!("{}.rules", self.manifest.id),
                "List pack rule definitions",
                "audit",
                "ReadStatic",
                json!({}),
                &[],
            ))
        }
        out
    }
    async fn invoke_tool(&self, id: &str, args: Value, ctx: &ToolContext) -> Result<Value> {
        if id == format!("{}.rules", self.manifest.id) {
            return json_value(&self.ext.rules);
        }
        let module = self.module.as_ref().context("missing WASM module")?;
        #[cfg(feature = "wasm-runtime")]
        {
            let module = module.clone();
            let input = serde_json::to_vec(&json!({"tool":id,"args":args}))?;
            let limits = ctx.settings.plugins.clone();
            tokio::task::spawn_blocking(move || runtime::invoke(&module, &input, &limits)).await?
        }
        #[cfg(not(feature = "wasm-runtime"))]
        {
            let _ = (args, module, ctx);
            bail!("module validated; enable wasm-runtime to execute it")
        }
    }
}
pub fn reload_external_plugins(dirs: &[PathBuf]) -> Result<Vec<Arc<dyn MeguminPlugin>>> {
    let mut found = BTreeSet::new();
    let mut plugins = vec![];
    for dir in dirs {
        if !dir.is_dir() {
            continue;
        }
        let root = dir.canonicalize()?;
        for entry in fs::read_dir(&root)? {
            let path = entry?.path();
            if !path.join("plugin.toml").is_file() {
                continue;
            }
            let path = path.canonicalize()?;
            ensure!(path.starts_with(&root), "pack outside plugin root");
            found.insert(path);
        }
    }
    for path in found {
        plugins.push(
            Arc::new(Pack::load(&path).with_context(|| path.display().to_string())?)
                as Arc<dyn MeguminPlugin>,
        );
    }
    Ok(plugins)
}
