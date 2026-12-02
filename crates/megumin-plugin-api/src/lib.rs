mod protocol;
mod settings;
pub use anyhow::{Context, Result, anyhow, bail, ensure};
pub use async_trait::async_trait;
pub use parking_lot::RwLock;
pub use protocol::*;
use serde::{Deserialize, Serialize};
pub use serde_json::{Value, json};
pub use settings::*;
use std::{
    any::{Any, TypeId},
    collections::{BTreeMap, HashMap},
    sync::Arc,
};
use tokio::sync::broadcast;
pub use tokio_util::sync::CancellationToken;

pub fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}
pub fn id(prefix: &str) -> String {
    format!("{prefix}_{}", uuid::Uuid::new_v4().simple())
}
#[derive(Clone, Debug, Serialize)]
pub struct KernelEvent {
    #[serde(rename = "type")]
    pub kind: String,
    pub timestamp: String,
    pub payload: Value,
}
pub type Events = broadcast::Sender<KernelEvent>;
pub fn emit(events: &Events, kind: &str, payload: Value) {
    let _ = events.send(KernelEvent {
        kind: kind.into(),
        timestamp: now(),
        payload,
    });
}
pub struct WorkspaceState {
    pub lifetime: CancellationToken,
    pub bytes: Arc<[u8]>,
    pub snapshot: RwLock<WorkspaceSnapshot>,
    artifacts: RwLock<HashMap<TypeId, Arc<dyn Any + Send + Sync>>>,
}
impl WorkspaceState {
    pub fn new(bytes: Arc<[u8]>, snapshot: WorkspaceSnapshot) -> Self {
        Self {
            bytes,
            snapshot: RwLock::new(snapshot),
            lifetime: CancellationToken::new(),
            artifacts: Default::default(),
        }
    }
    pub fn put<T: Any + Send + Sync>(&self, value: T) {
        self.artifacts
            .write()
            .insert(TypeId::of::<T>(), Arc::new(value));
    }
    pub fn put_arc<T: Any + Send + Sync>(&self, v: Arc<T>) {
        self.artifacts.write().insert(TypeId::of::<T>(), v);
    }
    pub fn get_or_default<T: Default + Any + Send + Sync>(&self) -> Arc<T> {
        let mut artifacts = self.artifacts.write();
        artifacts.entry(TypeId::of::<T>()).or_insert_with(|| Arc::new(T::default()))
            .clone().downcast::<T>().expect("artifact TypeId matches its concrete type")
    }
    pub fn get<T: Any + Send + Sync>(&self) -> Result<Arc<T>> {
        self.artifacts
            .read()
            .get(&TypeId::of::<T>())
            .cloned()
            .and_then(|a| a.downcast().ok())
            .with_context(|| format!("artifact unavailable: {}", std::any::type_name::<T>()))
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Skill {
    pub name: String,
    pub description: String,
    pub text: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    pub id: String,
    pub title: String,
    pub category: String,
    pub severity: String,
    pub pattern: String,
    pub remediation: String,
}
#[derive(Default, Clone)]
pub struct Extensions {
    pub rules: Vec<Rule>,
    pub probes: Vec<ProbeTemplate>,
    pub skills: Vec<Skill>,
}
#[derive(Default)]
pub struct NativeDeclarations(pub BTreeMap<String, Vec<Value>>);
#[derive(Default, Clone)]
pub struct CodeEvidence {
    /// Resolved method or field target, source descriptor, method and Dalvik PC.
    pub calls: Vec<Reference>,
    pub fields: Vec<Reference>,
    pub observations: Vec<(Reference, Value)>,
}
#[derive(Clone)]
pub struct Reference {
    pub kind: &'static str,
    pub target: String,
    pub owner: String,
    pub method: String,
    pub signature: String,
    pub pc: Option<u32>,
}
#[derive(Clone)]
pub struct ToolContext {
    pub settings: Arc<AppSettings>,
    pub active: Option<Arc<WorkspaceState>>,
    pub events: Events,
    pub cancel: CancellationToken,
    pub hooks: Vec<Arc<dyn MeguminPlugin>>,
    pub extensions: Arc<Extensions>,
}
impl ToolContext {
    pub fn workspace(&self) -> Result<&WorkspaceState> {
        self.active.as_deref().context("load an APK first")
    }
    pub fn hook(&self, at: HookPoint, payload: &mut Value) -> Result<()> {
        for p in &self.hooks {
            if p.hook_points().contains(&at) {
                p.on_hook(at, payload, self)?;
            }
        }
        Ok(())
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HookPoint {
    PreWorkspaceLoad,
    PostWorkspaceLoad,
    PreDecompile,
    PostDecompile,
    OnFindingCreated,
    OnDynamicEvent,
    PreToolCall,
    PostToolCall,
}
#[derive(Clone)]
pub struct ExplosionStageSpec {
    pub id: String,
    pub name: String,
    pub chant: String,
    pub plugin_id: String,
    pub depends_on: Vec<String>,
}
pub fn stage(
    plugin: &str,
    id: &str,
    name: &str,
    chant: &str,
    depends: &[&str],
) -> ExplosionStageSpec {
    ExplosionStageSpec {
        id: id.into(),
        name: name.into(),
        chant: chant.into(),
        plugin_id: plugin.into(),
        depends_on: depends.iter().map(|s| s.to_string()).collect(),
    }
}
pub type PluginManifest = PluginInfo;
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolResult {
    pub ok: bool,
    pub data: Value,
    pub summary: String,
    pub duration_ms: usize,
    pub artifacts: Vec<String>,
}
pub type StageOutput = String;
#[async_trait]
pub trait MeguminPlugin: Any + Send + Sync {
    fn manifest(&self) -> PluginManifest;
    fn tools(&self) -> Vec<ToolDescriptor>;
    async fn invoke_tool(&self, tool: &str, args: Value, ctx: &ToolContext) -> Result<Value>;
    fn explosion_stages(&self) -> Vec<ExplosionStageSpec> {
        vec![]
    }
    fn run_explosion_stage(&self, id: &str, _: &ToolContext) -> Result<StageOutput> {
        bail!("unknown stage {id}")
    }
    fn hook_points(&self) -> Vec<HookPoint> {
        vec![]
    }
    fn on_hook(&self, _: HookPoint, _: &mut Value, _: &ToolContext) -> Result<()> {
        Ok(())
    }
    fn extensions(&self) -> Extensions {
        Extensions::default()
    }
    fn on_disable(&self) {}
}
pub fn builtin(id: &str, name: &str, desc: &str) -> PluginInfo {
    PluginInfo {
        id: id.into(),
        name: name.into(),
        description: desc.into(),
        author: "MEGUMIN".into(),
        version: env!("CARGO_PKG_VERSION").into(),
        kind: "builtin_rust".into(),
        enabled: true,
        ..Default::default()
    }
}
pub fn tool(
    plugin: &str,
    id: &str,
    description: &str,
    category: &str,
    scope: &str,
    props: Value,
    required: &[&str],
) -> ToolDescriptor {
    ToolDescriptor {
        id: id.into(),
        name: id.into(),
        plugin_id: plugin.into(),
        description: description.into(),
        category: category.into(),
        permission_scope: scope.into(),
        read_only: matches!(scope, "ReadStatic" | "DynamicObserve"),
        input_schema: json!({"type":"object","properties":props,"required":required,"additionalProperties":false}),
    }
}
pub fn string_arg<'a>(args: &'a Value, key: &str) -> Result<&'a str> {
    args[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .with_context(|| format!("missing string argument {key}"))
}
pub fn limit(args: &Value, default: usize) -> usize {
    args["limit"]
        .as_u64()
        .map_or(default, |n| n.min(10000) as usize)
}
pub fn json_value(v: impl Serialize) -> Result<Value> {
    Ok(serde_json::to_value(v)?)
}
pub fn counts(findings: &[SecurityFinding]) -> BTreeMap<String, usize> {
    let mut counts: BTreeMap<_, _> = ["critical", "high", "medium", "low", "info"]
        .map(|s| (s.to_owned(), 0))
        .into();
    for f in findings {
        if let Some(n) = counts.get_mut(&f.severity) {
            *n += 1;
        }
    }
    counts
}
