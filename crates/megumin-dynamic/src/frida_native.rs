//! Optional native metadata observation. Sys builds require the frida-core devkit.
use frida::{DeviceManager, Frida, Message, ScriptHandler, ScriptOption};
use megumin_plugin_api::*;
use std::sync::Mutex;
static RUNTIME: Mutex<()> = Mutex::new(());
struct Handler;
impl ScriptHandler for Handler {
    fn on_message(&mut self, _: Message, _: Option<Vec<u8>>) {}
}
pub(crate) fn observe(device: &str, pid: u32) -> Result<Value> {
    ensure!(!device.contains('\0'), "invalid device ID");
    let _lock = RUNTIME
        .lock()
        .map_err(|_| anyhow!("Frida runtime unavailable"))?;
    // Keep initialization, borrowed device/session/script, and deinitialization on one thread.
    let frida = unsafe { Frida::obtain() };
    let manager = DeviceManager::obtain(&frida);
    let dev = manager.get_device_by_id(device)?;
    let session = dev.attach(pid)?;
    let mut options = ScriptOption::new();
    let mut script=session.create_script("rpc.exports = { metadata() { return { arch: Process.arch, pointerSize: Process.pointerSize, platform: Process.platform }; } };",&mut options)?;
    script.handle_message(Handler)?;
    script.load()?;
    let data = script
        .exports
        .call("metadata", None)?
        .context("no Frida metadata")?;
    script.unload()?;
    session.detach()?;
    Ok(data)
}
