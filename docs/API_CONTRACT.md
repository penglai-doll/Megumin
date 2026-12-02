# MEGUMIN 前后端与 AI/MCP 统一接口契约 (API Contract)

> **Base URL (默认)**: `http://127.0.0.1:7331`  
> **WebSocket**: `ws://127.0.0.1:7331/ws`  
> **MCP Streamable HTTP**: `http://127.0.0.1:7331/mcp`  
> **序列化规范**: 所有 JSON 字段统一使用 **`camelCase`**，与 `frontend/src/types/protocol.ts` 保持 1:1 严格对齐。

---

## 1. 健康与系统信息

### `GET /api/health`
返回引擎运行状态、版本与连接信息：
```json
{
  "status": "ok",
  "engine": "megumin-rust",
  "version": "0.1.0",
  "activeWorkspaceId": "ws_01",
  "mcpEndpoint": "http://127.0.0.1:7331/mcp",
  "loadedPlugins": 6,
  "exposedTools": 18,
  "permissionMode": "safeAudit"
}
```

### `POST /api/settings/permission-mode`
切换 AI/MCP 工具调用权限模式：
- Request: `{ "mode": "safeAudit" | "interactive" | "autonomous" }`
- Response: `{ "permissionMode": "safeAudit" }`

---

## 2. Workspace 与 APK 加载

### `POST /api/workspace/upload`
支持两种方式：
1. `multipart/form-data`（字段 `file` 上传 `.apk` 二进制文件）
2. `application/json` `{ "path": "E:/path/to/app.apk" }`（从本地磁盘直接打开）

Response (`WorkspaceSnapshot`):
```json
{
  "id": "ws_abc123",
  "fileName": "app-release.apk",
  "fileSizeBytes": 14820412,
  "sha256": "...",
  "loadedAt": "2026-12-01T00:00:00Z",
  "summary": { "...": "ApkSummary" },
  "manifest": { "...": "ManifestInfo" },
  "files": [],
  "classes": [],
  "nativeLibs": [],
  "findings": [],
  "explosion": null
}
```

### `GET /api/workspace/current`
获取当前激活的 `WorkspaceSnapshot`（若尚未加载 APK 则返回 `{ "workspace": null }`）。

---

## 3. EXPLOSION!! 一键全链路分析

### `POST /api/explosion/run`
触发当前 Workspace 的完整 DAG 流水线（实时阶段事件会同时通过 `/ws` 推送）：
- Request (可选): `{ "includeAiSynthesis": true }`
- Response: `ExplosionReport`
```json
{
  "runId": "exp_01",
  "status": "completed",
  "startedAt": "...",
  "finishedAt": "...",
  "totalDurationMs": 1420,
  "riskScore": 72,
  "riskLevel": "high",
  "manaRemaining": 0,
  "executiveSummary": "...",
  "stages": [
    {
      "id": "stage.unseal",
      "name": "Unseal Container",
      "chant": "解封 APK 归档与签名块",
      "pluginId": "plugin.apk-core",
      "status": "completed",
      "durationMs": 85,
      "summary": "412 files, APK Sig v2+v3 verified"
    }
  ],
  "findingsCount": { "critical": 1, "high": 3, "medium": 4, "low": 2, "info": 1 }
}
```

---

## 4. 静态分析 (Arcane Codex)

### `GET /api/static/classes?q=&pkg=&limit=200`
返回过滤后的 `ClassSummary[]`。

### `GET /api/static/class/:className`
返回指定类的反编译 Java 伪代码、精确 Smali、字段/方法列表与交叉引用 (`ClassDetail`)：
```json
{
  "className": "com.example.crypto.VaultCipher",
  "packageName": "com.example.crypto",
  "dexFile": "classes.dex",
  "accessFlags": ["public", "final"],
  "superClass": "java.lang.Object",
  "interfaces": [],
  "javaSource": "package com.example.crypto;\n...",
  "smaliSource": ".class public final Lcom/example/crypto/VaultCipher;\n...",
  "methods": [],
  "fields": [],
  "xrefsIn": [],
  "xrefsOut": []
}
```

### `GET /api/static/strings?q=&limit=200`
返回全局 DEX 字符串搜索结果（含引用所在类与方法）。

### `GET /api/static/elf/:path`
返回单个 Native `.so` 库的深度分析结果 (`NativeLibInfo`)。

### `GET /api/static/manifest`
返回格式化 `AndroidManifest.xml` 全文与结构化组件/权限列表。

---

## 5. 动态分析 (Crimson Resonance)

### `GET /api/dynamic/devices`
返回当前探测到的 ADB 设备（及内置回放沙箱设备）`DynamicDevice[]`。

### `GET /api/dynamic/devices/:deviceId/processes`
返回目标设备运行进程列表 `ProcessInfo[]`。

### `GET /api/dynamic/probes`
返回内置 + 插件注册的防御性探针模板列表 `ProbeTemplate[]`。

### `POST /api/dynamic/attach`
- Request: `{ "deviceId": "...", "packageName": "...", "mode": "attach" | "spawn" }`
- Response: `DynamicSessionInfo`

### `POST /api/dynamic/probe`
向已附加会话注入/部署防御性遥测探针：
- Request: `{ "sessionId": "...", "probeId": "probe.crypto", "customScript": null }`
- Response: `{ "deploymentId": "...", "status": "active" }`

### `POST /api/dynamic/detach`
- Request: `{ "sessionId": "..." }`
- Response: `{ "ok": true }`

---

## 6. Harness 插件与统一工具路由 (Grimoire)

### `GET /api/plugins`
返回全部插件元数据 `PluginInfo[]` 与当前全局 Hook 管线拓扑。

### `POST /api/plugins/:pluginId/toggle`
- Request: `{ "enabled": true }`
- Response: `PluginInfo`

### `POST /api/plugins/reload`
重新扫描外部插件目录（WASM + Declarative Packs）。

### `GET /api/tools`
返回所有当前启用插件暴露的 `ToolDescriptor[]`。

### `POST /api/tools/:toolId/invoke`
直接通过统一 ToolRouter 调用任意插件工具（GUI 与外部脚本共用）：
- Request: `{ "args": { ... }, "source": "ui" }`
- Response: `ToolInvocationRecord`

### `GET /api/tools/invocations?limit=50`
返回最近的全部工具调用审计日志（包括 UI、Chomusuke AI、MCP 客户端与 Explosion DAG 触发的调用）。

---

## 7. 内置 AI 使魔与外部 MCP 接口 (Chomusuke & Familiar Gate)

### `GET /api/ai/config` / `POST /api/ai/config`
读取或更新 AI 模型配置（`provider`, `baseUrl`, `model`, `apiKey` — GET 响应中 `apiKey` 必须脱敏为 `hasApiKey: boolean`）。

### `POST /api/ai/chat`
触发 Chomusuke AI Agent 对话（支持多轮自主调用 Harness Tools）：
- Request:
  ```json
  {
    "messages": [{ "role": "user", "content": "分析一下当前 APK 的加密实现有哪些问题" }],
    "context": {
      "activeClass": "com.example.crypto.VaultCipher",
      "activeView": "static"
    }
  }
  ```
- Response:
  ```json
  {
    "id": "msg_01",
    "role": "assistant",
    "content": "...",
    "toolCalls": [
      {
        "id": "tc_1",
        "toolId": "dex.decompile_class",
        "args": { "className": "com.example.crypto.VaultCipher" },
        "status": "completed",
        "durationMs": 14,
        "summary": "Decompiled 142 lines, 6 methods"
      }
    ],
    "model": "deepseek-chat",
    "mode": "llm" | "local-deterministic"
  }
  ```

### `POST /mcp` (MCP JSON-RPC 2.0)
支持标准 MCP 协议方法：`initialize`, `tools/list`, `tools/call`, `resources/list`, `resources/read`, `prompts/list`, `prompts/get`。

---

## 8. WebSocket 实时事件流 (`GET /ws`)

服务端向所有连接客户端推送统一 JSON Envelope：
```json
{
  "type": "explosion.stage" | "tool.invoked" | "dynamic.event" | "ai.delta" | "workspace.updated",
  "timestamp": "2026-12-01T00:00:00Z",
  "payload": { ... }
}
```
