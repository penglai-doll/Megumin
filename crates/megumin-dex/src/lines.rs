use super::*;
/// A link resolves to a rendered Java line only when the method and statement are unambiguous.
fn line(source: &str, method: &str, needle: &str) -> Option<usize> {
    let signature = format!("{method}(");
    let mut active = false;
    let mut declarations = Vec::new();
    let mut matches = Vec::new();
    for (i, s) in source.lines().enumerate() {
        if s.starts_with("    ") && !s.starts_with("        ") && s.trim_end().ends_with('{') {
            active = s.contains(&signature);
            if active {
                declarations.push(i + 1);
            }
        } else if s == "    }" {
            active = false;
        } else if active && !needle.is_empty() && s.contains(needle) {
            matches.push(i + 1);
        }
    }
    if matches.len() == 1 {
        Some(matches[0])
    } else if declarations.len() == 1 {
        Some(declarations[0])
    } else {
        None
    }
}
fn visit(
    w: &WorkspaceState,
    groups: BTreeMap<String, Vec<usize>>,
    mut apply: impl FnMut(usize, &str),
) {
    let Ok(index) = w.get::<DexIndex>() else {
        return;
    };
    for (class, indices) in groups {
        let Some(&(u, ci)) = index.classes.get(&class) else {
            continue;
        };
        let unit = &index.units[u];
        let java = NativeDecompiler.decompile(&unit.dex, &unit.bytes, ci);
        for i in indices {
            apply(i, &java);
        }
    }
}
pub fn findings(w: &WorkspaceState, rows: &mut [SecurityFinding]) {
    let mut groups: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (i, r) in rows.iter().enumerate() {
        if let Some(c) = &r.location.class_name {
            groups.entry(c.clone()).or_default().push(i);
        }
    }
    visit(w, groups, |i, java| {
        let r = &mut rows[i];
        let needle = match r.rule_id.as_str() {
            "CRYPTO-ECB" | "CRYPTO-DIGEST" => "getInstance(",
            "CRYPTO-MATERIAL" => "new ",
            "CRYPTO-TRUST" => "ALLOW_ALL_HOSTNAME_VERIFIER",
            "WEBVIEW-SETTINGS" => "addJavascriptInterface(",
            _ => &r.evidence,
        };
        if let Some(m) = &r.location.method_name {
            r.location.line = line(java, m, needle);
        }
    });
}
pub(super) fn strings(w: &WorkspaceState, rows: &mut [StringMatch]) {
    let mut groups: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (i, r) in rows.iter().enumerate() {
        if !r.class_name.is_empty() {
            groups.entry(r.class_name.clone()).or_default().push(i);
        }
    }
    visit(w, groups, |i, java| {
        let r = &mut rows[i];
        r.line = line(java, &r.method_name, &r.value).unwrap_or(0);
    });
}
