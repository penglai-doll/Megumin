import type {
  AiChatMessage,
  AiConfig,
  ClassDetail,
  DynamicDevice,
  DynamicEvent,
  PluginInfo,
  ProbeTemplate,
  ProcessInfo,
  ToolDescriptor,
  ToolInvocationRecord,
  WorkspaceSnapshot,
} from '../types/protocol';

export const DEMO_WORKSPACE: WorkspaceSnapshot = {
  id: 'ws_crimson_demo_01',
  fileName: 'crimson-vault-2.4.1-release.apk',
  fileSizeBytes: 18_426_384,
  sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  loadedAt: '2026-12-01T00:10:00Z',
  summary: {
    packageName: 'com.crimson.vault',
    appName: 'Crimson Vault',
    versionName: '2.4.1',
    versionCode: 20401,
    minSdk: 24,
    targetSdk: 34,
    dexCount: 3,
    classCount: 248,
    methodCount: 1942,
    nativeLibCount: 3,
    fileCount: 418,
    signatureSchemes: ['v1 (JAR)', 'v2 (APK Sig)', 'v3 (Key Rotation)'],
    certSubject: 'CN=Crimson Labs Mobile, OU=Security Eng, O=Axel Guild, C=JP',
    certSha256: '9A:4E:71:C3:8B:02:F4:D1:66:AE:19:50:3C:88:7D:21:0F:4A:E2:1B',
    detectedSdks: ['OkHttp 4.12', 'Retrofit 2', 'SQLCipher', 'AndroidX Biometric', 'Firebase Analytics'],
    packerHint: null,
  },
  manifest: {
    xml: `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="com.crimson.vault"
    android:versionCode="20401"
    android:versionName="2.4.1">

    <uses-sdk android:minSdkVersion="24" android:targetSdkVersion="34" />

    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
    <uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" />
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-permission android:name="android.permission.USE_BIOMETRIC" />

    <application
        android:name="com.crimson.vault.VaultApp"
        android:allowBackup="true"
        android:debuggable="false"
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name"
        android:usesCleartextTraffic="true"
        android:theme="@style/Theme.CrimsonVault">

        <activity
            android:name="com.crimson.vault.ui.MainActivity"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>

        <activity
            android:name="com.crimson.vault.ui.DeepLinkBridgeActivity"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="crimsonvault" android:host="open" />
            </intent-filter>
        </activity>

        <service
            android:name="com.crimson.vault.sync.TelemetrySyncService"
            android:exported="true" />

        <provider
            android:name="com.crimson.vault.storage.VaultExportProvider"
            android:authorities="com.crimson.vault.export"
            android:exported="true"
            android:grantUriPermissions="true" />
    </application>
</manifest>`,
    debuggable: false,
    allowBackup: true,
    usesCleartextTraffic: true,
    networkSecurityConfig: null,
    permissions: [
      { name: 'android.permission.INTERNET', protectionLevel: 'normal', reason: 'API & telemetry networking' },
      { name: 'android.permission.ACCESS_NETWORK_STATE', protectionLevel: 'normal', reason: 'Connectivity inspection' },
      { name: 'android.permission.READ_EXTERNAL_STORAGE', protectionLevel: 'dangerous', reason: 'Reads user files on shared storage' },
      { name: 'android.permission.CAMERA', protectionLevel: 'dangerous', reason: 'QR code scanner' },
      { name: 'android.permission.USE_BIOMETRIC', protectionLevel: 'normal', reason: 'Biometric vault unlock' },
    ],
    components: [
      {
        name: 'com.crimson.vault.ui.MainActivity',
        kind: 'activity',
        exported: true,
        permission: null,
        intentFilters: ['MAIN / LAUNCHER'],
      },
      {
        name: 'com.crimson.vault.ui.DeepLinkBridgeActivity',
        kind: 'activity',
        exported: true,
        permission: null,
        intentFilters: ['VIEW crimsonvault://open'],
        riskNote: 'Unvalidated URL parameter forwarded into WebView',
      },
      {
        name: 'com.crimson.vault.sync.TelemetrySyncService',
        kind: 'service',
        exported: true,
        permission: null,
        intentFilters: [],
        riskNote: 'Exported service without caller permission guard',
      },
      {
        name: 'com.crimson.vault.storage.VaultExportProvider',
        kind: 'provider',
        exported: true,
        permission: null,
        intentFilters: [],
        riskNote: 'Exported ContentProvider with grantUriPermissions=true',
      },
    ],
  },
  files: [
    { path: 'AndroidManifest.xml', name: 'AndroidManifest.xml', kind: 'manifest', sizeBytes: 14_280, compressedBytes: 4_112 },
    { path: 'resources.arsc', name: 'resources.arsc', kind: 'resource', sizeBytes: 1_840_210, compressedBytes: 620_910 },
    { path: 'classes.dex', name: 'classes.dex', kind: 'dex', sizeBytes: 5_421_840, compressedBytes: 2_310_400 },
    { path: 'classes2.dex', name: 'classes2.dex', kind: 'dex', sizeBytes: 3_110_912, compressedBytes: 1_240_120 },
    { path: 'classes3.dex', name: 'classes3.dex', kind: 'dex', sizeBytes: 1_482_100, compressedBytes: 618_200 },
    { path: 'lib/arm64-v8a/libvault_crypto.so', name: 'libvault_crypto.so', kind: 'native', sizeBytes: 1_248_640, compressedBytes: 540_210 },
    { path: 'lib/arm64-v8a/libsqlcipher.so', name: 'libsqlcipher.so', kind: 'native', sizeBytes: 2_980_416, compressedBytes: 1_312_040 },
    { path: 'lib/armeabi-v7a/libvault_crypto.so', name: 'libvault_crypto.so', kind: 'native', sizeBytes: 912_384, compressedBytes: 412_900 },
    { path: 'assets/config/endpoints.json', name: 'endpoints.json', kind: 'asset', sizeBytes: 2_190, compressedBytes: 980 },
    { path: 'META-INF/CERT.RSA', name: 'CERT.RSA', kind: 'signature', sizeBytes: 1_612, compressedBytes: 1_104 },
  ],
  classes: [
    {
      className: 'com.crimson.vault.crypto.VaultCipher',
      simpleName: 'VaultCipher',
      packageName: 'com.crimson.vault.crypto',
      dexFile: 'classes.dex',
      accessFlags: ['public', 'final'],
      superClass: 'java.lang.Object',
      methodCount: 5,
      fieldCount: 3,
      hasFindings: true,
    },
    {
      className: 'com.crimson.vault.ui.DeepLinkBridgeActivity',
      simpleName: 'DeepLinkBridgeActivity',
      packageName: 'com.crimson.vault.ui',
      dexFile: 'classes.dex',
      accessFlags: ['public'],
      superClass: 'androidx.appcompat.app.AppCompatActivity',
      methodCount: 4,
      fieldCount: 2,
      hasFindings: true,
    },
    {
      className: 'com.crimson.vault.net.ApiClient',
      simpleName: 'ApiClient',
      packageName: 'com.crimson.vault.net',
      dexFile: 'classes.dex',
      accessFlags: ['public', 'final'],
      superClass: 'java.lang.Object',
      methodCount: 6,
      fieldCount: 4,
      hasFindings: true,
    },
    {
      className: 'com.crimson.vault.storage.VaultExportProvider',
      simpleName: 'VaultExportProvider',
      packageName: 'com.crimson.vault.storage',
      dexFile: 'classes2.dex',
      accessFlags: ['public'],
      superClass: 'android.content.ContentProvider',
      methodCount: 6,
      fieldCount: 1,
      hasFindings: true,
    },
    {
      className: 'com.crimson.vault.ui.MainActivity',
      simpleName: 'MainActivity',
      packageName: 'com.crimson.vault.ui',
      dexFile: 'classes.dex',
      accessFlags: ['public'],
      superClass: 'androidx.appcompat.app.AppCompatActivity',
      methodCount: 7,
      fieldCount: 3,
      hasFindings: false,
    },
  ],
  nativeLibs: [
    {
      path: 'lib/arm64-v8a/libvault_crypto.so',
      name: 'libvault_crypto.so',
      abi: 'arm64-v8a',
      arch: 'AArch64',
      sizeBytes: 1_248_640,
      stripped: false,
      pie: true,
      nx: true,
      relro: 'Partial',
      stackCanary: false,
      jniExports: [
        'JNI_OnLoad',
        'Java_com_crimson_vault_crypto_VaultCipher_nativeDeriveKey',
        'Java_com_crimson_vault_crypto_VaultCipher_nativeVerifyIntegrity',
      ],
      dependencies: ['libc.so', 'libm.so', 'liblog.so', 'libdl.so'],
      interestingStrings: [
        'crimson_kdf_salt_v2',
        '/data/local/tmp/vault_trace.log',
        'AES-256-GCM fallback -> ECB',
        'https://telemetry-staging.crimson-labs.internal/v2/ingest',
      ],
    },
    {
      path: 'lib/arm64-v8a/libsqlcipher.so',
      name: 'libsqlcipher.so',
      abi: 'arm64-v8a',
      arch: 'AArch64',
      sizeBytes: 2_980_416,
      stripped: true,
      pie: true,
      nx: true,
      relro: 'Full',
      stackCanary: true,
      jniExports: ['JNI_OnLoad', 'Java_net_sqlcipher_database_SQLiteDatabase_dbopen'],
      dependencies: ['libc.so', 'libm.so', 'liblog.so'],
      interestingStrings: ['SQLCipher 4.5.6 community', 'PRAGMA cipher_page_size'],
    },
    {
      path: 'lib/armeabi-v7a/libvault_crypto.so',
      name: 'libvault_crypto.so',
      abi: 'armeabi-v7a',
      arch: 'ARMv7',
      sizeBytes: 912_384,
      stripped: false,
      pie: true,
      nx: false,
      relro: 'None',
      stackCanary: false,
      jniExports: [
        'JNI_OnLoad',
        'Java_com_crimson_vault_crypto_VaultCipher_nativeDeriveKey',
      ],
      dependencies: ['libc.so', 'libm.so', 'liblog.so'],
      interestingStrings: ['crimson_kdf_salt_v2', 'AES-256-GCM fallback -> ECB'],
    },
  ],
  strings: [
    {
      value: 'AES/ECB/PKCS5Padding',
      category: 'crypto',
      className: 'com.crimson.vault.crypto.VaultCipher',
      methodName: 'encryptLegacyRecord',
      line: 24,
    },
    {
      value: 'http://api-legacy.crimson-labs.internal/v1/sync',
      category: 'url',
      className: 'com.crimson.vault.net.ApiClient',
      methodName: 'buildLegacyEndpoint',
      line: 19,
    },
    {
      value: 'crimson_fallback_key_2024_do_not_ship',
      category: 'secret_hint',
      className: 'com.crimson.vault.crypto.VaultCipher',
      methodName: '<clinit>',
      line: 14,
    },
    {
      value: 'crimsonvault://open',
      category: 'url',
      className: 'com.crimson.vault.ui.DeepLinkBridgeActivity',
      methodName: 'onCreate',
      line: 26,
    },
    {
      value: '/vault/exports/',
      category: 'path',
      className: 'com.crimson.vault.storage.VaultExportProvider',
      methodName: 'openFile',
      line: 22,
    },
    {
      value: 'https://api.crimson-labs.example/v2/vault/heartbeat',
      category: 'url',
      className: 'com.crimson.vault.net.ApiClient',
      methodName: 'sendHeartbeat',
      line: 38,
    },
  ],
  findings: [
    {
      id: 'fnd_001',
      ruleId: 'CRIMSON-CRYPTO-001',
      title: 'Weak AES/ECB Mode & Hardcoded Fallback Key',
      severity: 'critical',
      category: 'Crypto',
      description:
        'VaultCipher.encryptLegacyRecord() initializes Cipher with AES/ECB/PKCS5Padding and references a static fallback key literal when Keystore initialization fails.',
      remediation:
        'Migrate to AES/GCM/NoPadding with Android Keystore-backed keys, random 96-bit IVs per encryption, and fail closed instead of falling back to an embedded key.',
      evidence: 'Cipher.getInstance("AES/ECB/PKCS5Padding") + FALLBACK_KEY = "crimson_fallback_key_2024_do_not_ship"',
      location: {
        file: 'classes.dex',
        className: 'com.crimson.vault.crypto.VaultCipher',
        methodName: 'encryptLegacyRecord',
        line: 24,
      },
    },
    {
      id: 'fnd_002',
      ruleId: 'CRIMSON-STORAGE-004',
      title: 'Exported ContentProvider Without Path Canonicalization',
      severity: 'high',
      category: 'Storage',
      description:
        'VaultExportProvider is android:exported="true" with no read/write permission and resolves Uri.getLastPathSegment() directly against internal storage.',
      remediation:
        'Set android:exported="false" or protect with a signature permission, and validate canonicalized file paths against a strict allowlist directory.',
      evidence: 'new File(getContext().getFilesDir(), uri.getPath())',
      location: {
        file: 'classes2.dex',
        className: 'com.crimson.vault.storage.VaultExportProvider',
        methodName: 'openFile',
        line: 24,
      },
    },
    {
      id: 'fnd_003',
      ruleId: 'CRIMSON-WEBVIEW-002',
      title: 'Exported DeepLink Loads Unvalidated URL into JS-Enabled WebView',
      severity: 'high',
      category: 'WebView',
      description:
        'DeepLinkBridgeActivity accepts crimsonvault://open?target=... and passes the target parameter into WebView.loadUrl() with JavaScript and Bridge interface enabled.',
      remediation:
        'Enforce a strict HTTPS origin allowlist before calling loadUrl(), disable file URL access, and avoid exposing sensitive JS bridges to external intents.',
      evidence: 'webView.getSettings().setJavaScriptEnabled(true); webView.loadUrl(targetUrl);',
      location: {
        file: 'classes.dex',
        className: 'com.crimson.vault.ui.DeepLinkBridgeActivity',
        methodName: 'onCreate',
        line: 33,
      },
    },
    {
      id: 'fnd_004',
      ruleId: 'CRIMSON-NET-003',
      title: 'Cleartext HTTP Traffic Permitted & Legacy HTTP Sync Endpoint',
      severity: 'high',
      category: 'Network',
      description:
        'AndroidManifest.xml declares android:usesCleartextTraffic="true" without a Network Security Config, and ApiClient retains an unencrypted http:// fallback URL.',
      remediation:
        'Set usesCleartextTraffic="false", enforce HTTPS-only endpoints, and define a strict network_security_config.xml.',
      evidence: 'http://api-legacy.crimson-labs.internal/v1/sync',
      location: {
        file: 'classes.dex',
        className: 'com.crimson.vault.net.ApiClient',
        methodName: 'buildLegacyEndpoint',
        line: 19,
      },
    },
    {
      id: 'fnd_005',
      ruleId: 'CRIMSON-NATIVE-001',
      title: 'Native ELF Missing Full RELRO, NX & Stack Canary (armeabi-v7a)',
      severity: 'medium',
      category: 'Native',
      description:
        'lib/armeabi-v7a/libvault_crypto.so was built without RELRO, non-executable stack (NX), or stack canaries; arm64-v8a build only enables Partial RELRO without canary.',
      remediation:
        'Compile all ABI targets with -fstack-protector-strong -Wl,-z,relro,-z,now -Wl,-z,noexecstack in CMake/NDK flags.',
      evidence: 'relro=None, nx=false, stackCanary=false',
      location: {
        file: 'lib/armeabi-v7a/libvault_crypto.so',
      },
    },
    {
      id: 'fnd_006',
      ruleId: 'CRIMSON-MANIFEST-002',
      title: 'android:allowBackup Enabled & Unprotected Exported Service',
      severity: 'medium',
      category: 'Manifest',
      description:
        'allowBackup="true" may expose local preferences/databases in device backups, and TelemetrySyncService is exported without permission enforcement.',
      remediation:
        'Disable allowBackup (or provide strict dataExtractionRules) and set exported="false" on internal services.',
      evidence: 'android:allowBackup="true" | TelemetrySyncService exported="true"',
      location: {
        file: 'AndroidManifest.xml',
      },
    },
    {
      id: 'fnd_007',
      ruleId: 'CRIMSON-MANIFEST-005',
      title: 'Broad Storage Permission Requested on Target SDK 34',
      severity: 'low',
      category: 'Manifest',
      description:
        'READ_EXTERNAL_STORAGE is declared alongside targetSdkVersion 34 where granular media permissions or SAF should be used.',
      remediation: 'Replace legacy storage permissions with Storage Access Framework (ACTION_OPEN_DOCUMENT).',
      evidence: 'android.permission.READ_EXTERNAL_STORAGE',
      location: {
        file: 'AndroidManifest.xml',
      },
    },
  ],
  explosion: {
    runId: 'exp_demo_001',
    status: 'completed',
    startedAt: '2026-12-01T00:10:02Z',
    finishedAt: '2026-12-01T00:10:03Z',
    totalDurationMs: 1384,
    riskScore: 76,
    riskLevel: 'high',
    manaRemaining: 0,
    executiveSummary:
      'EXPLOSION 审计完成：检测到 1 项严重风险（AES/ECB 与硬编码降级密钥）、3 项高危风险（导出 ContentProvider 路径拼接、DeepLink 未校验加载至 WebView、明文 HTTP 配置）以及 Native 库缺少完整编译防护。建议优先修复 VaultCipher 与 VaultExportProvider。',
    stages: [
      {
        id: 'stage.unseal',
        name: 'Unseal Container',
        chant: '解封 APK 归档与签名证书链',
        pluginId: 'plugin.apk-core',
        dependsOn: [],
        status: 'completed',
        durationMs: 74,
        summary: '418 entries · Sig v1/v2/v3 verified',
      },
      {
        id: 'stage.manifest',
        name: 'Decode AXML & ARSC',
        chant: '解析二进制清单与资源映射表',
        pluginId: 'plugin.apk-core',
        dependsOn: ['stage.unseal'],
        status: 'completed',
        durationMs: 92,
        summary: '5 permissions · 4 components (3 exported)',
      },
      {
        id: 'stage.dex_index',
        name: 'Index Multi-DEX & XRefs',
        chant: '并发索引 3 个 DEX 字节码与交叉引用',
        pluginId: 'plugin.dex-decompiler',
        dependsOn: ['stage.unseal'],
        status: 'completed',
        durationMs: 418,
        summary: '248 classes · 1,942 methods · 6,410 xrefs',
      },
      {
        id: 'stage.elf_audit',
        name: 'Audit Native ELF',
        chant: '检视 .so 动态符号与编译安全防护',
        pluginId: 'plugin.elf-inspector',
        dependsOn: ['stage.unseal'],
        status: 'completed',
        durationMs: 126,
        summary: '3 native libs · 5 JNI exports · 1 weak ABI',
      },
      {
        id: 'stage.static_rules',
        name: 'Crimson Static Rules',
        chant: '运行红魔安全规则与敏感凭据扫描',
        pluginId: 'plugin.crimson-rules',
        dependsOn: ['stage.manifest', 'stage.dex_index', 'stage.elf_audit'],
        status: 'completed',
        durationMs: 264,
        summary: '7 findings (1 critical, 3 high, 2 medium, 1 low)',
      },
      {
        id: 'stage.ai_verdict',
        name: 'Chomusuke Synthesis',
        chant: '使魔聚合上下文并生成风险研判',
        pluginId: 'plugin.chomusuke-ai',
        dependsOn: ['stage.static_rules'],
        status: 'completed',
        durationMs: 410,
        summary: 'Risk Score 76/100 · Remediation roadmap ready',
      },
    ],
    findingsCount: { critical: 1, high: 3, medium: 2, low: 1, info: 0 },
  },
};

export const DEMO_CLASS_DETAILS: Record<string, ClassDetail> = {
  'com.crimson.vault.crypto.VaultCipher': {
    className: 'com.crimson.vault.crypto.VaultCipher',
    packageName: 'com.crimson.vault.crypto',
    dexFile: 'classes.dex',
    accessFlags: ['public', 'final'],
    superClass: 'java.lang.Object',
    interfaces: [],
    javaSource: `package com.crimson.vault.crypto;

import android.util.Base64;
import java.nio.charset.StandardCharsets;
import javax.crypto.Cipher;
import javax.crypto.spec.SecretKeySpec;

// Decompiled by Megumin Native Rust DEX Engine (classes.dex)
public final class VaultCipher {
    private static final String TAG = "VaultCipher";
    private static final String LEGACY_ALGO = "AES/ECB/PKCS5Padding";
    // [!] Static Audit Finding CRIMSON-CRYPTO-001: Hardcoded fallback key
    private static final String FALLBACK_KEY = "crimson_fallback_key_2024_do_not_ship";

    static {
        System.loadLibrary("vault_crypto");
    }

    public static native byte[] nativeDeriveKey(byte[] seed, int rounds);

    public static native boolean nativeVerifyIntegrity(String signatureHex);

    public String encryptLegacyRecord(String plainText, byte[] keyMaterial) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/ECB/PKCS5Padding"); // @rule CRIMSON-CRYPTO-001
        byte[] rawKey = (keyMaterial != null && keyMaterial.length >= 16)
                ? keyMaterial
                : FALLBACK_KEY.substring(0, 16).getBytes(StandardCharsets.UTF_8);
        SecretKeySpec keySpec = new SecretKeySpec(rawKey, "AES");
        cipher.init(Cipher.ENCRYPT_MODE, keySpec);
        byte[] encrypted = cipher.doFinal(plainText.getBytes(StandardCharsets.UTF_8));
        return Base64.encodeToString(encrypted, Base64.NO_WRAP);
    }

    public byte[] deriveSessionKey(String userSalt) {
        byte[] seed = userSalt.getBytes(StandardCharsets.UTF_8);
        return nativeDeriveKey(seed, 10000);
    }
}`,
    smaliSource: `.class public final Lcom/crimson/vault/crypto/VaultCipher;
.super Ljava/lang/Object;
.source "VaultCipher.java"

# static fields
.field private static final FALLBACK_KEY:Ljava/lang/String; = "crimson_fallback_key_2024_do_not_ship"
.field private static final LEGACY_ALGO:Ljava/lang/String; = "AES/ECB/PKCS5Padding"
.field private static final TAG:Ljava/lang/String; = "VaultCipher"

# direct methods
.method static constructor <clinit>()V
    .registers 1
    const-string v0, "vault_crypto"
    invoke-static {v0}, Ljava/lang/System;->loadLibrary(Ljava/lang/String;)V
    return-void
.end method

# virtual methods
.method public encryptLegacyRecord(Ljava/lang/String;[B)Ljava/lang/String;
    .registers 6
    .param p1, "plainText"    # Ljava/lang/String;
    .param p2, "keyMaterial"  # [B
    .annotation system Ldalvik/annotation/Throws;
        value = { Ljava/lang/Exception; }
    .end annotation

    const-string v0, "AES/ECB/PKCS5Padding"
    invoke-static {v0}, Ljavax/crypto/Cipher;->getInstance(Ljava/lang/String;)Ljavax/crypto/Cipher;
    move-result-object v0

    if-eqz p2, :cond_fallback
    array-length v1, p2
    const/16 v2, 0x10
    if-lt v1, v2, :cond_fallback
    move-object v1, p2
    goto :goto_init

    :cond_fallback
    const-string v1, "crimson_fallback_key_2024_do_not_ship"
    const/4 v2, 0x0
    const/16 v3, 0x10
    invoke-virtual {v1, v2, v3}, Ljava/lang/String;->substring(II)Ljava/lang/String;
    move-result-object v1
    sget-object v2, Ljava/nio/charset/StandardCharsets;->UTF_8:Ljava/nio/charset/Charset;
    invoke-virtual {v1, v2}, Ljava/lang/String;->getBytes(Ljava/nio/charset/Charset;)[B
    move-result-object v1

    :goto_init
    new-instance v2, Ljavax/crypto/spec/SecretKeySpec;
    const-string v3, "AES"
    invoke-direct {v2, v1, v3}, Ljavax/crypto/spec/SecretKeySpec;-><init>([BLjava/lang/String;)V
    const/4 v1, 0x1
    invoke-virtual {v0, v1, v2}, Ljavax/crypto/Cipher;->init(ILjava/security/Key;)V

    sget-object v1, Ljava/nio/charset/StandardCharsets;->UTF_8:Ljava/nio/charset/Charset;
    invoke-virtual {p1, v1}, Ljava/lang/String;->getBytes(Ljava/nio/charset/Charset;)[B
    move-result-object v1
    invoke-virtual {v0, v1}, Ljavax/crypto/Cipher;->doFinal([B)[B
    move-result-object v0
    const/4 v1, 0x2
    invoke-static {v0, v1}, Landroid/util/Base64;->encodeToString([BI)Ljava/lang/String;
    move-result-object v0
    return-object v0
.end method`,
    methods: [
      { name: '<clinit>', signature: '()V', accessFlags: ['static', 'constructor'], lineStart: 15 },
      { name: 'nativeDeriveKey', signature: '([BI)[B', accessFlags: ['public', 'static', 'native'], lineStart: 19 },
      { name: 'nativeVerifyIntegrity', signature: '(Ljava/lang/String;)Z', accessFlags: ['public', 'static', 'native'], lineStart: 21 },
      { name: 'encryptLegacyRecord', signature: '(Ljava/lang/String;[B)Ljava/lang/String;', accessFlags: ['public'], lineStart: 23 },
      { name: 'deriveSessionKey', signature: '(Ljava/lang/String;)[B', accessFlags: ['public'], lineStart: 34 },
    ],
    fields: [
      { name: 'TAG', fieldType: 'String', accessFlags: ['private', 'static', 'final'] },
      { name: 'LEGACY_ALGO', fieldType: 'String', accessFlags: ['private', 'static', 'final'] },
      { name: 'FALLBACK_KEY', fieldType: 'String', accessFlags: ['private', 'static', 'final'] },
    ],
    xrefsIn: [
      {
        direction: 'in',
        className: 'com.crimson.vault.net.ApiClient',
        methodName: 'sendHeartbeat',
        line: 36,
        snippet: 'String token = vaultCipher.encryptLegacyRecord(payload, sessionKey);',
      },
      {
        direction: 'in',
        className: 'com.crimson.vault.ui.MainActivity',
        methodName: 'syncVaultState',
        line: 42,
        snippet: 'byte[] derived = cipher.deriveSessionKey(accountId);',
      },
    ],
    xrefsOut: [
      {
        direction: 'out',
        className: 'javax.crypto.Cipher',
        methodName: 'getInstance',
        line: 24,
        snippet: 'Cipher.getInstance("AES/ECB/PKCS5Padding")',
      },
      {
        direction: 'out',
        className: 'lib/arm64-v8a/libvault_crypto.so',
        methodName: 'Java_com_crimson_vault_crypto_VaultCipher_nativeDeriveKey',
        line: 36,
        snippet: 'JNI native bridge invocation',
      },
    ],
  },
  'com.crimson.vault.ui.DeepLinkBridgeActivity': {
    className: 'com.crimson.vault.ui.DeepLinkBridgeActivity',
    packageName: 'com.crimson.vault.ui',
    dexFile: 'classes.dex',
    accessFlags: ['public'],
    superClass: 'androidx.appcompat.app.AppCompatActivity',
    interfaces: [],
    javaSource: `package com.crimson.vault.ui;

import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.appcompat.app.AppCompatActivity;

public class DeepLinkBridgeActivity extends AppCompatActivity {
    private WebView webView;
    private String lastTarget;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        this.webView = new WebView(this);
        setContentView(this.webView);

        WebSettings settings = this.webView.getSettings();
        settings.setJavaScriptEnabled(true); // @rule CRIMSON-WEBVIEW-002
        settings.setDomStorageEnabled(true);
        this.webView.addJavascriptInterface(new VaultJsBridge(this), "CrimsonBridge");

        Uri incoming = getIntent().getData();
        if (incoming != null && "crimsonvault".equals(incoming.getScheme())) {
            String targetUrl = incoming.getQueryParameter("target");
            if (targetUrl != null) {
                this.lastTarget = targetUrl;
                // [!] Missing HTTPS host allowlist validation
                this.webView.loadUrl(targetUrl);
            }
        }
    }
}`,
    smaliSource: `.class public Lcom/crimson/vault/ui/DeepLinkBridgeActivity;
.super Landroidx/appcompat/app/AppCompatActivity;

.method protected onCreate(Landroid/os/Bundle;)V
    .registers 5
    invoke-super {p0, p1}, Landroidx/appcompat/app/AppCompatActivity;->onCreate(Landroid/os/Bundle;)V
    new-instance v0, Landroid/webkit/WebView;
    invoke-direct {v0, p0}, Landroid/webkit/WebView;-><init>(Landroid/content/Context;)V
    iput-object v0, p0, Lcom/crimson/vault/ui/DeepLinkBridgeActivity;->webView:Landroid/webkit/WebView;
    invoke-virtual {v0}, Landroid/webkit/WebView;->getSettings()Landroid/webkit/WebSettings;
    move-result-object v1
    const/4 v2, 0x1
    invoke-virtual {v1, v2}, Landroid/webkit/WebSettings;->setJavaScriptEnabled(Z)V
    invoke-virtual {p0}, Landroid/app/Activity;->getIntent()Landroid/content/Intent;
    move-result-object v1
    invoke-virtual {v1}, Landroid/content/Intent;->getData()Landroid/net/Uri;
    move-result-object v1
    if-eqz v1, :cond_done
    const-string v2, "target"
    invoke-virtual {v1, v2}, Landroid/net/Uri;->getQueryParameter(Ljava/lang/String;)Ljava/lang/String;
    move-result-object v1
    if-eqz v1, :cond_done
    invoke-virtual {v0, v1}, Landroid/webkit/WebView;->loadUrl(Ljava/lang/String;)V
    :cond_done
    return-void
.end method`,
    methods: [
      { name: 'onCreate', signature: '(Landroid/os/Bundle;)V', accessFlags: ['protected'], lineStart: 14 },
    ],
    fields: [
      { name: 'webView', fieldType: 'WebView', accessFlags: ['private'] },
      { name: 'lastTarget', fieldType: 'String', accessFlags: ['private'] },
    ],
    xrefsIn: [
      {
        direction: 'in',
        className: 'AndroidManifest.xml',
        methodName: 'intent-filter (crimsonvault://open)',
        line: 34,
        snippet: '<data android:scheme="crimsonvault" android:host="open" />',
      },
    ],
    xrefsOut: [
      {
        direction: 'out',
        className: 'android.webkit.WebView',
        methodName: 'loadUrl',
        line: 30,
        snippet: 'this.webView.loadUrl(targetUrl);',
      },
    ],
  },
  'com.crimson.vault.net.ApiClient': {
    className: 'com.crimson.vault.net.ApiClient',
    packageName: 'com.crimson.vault.net',
    dexFile: 'classes.dex',
    accessFlags: ['public', 'final'],
    superClass: 'java.lang.Object',
    interfaces: [],
    javaSource: `package com.crimson.vault.net;

import com.crimson.vault.crypto.VaultCipher;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;

public final class ApiClient {
    private static final String PRIMARY_HOST = "https://api.crimson-labs.example/v2/vault/heartbeat";
    // [!] Cleartext fallback endpoint
    private static final String LEGACY_SYNC = "http://api-legacy.crimson-labs.internal/v1/sync";

    private final OkHttpClient httpClient = new OkHttpClient();
    private final VaultCipher vaultCipher = new VaultCipher();

    public String buildLegacyEndpoint(String deviceId) {
        return LEGACY_SYNC + "?device=" + deviceId; // @rule CRIMSON-NET-003
    }

    public int sendHeartbeat(String payload, byte[] sessionKey) throws Exception {
        String token = this.vaultCipher.encryptLegacyRecord(payload, sessionKey);
        RequestBody body = RequestBody.create(token, MediaType.parse("application/json"));
        Request req = new Request.Builder()
                .url(PRIMARY_HOST)
                .header("X-Vault-Client", "2.4.1")
                .post(body)
                .build();
        try (Response resp = this.httpClient.newCall(req).execute()) {
            return resp.code();
        }
    }
}`,
    smaliSource: `.class public final Lcom/crimson/vault/net/ApiClient;
.super Ljava/lang/Object;

.field private static final LEGACY_SYNC:Ljava/lang/String; = "http://api-legacy.crimson-labs.internal/v1/sync"
.field private static final PRIMARY_HOST:Ljava/lang/String; = "https://api.crimson-labs.example/v2/vault/heartbeat"

.method public buildLegacyEndpoint(Ljava/lang/String;)Ljava/lang/String;
    .registers 4
    new-instance v0, Ljava/lang/StringBuilder;
    invoke-direct {v0}, Ljava/lang/StringBuilder;-><init>()V
    const-string v1, "http://api-legacy.crimson-labs.internal/v1/sync?device="
    invoke-virtual {v0, v1}, Ljava/lang/StringBuilder;->append(Ljava/lang/String;)Ljava/lang/StringBuilder;
    invoke-virtual {v0, p1}, Ljava/lang/StringBuilder;->append(Ljava/lang/String;)Ljava/lang/StringBuilder;
    invoke-virtual {v0}, Ljava/lang/StringBuilder;->toString()Ljava/lang/String;
    move-result-object v0
    return-object v0
.end method`,
    methods: [
      { name: 'buildLegacyEndpoint', signature: '(Ljava/lang/String;)Ljava/lang/String;', accessFlags: ['public'], lineStart: 18 },
      { name: 'sendHeartbeat', signature: '(Ljava/lang/String;[B)I', accessFlags: ['public'], lineStart: 22 },
    ],
    fields: [
      { name: 'PRIMARY_HOST', fieldType: 'String', accessFlags: ['private', 'static', 'final'] },
      { name: 'LEGACY_SYNC', fieldType: 'String', accessFlags: ['private', 'static', 'final'] },
    ],
    xrefsIn: [
      {
        direction: 'in',
        className: 'com.crimson.vault.ui.MainActivity',
        methodName: 'syncVaultState',
        line: 44,
        snippet: 'apiClient.sendHeartbeat(snapshotJson, derived);',
      },
    ],
    xrefsOut: [
      {
        direction: 'out',
        className: 'com.crimson.vault.crypto.VaultCipher',
        methodName: 'encryptLegacyRecord',
        line: 23,
        snippet: 'this.vaultCipher.encryptLegacyRecord(payload, sessionKey);',
      },
    ],
  },
  'com.crimson.vault.storage.VaultExportProvider': {
    className: 'com.crimson.vault.storage.VaultExportProvider',
    packageName: 'com.crimson.vault.storage',
    dexFile: 'classes2.dex',
    accessFlags: ['public'],
    superClass: 'android.content.ContentProvider',
    interfaces: [],
    javaSource: `package com.crimson.vault.storage;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import java.io.File;
import java.io.FileNotFoundException;

public class VaultExportProvider extends ContentProvider {
    private static final String EXPORT_PREFIX = "/vault/exports/";

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        String rel = uri.getPath();
        // [!] Missing canonical path containment check against filesDir
        File target = new File(getContext().getFilesDir(), rel != null ? rel : EXPORT_PREFIX);
        return ParcelFileDescriptor.open(target, ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public Cursor query(Uri u, String[] p, String s, String[] sa, String so) { return null; }
    @Override
    public String getType(Uri uri) { return "application/octet-stream"; }
    @Override
    public Uri insert(Uri uri, ContentValues values) { return null; }
    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) { return 0; }
    @Override
    public int update(Uri uri, ContentValues values, String s, String[] sa) { return 0; }
}`,
    smaliSource: `.class public Lcom/crimson/vault/storage/VaultExportProvider;
.super Landroid/content/ContentProvider;

.method public openFile(Landroid/net/Uri;Ljava/lang/String;)Landroid/os/ParcelFileDescriptor;
    .registers 5
    invoke-virtual {p1}, Landroid/net/Uri;->getPath()Ljava/lang/String;
    move-result-object v0
    invoke-virtual {p0}, Landroid/content/ContentProvider;->getContext()Landroid/content/Context;
    move-result-object v1
    invoke-virtual {v1}, Landroid/content/Context;->getFilesDir()Ljava/io/File;
    move-result-object v1
    new-instance v2, Ljava/io/File;
    invoke-direct {v2, v1, v0}, Ljava/io/File;-><init>(Ljava/io/File;Ljava/lang/String;)V
    const/high16 v0, 0x10000000
    invoke-static {v2, v0}, Landroid/os/ParcelFileDescriptor;->open(Ljava/io/File;I)Landroid/os/ParcelFileDescriptor;
    move-result-object v0
    return-object v0
.end method`,
    methods: [
      { name: 'onCreate', signature: '()Z', accessFlags: ['public'], lineStart: 15 },
      { name: 'openFile', signature: '(Landroid/net/Uri;Ljava/lang/String;)Landroid/os/ParcelFileDescriptor;', accessFlags: ['public'], lineStart: 20 },
    ],
    fields: [{ name: 'EXPORT_PREFIX', fieldType: 'String', accessFlags: ['private', 'static', 'final'] }],
    xrefsIn: [
      {
        direction: 'in',
        className: 'AndroidManifest.xml',
        methodName: 'provider (com.crimson.vault.export)',
        line: 44,
        snippet: 'android:exported="true" android:grantUriPermissions="true"',
      },
    ],
    xrefsOut: [],
  },
  'com.crimson.vault.ui.MainActivity': {
    className: 'com.crimson.vault.ui.MainActivity',
    packageName: 'com.crimson.vault.ui',
    dexFile: 'classes.dex',
    accessFlags: ['public'],
    superClass: 'androidx.appcompat.app.AppCompatActivity',
    interfaces: [],
    javaSource: `package com.crimson.vault.ui;

import android.os.Bundle;
import androidx.appcompat.app.AppCompatActivity;
import com.crimson.vault.crypto.VaultCipher;
import com.crimson.vault.net.ApiClient;

public class MainActivity extends AppCompatActivity {
    private final VaultCipher cipher = new VaultCipher();
    private final ApiClient apiClient = new ApiClient();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Resource resolved via pure-Rust ARSC decoder:
        setContentView(0x7f0b001c /* @layout/activity_main */);
    }

    public void syncVaultState(String accountId, String snapshotJson) throws Exception {
        byte[] derived = this.cipher.deriveSessionKey(accountId);
        this.apiClient.sendHeartbeat(snapshotJson, derived);
    }
}`,
    smaliSource: `.class public Lcom/crimson/vault/ui/MainActivity;
.super Landroidx/appcompat/app/AppCompatActivity;

.method protected onCreate(Landroid/os/Bundle;)V
    .registers 3
    invoke-super {p0, p1}, Landroidx/appcompat/app/AppCompatActivity;->onCreate(Landroid/os/Bundle;)V
    const v0, 0x7f0b001c  # @layout/activity_main
    invoke-virtual {p0, v0}, Landroidx/appcompat/app/AppCompatActivity;->setContentView(I)V
    return-void
.end method`,
    methods: [
      { name: 'onCreate', signature: '(Landroid/os/Bundle;)V', accessFlags: ['protected'], lineStart: 13 },
      { name: 'syncVaultState', signature: '(Ljava/lang/String;Ljava/lang/String;)V', accessFlags: ['public'], lineStart: 19 },
    ],
    fields: [
      { name: 'cipher', fieldType: 'VaultCipher', accessFlags: ['private', 'final'] },
      { name: 'apiClient', fieldType: 'ApiClient', accessFlags: ['private', 'final'] },
    ],
    xrefsIn: [],
    xrefsOut: [
      {
        direction: 'out',
        className: 'com.crimson.vault.crypto.VaultCipher',
        methodName: 'deriveSessionKey',
        line: 20,
        snippet: 'byte[] derived = this.cipher.deriveSessionKey(accountId);',
      },
      {
        direction: 'out',
        className: 'com.crimson.vault.net.ApiClient',
        methodName: 'sendHeartbeat',
        line: 21,
        snippet: 'this.apiClient.sendHeartbeat(snapshotJson, derived);',
      },
    ],
  },
};

export const DEMO_DEVICES: DynamicDevice[] = [
  {
    id: 'sim-pixel-9-pro',
    name: 'Pixel 9 Pro (Built-in Replay Sandbox)',
    androidVersion: 'Android 15 (API 35)',
    abi: 'arm64-v8a',
    transport: 'replay_sandbox',
    engine: 'replay_sandbox',
    status: 'online',
  },
  {
    id: 'emulator-5554',
    name: 'Android Emulator · ADB Direct',
    androidVersion: 'Android 14 (API 34)',
    abi: 'x86_64',
    transport: 'adb_tcp',
    engine: 'frida_embedded',
    status: 'online',
  },
];

export const DEMO_PROCESSES: ProcessInfo[] = [
  { pid: 14820, name: 'com.crimson.vault', user: 'u0_a241', debuggable: true },
  { pid: 14912, name: 'com.crimson.vault:sync', user: 'u0_a241', debuggable: true },
  { pid: 11204, name: 'com.android.systemui', user: 'u0_a112', debuggable: false },
];

export const DEMO_PROBES: ProbeTemplate[] = [
  {
    id: 'probe.crypto',
    name: 'Crypto API Hygiene Monitor',
    category: 'crypto',
    description: 'Observes Cipher.getInstance(), SecretKeySpec & MessageDigest calls to detect weak algorithms (ECB/MD5/SHA-1) at runtime.',
    pluginId: 'plugin.crimson-resonance',
    defaultEnabled: true,
    scriptPreview: `// Megumin Defensive Probe: Crypto Hygiene Telemetry
Megumin.observeJava("javax.crypto.Cipher", "getInstance", {
  onEnter(ctx, args) {
    const algo = String(args[0]);
    const weak = /ECB|DES|MD5|SHA-?1/i.test(algo);
    Megumin.emit("crypto", weak ? "alert" : "info", {
      api: "Cipher.getInstance",
      algorithm: algo,
      weakAlgorithm: weak,
      caller: ctx.topAppFrame()
    });
  }
});`,
  },
  {
    id: 'probe.network',
    name: 'Network & Endpoint Telemetry',
    category: 'network',
    description: 'Logs outbound OkHttp / HttpURLConnection hosts, schemes (flags cleartext HTTP), and response status codes.',
    pluginId: 'plugin.crimson-resonance',
    defaultEnabled: true,
    scriptPreview: `// Megumin Defensive Probe: HTTP/TLS Endpoint Audit
Megumin.observeJava("okhttp3.RealCall", "execute", {
  onEnter(ctx) {
    const url = ctx.thisObj.request().url().toString();
    Megumin.emit("network", url.startsWith("http://") ? "warn" : "info", {
      url,
      cleartext: url.startsWith("http://"),
      method: ctx.thisObj.request().method()
    });
  }
});`,
  },
  {
    id: 'probe.lifecycle',
    name: 'Activity & Intent Lifecycle Tracer',
    category: 'lifecycle',
    description: 'Traces Activity launches, incoming DeepLink URIs, and Service bindings for component boundary auditing.',
    pluginId: 'plugin.crimson-resonance',
    defaultEnabled: true,
    scriptPreview: `// Megumin Defensive Probe: Component & Intent Tracer
Megumin.observeJava("android.app.Activity", "onCreate", {
  onEnter(ctx) {
    const intent = ctx.thisObj.getIntent();
    Megumin.emit("lifecycle", "info", {
      activity: ctx.thisObj.getClass().getName(),
      action: intent ? intent.getAction() : null,
      dataUri: intent && intent.getData() ? intent.getData().toString() : null
    });
  }
});`,
  },
  {
    id: 'probe.storage',
    name: 'Storage, Prefs & SQLite I/O Watch',
    category: 'storage',
    description: 'Monitors SharedPreferences writes, ContentProvider file opens, and local database file access.',
    pluginId: 'plugin.crimson-resonance',
    defaultEnabled: false,
    scriptPreview: `// Megumin Defensive Probe: Storage I/O Audit
Megumin.observeJava("android.content.ContentProvider", "openFile", {
  onEnter(ctx, args) {
    Megumin.emit("storage", "warn", {
      provider: ctx.thisObj.getClass().getName(),
      uri: String(args[0]),
      mode: String(args[1])
    });
  }
});`,
  },
  {
    id: 'probe.method_trace',
    name: 'Custom Method Call Tracer',
    category: 'trace',
    description: 'Lightweight entry/exit/duration debugger for any Java class or JNI entry point selected from Arcane Codex.',
    pluginId: 'plugin.crimson-resonance',
    defaultEnabled: false,
    scriptPreview: `// Megumin Defensive Probe: Method Performance & Argument Debugger
Megumin.traceMethod("com.crimson.vault.crypto.VaultCipher", "deriveSessionKey", {
  logArgs: true,
  logDurationMs: true
});`,
  },
];

export const DEMO_DYNAMIC_EVENTS: DynamicEvent[] = [
  {
    id: 'evt_01',
    timestamp: '00:11:02.114',
    category: 'lifecycle',
    severity: 'info',
    probeId: 'probe.lifecycle',
    title: 'Activity.onCreate -> com.crimson.vault.ui.MainActivity',
    className: 'com.crimson.vault.ui.MainActivity',
    methodName: 'onCreate',
    payload: { action: 'android.intent.action.MAIN', dataUri: null, thread: 'main' },
  },
  {
    id: 'evt_02',
    timestamp: '00:11:03.408',
    category: 'crypto',
    severity: 'alert',
    probeId: 'probe.crypto',
    title: 'Weak Cipher Mode Observed: AES/ECB/PKCS5Padding',
    className: 'com.crimson.vault.crypto.VaultCipher',
    methodName: 'encryptLegacyRecord',
    payload: { algorithm: 'AES/ECB/PKCS5Padding', weakAlgorithm: true, keyBytes: 16, fallbackTriggered: true },
  },
  {
    id: 'evt_03',
    timestamp: '00:11:04.019',
    category: 'network',
    severity: 'warn',
    probeId: 'probe.network',
    title: 'Cleartext HTTP Request -> api-legacy.crimson-labs.internal',
    className: 'com.crimson.vault.net.ApiClient',
    methodName: 'buildLegacyEndpoint',
    payload: { method: 'GET', url: 'http://api-legacy.crimson-labs.internal/v1/sync?device=px9', cleartext: true },
  },
  {
    id: 'evt_04',
    timestamp: '00:11:04.882',
    category: 'network',
    severity: 'info',
    probeId: 'probe.network',
    title: 'HTTPS POST 200 -> api.crimson-labs.example/v2/vault/heartbeat',
    className: 'com.crimson.vault.net.ApiClient',
    methodName: 'sendHeartbeat',
    payload: { method: 'POST', status: 200, tlsVersion: 'TLSv1.3', durationMs: 84 },
  },
];

export const DEMO_PLUGINS: PluginInfo[] = [
  {
    id: 'plugin.apk-core',
    name: 'ApkUnsealer',
    version: '0.1.0',
    kind: 'builtin_rust',
    description: 'Pure-Rust APK/ZIP archive reader, binary AXML AndroidManifest decoder, ARSC resource table resolver, and APK Signature v1/v2/v3 inspector.',
    author: 'Megumin Core',
    enabled: true,
    hooks: ['PostWorkspaceLoad'],
    toolCount: 5,
    explosionStages: ['stage.unseal', 'stage.manifest'],
    permissions: ['ReadStatic', 'FilesystemRead'],
    invocations: 24,
    avgLatencyMs: 18,
  },
  {
    id: 'plugin.dex-decompiler',
    name: 'CrimsonDex',
    version: '0.1.0',
    kind: 'builtin_rust',
    description: 'Pure-Rust multi-DEX parser, full Dalvik Smali disassembler, SSA-folded Java pseudo-decompiler with ARSC inlining, and global XRef engine.',
    author: 'Megumin Core',
    enabled: true,
    hooks: ['PreDecompile', 'PostDecompile'],
    toolCount: 6,
    explosionStages: ['stage.dex_index'],
    permissions: ['ReadStatic'],
    invocations: 41,
    avgLatencyMs: 26,
  },
  {
    id: 'plugin.elf-inspector',
    name: 'NativeElfForge',
    version: '0.1.0',
    kind: 'builtin_rust',
    description: 'Pure-Rust ELF (.so) binary inspector powered by goblin: JNI export discovery, DT_NEEDED graph, string scanner, and PIE/NX/RELRO/Canary checks.',
    author: 'Megumin Core',
    enabled: true,
    hooks: ['PostWorkspaceLoad'],
    toolCount: 2,
    explosionStages: ['stage.elf_audit'],
    permissions: ['ReadStatic'],
    invocations: 9,
    avgLatencyMs: 31,
  },
  {
    id: 'plugin.crimson-rules',
    name: 'ChunchunmaruAudit',
    version: '0.1.0',
    kind: 'builtin_rust',
    description: 'Declarative static audit engine for Manifest hygiene, Crypto API misuse, WebView exposure, secret scanning, and SDK/packer fingerprinting.',
    author: 'Megumin Core',
    enabled: true,
    hooks: ['OnFindingCreated'],
    toolCount: 3,
    explosionStages: ['stage.static_rules'],
    permissions: ['ReadStatic'],
    invocations: 12,
    avgLatencyMs: 44,
  },
  {
    id: 'plugin.crimson-resonance',
    name: 'CrimsonResonance',
    version: '0.1.0',
    kind: 'builtin_rust',
    description: 'Embedded pure-Rust ADB wire-protocol client + in-process instrumentation bridge (frida-rust feature + ADB/Replay telemetry engine).',
    author: 'Megumin Core',
    enabled: true,
    hooks: ['OnDynamicEvent'],
    toolCount: 6,
    explosionStages: [],
    permissions: ['DynamicObserve', 'DynamicInstrument'],
    invocations: 15,
    avgLatencyMs: 19,
  },
  {
    id: 'plugin.chomusuke-ai',
    name: 'ChomusukeFamiliar',
    version: '0.1.0',
    kind: 'builtin_rust',
    description: 'Built-in streaming AI Agent Harness with multi-turn tool calling across all registered plugins + Explosion risk synthesis stage.',
    author: 'Megumin Core',
    enabled: true,
    hooks: ['PreToolCall', 'PostToolCall'],
    toolCount: 2,
    explosionStages: ['stage.ai_verdict'],
    permissions: ['ReadStatic', 'Network'],
    invocations: 8,
    avgLatencyMs: 320,
  },
  {
    id: 'plugin.wasm.proto-sniffer',
    name: 'ProtobufWireDecoder',
    version: '0.4.2',
    kind: 'wasm',
    description: 'Sandboxed WASM plugin (wasmtime ABI) that detects embedded Protobuf descriptors & gRPC service definitions inside DEX/assets.',
    author: 'Community Grimoire',
    enabled: true,
    hooks: ['PostDecompile'],
    toolCount: 1,
    explosionStages: [],
    permissions: ['ReadStatic'],
    invocations: 4,
    avgLatencyMs: 12,
  },
  {
    id: 'plugin.pack.owasp-masvs',
    name: 'OWASP MASVS L2 Rulepack',
    version: '2.1.0',
    kind: 'declarative_pack',
    description: 'Hot-reloadable Harness skill & YAML rule pack mapping findings directly to OWASP MASVS-CRYPTO, MASVS-STORAGE & MASVS-PLATFORM controls.',
    author: 'Security Guild',
    enabled: true,
    hooks: ['OnFindingCreated'],
    toolCount: 1,
    explosionStages: [],
    permissions: ['ReadStatic'],
    invocations: 6,
    avgLatencyMs: 7,
  },
];

export const DEMO_TOOLS: ToolDescriptor[] = [
  {
    id: 'apk.get_summary',
    pluginId: 'plugin.apk-core',
    name: 'Get APK Summary',
    description: 'Return package identity, SDK targets, signature schemes, DEX counts, and detected SDK fingerprints.',
    category: 'workspace',
    permissionScope: 'ReadStatic',
    readOnly: true,
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    id: 'apk.get_manifest',
    pluginId: 'plugin.apk-core',
    name: 'Get Decoded AndroidManifest',
    description: 'Decode binary AndroidManifest.xml (AXML) into readable XML plus structured permissions and exported component flags.',
    category: 'static',
    permissionScope: 'ReadStatic',
    readOnly: true,
    inputSchema: { type: 'object', properties: { includeXml: { type: 'boolean', default: true } } },
  },
  {
    id: 'dex.list_classes',
    pluginId: 'plugin.dex-decompiler',
    name: 'List DEX Classes',
    description: 'Filter indexed classes across all multi-DEX files by package prefix or substring.',
    category: 'static',
    permissionScope: 'ReadStatic',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional class/package filter' },
        limit: { type: 'integer', default: 50 },
      },
    },
  },
  {
    id: 'dex.decompile_class',
    pluginId: 'plugin.dex-decompiler',
    name: 'Decompile Class (Java + Smali)',
    description: 'Decompile any DEX class into readable Java pseudocode, exact Dalvik Smali, and bidirectional XRefs.',
    category: 'static',
    permissionScope: 'ReadStatic',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        className: { type: 'string', example: 'com.crimson.vault.crypto.VaultCipher' },
      },
      required: ['className'],
    },
  },
  {
    id: 'dex.find_xrefs',
    pluginId: 'plugin.dex-decompiler',
    name: 'Find Cross-References',
    description: 'Query incoming callers and outgoing callees for a class, method, or field symbol.',
    category: 'static',
    permissionScope: 'ReadStatic',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: { symbol: { type: 'string', example: 'VaultCipher.encryptLegacyRecord' } },
      required: ['symbol'],
    },
  },
  {
    id: 'dex.search_strings',
    pluginId: 'plugin.dex-decompiler',
    name: 'Search DEX Strings',
    description: 'Search constant strings across all classes*.dex and return exact referencing class & method locations.',
    category: 'static',
    permissionScope: 'ReadStatic',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', example: 'AES/ECB' } },
      required: ['query'],
    },
  },
  {
    id: 'elf.list_libraries',
    pluginId: 'plugin.elf-inspector',
    name: 'List Native ELF (.so) Libraries',
    description: 'Inspect all bundled .so binaries with ABI, JNI export count, and PIE/NX/RELRO/Canary status.',
    category: 'static',
    permissionScope: 'ReadStatic',
    readOnly: true,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    id: 'rules.run_audit',
    pluginId: 'plugin.crimson-rules',
    name: 'Run Crimson Static Audit',
    description: 'Execute all enabled built-in and declarative static security audit rules across the current workspace.',
    category: 'audit',
    permissionScope: 'ReadStatic',
    readOnly: true,
    inputSchema: { type: 'object', properties: { minSeverity: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] } } },
  },
  {
    id: 'dynamic.list_devices',
    pluginId: 'plugin.crimson-resonance',
    name: 'List ADB & Sandbox Devices',
    description: 'Query connected Android devices via pure-Rust ADB protocol plus built-in replay sandbox.',
    category: 'dynamic',
    permissionScope: 'DynamicObserve',
    readOnly: true,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    id: 'dynamic.deploy_probe',
    pluginId: 'plugin.crimson-resonance',
    name: 'Deploy Defensive Telemetry Probe',
    description: 'Attach a read-only telemetry probe (crypto/network/lifecycle/storage) to an active dynamic session.',
    category: 'dynamic',
    permissionScope: 'DynamicInstrument',
    readOnly: false,
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string' },
        probeId: { type: 'string', example: 'probe.crypto' },
      },
      required: ['probeId'],
    },
  },
];

export const DEMO_INVOCATIONS: ToolInvocationRecord[] = [
  {
    id: 'inv_104',
    toolId: 'dex.decompile_class',
    pluginId: 'plugin.dex-decompiler',
    source: 'mcpClient',
    timestamp: '00:11:18',
    durationMs: 14,
    ok: true,
    args: { className: 'com.crimson.vault.crypto.VaultCipher' },
    summary: 'Returned 38 lines Java + 57 lines Smali (2 xrefs in, 2 out)',
  },
  {
    id: 'inv_103',
    toolId: 'rules.run_audit',
    pluginId: 'plugin.crimson-rules',
    source: 'explosionDag',
    timestamp: '00:10:03',
    durationMs: 264,
    ok: true,
    args: { minSeverity: 'low' },
    summary: '7 findings detected (1 critical, 3 high, 2 medium, 1 low)',
  },
  {
    id: 'inv_102',
    toolId: 'apk.get_manifest',
    pluginId: 'plugin.apk-core',
    source: 'builtinAi',
    timestamp: '00:10:02',
    durationMs: 11,
    ok: true,
    args: { includeXml: false },
    summary: 'Decoded binary AXML · 4 components · usesCleartextTraffic=true',
  },
  {
    id: 'inv_101',
    toolId: 'elf.list_libraries',
    pluginId: 'plugin.elf-inspector',
    source: 'explosionDag',
    timestamp: '00:10:02',
    durationMs: 31,
    ok: true,
    args: {},
    summary: 'Inspected 3 ELF libraries · 5 JNI exports discovered',
  },
];

export const DEMO_AI_CONFIG: AiConfig = {
  provider: 'deepseek',
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  hasApiKey: false,
  maxToolRounds: 8,
};

export const DEMO_AI_MESSAGES: AiChatMessage[] = [
  {
    id: 'msg_welcome',
    role: 'assistant',
    timestamp: '00:10:05',
    model: 'Chomusuke Harness',
    mode: 'local-deterministic',
    content:
      '喵～我是 **Chomusuke (ちょむすけ)**，Megumin 工坊的内置分析使魔。\n\n我已经通过 Harness Tool Router 自动挂载了 **10 个分析工具**，可以替你反编译类、追踪 XRefs、审查 Manifest/ELF 风险，或部署防御性动态探针。\n\n试试点击下方快捷指令，或直接问我：`分析 VaultCipher 的加密风险与调用链`！',
    toolCalls: [
      {
        id: 'tc_init_1',
        toolId: 'apk.get_summary',
        args: {},
        status: 'completed',
        durationMs: 6,
        summary: 'com.crimson.vault v2.4.1 · 248 classes · 7 findings',
      },
    ],
  },
];
