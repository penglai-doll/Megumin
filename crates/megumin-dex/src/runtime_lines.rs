use super::*;

pub(super) struct RuntimeLines {
    methods: Vec<MethodSummary>,
    sites: BTreeMap<usize, u32>,
}

impl DexIndex {
    /// Match a debug event to the actual JVM overload in the APK and the line shown in the viewer.
    pub fn runtime_location(
        &self,
        archive: &Archive,
        class: &str,
        method: &str,
        signature: Option<&str>,
        pc: Option<u32>,
    ) -> Option<(usize, &'static str)> {
        let cached = self.runtime_lines.read().get(class).cloned();
        let lines = match cached {
            Some(lines) => lines,
            None => {
                let mut detail = self.detail(class, archive).ok()?;
                symbols::decorate(&mut detail, self, &[]);
                let lines = Arc::new(RuntimeLines {
                    methods: detail.methods,
                    sites: detail.line_pcs.into_iter().collect(),
                });
                self.runtime_lines
                    .write()
                    .insert(class.to_owned(), lines.clone());
                lines
            }
        };
        lines.resolve(method, signature, pc)
    }
}

impl RuntimeLines {
    fn resolve(
        &self,
        name: &str,
        signature: Option<&str>,
        pc: Option<u32>,
    ) -> Option<(usize, &'static str)> {
        let mut candidates = self
            .methods
            .iter()
            .filter(|m| m.name == name && signature.is_none_or(|s| m.signature == s));
        let method = candidates.next()?;
        if method.line_start == 0 || candidates.next().is_some() {
            return None;
        }
        if let Some(pc) = pc {
            let end = self
                .methods
                .iter()
                .map(|m| m.line_start)
                .filter(|n| *n > method.line_start)
                .min()
                .unwrap_or(usize::MAX);
            let mut hits = self
                .sites
                .range(method.line_start..end)
                .filter(|(_, p)| **p == pc);
            if let Some((&line, _)) = hits.next()
                && hits.next().is_none()
            {
                return Some((line, "dexInstruction"));
            }
        }
        Some((method.line_start, "methodDeclaration"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn source_lookup_disambiguates_overloads_and_scopes_pcs_to_one_body() {
        let method = |signature: &str, line_start| MethodSummary {
            name: "send".into(),
            signature: signature.into(),
            line_start,
            ..Default::default()
        };
        let lines = RuntimeLines {
            methods: vec![method("()V", 6), method("(I)V", 12)],
            sites: BTreeMap::from([(9, 2), (14, 2)]),
        };
        assert_eq!(lines.resolve("send", None, None), None);
        assert_eq!(
            lines.resolve("send", Some("(I)V"), Some(2)),
            Some((14, "dexInstruction"))
        );
        assert_eq!(
            lines.resolve("send", Some("()V"), Some(7)),
            Some((6, "methodDeclaration"))
        );
        assert_eq!(lines.resolve("send", Some("(J)V"), None), None);
    }
}
