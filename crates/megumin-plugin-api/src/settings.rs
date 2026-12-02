use crate::{PermissionMode, Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

macro_rules! group {
    ($name:ident { $($(#[$attr:meta])* $field:ident: $ty:ty),* $(,)? }) => {
        #[derive(Clone, Debug, Serialize, Deserialize)]
        #[serde(rename_all = "camelCase")]
        pub struct $name { $($(#[$attr])* pub $field: $ty),* }
    };
}
group!(Appearance {
    #[serde(default = "default_experience")] experience: String,
    #[serde(default)] onboarding_completed: bool,
    chuunibyou: bool,
    theme: String,
    illustration: String,
    motion: String
});
group!(Editor {
    ui_font: String,
    scale: u16,
    code_font: String,
    code_size: u8,
    line_height: f32,
    ligatures: bool,
    view: String,
    line_numbers: String
});
group!(AiEndpoint {
    provider: String,
    base_url: String,
    model: String,
    temperature: f64,
    max_tokens: u32
});
group!(Agent {
    max_tool_rounds: usize,
    permission_mode: PermissionMode,
    system_prompt: String,
    include_context: bool,
    mcp_enabled: bool,
    mcp_port: u16
});
group!(PluginSettings { directories: Vec<String>, excluded_packages: Vec<String>, memory_mb: u32, timeout_ms: u64, #[serde(default)] disabled: Vec<String> });
group!(RuntimeSettings {
    #[serde(default = "default_cores")] emulator_cores: u8,
    #[serde(default = "default_memory")] emulator_memory_mb: u32,
    #[serde(default = "default_gpu")] emulator_gpu: String,
    #[serde(default = "default_screen_size")] screen_max_size: u32,
    #[serde(default = "default_bitrate")] screen_bitrate_mbps: u8,
    #[serde(default = "default_screen_mode")] screen_mode: String, sdk_path: String, adb_path: String, devices: Vec<String>, proxy_port: u16, sandbox_dir: String, #[serde(default = "default_panes")] panes: Vec<String>, #[serde(default)] vertical: bool });
fn default_cores() -> u8 { 4 }
fn default_memory() -> u32 { 4096 }
fn default_gpu() -> String { "auto".into() }
fn default_screen_size() -> u32 { 720 }
fn default_bitrate() -> u8 { 4 }
impl RuntimeSettings {
    pub fn valid_gpu(gpu: &str) -> bool {
        matches!(gpu, "auto" | "host" | "angle_indirect" | "swiftshader_indirect")
    }
}
fn default_screen_mode() -> String { "h264".into() }
fn default_panes() -> Vec<String> {
    vec!["probe".into(), "traffic".into()]
}
fn default_experience() -> String { "simple".into() }

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all="camelCase", default)]
pub struct StorageSettings {
    pub base_dir: String, pub workspaces_dir: String, pub exports_dir: String,
    pub scripts_dir: String, pub plugins_dir: String, pub sandbox_dir: String,
}
impl StorageSettings {
    pub fn resolve(&self, key: &str, default_base: &std::path::Path) -> Result<std::path::PathBuf> {
        let root = if self.base_dir.is_empty() {default_base.to_owned()} else {self.base_dir.clone().into()};
        let (value,name) = match key {
            "baseDir" => return Ok(root),
            "workspacesDir" => (&self.workspaces_dir,"workspaces"), "exportsDir" => (&self.exports_dir,"exports"),
            "scriptsDir" => (&self.scripts_dir,"scripts"), "pluginsDir" => (&self.plugins_dir,"plugins"),
            "sandboxDir" => (&self.sandbox_dir,"sandbox"), _ => crate::bail!("未知存储目录"),
        };
        Ok(if value.is_empty() {root.join(name)} else {value.into()})
    }
}
group!(AnalysisSettings { include_quick_dynamic: bool, dynamic_timeout_sec: u64, dynamic_auto_install: bool, dynamic_capture_traffic: bool, dynamic_default_probes: Vec<String> });
impl Default for AnalysisSettings {
    fn default() -> Self { serde_json::from_value(serde_json::from_str::<serde_json::Value>(include_str!("../../../shared/settings-defaults.json")).unwrap()["analysis"].clone()).unwrap() }
}
group!(AppSettings { #[serde(default)] storage: StorageSettings, #[serde(default)] analysis: AnalysisSettings, appearance: Appearance, editor: Editor, ai: AiEndpoint, agent: Agent, plugins: PluginSettings, runtime: RuntimeSettings, layout: BTreeMap<String, serde_json::Value> });

impl Default for AppSettings {
    fn default() -> Self {
        serde_json::from_str(include_str!("../../../shared/settings-defaults.json"))
            .expect("checked-in defaults")
    }
}
impl AppSettings {
    pub fn validate(&self) -> Result<()> {
        ensure!(matches!(self.runtime.screen_mode.as_str(), "h264" | "mjpeg" | "png"), "未知投屏模式");
        ensure!(
            self.plugins.disabled.len() <= 256
                && (1..=3).contains(&self.runtime.panes.len())
                && self.runtime.panes.iter().all(|s| [
                    "probe", "traffic", "logs", "storage", "modules", "source", "timeline"
                ]
                .contains(&s.as_str())),
            "invalid workbench panels"
        );
        for dir in [&self.storage.base_dir,&self.storage.workspaces_dir,&self.storage.exports_dir,&self.storage.scripts_dir,&self.storage.plugins_dir,&self.storage.sandbox_dir] {
            ensure!(dir.is_empty() || (std::path::Path::new(dir).is_absolute() && !dir.contains('\0')), "请选择绝对目录");
        }
        ensure!((1..=300).contains(&self.analysis.dynamic_timeout_sec), "动态采样时间须为 1 至 300 秒");
        let runtime = &self.runtime;
        ensure!((1..=16).contains(&runtime.emulator_cores), "模拟器核心数须为 1 至 16");
        ensure!((1024..=32768).contains(&runtime.emulator_memory_mb), "模拟器内存须为 1024 至 32768 MB");
        ensure!(RuntimeSettings::valid_gpu(&runtime.emulator_gpu), "未知 GPU 模式");
        ensure!(matches!(runtime.screen_max_size, 0 | 480 | 720 | 1080 | 1440), "不支持的投屏尺寸");
        ensure!((1..=16).contains(&runtime.screen_bitrate_mbps), "投屏码率须为 1 至 16 Mbps");
        let a = &self.appearance;
        ensure!(matches!(a.experience.as_str(), "simple" | "expert"), "未知交互模式");
        let e = &self.editor;
        ensure!(
            ["obsidian", "slate", "light", "contrast"].contains(&a.theme.as_str())
                && ["off", "avatar", "full"].contains(&a.illustration.as_str())
                && ["system", "full", "reduced"].contains(&a.motion.as_str()),
            "unknown appearance choice"
        );
        ensure!(
            (90..=125).contains(&e.scale)
                && (11..=18).contains(&e.code_size)
                && (1.0..=2.5).contains(&e.line_height)
                && ["java", "smali", "split"].contains(&e.view.as_str())
                && ["line", "pc"].contains(&e.line_numbers.as_str()),
            "invalid editor settings"
        );
        ensure!(
            (1..=16).contains(&self.agent.max_tool_rounds)
                && self.agent.system_prompt.len() <= 16000
                && self.agent.mcp_port > 0
                && self.runtime.proxy_port > 0,
            "invalid agent or port settings"
        );
        ensure!(
            (0.0..=2.0).contains(&self.ai.temperature)
                && (1..=131072).contains(&self.ai.max_tokens),
            "invalid generation limits"
        );
        ensure!(
            (8..=256).contains(&self.plugins.memory_mb)
                && (100..=60000).contains(&self.plugins.timeout_ms),
            "invalid WASM limits"
        );
        ensure!(
            self.plugins.directories.len() <= 64
                && self.plugins.excluded_packages.len() <= 512
                && self.runtime.devices.len() <= 64,
            "too many entries"
        );
        ensure!(
            self.layout.len() <= 1024 && self.layout.iter().all(|(key,v)| if key.starts_with("dock/") {
                v.is_object() && v.to_string().len() <= 1024*1024
            } else {
                v.as_array().is_some_and(|a|a.len()<=3 && a.iter().all(|x|x.as_f64().is_some_and(|n|(0.03..=1.).contains(&n))))
            }),
            "invalid layout"
        );
        Ok(())
    }
}

#[test]
fn legacy_runtime_uses_validated_display_and_emulator_defaults() {
    let mut old = serde_json::to_value(AppSettings::default()).unwrap();
    for key in [
        "emulatorCores",
        "emulatorMemoryMb",
        "emulatorGpu",
        "screenMaxSize",
        "screenBitrateMbps",
    ] {
        old["runtime"].as_object_mut().unwrap().remove(key);
    }
    old["agent"]["permissionMode"] = serde_json::json!("safeAudit");
    let s: AppSettings = serde_json::from_value(old).unwrap();
    assert_eq!(s.agent.permission_mode, PermissionMode::SafeAudit);
    assert_eq!(
        (s.runtime.emulator_cores, s.runtime.emulator_memory_mb),
        (4, 4096)
    );
    assert_eq!(
        (s.runtime.screen_max_size, s.runtime.screen_bitrate_mbps),
        (720, 4)
    );
    assert_eq!(s.runtime.emulator_gpu, "auto");
    assert!(s.validate().is_ok());
    for (k, v) in [
        ("emulatorCores", serde_json::json!(0)),
        ("emulatorMemoryMb", serde_json::json!(512)),
        ("emulatorGpu", serde_json::json!("invalid")),
        ("screenMaxSize", serde_json::json!(1024)),
        ("screenBitrateMbps", serde_json::json!(17)),
    ] {
        let mut input = serde_json::to_value(&s).unwrap();
        input["runtime"][k] = v;
        assert!(
            serde_json::from_value::<AppSettings>(input)
                .unwrap()
                .validate()
                .is_err()
        );
    }
}
