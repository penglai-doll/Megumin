use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
impl Archive {
    pub fn raster_icon(&self, declared:&str) -> Option<String> {
        let image=|p:&str|p.ends_with(".png")||p.ends_with(".webp")||p.ends_with(".jpg")||p.ends_with(".jpeg");
        if image(declared) && self.files.iter().any(|f|f.path==declared && f.size_bytes<=4*1024*1024) {return Some(declared.into());}
        let (folder,name)=declared.rsplit_once('/')?;
        let kind=folder.trim_start_matches('@').rsplit('/').next()?.split('-').next()?;
        let stem=name.rsplit_once('.').map_or(name,|(n,_)|n);
        self.files.iter().filter(|f| image(&f.path) && f.size_bytes<=4*1024*1024 &&
            f.path.strip_prefix("res/").and_then(|p|p.split('/').next()).is_some_and(|d| d.split('-').next()==Some(kind)) &&
            f.name.rsplit_once('.').is_some_and(|(n,_)|n==stem))
            .max_by_key(|f|f.size_bytes).map(|f|f.path.clone())
    }
    pub fn resource_rows(&self) -> Vec<Value> {
        let Some(table) = &self.resources else {
            return vec![];
        };
        table.ids().into_iter().filter_map(|id|{
            let name=table.name(id)?;
            let value=table.resolve_default(id).ok().map(|resolved|match resolved.value {
                asc_arsc::EntryValue::Simple(v) if v.kind==asc_axml::TYPE_STRING=>table.string(v.data).map(|s|s.into_owned()).unwrap_or_default(),
                asc_arsc::EntryValue::Simple(v)=>format!("0x{:08x}",v.data),
                asc_arsc::EntryValue::Bag{items,..}=>format!("{} entries",items.len()),
            }).unwrap_or_default();
            Some(json!({"id":format!("0x{id:08x}"),"name":name.short(),"type":name.type_name,"value":value}))
        }).collect()
    }
    pub fn preview(&self, path: &str) -> Result<Value> {
        let file = self
            .files
            .iter()
            .find(|f| f.path == path)
            .context("unknown APK member")?;
        ensure!(file.size_bytes <= 4 * 1024 * 1024, "preview exceeds 4 MiB");
        let bytes = self.read(path)?;
        let mime = if path.ends_with(".png") {
            "image/png"
        } else if path.ends_with(".webp") {
            "image/webp"
        } else if path.ends_with(".svg") {
            "image/svg+xml"
        } else if path.ends_with(".jpg") {
            "image/jpeg"
        } else {
            ""
        };
        if !mime.is_empty() {
            return Ok(
                json!({"path":path,"mime":mime,"image":format!("data:{mime};base64,{}",STANDARD.encode(&bytes))}),
            );
        }
        let text = if path.ends_with(".xml") && bytes.starts_with(&[3, 0]) {
            asc_axml::decode(&bytes)?
        } else {
            std::str::from_utf8(&bytes)?.to_string()
        };
        Ok(json!({"path":path,"text":text}))
    }
}
