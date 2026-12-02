use megumin_plugin_api::*;
use wasmtime::{Config, Engine, Instance, Module, Store, StoreLimitsBuilder};
/// JSON ABI: alloc(len) -> pointer; invoke(pointer, len) -> (pointer << 32) | length.
pub fn invoke(bytes: &[u8], input: &[u8], limits: &PluginSettings) -> Result<Value> {
    ensure!(input.len() <= 1024 * 1024, "WASM input too large");
    let mut config = Config::new();
    config.consume_fuel(true);
    config.epoch_interruption(true);
    let engine = Engine::new(&config)?;
    let module = Module::new(&engine, bytes)?;
    let timeout = std::time::Duration::from_millis(limits.timeout_ms);
    let memory_mb = limits.memory_mb as usize;
    let limits = StoreLimitsBuilder::new()
        .memory_size(memory_mb * 1024 * 1024)
        .instances(1)
        .memories(1)
        .table_elements(2048)
        .build();
    let mut store = Store::new(&engine, limits);
    store.limiter(|l| l);
    store.set_epoch_deadline(1);
    let timer = engine.clone();
    let _timeout = tokio::runtime::Handle::current().spawn(async move {
        tokio::time::sleep(timeout).await;
        timer.increment_epoch();
    });
    store.set_fuel(5_000_000)?;
    let instance = Instance::new(&mut store, &module, &[])?;
    let memory = instance
        .get_memory(&mut store, "memory")
        .context("missing memory")?;
    let alloc = instance.get_typed_func::<i32, i32>(&mut store, "alloc")?;
    let invoke = instance.get_typed_func::<(i32, i32), i64>(&mut store, "invoke")?;
    let ptr = alloc.call(&mut store, input.len() as i32)?;
    memory.write(&mut store, usize::try_from(ptr)?, input)?;
    let out = invoke.call(&mut store, (ptr, input.len() as i32))? as u64;
    let n = (out & 0xffff_ffff) as usize;
    ensure!(n <= 2 * 1024 * 1024, "WASM output too large");
    let mut buf = vec![0; n];
    memory.read(&store, (out >> 32) as usize, &mut buf)?;
    Ok(serde_json::from_slice(&buf)?)
}
