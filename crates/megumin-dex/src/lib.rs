//! Multi-DEX symbol and literal index. Method bodies are decompiled on demand.
mod audit;
mod hierarchy;
mod search;
mod symbols;
use megumin_core::annotations::AnnotationStore;
mod container;
pub mod lines;
mod runtime_lines;
mod render;
use droidsaw_dex::{DexFile, xrefs::Xrefs};
use megumin_apk::Archive;
use megumin_plugin_api::*;
use regex::Regex;
pub use render::{DecompilerBackend, NativeDecompiler};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

const ID: &str = "plugin.dex-decompiler";
struct Unit {
    name: String,
    bytes: Arc<[u8]>,
    dex: DexFile,
}
pub struct DexIndex {
    search: std::sync::OnceLock<search::SearchIndex>,
    runtime_lines: RwLock<BTreeMap<String, Arc<runtime_lines::RuntimeLines>>>,
    units: Vec<Unit>,
    classes: BTreeMap<String, (usize, usize)>,
    evidence: Arc<CodeEvidence>,
    by_symbol: BTreeMap<String, Vec<(usize, bool)>>,
}
fn class_name(desc: &str) -> String {
    desc.strip_prefix('L')
        .and_then(|s| s.strip_suffix(';'))
        .unwrap_or(desc)
        .replace('/', ".")
}
enum Access {
    Class,
    Field,
    Method,
}
fn flags(f: u32, member: Access) -> Vec<String> {
    let common = &[
        (1, "public"),
        (2, "private"),
        (4, "protected"),
        (8, "static"),
        (16, "final"),
        (0x1000, "synthetic"),
    ];
    let specifics: &[(u32, &str)] = match member {
        Access::Class => &[
            (0x200, "interface"),
            (0x400, "abstract"),
            (0x2000, "annotation"),
            (0x4000, "enum"),
        ],
        Access::Field => &[(0x40, "volatile"), (0x80, "transient"), (0x4000, "enum")],
        Access::Method => &[
            (0x20, "synchronized"),
            (0x40, "bridge"),
            (0x80, "varargs"),
            (0x100, "native"),
            (0x400, "abstract"),
            (0x800, "strictfp"),
            (0x10000, "constructor"),
            (0x20000, "declared-synchronized"),
        ],
    };
    common
        .iter()
        .chain(specifics)
        .filter(|(bit, _)| f & bit != 0)
        .map(|(_, s)| s.to_string())
        .collect()
}
fn kind(s: &str) -> &str {
    if s.starts_with("http://") || s.starts_with("https://") {
        "url"
    } else if s.contains("PRIVATE KEY") || s.starts_with("AKIA") {
        "secret_hint"
    } else if ["AES", "MD5", "SHA-1", "DES", "RSA"]
        .iter()
        .any(|k| s.contains(k))
    {
        "crypto"
    } else if s.starts_with('/') {
        "path"
    } else {
        "general"
    }
}
fn sym(k: &droidsaw_dex::MethodKey) -> String {
    format!("{}.{}{}", class_name(&k.class), k.name, k.proto)
}
fn lookup_table(ev: &CodeEvidence) -> BTreeMap<String, Vec<(usize, bool)>> {
    let mut table: BTreeMap<String, Vec<(usize, bool)>> = BTreeMap::new();
    for (i, r) in ev.calls.iter().chain(&ev.fields).enumerate() {
        let source = format!("{}.{}", r.owner, r.method);
        let full = format!("{source}{}", r.signature);
        let target = r.target.split(['(', ':']).next().unwrap_or(&r.target);
        let owner = target.rsplit_once('.').map_or("", |v| v.0);
        for (keys, incoming) in [
            ([r.owner.as_str(), &source, &full], false),
            ([owner, target, &r.target], true),
        ] {
            for (j, key) in keys.iter().enumerate() {
                if !key.is_empty() && !keys[..j].contains(key) {
                    table
                        .entry((*key).to_owned())
                        .or_default()
                        .push((i, incoming));
                }
            }
        }
    }
    table
}
impl DexIndex {
    fn reference(&self, i: usize) -> &Reference {
        if i < self.evidence.calls.len() {
            &self.evidence.calls[i]
        } else {
            &self.evidence.fields[i - self.evidence.calls.len()]
        }
    }
    fn xrefs(&self, symbol: &str, limit: usize) -> Vec<XRefItem> {
        self.by_symbol
            .get(symbol)
            .into_iter()
            .flatten()
            .take(limit)
            .map(|&(i, incoming)| {
                let r = if i < self.evidence.calls.len() {
                    &self.evidence.calls[i]
                } else {
                    &self.evidence.fields[i - self.evidence.calls.len()]
                };
                let target_name = r.target.split(['(', ':']).next().unwrap_or(&r.target);
                let (class, method) = if incoming {
                    (r.owner.as_str(), r.method.as_str())
                } else {
                    target_name.rsplit_once('.').unwrap_or(("", target_name))
                };
                XRefItem {
                    kind: r.kind.into(),
                    source: format!("{}.{}{}", r.owner, r.method, r.signature),
                    target: r.target.clone(),
                    pc: r.pc,
                    direction: if incoming { "in" } else { "out" }.into(),
                    class_name: class.into(),
                    method_name: method.into(),
                    line: 0,
                    snippet: format!(
                        "{}.{}{} → {}{}",
                        r.owner,
                        r.method,
                        r.signature,
                        r.target,
                        r.pc.map_or(String::new(), |p| format!(" @ dex pc 0x{p:x}"))
                    ),
                }
            })
            .collect()
    }
    fn detail(&self, name: &str, a: &Archive) -> Result<ClassDetail> {
        let &(u, c) = self.classes.get(name).context("unknown class")?;
        render::detail(self, &self.units[u], c, name, a)
    }
}
fn jni_escape(name:&str)->String {
    let mut out=String::new();
    for unit in name.encode_utf16() {
        match unit {
            47 => out.push('_'),95=>out.push_str("_1"),59=>out.push_str("_2"),91=>out.push_str("_3"),
            48..=57|65..=90|97..=122=>out.push(char::from_u32(u32::from(unit)).unwrap()),
            n=>out.push_str(&format!("_0{n:04x}")),
        }
    }
    out
}
fn build(w: &WorkspaceState) -> Result<String> {
    if w.snapshot.read().standalone_dex() && !w.bytes.starts_with(b"dex\n041\0") {
        let bytes=&w.bytes;
        ensure!(bytes.len()>=112, "独立 DEX 文件头不完整");
        let word=|offset:usize| u32::from_le_bytes(bytes[offset..offset+4].try_into().unwrap());
        ensure!(word(32) as usize==bytes.len() && word(36)==112 && word(40)==0x12345678 &&
                word(8)==adler2::adler32_slice(&bytes[12..]), "标准 DEX 长度、字节序或校验不符。请提供完整、可直接阅读的文件");
        for (base, width) in [(56,4u64),(64,4),(72,12),(80,8),(88,8),(96,32),(104,1)] {
            let n=word(base) as u64;
            let offset=word(base+4) as u64;
            ensure!(n==0 || (offset>=112 && offset+n*width<=bytes.len() as u64),"标准 DEX 数据区越界，已停止读取");
        }
    }
    let a = w.get::<Archive>()?;
    let mut units = vec![];
    let mut classes = BTreeMap::new();
    let mut summaries = vec![];
    let mut strings = Vec::new();
    let mut ev = CodeEvidence::default();
    let mut declarations=NativeDeclarations::default();
    let mut seen = BTreeSet::new();
    let files: Vec<_> = a.files.iter().filter(|f| f.kind == "dex").collect();
    let workers = std::thread::available_parallelism().map_or(1, |n| n.get().min(4));
    for batch in files.chunks(workers) {
        let parsed = std::thread::scope(|scope| {
            let archive = &*a;
            let handles = batch
                .iter()
                .map(|&file| {
                    scope.spawn(move || {
                        Ok((
                            file,
                            container::parse(archive.read(&file.path)?)
                                .with_context(|| format!("无法读取 {} 为标准 DEX，可能已损坏、加密或版本不支持。未尝试解保护", file.path))?,
                        ))
                    })
                })
                .collect::<Vec<_>>();
            handles
                .into_iter()
                .map(|h| h.join().map_err(|_| anyhow!("DEX decoder panicked"))?)
                .collect::<Result<Vec<_>>>()
        })?;
        for (file, logical) in parsed {
            for (bytes, dex) in logical {
                ensure!(
                    dex.parse_errors.is_empty(),
                    "{} 中有 {} 个不支持或损坏的 DEX 区段",
                    file.path,
                    dex.parse_errors.len()
                );
                for c in dex.list_classes() {
                    let name = class_name(&c.descriptor);
                    ensure!(
                        classes
                            .insert(name.clone(), (units.len(), c.class_idx))
                            .is_none(),
                        "duplicate class {name}"
                    );
                    let def = &dex.class_defs[c.class_idx];
                    let data = dex.class_datas.get(&def.class_data_off);
                    if data.is_some_and(|d|d.direct_methods.iter().chain(&d.virtual_methods).any(|m|m.access_flags & 0x100 != 0)) {
                        for m in dex.list_methods(c.class_idx,&bytes)?.into_iter().filter(|m|m.access_flags & 0x100 != 0) {
                            let args=m.parameters.join("");
                            let stem=format!("Java_{}_{}",jni_escape(&name.replace('.',"/")),jni_escape(&m.name));
                            let row=json!({"className":name,"method":m.name,"parameters":m.parameters,"returnType":m.return_type,"signature":format!("({args}){}",m.return_type),"dexFile":file.path});
                            declarations.0.entry(format!("{stem}__{}",jni_escape(&args))).or_default().push(row.clone());
                            declarations.0.entry(stem).or_default().push(row);
                        }
                    }
                    let (p, s) = name.rsplit_once('.').unwrap_or(("", &name));
                    summaries.push(ClassSummary {
                        class_name: name.clone(),
                        simple_name: s.into(),
                        package_name: p.into(),
                        dex_file: file.path.clone(),
                        access_flags: flags(c.access_flags, Access::Class),
                        super_class: c.superclass.as_deref().map(class_name).unwrap_or_default(),
                        method_count: data
                            .map_or(0, |d| d.direct_methods.len() + d.virtual_methods.len()),
                        field_count: data
                            .map_or(0, |d| d.static_fields.len() + d.instance_fields.len()),
                        has_findings: None,
                    });
                }
                let x = Xrefs::build(&dex, &bytes)?;
                audit::collect(&dex, &mut ev)?;
                for (m, sites) in &x.method_to_callsites {
                    for site in sites {
                        ev.calls.push(Reference {
                            kind: "call",
                            owner: class_name(&m.class),
                            method: m.name.to_string(),
                            signature: m.proto.to_string(),
                            target: sym(&site.callee),
                            pc: Some(site.pc),
                        });
                    }
                }
                for ((f, ms), access) in x
                    .field_readers
                    .iter()
                    .map(|v| (v, "read"))
                    .chain(x.field_writers.iter().map(|v| (v, "write")))
                {
                    for m in ms {
                        ev.fields.push(Reference {
                            kind: access,
                            owner: class_name(&m.class),
                            method: m.name.to_string(),
                            signature: m.proto.to_string(),
                            target: format!("{}.{}:{}", class_name(&f.class), f.name, f.ty),
                            pc: None,
                        });
                    }
                }
                for st in &dex.strings {
                    let v = st.as_str_lossy();
                    if let Some(refs) = x.string_to_methods.get(v) {
                        for m in refs {
                            strings.push(StringMatch {
                                value: v.into(),
                                category: kind(v).into(),
                                class_name: class_name(&m.class),
                                method_name: m.name.to_string(),
                                line: 0,
                            });
                        }
                    } else if seen.insert(v.to_owned()) {
                        strings.push(StringMatch {
                            value: v.into(),
                            category: kind(v).into(),
                            ..Default::default()
                        });
                    }
                }
                units.push(Unit {
                    name: file.path.clone(),
                    bytes,
                    dex,
                });
            }
        }
    }
    let msg = format!(
        "{} 个 DEX、{} 个类、{} 处调用",
        units.len(),
        classes.len(),
        ev.calls.len()
    );
    let by_symbol = lookup_table(&ev);
    w.put(ev);
    w.put(declarations);
    let index = DexIndex {
        search: Default::default(),
        runtime_lines: Default::default(),
        units,
        classes,
        evidence: w.get::<CodeEvidence>()?,
        by_symbol,
    };
    let mut s = w.snapshot.write();
    s.summary.string_count = index.units.iter().map(|u| u.dex.strings.len()).sum();
    s.summary.dex_count = index.units.len();
    s.summary.class_count = summaries.len();
    s.summary.method_count = summaries.iter().map(|c| c.method_count).sum();
    s.classes = summaries;
    s.strings = strings;
    drop(s);
    w.put(index);
    Ok(msg)
}
pub struct DexPlugin;
#[async_trait]
impl MeguminPlugin for DexPlugin {
    fn manifest(&self) -> PluginInfo {
        builtin(
            ID,
            "CrimsonDex",
            "Dalvik SSA decompiler, Smali, field, method and literal references",
        )
    }
    fn tools(&self) -> Vec<ToolDescriptor> {
        let s = json!({"type":"string"});
        let n = json!({"type":"integer"});
        [
            (
                "dex.list_classes",
                "List DEX classes",
                json!({"q":s,"query":s,"package":s,"pkg":s,"limit":n}),
                vec![],
            ),
            (
                "dex.control_flow",
                "Read basic blocks and control-flow edges from a DEX method",
                json!({"symbol":s}),
                vec!["symbol"],
            ),
            (
                "dex.decompile_class",
                "Render Java pseudocode and class metadata",
                json!({"className":s}),
                vec!["className"],
            ),
            (
                "dex.disassemble_smali",
                "Disassemble a class to Smali",
                json!({"className":s}),
                vec!["className"],
            ),
            (
                "dex.find_xrefs",
                "Find incoming and outgoing references to a class, field, or method",
                json!({"symbol":s,"limit":n}),
                vec!["symbol"],
            ),
            (
                "dex.search_strings",
                "Search the DEX literal pool and its references",
                json!({"q":s,"query":s,"regex":{"type":["boolean","string"]},"limit":n}),
                vec![],
            ),
            (
                "dex.search_code",
                "Search decompiled method bodies",
                json!({"q":s,"query":s,"limit":n}),
                vec![],
            ),
        ]
        .into_iter()
        .map(|(i, d, p, r)| tool(ID, i, d, "static", "ReadStatic", p, &r))
        .chain(search::tools())
        .collect()
    }
    fn explosion_stages(&self) -> Vec<ExplosionStageSpec> {
        vec![stage(
            ID,
            "stage.dex_index",
            "索引多 DEX 与交叉引用",
            "索引字节码与交叉引用",
            &["stage.unseal"],
        )]
    }
    fn run_explosion_stage(&self, _: &str, c: &ToolContext) -> Result<String> {
        build(c.workspace()?)
    }
    async fn invoke_tool(&self, id: &str, a: Value, c: &ToolContext) -> Result<Value> {
        let w = c.workspace()?;
        let index = w.get::<DexIndex>()?;
        let q = a["q"].as_str().or(a["query"].as_str()).unwrap_or("");
        let cap = limit(&a, 200);
        if id.starts_with("static.") {
            return search::invoke(id, a, c, index).await;
        }
        match id {
            "dex.list_classes" => {
                let pkg = a["pkg"].as_str().or(a["package"].as_str()).unwrap_or("");
                json_value(
                    w.snapshot
                        .read()
                        .classes
                        .iter()
                        .filter(|c| c.class_name.contains(q) && c.package_name.starts_with(pkg))
                        .take(cap)
                        .collect::<Vec<_>>(),
                )
            }
            "dex.control_flow" => {
                let symbol = string_arg(&a, "symbol")?;
                let (head, proto) = symbol.split_once('(').context("select a method overload")?;
                let (owner, method) = head.rsplit_once('.').context("missing class")?;
                let &(u, ci) = index.classes.get(owner).context("unknown class")?;
                let unit = &index.units[u];
                let m = unit
                    .dex
                    .list_methods(ci, &unit.bytes)?
                    .into_iter()
                    .find(|m| {
                        m.name == method
                            && format!("{}){}", m.parameters.join(""), m.return_type) == proto
                    })
                    .context("unknown method overload")?;
                let Some(code) = unit.dex.code_items.get(&m.code_off) else {
                    return Ok(json!({"symbol":symbol,"blocks":[],"entry":null}));
                };
                let cfg = droidsaw_dex::cfg::Cfg::build(code)?;
                let blocks=cfg.blocks.iter().filter(|b|!b.instructions.is_empty()||!b.predecessors.is_empty()||!b.successors.is_empty()).map(|b|{
                    let ops=b.instructions.iter().map(|i|json!({"pc":i.addr,"mnemonic":i.op.mnemonic(),"target":i.target})).collect::<Vec<_>>();
                    let edges=b.successors.iter().map(|e|json!({"to":e.target.0,"kind":format!("{:?}",e.kind)})).collect::<Vec<_>>();
                    json!({"id":b.id.0,"pc":b.start_addr,"instructions":ops,"successors":edges,"predecessors":b.predecessors.iter().map(|v|v.0).collect::<Vec<_>>()})
                }).collect::<Vec<_>>();
                Ok(json!({"symbol":symbol,"entry":cfg.entry.0,"blocks":blocks}))
            }
            "dex.decompile_class" | "dex.disassemble_smali" => {
                let name = string_arg(&a, "className")?.to_owned();
                let archive = w.get::<Archive>()?;
                let notes = w
                    .get::<AnnotationStore>()
                    .map(|s| s.list())
                    .unwrap_or_default();
                let detail = tokio::task::spawn_blocking(move || {
                    let mut d = index.detail(&name, &archive)?;
                    symbols::decorate(&mut d, &index, &notes);
                    Ok::<_, anyhow::Error>(d)
                })
                .await??;
                if id == "dex.disassemble_smali" {
                    Ok(json!({"className":detail.class_name,"smaliSource":detail.smali_source}))
                } else {
                    json_value(detail)
                }
            }
            "dex.find_xrefs" => json_value(index.xrefs(string_arg(&a, "symbol")?, cap)),
            "dex.search_strings" => {
                let regex = if a["regex"] == true {
                    Some(Regex::new(q)?)
                } else {
                    a["regex"].as_str().map(Regex::new).transpose()?
                };
                let term = q.to_lowercase();
                let mut matches = w
                    .snapshot
                    .read()
                    .strings
                    .iter()
                    .filter(|s| {
                        regex.as_ref().map_or_else(
                            || s.value.to_lowercase().contains(&term),
                            |r| r.is_match(&s.value),
                        )
                    })
                    .take(cap)
                    .cloned()
                    .collect::<Vec<_>>();
                if !q.is_empty() || regex.is_some() {
                    lines::strings(w, &mut matches);
                }
                json_value(matches)
            }
            "dex.search_code" => {
                ensure!(!q.is_empty(), "supply a search term");
                let term = q.to_owned();
                let archive = w.get::<Archive>()?;
                tokio::task::spawn_blocking(move || {
                    let mut hits = vec![];
                    for name in index.classes.keys() {
                        let d = index.detail(name, &archive)?;
                        for (i, line) in d.java_source.lines().enumerate() {
                            if line.contains(&term) && hits.len() < cap {
                                hits.push(json!({"className":name,"line":i+1,"snippet":line}));
                            }
                        }
                        if hits.len() >= cap {
                            break;
                        }
                    }
                    Ok(json!(hits))
                })
                .await?
            }
            _ => bail!("unknown DEX tool"),
        }
    }
}
