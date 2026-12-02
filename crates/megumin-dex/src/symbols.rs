use super::*;
use std::sync::LazyLock;
static TOKEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?s)"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|//[^\n]*|/\*.*?\*/|[\p{L}_$][\p{L}\p{N}_$]*"#,
    )
    .unwrap()
});
pub fn excluded(class: &str, patterns: &[String]) -> bool {
    patterns.iter().any(|p| {
        let p = p.trim_end_matches(".*");
        !p.is_empty() && (class == p || class.strip_prefix(p).is_some_and(|s| s.starts_with('.')))
    })
}
pub(super) fn decorate(d: &mut ClassDetail, index: &DexIndex, notes: &[Annotation]) {
    let owner = d.class_name.as_str();
    let mut names: BTreeMap<String, BTreeSet<(String, String, String)>> = BTreeMap::new();
    let mut add = |name: &str, kind: &str, id: String, cls: &str| {
        names
            .entry(name.into())
            .or_default()
            .insert((kind.into(), id, cls.into()));
    };
    add(
        owner.rsplit('.').next().unwrap_or(owner),
        "class",
        owner.to_owned(),
        owner,
    );
    for m in &d.methods {
        add(
            &m.name,
            "method",
            format!("{owner}.{}{}", m.name, m.signature),
            owner,
        )
    }
    for f in &d.fields {
        add(
            &f.name,
            "field",
            format!("{owner}.{}:{}", f.name, f.descriptor),
            owner,
        )
    }
    for &(i, incoming) in index.by_symbol.get(owner).into_iter().flatten() {
        if incoming {
            continue;
        }
        let r = index.reference(i);
        let head = r.target.split(['(', ':']).next().unwrap_or("");
        if let Some((cls, member)) = head.rsplit_once('.') {
            add(
                member,
                if r.target.contains('(') {
                    "method"
                } else {
                    "field"
                },
                r.target.clone(),
                cls,
            );
            add(
                cls.rsplit('.').next().unwrap_or(cls),
                "class",
                cls.into(),
                cls,
            );
        }
    }
    for par in std::iter::once(&d.super_class).chain(&d.interfaces) {
        if !par.is_empty() {
            add(
                par.rsplit('.').next().unwrap_or(par),
                "class",
                par.clone(),
                par,
            );
        }
    }
    let aliases: BTreeMap<_, _> = notes
        .iter()
        .filter(|n| n.kind == "rename")
        .map(|n| (n.symbol.as_str(), n.text.as_str()))
        .collect();
    let mut spans = Vec::new();
    let mut source = String::with_capacity(d.java_source.len());
    let mut last = 0;
    let mut line = 1;
    let mut col = 0;
    fn copy(s: &str, out: &mut String, line: &mut usize, col: &mut usize) {
        out.push_str(s);
        if let Some((_, tail)) = s.rsplit_once('\n') {
            *line += s.bytes().filter(|b| *b == b'\n').count();
            *col = tail.encode_utf16().count()
        } else {
            *col += s.encode_utf16().count()
        }
    }
    for m in TOKEN.find_iter(&d.java_source) {
        copy(
            &d.java_source[last..m.start()],
            &mut source,
            &mut line,
            &mut col,
        );
        let word = m.as_str();
        let declared = d
            .methods
            .iter()
            .find(|method| method.line_start == line && method.name == word);
        let candidate = declared
            .map(|x| {
                (
                    "method".to_owned(),
                    format!("{owner}.{}{}", x.name, x.signature),
                    owner.to_owned(),
                )
            })
            .or_else(|| {
                names
                    .get(word)
                    .filter(|v| v.len() == 1)
                    .and_then(|v| v.first())
                    .cloned()
            });
        if let Some((kind, target, class_name)) = candidate {
            let renamed = aliases.get(target.as_str()).copied().unwrap_or(word);
            spans.push(SymbolSpan {
                line,
                col_start: col,
                col_end: col + renamed.encode_utf16().count(),
                kind,
                target,
                class_name,
            });
            copy(renamed, &mut source, &mut line, &mut col);
        } else {
            copy(word, &mut source, &mut line, &mut col)
        }
        last = m.end();
    }
    source.push_str(&d.java_source[last..]);
    d.symbol_spans = spans;
    d.annotations = notes
        .iter()
        .filter(|n| n.class_name == owner)
        .cloned()
        .collect();
    if d.annotations.iter().any(|n| n.kind == "comment") {
        source = source
            .split('\n')
            .enumerate()
            .map(|(i, s)| {
                let mut s = s.to_owned();
                for n in d
                    .annotations
                    .iter()
                    .filter(|n| n.kind == "comment" && n.line == i + 1)
                {
                    s.push_str("  // ");
                    s.push_str(&n.text.replace(['\r', '\n'], " "));
                }
                s
            })
            .collect::<Vec<_>>()
            .join("\n");
    }
    for span in &d.symbol_spans {
        let Some(m) = d
            .methods
            .iter()
            .filter(|m| m.line_start > 0 && m.line_start < span.line)
            .max_by_key(|m| m.line_start)
        else {
            continue;
        };
        let sym = format!("{owner}.{}{}", m.name, m.signature);
        let mut sites = index
            .by_symbol
            .get(&sym)
            .into_iter()
            .flatten()
            .filter(|(_, incoming)| !*incoming)
            .map(|(i, _)| index.reference(*i))
            .filter(|r| r.target == span.target);
        if let Some(pc) = sites.next().and_then(|r| r.pc)
            && sites.next().is_none()
        {
            d.line_pcs.entry(span.line).or_insert(pc);
        }
    }
    d.java_source = source;
}
