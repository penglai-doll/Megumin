use megumin_plugin_api::*;
const ID: &str = "example.rust-entropy";
pub struct EntropyScanner;
fn entropy(text: &str) -> f64 {
    let mut bins = [0usize; 256];
    for byte in text.bytes() {
        bins[byte as usize] += 1;
    }
    bins.iter()
        .filter(|&&n| n > 0)
        .map(|&n| {
            let p = n as f64 / text.len() as f64;
            -p * p.log2()
        })
        .sum()
}
fn inspect(c: &ToolContext) -> Result<Value> {
    let w = c.workspace()?;
    let s = w.snapshot.read();
    let candidates=s.strings.iter().filter(|s|(24..=512).contains(&s.value.len())&&entropy(&s.value)>=4.4)
        .map(|s|json!({"className":s.class_name,"method":s.method_name,"line":s.line,"bytes":s.value.len(),"entropy":entropy(&s.value)})).collect::<Vec<_>>();
    Ok(json!({"workspaceId":s.id,"count":candidates.len(),"candidates":candidates}))
}
#[async_trait]
impl MeguminPlugin for EntropyScanner {
    fn manifest(&self) -> PluginInfo {
        builtin(
            ID,
            "高熵字符串审阅",
            "列出需要核实的字符串位置与每字节信息熵",
        )
    }
    fn tools(&self) -> Vec<ToolDescriptor> {
        vec![tool(
            ID,
            "example.rust-entropy.scan",
            "查找高熵字符串位置",
            "static",
            "ReadStatic",
            json!({}),
            &[],
        )]
    }
    async fn invoke_tool(&self, id: &str, _: Value, c: &ToolContext) -> Result<Value> {
        ensure!(id == "example.rust-entropy.scan", "未知工具");
        inspect(c)
    }
    fn explosion_stages(&self) -> Vec<ExplosionStageSpec> {
        vec![stage(
            ID,
            "stage.example.rust-entropy",
            "核实高熵字符串",
            "检查字符串",
            &["stage.dex_index"],
        )]
    }
    fn run_explosion_stage(&self, _: &str, c: &ToolContext) -> Result<String> {
        Ok(format!("发现 {} 个待核实的位置", inspect(c)?["count"]))
    }
}
