//! JSON data exchanged with the desktop, HTTP and MCP adapters.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PermissionMode {
    #[default]
    SafeAudit,
    Interactive,
    Autonomous,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ToolCallSource {
    #[default]
    Ui,
    BuiltinAi,
    McpClient,
    Cli,
    ExplosionDag,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineHealth {
    pub status: String,
    pub engine: String,
    pub version: String,
    pub active_workspace_id: Option<String>,
    pub mcp_endpoint: String,
    pub loaded_plugins: usize,
    pub exposed_tools: usize,
    pub permission_mode: PermissionMode,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApkSummary {
    pub package_name: String,
    pub app_name: String,
    pub version_name: String,
    pub version_code: usize,
    #[serde(default)] pub compile_sdk: Option<usize>,
    #[serde(default)] pub icon_path: Option<String>,
    #[serde(default)] pub string_count: usize,
    pub min_sdk: usize,
    pub target_sdk: usize,
    pub dex_count: usize,
    pub class_count: usize,
    pub method_count: usize,
    pub native_lib_count: usize,
    pub file_count: usize,
    pub signature_schemes: Vec<String>,
    pub cert_subject: String,
    pub cert_sha256: String,
    pub detected_sdks: Vec<String>,
    pub packer_hint: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestPermission {
    pub name: String,
    pub protection_level: String,
    pub reason: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestComponent {
    pub name: String,
    pub kind: String,
    pub exported: bool,
    pub permission: Option<String>,
    pub intent_filters: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub risk_note: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestInfo {
    pub xml: String,
    pub debuggable: bool,
    pub allow_backup: bool,
    pub uses_cleartext_traffic: bool,
    pub network_security_config: Option<String>,
    pub permissions: Vec<ManifestPermission>,
    pub components: Vec<ManifestComponent>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApkFileNode {
    pub path: String,
    pub name: String,
    pub kind: String,
    pub size_bytes: usize,
    pub compressed_bytes: usize,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassSummary {
    pub class_name: String,
    pub simple_name: String,
    pub package_name: String,
    pub dex_file: String,
    pub access_flags: Vec<String>,
    pub super_class: String,
    pub method_count: usize,
    pub field_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_findings: Option<bool>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MethodSummary {
    pub name: String,
    pub signature: String,
    pub access_flags: Vec<String>,
    pub line_start: usize,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FieldSummary {
    #[serde(default)]
    pub descriptor: String,
    pub name: String,
    pub field_type: String,
    pub access_flags: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XRefItem {
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub target: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub pc: Option<u32>,
    pub direction: String,
    pub class_name: String,
    pub method_name: String,
    pub line: usize,
    pub snippet: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassDetail {
    #[serde(default)]
    pub line_pcs: std::collections::BTreeMap<usize, u32>,
    #[serde(default)]
    pub symbol_spans: Vec<SymbolSpan>,
    #[serde(default)]
    pub annotations: Vec<Annotation>,
    pub class_name: String,
    pub package_name: String,
    pub dex_file: String,
    pub access_flags: Vec<String>,
    pub super_class: String,
    pub interfaces: Vec<String>,
    pub java_source: String,
    pub smali_source: String,
    pub methods: Vec<MethodSummary>,
    pub fields: Vec<FieldSummary>,
    pub xrefs_in: Vec<XRefItem>,
    pub xrefs_out: Vec<XRefItem>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StringMatch {
    pub value: String,
    pub category: String,
    pub class_name: String,
    pub method_name: String,
    pub line: usize,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeLibInfo {
    pub path: String,
    pub name: String,
    pub abi: String,
    pub arch: String,
    pub size_bytes: usize,
    pub stripped: bool,
    pub pie: bool,
    pub nx: bool,
    pub relro: String,
    pub stack_canary: bool,
    pub jni_exports: Vec<String>,
    pub dependencies: Vec<String>,
    pub interesting_strings: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FindingLocation {
    pub file: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub class_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub method_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<usize>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecurityFinding {
    pub id: String,
    pub rule_id: String,
    pub title: String,
    pub severity: String,
    pub category: String,
    pub description: String,
    pub remediation: String,
    pub evidence: String,
    pub location: FindingLocation,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplosionStageResult {
    pub id: String,
    pub name: String,
    pub chant: String,
    pub plugin_id: String,
    pub depends_on: Vec<String>,
    pub status: String,
    pub duration_ms: usize,
    pub summary: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplosionReport {
    pub run_id: String,
    pub status: String,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub total_duration_ms: usize,
    pub risk_score: usize,
    pub risk_level: String,
    pub mana_remaining: usize,
    pub executive_summary: String,
    pub stages: Vec<ExplosionStageResult>,
    pub findings_count: BTreeMap<String, usize>,
    #[serde(default,skip_serializing_if="Option::is_none")]
    pub dynamic_triage: Option<serde_json::Value>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSnapshot {
    pub id: String,
    pub file_name: String,
    pub file_size_bytes: usize,
    pub sha256: String,
    pub loaded_at: String,
    pub summary: ApkSummary,
    pub manifest: ManifestInfo,
    pub files: Vec<ApkFileNode>,
    pub classes: Vec<ClassSummary>,
    pub native_libs: Vec<NativeLibInfo>,
    pub strings: Vec<StringMatch>,
    pub findings: Vec<SecurityFinding>,
    pub explosion: Option<ExplosionReport>,
}

impl WorkspaceSnapshot {
    /// A file opened explicitly as DEX is never an installable application.
    pub fn standalone_dex(&self) -> bool {
        self.file_name.to_ascii_lowercase().ends_with(".dex")
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DynamicDevice {
    pub id: String,
    pub name: String,
    pub android_version: String,
    pub abi: String,
    pub transport: String,
    pub engine: String,
    pub status: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessInfo {
    pub pid: usize,
    pub name: String,
    pub user: String,
    pub debuggable: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeTemplate {
    pub id: String,
    pub name: String,
    pub category: String,
    pub description: String,
    pub plugin_id: String,
    pub default_enabled: bool,
    pub script_preview: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DynamicSessionInfo {
    pub session_id: String,
    pub device_id: String,
    pub package_name: String,
    pub pid: usize,
    pub engine: String,
    pub active_probes: Vec<String>,
    pub started_at: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DynamicEvent {
    pub id: String,
    pub timestamp: String,
    pub category: String,
    pub severity: String,
    pub probe_id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub class_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub method_name: Option<String>,
    pub payload: Value,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolDescriptor {
    pub id: String,
    pub plugin_id: String,
    pub name: String,
    pub description: String,
    pub category: String,
    pub permission_scope: String,
    pub read_only: bool,
    pub input_schema: Value,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginInfo {
    pub id: String,
    pub name: String,
    pub version: String,
    pub kind: String,
    pub description: String,
    pub author: String,
    pub enabled: bool,
    pub hooks: Vec<String>,
    pub tool_count: usize,
    pub explosion_stages: Vec<String>,
    pub permissions: Vec<String>,
    pub invocations: usize,
    pub avg_latency_ms: usize,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolInvocationRecord {
    pub id: String,
    pub tool_id: String,
    pub plugin_id: String,
    pub source: ToolCallSource,
    pub timestamp: String,
    pub duration_ms: usize,
    pub ok: bool,
    pub args: Value,
    pub summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConfig {
    pub provider: String,
    pub base_url: String,
    pub model: String,
    pub has_api_key: bool,
    pub max_tool_rounds: usize,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiToolCallTrace {
    pub id: String,
    pub tool_id: String,
    pub args: Value,
    pub status: String,
    pub duration_ms: usize,
    pub summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub jump_class: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub jump_line: Option<usize>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatMessage {
    pub id: String,
    pub role: String,
    pub content: String,
    pub timestamp: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<Vec<AiToolCallTrace>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Annotation {
    pub kind: String,
    pub class_name: String,
    pub symbol: String,
    pub line: usize,
    pub text: String,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolSpan {
    pub line: usize,
    pub col_start: usize,
    pub col_end: usize,
    pub kind: String,
    pub target: String,
    pub class_name: String,
}
