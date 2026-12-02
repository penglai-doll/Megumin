use super::*;
use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, OnceLock},
};
use tokio::sync::OnceCell;

// The workspace owns the cache. Closing it drops all files after in-flight readers finish.
#[derive(Default)]
pub(super) struct Libraries {
    info: RwLock<HashMap<String, Arc<Value>>>,
    resident: RwLock<VecDeque<(String, Arc<Library>)>>,
}
#[derive(Default)]
pub(super) struct Library {
    pub bytes: Vec<u8>,
    pub index: OnceLock<native::Index>,
    file: OnceCell<tempfile::TempPath>,
    pub code: RwLock<VecDeque<(u64, Value)>>,
}
impl Library {
    pub async fn file(&self) -> Result<&std::path::Path> {
        let file = self
            .file
            .get_or_try_init(|| async {
                let path = tempfile::Builder::new()
                    .suffix(".so")
                    .tempfile()?
                    .into_temp_path();
                tokio::fs::write(&path, &self.bytes).await?;
                Ok::<_, anyhow::Error>(path)
            })
            .await?;
        Ok(file.as_ref())
    }
}
impl Libraries {
    pub fn remember(&self, path: &str, bytes: Vec<u8>, info: Value) {
        self.info.write().insert(path.into(), Arc::new(info));
        self.insert(path, bytes);
    }
    fn insert(&self, path: &str, bytes: Vec<u8>) -> Arc<Library> {
        let mut cache = self.resident.write();
        if let Some((_, v)) = cache.iter().find(|(p, _)| p == path) {
            return v.clone();
        }
        let v = Arc::new(Library {
            bytes,
            ..Default::default()
        });
        while !cache.is_empty()
            && (cache.len() >= 4
                || cache.iter().map(|(_, lib)| lib.bytes.len()).sum::<usize>() + v.bytes.len()
                    > 128 << 20)
        {
            cache.pop_front();
        }
        cache.push_back((path.into(), v.clone()));
        v
    }
    pub fn get(&self, path: &str, archive: &Archive) -> Result<(Arc<Library>, Arc<Value>)> {
        let info = self.info.read().get(path).cloned();
        if info.is_none() {
            ensure!(
                archive
                    .files
                    .iter()
                    .any(|f| f.kind == "native" && f.path == path),
                "请选择当前 APK 内的原生库"
            );
        }
        let existing = self
            .resident
            .read()
            .iter()
            .find(|(p, _)| p == path)
            .map(|(_, lib)| lib.clone());
        let lib = match existing {
            Some(lib) => lib,
            None => self.insert(path, archive.read(path)?),
        };
        let info = match info {
            Some(info) => info,
            None => {
                let value = Arc::new(inspect(path, &lib.bytes)?);
                self.info
                    .write()
                    .entry(path.into())
                    .or_insert(value)
                    .clone()
            }
        };
        Ok((lib, info))
    }
}

#[tokio::test]
async fn extracted_file_reused_and_removed_after_eviction() {
    let cache = Libraries::default();
    cache.remember("one", vec![1], Value::Null);
    let item = cache.resident.read()[0].1.clone();
    let (first, second) = tokio::join!(item.file(), item.file());
    let file = first.unwrap().to_path_buf();
    assert_eq!(Some(file.as_path()), second.ok());
    assert_eq!(std::fs::read(&file).unwrap(), [1]);
    for name in ["two", "three", "four", "five"] {
        cache.remember(name, vec![2], Value::Null);
    }
    assert_eq!(cache.resident.read().len(), 4);
    assert!(file.is_file());
    drop(item);
    assert!(!file.exists());
}
