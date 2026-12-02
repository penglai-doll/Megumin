mod cache;
mod native;
mod rizin;
mod skeleton;
use goblin::elf::{Elf, dynamic::*, header::*, program_header::*, sym};
use megumin_apk::Archive;
use megumin_plugin_api::*;
const ID: &str = "plugin.elf-inspector";
pub fn inspect(path: &str, b: &[u8]) -> Result<Value> {
    let e = Elf::parse(b)?;
    let arch = match e.header.e_machine {
        EM_ARM => "ARM",
        EM_AARCH64 => "AArch64",
        EM_386 => "x86",
        EM_X86_64 => "x86-64",
        EM_RISCV => "RISC-V",
        EM_MIPS => "MIPS",
        _ => "Unknown",
    };
    let now = e.dynamic.as_ref().is_some_and(|d| {
        d.dyns.iter().any(|t| {
            t.d_tag == DT_BIND_NOW
                || t.d_tag == DT_FLAGS && t.d_val & DF_BIND_NOW != 0
                || t.d_tag == DT_FLAGS_1 && t.d_val & DF_1_NOW != 0
        })
    });
    let relro = if e.program_headers.iter().any(|h| h.p_type == PT_GNU_RELRO) {
        if now { "Full" } else { "Partial" }
    } else {
        "None"
    };
    let relocs = || {
        e.dynsyms
            .iter()
            .filter_map(|s| e.dynstrtab.get_at(s.st_name))
    };
    let exports = e
        .dynsyms
        .iter()
        .filter(|s| {
            s.st_shndx != 0
                && matches!(s.st_bind(), sym::STB_GLOBAL | sym::STB_WEAK)
                && matches!(s.st_visibility(), sym::STV_DEFAULT | sym::STV_PROTECTED)
        })
        .filter_map(|s| e.dynstrtab.get_at(s.st_name))
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>();
    let strings = b
        .split(|x| !(32..=126).contains(x))
        .filter(|s| s.len() >= 5)
        .filter_map(|s| std::str::from_utf8(s).ok())
        .filter(|s| s.contains('/') || s.contains("AES") || s.contains("SHA") || s.contains('%'))
        .take(256)
        .map(|s| s.chars().take(512).collect())
        .collect();
    let n = NativeLibInfo {
        path: path.into(),
        name: path.rsplit('/').next().unwrap_or(path).into(),
        abi: path.split('/').nth(1).unwrap_or("").into(),
        arch: arch.into(),
        size_bytes: b.len(),
        stripped: !e
            .section_headers
            .iter()
            .any(|s| s.sh_type == goblin::elf::section_header::SHT_SYMTAB),
        pie: e.header.e_type == ET_DYN,
        nx: e
            .program_headers
            .iter()
            .any(|h| h.p_type == PT_GNU_STACK && h.p_flags & PF_X == 0),
        relro: relro.into(),
        stack_canary: relocs().any(|s| s == "__stack_chk_fail" || s == "__stack_chk_guard"),
        jni_exports: exports
            .iter()
            .filter(|s| s.starts_with("Java_") || matches!(**s, "JNI_OnLoad" | "JNI_OnUnload"))
            .map(|s| s.to_string())
            .collect(),
        dependencies: e.libraries.iter().map(|s| s.to_string()).collect(),
        interesting_strings: strings,
    };
    let mut v = json!(n);
    v["exports"] = json!(exports);
    v["fortify"] = json!(relocs().any(|s| s.starts_with("__") && s.ends_with("_chk")));
    v["gnuStackPresent"] = json!(e.program_headers.iter().any(|h| h.p_type == PT_GNU_STACK));
    Ok(v)
}
pub struct ElfPlugin;
#[async_trait]
impl MeguminPlugin for ElfPlugin {
    fn manifest(&self) -> PluginInfo {
        builtin(
            ID,
            "NativeElfForge",
            "ELF ABI, dynamic linking, exports and hardening indicators",
        )
    }
    fn tools(&self) -> Vec<ToolDescriptor> {
        let mut tools = vec![
            tool(
                ID,
                "elf.list_libraries",
                "List ELF shared libraries",
                "static",
                "ReadStatic",
                json!({}),
                &[],
            ),
            tool(
                ID,
                "elf.inspect_library",
                "Inspect one archive member",
                "static",
                "ReadStatic",
                json!({"path":{"type":"string"}}),
                &["path"],
            ),
        ];
        for (name, desc, required) in [
            (
                "elf.list_functions",
                "枚举原生函数、导入符号与节区",
                vec!["path"],
            ),
            (
                "elf.decompile_function",
                "读取函数汇编与可用的伪 C",
                vec!["path", "address"],
            ),
            (
                "elf.get_function_context",
                "核对函数边界、引用与 DEX 原生声明",
                vec!["path", "address"],
            ),
        ] {
            tools.push(tool(ID,name,desc,"static","ReadStatic",json!({"path":{"type":"string"},"address":{"type":"string"},"engine":{"type":"string","enum":["auto","rizin","pseudoc","rust","disasm"]}}),&required));
        }
        tools
    }
    fn explosion_stages(&self) -> Vec<ExplosionStageSpec> {
        vec![stage(
            ID,
            "stage.elf_audit",
            "检查原生库",
            "检查原生库",
            &["stage.unseal"],
        )]
    }
    fn run_explosion_stage(&self, _: &str, c: &ToolContext) -> Result<String> {
        let w = c.workspace()?;
        let a = w.get::<Archive>()?;
        let mut libs = vec![];
        let cache = cache::Libraries::default();
        for f in a.files.iter().filter(|f| f.kind == "native") {
            let bytes = a.read(&f.path)?;
            let info = inspect(&f.path, &bytes)?;
            libs.push(serde_json::from_value(info.clone()).with_context(|| f.path.clone())?);
            cache.remember(&f.path, bytes, info);
        }
        w.put(cache);
        let n = libs.len();
        let mut s = w.snapshot.write();
        s.native_libs = libs;
        s.summary.native_lib_count = n;
        Ok(format!("已检查 {n} 个 ELF 原生库"))
    }
    async fn invoke_tool(&self, id: &str, args: Value, c: &ToolContext) -> Result<Value> {
        let w = c.workspace()?;
        match id {
            "elf.list_functions" | "elf.decompile_function" | "elf.get_function_context" => {
                native::run(id, &args, c).await
            }
            "elf.list_libraries" => json_value(&w.snapshot.read().native_libs),
            "elf.inspect_library" => {
                let path = string_arg(&args, "path")?;
                let a = w.get::<Archive>()?;
                inspect(path, &a.read(path)?)
            }
            _ => bail!("unknown ELF tool"),
        }
    }
}
