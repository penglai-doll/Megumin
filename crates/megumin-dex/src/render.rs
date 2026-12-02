use super::*;
use std::{fmt::Write, sync::LazyLock};
pub trait DecompilerBackend {
    fn decompile(&self, dex: &DexFile, bytes: &[u8], ci: usize) -> String;
}
pub struct NativeDecompiler;
impl DecompilerBackend for NativeDecompiler {
    fn decompile(&self, dex: &DexFile, bytes: &[u8], ci: usize) -> String {
        droidsaw_dex::classes::decompile_class(dex, bytes, &dex.class_defs[ci])
    }
}
// Skip quoted literals and comments when annotating numeric constants.
static TOKENS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?s)"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|//[^\n]*|/\*.*?\*/|\b(?:0[xX][0-9a-fA-F]{8}|[0-9]{8,10})\b"#).unwrap()
});
fn annotate(source: String, a: &Archive) -> String {
    if a.resources.is_none() {
        return source;
    }
    TOKENS
        .replace_all(&source, |m: &regex::Captures<'_>| {
            let raw = &m[0];
            let n = raw
                .strip_prefix("0x")
                .or_else(|| raw.strip_prefix("0X"))
                .and_then(|h| u32::from_str_radix(h, 16).ok())
                .or_else(|| raw.parse().ok());
            n.and_then(|id| a.resolve(id)).map_or_else(
                || raw.to_owned(),
                |name| format!("{raw} /* {} */", name.replace("*/", "* /")),
            )
        })
        .into_owned()
}
pub(super) fn detail(
    index: &DexIndex,
    u: &Unit,
    ci: usize,
    class: &str,
    archive: &Archive,
) -> Result<ClassDetail> {
    let dex = &u.dex;
    let def = &dex.class_defs[ci];
    let descriptor = dex.get_type_descriptor(def.class_idx)?;
    let parent = def
        .superclass_idx
        .map(|p| dex.get_type_descriptor(p))
        .transpose()?
        .unwrap_or("");
    let java = annotate(NativeDecompiler.decompile(dex, &u.bytes, ci), archive);
    let access = flags(def.access_flags, Access::Class);
    let mut smali = format!(".class {} {descriptor}\n", access.join(" "));
    if !parent.is_empty() {
        writeln!(smali, ".super {parent}")?;
    }
    let mut interfaces = Vec::new();
    if let Some(list) = dex.type_lists.get(&def.interfaces_off) {
        for ty in list {
            let desc = dex.get_type_descriptor(*ty)?;
            writeln!(smali, ".implements {desc}")?;
            interfaces.push(class_name(desc));
        }
    }
    let mut fields = Vec::new();
    if let Some(data) = dex.class_datas.get(&def.class_data_off) {
        for field in data.static_fields.iter().chain(&data.instance_fields) {
            let f = dex
                .fields
                .get(field.field_idx.0 as usize)
                .context("invalid field index")?;
            let name = dex.get_string(f.name_idx)?;
            let sig = dex.get_type_descriptor(f.type_idx)?;
            let access = flags(field.access_flags, Access::Field);
            writeln!(smali, ".field {} {name}:{sig}", access.join(" "))?;
            fields.push(FieldSummary {
                descriptor: sig.into(),
                name: name.into(),
                field_type: dex.pretty_type(f.type_idx)?,
                access_flags: access,
            });
        }
    }
    let mut methods = Vec::new();
    let mut offsets = BTreeMap::<String, usize>::new();
    for m in dex.list_methods(ci, &u.bytes)? {
        let body = dex.emit_smali_method(&u.bytes, m.method_idx, m.access_flags, m.code_off)?;
        writeln!(smali, "\n{body}")?;
        let needle = format!(
            "{}(",
            if m.name == "<init>" {
                class.rsplit('.').next().unwrap_or(class)
            } else {
                &m.name
            }
        );
        let start = offsets.entry(needle.clone()).or_default();
        let line = java
            .lines()
            .enumerate()
            .skip(*start)
            .find(|(_, s)| {
                s.starts_with("    ") && !s.starts_with("        ") && s.contains(&needle)
            })
            .map_or(0, |(i, _)| i + 1);
        if line > 0 {
            *start = line;
        }
        methods.push(MethodSummary {
            name: m.name,
            signature: format!("({}){}", m.parameters.join(""), m.return_type),
            access_flags: flags(m.access_flags, Access::Method),
            line_start: line,
        });
    }
    let (xrefs_in, xrefs_out) = index
        .xrefs(class, 5000)
        .into_iter()
        .partition(|r| r.direction == "in");
    Ok(ClassDetail {
        line_pcs: Default::default(),
        annotations: vec![],
        symbol_spans: vec![],
        class_name: class.into(),
        package_name: class.rsplit_once('.').map_or("", |p| p.0).into(),
        dex_file: u.name.clone(),
        access_flags: access,
        super_class: class_name(parent),
        interfaces,
        java_source: java,
        smali_source: smali,
        methods,
        fields,
        xrefs_in,
        xrefs_out,
    })
}
