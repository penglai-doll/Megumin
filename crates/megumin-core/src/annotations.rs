use crate::settings::atomic_json;
use megumin_plugin_api::*;
use std::path::PathBuf;
pub struct AnnotationStore {
    path: PathBuf,
    records: RwLock<Vec<Annotation>>,
}
impl AnnotationStore {
    pub fn open(path: PathBuf) -> Result<Self> {
        let records = match std::fs::read(&path) {
            Ok(v) => serde_json::from_slice(&v)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
            Err(e) => return Err(e.into()),
        };
        Ok(Self {
            path,
            records: RwLock::new(records),
        })
    }
    pub fn list(&self) -> Vec<Annotation> {
        self.records.read().clone()
    }
    pub fn edit(&self, n: Annotation, remove: bool) -> Result<Vec<Annotation>> {
        ensure!(
            ["rename", "comment", "bookmark"].contains(&n.kind.as_str())
                && !n.class_name.is_empty()
                && n.text.len() <= 8192,
            "invalid annotation"
        );
        if n.kind == "rename" && !remove {
            ensure!(
                !n.text.is_empty()
                    && n.text.len() <= 160
                    && n.text
                        .chars()
                        .all(|c| c.is_alphanumeric() || c == '_' || c == '$'),
                "invalid symbol alias"
            )
        }
        let mut guard = self.records.write();
        let mut next = guard.clone();
        next.retain(|r| {
            !(r.kind == n.kind
                && r.class_name == n.class_name
                && if n.kind == "rename" {
                    r.symbol == n.symbol
                } else {
                    r.line == n.line
                })
        });
        if !remove {
            ensure!(next.len() < 10000, "annotation limit reached");
            next.push(n)
        }
        atomic_json(&self.path, &next)?;
        *guard = next.clone();
        Ok(next)
    }
}
