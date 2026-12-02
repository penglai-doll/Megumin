// Canonical Frontend <-> Rust Backend Protocol Types
// Strictly mirrors docs/API_CONTRACT.md (camelCase JSON serialization)

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type PermissionMode = 'safeAudit' | 'interactive' | 'autonomous';
export type PluginKind = 'builtin_rust' | 'wasm' | 'declarative_pack';
export type ToolCallSource = 'ui' | 'builtinAi' | 'mcpClient' | 'cli' | 'explosionDag';
export type NavView = 'overview' | 'dossier' | 'static' | 'dynamic' | 'plugins' | 'mcp';

export interface EngineHealth {
  status: 'ok' | 'degraded';
  engine: string;
  version: string;
  activeWorkspaceId: string | null;
  mcpEndpoint: string;
  loadedPlugins: number;
  exposedTools: number;
  permissionMode: PermissionMode;
}

export interface WorkspaceTab {
  id: string; fileName: string; appName: string; packageName: string;
  iconUrl?: string | null; active?: boolean;
}
export interface ApkSummary {
  iconPath?: string | null; stringCount?: number; compileSdk?: number | null;
  packageName: string;
  appName: string;
  versionName: string;
  versionCode: number;
  minSdk: number;
  targetSdk: number;
  dexCount: number;
  classCount: number;
  methodCount: number;
  nativeLibCount: number;
  fileCount: number;
  signatureSchemes: string[];
  certSubject: string;
  certSha256: string;
  detectedSdks: string[];
  packerHint: string | null;
}

export interface ManifestPermission {
  name: string;
  protectionLevel: 'normal' | 'dangerous' | 'signature' | 'unknown';
  reason: string;
}

export interface ManifestComponent {
  name: string;
  kind: 'activity' | 'service' | 'receiver' | 'provider';
  exported: boolean;
  permission: string | null;
  intentFilters: string[];
  riskNote?: string;
}

export interface ManifestInfo {
  xml: string;
  debuggable: boolean;
  allowBackup: boolean;
  usesCleartextTraffic: boolean;
  networkSecurityConfig: string | null;
  permissions: ManifestPermission[];
  components: ManifestComponent[];
}

export interface ApkFileNode {
  path: string;
  name: string;
  kind: 'dex' | 'native' | 'manifest' | 'resource' | 'asset' | 'signature' | 'other';
  sizeBytes: number;
  compressedBytes: number;
}

export interface ClassSummary {
  className: string;
  simpleName: string;
  packageName: string;
  dexFile: string;
  accessFlags: string[];
  superClass: string;
  methodCount: number;
  fieldCount: number;
  hasFindings?: boolean;
}

export interface MethodSummary {
  name: string;
  signature: string;
  accessFlags: string[];
  lineStart: number;
}

export interface FieldSummary {
  descriptor?:string;
  name: string;
  fieldType: string;
  accessFlags: string[];
}

export interface XRefItem {
  direction: 'in' | 'out';
  className: string;
  methodName: string;
  line: number;
  snippet: string;
}

export interface Annotation {kind:string;className:string;symbol:string;line:number;text:string}
export interface SymbolSpan {line:number;colStart:number;colEnd:number;kind:string;target:string;className:string}
export interface ClassDetail {
  linePcs?:Record<number,number>; symbolSpans?:SymbolSpan[]; annotations?:Annotation[];
  className: string;
  packageName: string;
  dexFile: string;
  accessFlags: string[];
  superClass: string;
  interfaces: string[];
  javaSource: string;
  smaliSource: string;
  methods: MethodSummary[];
  fields: FieldSummary[];
  xrefsIn: XRefItem[];
  xrefsOut: XRefItem[];
}

export interface StringMatch {
  value: string;
  category: 'url' | 'secret_hint' | 'crypto' | 'path' | 'general';
  className: string;
  methodName: string;
  line: number;
}

export interface NativeLibInfo {
  path: string;
  name: string;
  abi: string;
  arch: string;
  sizeBytes: number;
  stripped: boolean;
  pie: boolean;
  nx: boolean;
  relro: 'Full' | 'Partial' | 'None';
  stackCanary: boolean;
  jniExports: string[];
  dependencies: string[];
  interestingStrings: string[];
}

export interface FindingLocation {
  file: string;
  className?: string;
  methodName?: string;
  line?: number;
}

export interface SecurityFinding {
  id: string;
  ruleId: string;
  title: string;
  severity: Severity;
  category: 'Manifest' | 'Crypto' | 'Network' | 'Storage' | 'WebView' | 'Native' | 'Secrets';
  description: string;
  remediation: string;
  evidence: string;
  location: FindingLocation;
}

export interface ExplosionStageResult {
  id: string;
  name: string;
  chant: string;
  pluginId: string;
  dependsOn: string[];
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped' | 'partial';
  durationMs: number;
  summary: string;
}

export interface ExplosionReport {
  runId: string;
  status: 'idle' | 'casting' | 'completed' | 'failed';
  startedAt: string;
  finishedAt: string | null;
  totalDurationMs: number;
  riskScore: number;
  riskLevel: 'critical' | 'high' | 'medium' | 'low';
  manaRemaining: number;
  executiveSummary: string;
  stages: ExplosionStageResult[];
  findingsCount: Record<Severity, number>;
  dynamicTriage?:{status:string;summary:string;hosts?:string[];algorithms?:string[];notes:string[]};
}

export interface WorkspaceSnapshot {
  id: string;
  fileName: string;
  fileSizeBytes: number;
  sha256: string;
  loadedAt: string;
  summary: ApkSummary;
  manifest: ManifestInfo;
  files: ApkFileNode[];
  classes: ClassSummary[];
  nativeLibs: NativeLibInfo[];
  strings: StringMatch[];
  findings: SecurityFinding[];
  explosion: ExplosionReport | null;
}

// Dynamic Analysis (Crimson Resonance)
export interface DynamicDevice {
  id: string;
  name: string;
  androidVersion: string;
  abi: string;
  transport: 'adb_usb' | 'adb_tcp' | 'replay_sandbox';
  engine: 'frida_embedded' | 'adb_telemetry' | 'replay_sandbox';
  status: 'online' | 'offline';
}

export interface ProcessInfo {
  pid: number;
  name: string;
  user: string;
  debuggable: boolean;
}

export interface ProbeTemplate {
  id: string;
  name: string;
  category: 'lifecycle' | 'network' | 'crypto' | 'storage' | 'trace';
  description: string;
  pluginId: string;
  defaultEnabled: boolean;
  scriptPreview: string;
}

export interface DynamicSessionInfo {
  sessionId: string;
  deviceId: string;
  packageName: string;
  pid: number;
  engine: string;
  activeProbes: string[];
  startedAt: string;
}

export interface DynamicEvent {
  id: string;
  timestamp: string;
  category: 'lifecycle' | 'network' | 'crypto' | 'storage' | 'trace';
  severity: 'info' | 'warn' | 'alert';
  probeId: string;
  title: string;
  className?: string;
  methodName?: string;
  payload: Record<string, unknown>;
}

// Harness Plugins & Unified Tools (Grimoire)
export interface ToolDescriptor {
  id: string;
  pluginId: string;
  name: string;
  description: string;
  category: 'static' | 'dynamic' | 'audit' | 'ai' | 'workspace';
  permissionScope: string;
  readOnly: boolean;
  inputSchema: Record<string, unknown>;
}

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  kind: PluginKind;
  description: string;
  author: string;
  enabled: boolean;
  hooks: string[];
  toolCount: number;
  explosionStages: string[];
  permissions: string[];
  invocations: number;
  avgLatencyMs: number;
}

export interface ToolInvocationRecord {
  id: string;
  toolId: string;
  pluginId: string;
  source: ToolCallSource;
  timestamp: string;
  durationMs: number;
  ok: boolean;
  args: Record<string, unknown>;
  summary: string;
  data?: unknown;
}

// Chomusuke AI & MCP
export interface AiConfig {
  provider: 'deepseek' | 'openai' | 'ollama' | 'anthropic_compat';
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  maxToolRounds: number;
}

export interface AiToolCallTrace {
  id: string;
  toolId: string;
  args: Record<string, unknown>;
  status: 'running' | 'completed' | 'failed';
  durationMs: number;
  summary: string;
  jumpClass?: string;
  jumpLine?: number;
}

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  toolCalls?: AiToolCallTrace[];
  model?: string;
  mode?: 'llm' | 'local-deterministic';
}
