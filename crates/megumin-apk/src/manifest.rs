use asc_arsc::ResTable;
use asc_axml::{Attribute, Element};
use megumin_plugin_api::*;
fn text(a: Option<&Attribute>, table: Option<&ResTable>) -> Option<String> {
    let a = a?;
    if let (Some(id), Some(t)) = (a.reference(), table) {
        if let Ok(r) = t.resolve_default(id) {
            if let asc_arsc::EntryValue::Simple(v) = r.value {
                if v.kind == asc_axml::TYPE_STRING {
                    return t.string(v.data).map(|s| s.into_owned());
                }
            }
        }
    }
    Some(a.value.clone())
}
fn attr(e: &Element, k: &str) -> Option<String> {
    e.android(k).map(|a| a.value.clone())
}
fn integer(e: &Element, k: &str) -> Option<usize> {
    e.android(k)?.as_int()?.try_into().ok()
}
fn flag(e: &Element, k: &str, default: bool) -> bool {
    e.android(k).and_then(Attribute::as_bool).unwrap_or(default)
}
fn permission(name: &str) -> ManifestPermission {
    let level = match name.strip_prefix("android.permission.") {
        Some(
            "CAMERA"
            | "ACCESS_FINE_LOCATION"
            | "ACCESS_COARSE_LOCATION"
            | "ACCESS_BACKGROUND_LOCATION"
            | "RECORD_AUDIO"
            | "READ_CONTACTS"
            | "WRITE_CONTACTS"
            | "READ_PHONE_STATE"
            | "CALL_PHONE"
            | "READ_SMS"
            | "SEND_SMS"
            | "RECEIVE_SMS"
            | "READ_EXTERNAL_STORAGE"
            | "WRITE_EXTERNAL_STORAGE"
            | "READ_MEDIA_IMAGES"
            | "READ_MEDIA_AUDIO"
            | "READ_MEDIA_VIDEO"
            | "POST_NOTIFICATIONS"
            | "BLUETOOTH_CONNECT"
            | "BLUETOOTH_SCAN"
            | "READ_CALL_LOG"
            | "WRITE_CALL_LOG"
            | "GET_ACCOUNTS"
            | "READ_CALENDAR"
            | "WRITE_CALENDAR"
            | "BODY_SENSORS",
        ) => "dangerous",
        Some(
            "INTERNET"
            | "ACCESS_NETWORK_STATE"
            | "ACCESS_WIFI_STATE"
            | "WAKE_LOCK"
            | "VIBRATE"
            | "RECEIVE_BOOT_COMPLETED"
            | "FOREGROUND_SERVICE",
        ) => "normal",
        Some(
            "WRITE_SECURE_SETTINGS"
            | "BIND_ACCESSIBILITY_SERVICE"
            | "BIND_VPN_SERVICE"
            | "BIND_NOTIFICATION_LISTENER_SERVICE",
        ) => "signature",
        _ => "unknown",
    };
    ManifestPermission {
        name: name.into(),
        protection_level: level.into(),
        reason: match name.strip_prefix("android.permission.").unwrap_or(name) {
            "CAMERA"=>"使用相机拍摄图像或视频","RECORD_AUDIO"=>"使用麦克风录音","READ_CONTACTS"=>"读取联系人","WRITE_CONTACTS"=>"写入联系人",
            "INTERNET"=>"建立网络连接","ACCESS_NETWORK_STATE"=>"读取网络连接状态","ACCESS_WIFI_STATE"=>"读取无线网络状态",
            "ACCESS_FINE_LOCATION"=>"访问精确位置","ACCESS_COARSE_LOCATION"=>"访问大致位置","ACCESS_BACKGROUND_LOCATION"=>"在后台访问位置",
            "READ_SMS"=>"读取短信","SEND_SMS"=>"发送短信","READ_PHONE_STATE"=>"读取电话状态","POST_NOTIFICATIONS"=>"显示通知",
            _=>match level {
            "dangerous" => "运行时敏感权限",
            "normal" => "安装时授予的普通权限",
            "signature" => "平台签名权限",
            _ => "需核对声明此权限的应用与系统版本",
        }}
        .into(),
    }
}
pub fn decode(bytes: &[u8], table: Option<&ResTable>) -> Result<(ApkSummary, ManifestInfo)> {
    let resolver = table.map(|t| t as &dyn asc_axml::Resolver);
    let root = asc_axml::parse_tree(bytes, resolver)?;
    ensure!(root.name == "manifest", "manifest root required");
    let package = root
        .plain("package")
        .context("manifest package missing")?
        .value
        .clone();
    let sdk = root.children_named("uses-sdk").next();
    let min = sdk.and_then(|s| integer(s, "minSdkVersion")).unwrap_or(1);
    let target = sdk
        .and_then(|s| integer(s, "targetSdkVersion"))
        .unwrap_or(min);
    let app = root.children_named("application").next();
    let summary = ApkSummary {
        package_name: package.clone(),
        app_name: app
            .and_then(|a| text(a.android("label"), table))
            .unwrap_or_else(|| package.clone()),
        version_name: text(root.android("versionName"), table).unwrap_or_default(),
        version_code: integer(&root, "versionCode").unwrap_or(0),
        icon_path: app.and_then(|a|text(a.android("icon").or_else(||a.android("roundIcon")),table)),
        compile_sdk: integer(&root,"compileSdkVersion").or_else(||root.plain("platformBuildVersionCode")?.value.parse().ok()),
        min_sdk: min,
        target_sdk: target,
        ..Default::default()
    };
    let mut m = ManifestInfo {
        xml: asc_axml::decode_with(bytes, resolver)?,
        permissions: root
            .children
            .iter()
            .filter(|c| {
                matches!(
                    c.name.as_str(),
                    "uses-permission" | "uses-permission-sdk-23" | "uses-permission-sdk-m"
                )
            })
            .filter_map(|e| attr(e, "name"))
            .map(|n| permission(&n))
            .collect(),
        ..Default::default()
    };
    if let Some(app) = app {
        m.debuggable = flag(app, "debuggable", false);
        m.allow_backup = flag(app, "allowBackup", true);
        m.uses_cleartext_traffic = flag(app, "usesCleartextTraffic", target < 28);
        m.network_security_config = attr(app, "networkSecurityConfig");
        for c in &app.children {
            let kind = match c.name.as_str() {
                "activity-alias" => "activity",
                s @ ("activity" | "service" | "receiver" | "provider") => s,
                _ => continue,
            };
            let Some(name) = attr(c, "name") else {
                continue;
            };
            let full = if name.starts_with('.') {
                format!("{package}{name}")
            } else if !name.contains('.') {
                format!("{package}.{name}")
            } else {
                name
            };
            let mut filters = Vec::new();
            for filter in c.children_named("intent-filter") {
                for part in &filter.children {
                    match part.name.as_str() {
                        "action" | "category" => {
                            if let Some(v) = attr(part, "name") {
                                filters.push(v)
                            }
                        }
                        "data" => {
                            let attrs = part
                                .attrs
                                .iter()
                                .map(|a| format!("{}={}", a.name, a.value))
                                .collect::<Vec<_>>();
                            filters.push(attrs.join(" "));
                        }
                        _ => (),
                    }
                }
            }
            let default_export = if kind == "provider" {
                target < 17
            } else {
                c.children_named("intent-filter").next().is_some()
            };
            let default_permission = attr(c, "permission")
                .or_else(|| attr(app, "permission"))
                .filter(|v| !v.is_empty());
            let (permission, note) = if kind == "provider" {
                let read = attr(c, "readPermission")
                    .or_else(|| default_permission.clone())
                    .filter(|v| !v.is_empty());
                let write = attr(c, "writePermission")
                    .or(default_permission)
                    .filter(|v| !v.is_empty());
                match (read, write) {
                    (Some(r), Some(w)) if r != w => (Some(format!("read={r}, write={w}")), None),
                    (Some(r), Some(_)) => (Some(r), None),
                    (Some(_), None) => (None, Some("No default write permission".into())),
                    (None, Some(_)) => (None, Some("No default read permission".into())),
                    (None, None) => (None, None),
                }
            } else {
                (default_permission, None)
            };
            m.components.push(ManifestComponent {
                name: full,
                kind: kind.into(),
                exported: flag(c, "exported", default_export),
                permission,
                risk_note: note,
                intent_filters: filters,
            });
        }
    }
    Ok((summary, m))
}
