use super::*;
use regex::RegexBuilder;
use std::collections::HashMap;
pub fn tools() -> Vec<ToolDescriptor> {
    let s = json!({"type":"string"});
    let n = json!({"type":"integer"});
    let b = json!({"type":"boolean"});
    [
        ("static.search","Search classes, members, code, strings, resources and notes","ReadStatic",json!({"q":s,"scopes":{"type":"array"},"caseSensitive":b,"regex":b,"ignoreExcluded":b,"packagePrefix":s,"offset":n,"limit":n}),vec!["q"]),
        ("static.call_hierarchy","Expand incoming or outgoing DEX call edges","ReadStatic",json!({"symbol":s,"direction":s,"depth":n}),vec!["symbol"]),
        ("static.usages","Find grouped call, field or interface uses","ReadStatic",json!({"symbol":s}),vec!["symbol"]),
        ("static.annotations","Read annotations for this APK digest","ReadStatic",json!({}),vec![]),
        ("static.annotate","Save a symbol alias, line note or bookmark","WriteAnnotation",json!({"kind":s,"className":s,"symbol":s,"line":n,"text":s,"remove":b}),vec!["kind","className"]),
    ].into_iter().map(|(id,desc,scope,props,req)|tool(ID,id,desc,"static",scope,props,&req)).collect()
}
#[derive(Clone)]
struct Row {
    scope: &'static str,
    owner: String,
    file: String,
    line: usize,
    text: String,
}
pub(super) struct SearchIndex {
    rows: Vec<Row>,
    grams: HashMap<[u8; 3], Vec<u32>>,
    sources: BTreeMap<String, Vec<String>>,
}
impl SearchIndex {
    fn build(index: &DexIndex, w: &WorkspaceState, archive: &Archive) -> Self {
        let mut rows = vec![];
        let mut sources = BTreeMap::new();
        let mut grams: HashMap<_, Vec<u32>> = HashMap::new();
        let names: Vec<_> = index.classes.keys().collect();
        let parallelism = std::thread::available_parallelism().map_or(1, |n| n.get().min(4));
        let chunks = std::thread::scope(|scope| {
            names
                .chunks(names.len().div_ceil(parallelism).max(1))
                .map(|chunk| {
                    scope.spawn(move || {
                        chunk
                            .iter()
                            .filter_map(|n| index.detail(n, archive).ok())
                            .collect::<Vec<_>>()
                    })
                })
                .collect::<Vec<_>>()
                .into_iter()
                .map(|task| task.join().expect("decompiler worker"))
                .collect::<Vec<_>>()
        });
        for d in chunks.into_iter().flatten() {
            let source: Vec<_> = d.java_source.lines().map(str::to_owned).collect();
            let mut add = |scope, line, text: String| {
                rows.push(Row {
                    scope,
                    owner: d.class_name.clone(),
                    file: d.dex_file.clone(),
                    line,
                    text,
                })
            };
            add("class", 1, d.class_name.clone());
            for m in d.methods {
                add("method", m.line_start, format!("{}{}", m.name, m.signature))
            }
            for f in d.fields {
                let line = source
                    .iter()
                    .position(|s| s.trim_end().ends_with(&format!(" {};", f.name)))
                    .map_or(0, |i| i + 1);
                add("field", line, format!("{}:{}", f.name, f.descriptor))
            }
            for (i, s) in source.iter().enumerate() {
                add("code", i + 1, s.clone())
            }
            sources.insert(d.class_name, source);
        }
        let snap = w.snapshot.read();
        for s in &snap.strings {
            let line = sources
                .get(&s.class_name)
                .and_then(|lines| {
                    let mut matches = lines
                        .iter()
                        .enumerate()
                        .filter(|(_, l)| l.contains(&s.value));
                    let first = matches.next()?.0;
                    matches.next().is_none().then_some(first + 1)
                })
                .unwrap_or(0);
            rows.push(Row {
                scope: "string",
                owner: s.class_name.clone(),
                file: String::new(),
                line,
                text: s.value.clone(),
            });
        }
        for f in archive
            .files
            .iter()
            .filter(|f| matches!(f.kind.as_str(), "manifest" | "resource" | "asset"))
        {
            rows.push(Row {
                scope: "resource",
                owner: String::new(),
                file: f.path.clone(),
                line: 0,
                text: f.path.clone(),
            });
            if f.path.ends_with(".xml")
                && f.size_bytes <= 2 * 1024 * 1024
                && let Ok(v) = archive.preview(&f.path)
                && let Some(text) = v["text"].as_str()
            {
                let lines: Vec<_> = text.lines().map(str::to_owned).collect();
                rows.extend(lines.iter().enumerate().map(|(i, l)| Row {
                    scope: "resource",
                    owner: String::new(),
                    file: f.path.clone(),
                    line: i + 1,
                    text: l.clone(),
                }));
                sources.insert(f.path.clone(), lines);
            }
        }
        for r in archive.resource_rows() {
            rows.push(Row {
                scope: "resource",
                owner: String::new(),
                file: "resources.arsc".into(),
                line: 0,
                text: format!("{}  {}  {}", r["id"], r["name"], r["value"]),
            })
        }
        for (i, r) in rows.iter().enumerate() {
            let lower = r.text.to_lowercase();
            for gram in lower.as_bytes().windows(3) {
                let key = [gram[0], gram[1], gram[2]];
                let ids = grams.entry(key).or_default();
                if ids.last() != Some(&(i as u32)) {
                    ids.push(i as u32)
                }
            }
        }
        Self {
            rows,
            sources,
            grams,
        }
    }
    fn query(&self, a: &Value, settings: &AppSettings, notes: &[Annotation]) -> Result<Value> {
        let q = string_arg(a, "q")?;
        ensure!(q.len() <= 2048, "query too long");
        let regex = a["regex"] == true;
        let case = a["caseSensitive"] == true;
        let pattern = if regex {
            q.to_owned()
        } else {
            regex::escape(q)
        };
        let matcher = RegexBuilder::new(&pattern)
            .case_insensitive(!case)
            .size_limit(2 * 1024 * 1024)
            .build()?;
        let scopes = a["scopes"].as_array();
        let prefix = a["packagePrefix"].as_str().unwrap_or("");
        let filter = a["ignoreExcluded"] != false;
        let skip = a["offset"].as_u64().unwrap_or(0) as usize;
        let cap = limit(a, 100).min(500);
        let mut hits = vec![];
        let mut count = 0;
        let mut visit = |r: &Row| {
            if scopes.is_some_and(|s| !s.iter().any(|x| x == r.scope))
                || !r.owner.starts_with(prefix)
                || (filter && symbols::excluded(&r.owner, &settings.plugins.excluded_packages))
                || !matcher.is_match(&r.text)
            {
                return;
            }
            count += 1;
            if count <= skip || hits.len() >= cap {
                return;
            }
            let source = self.sources.get(if r.owner.is_empty() {
                &r.file
            } else {
                &r.owner
            });
            let start = r.line.saturating_sub(6);
            let preview = source
                .filter(|_| r.line > 0)
                .map(|lines| {
                    lines
                        .iter()
                        .skip(start)
                        .take(12)
                        .cloned()
                        .collect::<Vec<_>>()
                })
                .unwrap_or_else(|| vec![r.text.clone()]);
            hits.push(json!({"scope":r.scope,"className":r.owner,"file":r.file,"line":r.line,"snippet":r.text,"preview":preview,"previewStart":if r.line>0{start+1}else{0}}));
        };
        let lower = q.to_lowercase();
        if !regex && q.is_ascii() && lower.len() >= 3 {
            let smallest = lower
                .as_bytes()
                .windows(3)
                .map(|g| {
                    self.grams
                        .get(&[g[0], g[1], g[2]])
                        .map(Vec::as_slice)
                        .unwrap_or(&[])
                })
                .min_by_key(|v| v.len())
                .unwrap_or(&[]);
            for i in smallest {
                visit(&self.rows[*i as usize])
            }
        } else {
            for r in &self.rows {
                visit(r)
            }
        }
        for n in notes {
            visit(&Row {
                scope: if n.kind == "rename" {
                    "class"
                } else {
                    "comment"
                },
                owner: n.class_name.clone(),
                file: String::new(),
                line: n.line,
                text: n.text.clone(),
            })
        }
        Ok(json!({"total":count,"offset":skip,"items":hits}))
    }
}
pub async fn invoke(id: &str, a: Value, ctx: &ToolContext, index: Arc<DexIndex>) -> Result<Value> {
    let w = ctx.active.clone().context("load an APK first")?;
    let store = w.get::<AnnotationStore>()?;
    match id {
        "static.annotations" => json_value(store.list()),
        "static.annotate" => {
            let note: Annotation = serde_json::from_value(a.clone())?;
            ensure!(
                index.classes.contains_key(&note.class_name),
                "unknown class"
            );
            json_value(store.edit(note, a["remove"] == true)?)
        }
        "static.search" => {
            let settings = ctx.settings.clone();
            let archive = w.get::<Archive>()?;
            tokio::task::spawn_blocking(move || {
                index
                    .search
                    .get_or_init(|| SearchIndex::build(&index, &w, &archive))
                    .query(&a, &settings, &store.list())
            })
            .await?
        }
        "static.call_hierarchy" => hierarchy::tree(
            &index,
            string_arg(&a, "symbol")?,
            a["direction"].as_str().unwrap_or("callees"),
            a["depth"].as_u64().unwrap_or(3) as usize,
            &ctx.settings.plugins.excluded_packages,
        ),
        "static.usages" => {
            let symbol = string_arg(&a, "symbol")?;
            let mut groups: BTreeMap<String, Vec<Value>> = BTreeMap::new();
            let archive = w.get::<Archive>()?;
            let mut details = BTreeMap::new();
            for row in index.xrefs(symbol, 10000).into_iter().filter(|r| {
                r.direction == "in"
                    && !symbols::excluded(&r.class_name, &ctx.settings.plugins.excluded_packages)
            }) {
                if !details.contains_key(&row.class_name) {
                    details.insert(
                        row.class_name.clone(),
                        index.detail(&row.class_name, &archive)?,
                    );
                }
                let d = &details[&row.class_name];
                let method = d
                    .methods
                    .iter()
                    .find(|m| format!("{}.{}{}", d.class_name, m.name, m.signature) == row.source);
                let (line, snippet) = method
                    .and_then(|m| {
                        let start = m.line_start.checked_sub(1)?;
                        let name = row.target.split(['(', ':']).next()?.rsplit('.').next()?;
                        let mut hits = d
                            .java_source
                            .lines()
                            .enumerate()
                            .skip(start + 1)
                            .take_while(|(_, s)| *s != "    }")
                            .filter(|(_, s)| s.contains(name));
                        let first = hits.next()?;
                        hits.next()
                            .is_none()
                            .then_some((first.0 + 1, first.1.to_owned()))
                    })
                    .unwrap_or((0, row.snippet.clone()));
                let mut v = json!(row);
                v["line"] = json!(line);
                v["snippet"] = json!(snippet);
                groups.entry(row.class_name).or_default().push(v);
            }
            for (class, (u, ci)) in &index.classes {
                let dex = &index.units[*u].dex;
                let def = &dex.class_defs[*ci];
                if !symbols::excluded(class, &ctx.settings.plugins.excluded_packages)
                    && dex.type_lists.get(&def.interfaces_off).is_some_and(|v| {
                        v.iter().any(|ty| {
                            dex.get_type_descriptor(*ty)
                                .is_ok_and(|s| class_name(s) == symbol)
                        })
                    })
                {
                    groups.entry(class.clone()).or_default().push(json!({"kind":"implement","className":class,"line":0,"snippet":format!("{class} implements {symbol}")}));
                }
            }
            Ok(json!(groups))
        }
        _ => bail!("unknown static tool"),
    }
}
