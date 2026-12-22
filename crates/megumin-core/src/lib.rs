//! Shared workspace, plugin registry, lifecycle hooks and audited entry point.
pub mod annotations;
mod explosion;
mod triage;
pub mod settings;
pub mod synergy;
use megumin_plugin_api::*;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    sync::Arc,
    time::Instant,
};
use tokio::sync::{Mutex, broadcast};

#[derive(Default)]
pub struct PluginRegistry {
    entries: indexmap::IndexMap<String, Entry>,
}
struct Entry {
    plugin: Arc<dyn MeguminPlugin>,
    enabled: bool,
}
impl PluginRegistry {
    pub fn register(&mut self, plugin: Arc<dyn MeguminPlugin>) -> Result<()> {
        let info = plugin.manifest();
        ensure!(
            !self.entries.contains_key(&info.id),
            "duplicate plugin {}",
            info.id
        );
        let mut ids: BTreeSet<_> = self
            .entries
            .values()
            .flat_map(|e| e.plugin.tools())
            .map(|t| t.id)
            .collect();
        for t in plugin.tools() {
            ensure!(
                t.plugin_id == info.id && ids.insert(t.id.clone()),
                "invalid or duplicate tool {}",
                t.id
            );
        }
        self.entries.insert(
            info.id,
            Entry {
                enabled: info.enabled,
                plugin,
            },
        );
        Ok(())
    }
    fn enabled(&self) -> Vec<Arc<dyn MeguminPlugin>> {
        self.entries
            .values()
            .filter(|e| e.enabled)
            .map(|e| e.plugin.clone())
            .collect()
    }
}
type Stats = BTreeMap<String, (usize, usize)>;
#[derive(Default)]
struct Workspaces {
    active: Option<String>,
    entries: BTreeMap<String, Arc<WorkspaceState>>,
}
#[derive(Default)]
struct DeviceStreams {
    display: CancellationToken,
    terminal: CancellationToken,
}
pub struct MeguminKernel {
    device_streams: RwLock<DeviceStreams>,
    pub events: Events,
    pub settings: std::sync::OnceLock<settings::SettingsStore>,
    registry: RwLock<PluginRegistry>,
    workspaces: RwLock<Workspaces>,
    mode: RwLock<PermissionMode>,
    log: RwLock<VecDeque<ToolInvocationRecord>>,
    stats: RwLock<Stats>,
    mutation: Mutex<()>,
}
impl Default for MeguminKernel {
    fn default() -> Self {
        Self {
            settings: Default::default(),
            device_streams: Default::default(),
            events: broadcast::channel(512).0,
            registry: Default::default(),
            workspaces: Default::default(),
            mode: Default::default(),
            log: Default::default(),
            stats: Default::default(),
            mutation: Mutex::new(()),
        }
    }
}
impl MeguminKernel {
    pub fn preferences(&self) -> AppSettings {
        self.settings.get().map(|s| s.get()).unwrap_or_default()
    }
    pub fn plugin<T: MeguminPlugin>(&self, id: &str) -> Option<Arc<T>> {
        let entry = self.registry.read().entries.get(id)?.plugin.clone();
        let plugin: Arc<dyn std::any::Any + Send + Sync> = entry;
        plugin.downcast().ok()
    }
    pub fn register(&self, p: Arc<dyn MeguminPlugin>) -> Result<()> {
        self.registry.write().register(p)
    }
    pub fn replace_external(&self, plugins: Vec<Arc<dyn MeguminPlugin>>) -> Result<()> {
        let mut old = self.registry.write();
        let mut next = PluginRegistry::default();
        for (id, e) in &old.entries {
            if e.plugin.manifest().kind == "builtin_rust" {
                next.entries.insert(
                    id.clone(),
                    Entry {
                        plugin: e.plugin.clone(),
                        enabled: e.enabled,
                    },
                );
            }
        }
        for p in plugins {
            let id = p.manifest().id;
            next.register(p)?;
            if let Some(e) = old.entries.get(&id) {
                next.entries.get_mut(&id).unwrap().enabled = e.enabled;
            }
        }
        *old = next;
        Ok(())
    }
    pub fn plugins(&self) -> Vec<PluginInfo> {
        let stats = self.stats.read();
        self.registry
            .read()
            .entries
            .values()
            .map(|e| {
                let p = &e.plugin;
                let mut m = p.manifest();
                m.enabled = e.enabled;
                let tools = p.tools();
                m.tool_count = tools.len();
                m.permissions = tools
                    .iter()
                    .map(|t| t.permission_scope.clone())
                    .collect::<BTreeSet<_>>()
                    .into_iter()
                    .collect();
                m.hooks = p
                    .hook_points()
                    .into_iter()
                    .map(|h| format!("{h:?}"))
                    .collect();
                m.explosion_stages = p.explosion_stages().into_iter().map(|s| s.id).collect();
                if let Some(&(n, total)) = stats.get(&m.id) {
                    m.invocations = n;
                    m.avg_latency_ms = total / n.max(1);
                }
                m
            })
            .collect()
    }
    pub fn toggle(&self, id: &str, enabled: bool) -> Result<PluginInfo> {
        let id = if id == "plugin.crimson-resonance" {
            "plugin.dynamic-instrumentation"
        } else {
            id
        };
        {
            let mut registry = self.registry.write();
            let entry = registry.entries.get_mut(id).context("unknown plugin")?;
            entry.enabled = enabled;
            if !enabled {
                entry.plugin.on_disable();
                if id == "plugin.dynamic-instrumentation" { self.close_device_streams(); }
            }
        }
        self.plugins()
            .into_iter()
            .find(|p| p.id == id)
            .context("plugin reloaded")
    }
    pub fn tools(&self) -> Vec<ToolDescriptor> {
        self.registry
            .read()
            .enabled()
            .iter()
            .flat_map(|p| p.tools())
            .collect()
    }
    pub fn mode(&self) -> PermissionMode {
        *self.mode.read()
    }
    pub fn set_mode(&self, m: PermissionMode) {
        let mut mode = self.mode.write();
        if *mode != m && m == PermissionMode::SafeAudit {
            std::mem::take(&mut self.device_streams.write().terminal).cancel();
        }
        *mode = m;
    }
    pub fn device_stream_lifetime(&self, terminal: bool) -> CancellationToken {
        let streams = self.device_streams.read();
        if terminal {
            streams.terminal.clone()
        } else {
            streams.display.clone()
        }
    }
    pub fn close_device_streams(&self) {
        let old = std::mem::take(&mut *self.device_streams.write());
        old.display.cancel();
        old.terminal.cancel();
    }
    pub fn active(&self) -> Option<Arc<WorkspaceState>> {
        let w = self.workspaces.read();
        w.active.as_ref().and_then(|id| w.entries.get(id)).cloned()
    }
    pub fn workspace(&self, id: &str) -> Option<Arc<WorkspaceState>> {
        self.workspaces.read().entries.get(id).cloned()
    }
    pub fn open_workspaces(&self) -> Vec<Value> {
        let ws=self.workspaces.read();
        let mut rows=ws.entries.values().map(|w|{
            let s=w.snapshot.read();
            let icon=s.summary.icon_path.as_ref().map(|_|format!("/api/workspaces/{}/icon",s.id));
            json!({"id":s.id,"fileName":s.file_name,"packageName":s.summary.package_name,
                "appName":s.summary.app_name,"iconUrl":icon,"riskLevel":s.explosion.as_ref().map(|r|&r.risk_level),
                "loadedAt":s.loaded_at,"active":ws.active.as_deref()==Some(&s.id)})
        }).collect::<Vec<_>>();
        rows.sort_by(|a,b|a["loadedAt"].as_str().cmp(&b["loadedAt"].as_str()).then(a["id"].as_str().cmp(&b["id"].as_str())));
        rows
    }
    pub async fn activate_workspace(&self,id:&str) -> Result<WorkspaceSnapshot> {
        let _guard=self.mutation.lock().await;
        let mut ws=self.workspaces.write();
        let state=ws.entries.get(id).context("未知工作区")?.clone();
        ws.active=Some(id.into());
        Ok(state.snapshot.read().clone())
    }
    pub async fn close_workspace(&self,id:&str) -> Result<Option<WorkspaceSnapshot>> {
        let _guard=self.mutation.lock().await;
        let mut ws=self.workspaces.write();
        ws.entries.remove(id).context("未知工作区")?.lifetime.cancel();
        if ws.active.as_deref()==Some(id) {ws.active=ws.entries.iter().max_by_key(|(_,w)|w.snapshot.read().loaded_at.clone()).map(|(id,_)|id.clone());}
        Ok(ws.active.as_ref().and_then(|k|ws.entries.get(k)).map(|w|w.snapshot.read().clone()))
    }
    pub fn context_for(&self, active: Option<Arc<WorkspaceState>>) -> ToolContext {
        let hooks = self.registry.read().enabled();
        let mut ext = Extensions::default();
        for p in &hooks {
            let e = p.extensions();
            ext.rules.extend(e.rules);
            ext.skills.extend(e.skills);
            ext.probes.extend(e.probes);
        }
        let cancel = active.as_ref().map(|w| w.lifetime.child_token()).unwrap_or_default();
        ToolContext {
            settings: Arc::new(self.preferences()),
            active,
            events: self.events.clone(),
            cancel,
            hooks,
            extensions: Arc::new(ext),
        }
    }
    pub fn context(&self) -> ToolContext {
        self.context_for(self.active())
    }
    pub fn allowed(&self, source: ToolCallSource, t: &ToolDescriptor) -> bool {
        if t.id == "static.annotate" && matches!(source, ToolCallSource::Ui | ToolCallSource::Cli) {
            return true;
        }
        if matches!(
            t.id.as_str(),
            "dynamic.detach" | "traffic.stop_proxy" | "synergy.stop"
        ) && matches!(source, ToolCallSource::Ui | ToolCallSource::Cli)
        {
            return true;
        }
        if source==ToolCallSource::ExplosionDag && self.preferences().analysis.include_quick_dynamic &&
            self.mode()!=PermissionMode::SafeAudit && matches!(t.id.as_str(),"emulator.quick_launch"|"emulator.app_action"|"dynamic.attach"|"dynamic.detach"|"dynamic.deploy_probe"|"traffic.start_proxy"|"traffic.stop_proxy"){
            return true;
        }
        match t.permission_scope.as_str() {
            "ReadStatic" | "DynamicObserve" => true,
            "DynamicInstrument" | "WriteAnnotation" | "Network" | "FilesystemRead" => {
                match self.mode() {
                    PermissionMode::SafeAudit => false,
                    PermissionMode::Interactive => {
                        matches!(source, ToolCallSource::Ui | ToolCallSource::Cli)
                    }
                    PermissionMode::Autonomous => {
                        t.permission_scope != "DynamicInstrument"
                            || matches!(source, ToolCallSource::Ui | ToolCallSource::Cli)
                    }
                }
            }
            _ => false,
        }
    }
    pub async fn invoke(
        &self,
        source: ToolCallSource,
        tool_id: &str,
        args: Value,
    ) -> ToolInvocationRecord {
        self.invoke_with(&self.context(), source, tool_id, args)
            .await
    }
    pub async fn invoke_with(
        &self,
        ctx: &ToolContext,
        source: ToolCallSource,
        tool_id: &str,
        args: Value,
    ) -> ToolInvocationRecord {
        let start = Instant::now();
        let found = self.registry.read().entries.values().find_map(|e| {
            e.plugin
                .tools()
                .into_iter()
                .find(|t| t.id == tool_id)
                .map(|t| (e.plugin.clone(), e.enabled, t))
        });
        let plugin_id = found
            .as_ref()
            .map_or("", |(_, _, t)| t.plugin_id.as_str())
            .to_owned();
        let result = async {
            ensure!(!ctx.cancel.is_cancelled(), "tool call cancelled");
            let (p, enabled, t) = found.context("unknown tool")?;
            ensure!(enabled, "plugin disabled");
            if ctx.active.as_ref().is_some_and(|w| w.snapshot.read().standalone_dex()) {
                ensure!(matches!(t.permission_scope.as_str(),"ReadStatic"|"WriteAnnotation")
                    && !tool_id.starts_with("apk.") && !tool_id.starts_with("elf.") && !tool_id.starts_with("rules.") && tool_id!="static.resources"
                    || matches!(tool_id, "dynamic.detach" | "traffic.stop_proxy" | "synergy.stop"),
                    "独立 DEX 没有可安装应用、清单和资源，仅支持静态代码工具");
            }
            ensure!(
                self.allowed(source, &t),
                "permission denied for {}",
                t.permission_scope
            );
            let mut input = args.clone();
            ctx.hook(HookPoint::PreToolCall, &mut input)?;
            validate(&input, &t.input_schema)?;
            let decomp = matches!(tool_id, "dex.decompile_class" | "dex.disassemble_smali");
            if decomp {
                ctx.hook(HookPoint::PreDecompile, &mut input)?;
            }
            let mut data = p.invoke_tool(tool_id, input, ctx).await?;
            if decomp {
                ctx.hook(HookPoint::PostDecompile, &mut data)?;
            }
            ctx.hook(HookPoint::PostToolCall, &mut data)?;
            Ok(data)
        }
        .await;
        self.record(source, &plugin_id, tool_id, args, start, result)
    }
    fn record(
        &self,
        source: ToolCallSource,
        plugin: &str,
        tool: &str,
        mut args: Value,
        start: Instant,
        r: Result<Value>,
    ) -> ToolInvocationRecord {
        let ms = start.elapsed().as_millis() as usize;
        let (ok, summary, data) = match r {
            Ok(v) => (
                true,
                match &v {
                    Value::Array(a) => format!("{} results", a.len()),
                    Value::String(s) => s.chars().take(240).collect(),
                    _ => format!("{tool} completed"),
                },
                Some(v),
            ),
            Err(e) => (false, format!("{e:#}"), None),
        };
        redact(&mut args);
        let mut rec = ToolInvocationRecord {
            id: id("inv"),
            tool_id: tool.into(),
            plugin_id: plugin.into(),
            source,
            timestamp: now(),
            duration_ms: ms,
            ok,
            args,
            summary,
            data: None,
        };
        let audit = rec.clone();
        rec.data = data;
        {
            let mut log = self.log.write();
            log.push_front(audit.clone());
            log.truncate(200);
        }
        {
            let mut stats = self.stats.write();
            let s = stats.entry(plugin.into()).or_default();
            s.0 += 1;
            s.1 += ms;
        }
        emit(&self.events, "tool.invoked", json!(audit));
        rec
    }
    pub fn invocations(&self, n: usize) -> Vec<ToolInvocationRecord> {
        self.log.read().iter().take(n).cloned().collect()
    }
    pub async fn load(&self, name: &str, bytes: Vec<u8>) -> Result<WorkspaceSnapshot> {
        let _guard = self.mutation.lock().await;
        let meta = WorkspaceSnapshot {
            id: id("ws"),
            file_name: name.into(),
            file_size_bytes: bytes.len(),
            sha256: format!("{:x}", Sha256::digest(&bytes)),
            loaded_at: now(),
            ..Default::default()
        };
        let w = Arc::new(WorkspaceState::new(bytes.into(), meta));
        if let Some(s) = self.settings.get() {
            let legacy = s.directory().join("annotations");
            let storage = self.preferences().storage;
            let folder = if storage.workspaces_dir.is_empty() && storage.base_dir.is_empty() {legacy.clone()}
                else { storage.resolve("workspacesDir", &settings::data_dir())?.join("annotations") };
            let file = format!("{}.json", w.snapshot.read().sha256);
            let path = folder.join(&file);
            if path != legacy.join(&file) && !path.exists() && legacy.join(&file).is_file() {
                std::fs::create_dir_all(&folder)?;
                std::fs::copy(legacy.join(file), &path)?;
            }
            w.put(annotations::AnnotationStore::open(path)?);
        }
        let ctx = self.context_for(Some(w.clone()));
        ctx.hook(HookPoint::PreWorkspaceLoad, &mut json!({"fileName":name}))?;
        let report = explosion::execute(self, &ctx, false, false).await?;
        if report.status != "completed" && w.snapshot.read().standalone_dex() {
            let cause=report.stages.iter().find(|s|s.status=="failed").map(|s|s.summary.as_str()).unwrap_or("索引未完成");
            bail!("无法打开独立 DEX。{}",cause);
        }
        ensure!(report.status == "completed", "{}", report.executive_summary);
        let snap = w.snapshot.read().clone();
        ensure!(
            if snap.standalone_dex() {
                snap.files.len() == 1 && snap.files[0].kind == "dex"
                    && report.stages.iter().any(|s| s.id == "stage.dex_index" && s.status == "completed")
            } else {
                !snap.summary.package_name.is_empty()
            },
            "manifest not decoded"
        );
        ctx.hook(HookPoint::PostWorkspaceLoad, &mut json!({"id":snap.id}))?;
        {
            let mut ws = self.workspaces.write();
            ws.active = Some(snap.id.clone());
            ws.entries.insert(snap.id.clone(), w);
        }
        emit(&self.events, "workspace.updated", json!({"id":snap.id}));
        Ok(snap)
    }
    pub async fn explosion(&self, ai: bool) -> Result<ExplosionReport> {
        let _guard = self.mutation.lock().await;
        let orig = self.active().context("load an APK first")?;
        ensure!(!orig.snapshot.read().standalone_dex(), "独立 DEX 仅支持静态代码阅读与搜索");
        let meta = {
            let s = orig.snapshot.read();
            WorkspaceSnapshot {
                id: s.id.clone(),
                file_name: s.file_name.clone(),
                file_size_bytes: s.file_size_bytes,
                sha256: s.sha256.clone(),
                loaded_at: s.loaded_at.clone(),
                ..Default::default()
            }
        };
        let mut state = WorkspaceState::new(orig.bytes.clone(),meta);
        state.lifetime = orig.lifetime.clone();
        let fresh = Arc::new(state);
        if let Ok(store) = orig.get::<annotations::AnnotationStore>() {
            fresh.put_arc(store);
        }
        let ctx = self.context_for(Some(fresh.clone()));
        let report = explosion::execute(self, &ctx, ai, true).await?;
        if report.status == "completed" {
            let key = {
                let mut s = fresh.snapshot.write();
                s.explosion = Some(report.clone());
                s.id.clone()
            };
            self.workspaces.write().entries.insert(key, fresh);
        } else {
            orig.snapshot.write().explosion = Some(report.clone());
        }
        emit(
            &self.events,
            "workspace.updated",
            json!({"id":orig.snapshot.read().id}),
        );
        Ok(report)
    }
}
fn redact(v: &mut Value) {
    match v {
        Value::Object(m) => {
            for (k, v) in m {
                if ["databasebase64", "apikey", "authorization", "password", "customscript", "upstreamproxy", "httpproxy"]
                    .contains(&k.to_ascii_lowercase().as_str())
                {
                    *v = json!("[redacted]");
                } else {
                    redact(v)
                }
            }
        }
        Value::Array(a) => a.iter_mut().for_each(redact),
        _ => (),
    }
}
fn validate(v: &Value, s: &Value) -> Result<()> {
    let obj = v.as_object().context("tool arguments must be an object")?;
    for key in s["required"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        ensure!(obj.contains_key(key), "missing argument {key}");
    }
    for (k, v) in obj {
        let prop = &s["properties"][k];
        ensure!(
            !prop.is_null() || s["additionalProperties"] != false,
            "unknown argument {k}"
        );
        let check = |t: &str| match t {
            "string" => v.is_string(),
            "boolean" => v.is_boolean(),
            "integer" => v.is_u64() || v.is_i64(),
            "object" => v.is_object(),
            "null" => v.is_null(),
            "array" => v.is_array(),
            "number" => v.is_number(),
            _ => true,
        };
        let ok = match &prop["type"] {
            Value::String(t) => check(t),
            Value::Array(a) => a.iter().filter_map(Value::as_str).any(check),
            _ => true,
        };
        ensure!(ok, "invalid type for {k}");
    }
    Ok(())
}
