use super::*;
pub fn tree(
    index: &DexIndex,
    symbol: &str,
    direction: &str,
    depth: usize,
    excluded: &[String],
) -> Result<Value> {
    ensure!(
        matches!(direction, "callers" | "callees"),
        "invalid hierarchy direction"
    );
    fn visit(
        index: &DexIndex,
        symbol: &str,
        incoming: bool,
        depth: usize,
        path: &mut BTreeSet<String>,
        budget: &mut usize,
        excluded: &[String],
    ) -> Value {
        *budget -= 1;
        if !path.insert(symbol.into()) {
            return json!({"symbol":symbol,"cycle":true,"children":[]});
        }
        let mut next = BTreeSet::new();
        for &(i, to) in index.by_symbol.get(symbol).into_iter().flatten() {
            if to != incoming || i >= index.evidence.calls.len() {
                continue;
            }
            let r = index.reference(i);
            let sym = if incoming {
                format!("{}.{}{}", r.owner, r.method, r.signature)
            } else {
                r.target.clone()
            };
            if !symbols::excluded(&sym, excluded) {
                next.insert(sym);
            }
        }
        let mut children = vec![];
        if depth > 0 {
            for sym in &next {
                if *budget == 0 || children.len() >= 128 {
                    break;
                }
                children.push(visit(
                    index,
                    sym,
                    incoming,
                    depth - 1,
                    path,
                    budget,
                    excluded,
                ));
            }
        }
        path.remove(symbol);
        json!({"symbol":symbol,"cycle":false,"hasMore":next.len()>children.len(),"children":children})
    }
    Ok(visit(
        index,
        symbol,
        direction == "callers",
        depth.min(8),
        &mut BTreeSet::new(),
        &mut 512,
        excluded,
    ))
}
