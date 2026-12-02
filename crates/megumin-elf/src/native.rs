use super::*;
use goblin::elf::section_header::{SHF_EXECINSTR, SHN_UNDEF};
use std::{collections::BTreeMap, ops::Range};
use yaxpeax_arch::{Decoder, LengthedInstruction, U8Reader};

fn norm(e: &Elf, va: u64) -> u64 {
    if e.header.e_machine == EM_ARM {
        va & !1
    } else {
        va
    }
}
fn file_range(e: &Elf, va: u64, executable: bool) -> Option<Range<usize>> {
    let ph = e.program_headers.iter().find(|p| {
        p.p_type == PT_LOAD
            && (!executable || p.is_executable())
            && va
                .checked_sub(p.p_vaddr)
                .is_some_and(|off| off < p.p_filesz)
    })?;
    let start = ph.p_offset.checked_add(va.checked_sub(ph.p_vaddr)?)?;
    Some(start.try_into().ok()?..ph.p_offset.checked_add(ph.p_filesz)?.try_into().ok()?)
}
pub(super) type Index = (BTreeMap<u64, Value>, Vec<String>);
fn symbols(e: &Elf) -> Index {
    let mut funcs = BTreeMap::new();
    let mut imported = std::collections::BTreeSet::new();
    for (symtab, strtab, dynamic) in [
        (&e.syms, &e.strtab, false),
        (&e.dynsyms, &e.dynstrtab, true),
    ] {
        for s in symtab.iter() {
            if s.st_type() != sym::STT_FUNC && !(dynamic && s.st_shndx == SHN_UNDEF as usize) {
                continue;
            }
            let Some(name) = strtab.get_at(s.st_name).filter(|s| !s.is_empty()) else {
                continue;
            };
            if s.st_shndx == SHN_UNDEF as usize {
                imported.insert(name.to_owned());
                continue;
            }
            let va = norm(e, s.st_value);
            if file_range(e, va, true).is_none() {
                continue;
            }
            let exported = dynamic
                && matches!(s.st_bind(), sym::STB_GLOBAL | sym::STB_WEAK)
                && matches!(s.st_visibility(), sym::STV_DEFAULT | sym::STV_PROTECTED);
            let record=funcs.entry(va).or_insert_with(||json!({"name":name,"address":format!("0x{va:x}"),"size":s.st_size,"exported":false,"thumb":s.st_value!=va,"origin":"symbol"}));
            if exported {
                record["exported"] = json!(true);
                record["name"] = json!(name);
            }
            if record["size"] == 0 && s.st_size > 0 {
                record["size"] = json!(s.st_size);
            }
        }
    }
    for section in &e.section_headers {
        if section.sh_size == 0 || section.sh_flags & u64::from(SHF_EXECINSTR) == 0 {
            continue;
        }
        let va = section.sh_addr;
        if file_range(e, va, true).is_none() {
            continue;
        }
        let name = e.shdr_strtab.get_at(section.sh_name).unwrap_or("");
        if name == ".plt" || name == ".plt.sec" {
            let layout = match (e.header.e_machine, name) {
                (EM_AARCH64, ".plt") => Some((32, 16)),
                (EM_X86_64 | EM_386, ".plt") => Some((16, 16)),
                (EM_X86_64 | EM_386, ".plt.sec") => Some((0, 16)),
                _ => None,
            };
            if let Some((header, stride)) = layout {
                let mut offset = header;
                for relocation in &e.pltrelocs {
                    if offset + stride > section.sh_size {
                        break;
                    }
                    let Some(addr) = va.checked_add(offset) else {
                        break;
                    };
                    if let Some(label) = e
                        .dynsyms
                        .get(relocation.r_sym)
                        .and_then(|s| e.dynstrtab.get_at(s.st_name))
                        .filter(|s| !s.is_empty())
                    {
                        funcs.entry(addr).or_insert_with(|| json!({"name":format!("{label}@plt"),"address":format!("0x{addr:x}"),"size":stride,"origin":"plt","exported":false,"thumb":false}));
                    }
                    offset += stride;
                }
            }
        }
        if funcs
            .range(va..)
            .next()
            .is_none_or(|(&first, _)| first - va >= section.sh_size)
        {
            funcs.insert(va, json!({"name":name,"address":format!("0x{va:x}"),"size":section.sh_size,"origin":"section","exported":false,"thumb":false}));
        }
    }
    (funcs, imported.into_iter().collect())
}
fn decode(machine: u16, thumb: bool, bytes: &[u8]) -> Result<(String, usize)> {
    let mut reader = U8Reader::new(bytes);
    macro_rules! instruction {
        ($decoder:expr) => {{
            let ins = $decoder
                .decode(&mut reader)
                .map_err(|e| anyhow!("未能解码指令：{e}"))?;
            (ins.to_string(), ins.len().to_const() as usize)
        }};
    }
    Ok(match machine {
        EM_AARCH64 => instruction!(yaxpeax_arm::armv8::a64::InstDecoder::default()),
        EM_ARM => instruction!(yaxpeax_arm::armv7::InstDecoder::default().with_thumb_mode(thumb)),
        EM_X86_64 => instruction!(yaxpeax_x86::long_mode::InstDecoder::default()),
        EM_386 => instruction!(yaxpeax_x86::protected_mode::InstDecoder::default()),
        _ => bail!("此架构暂不支持反汇编"),
    })
}
fn referenced_string(e: &Elf, bytes: &[u8], va: u64) -> Option<String> {
    let s = e.section_headers.iter().find(|s| {
        e.shdr_strtab
            .get_at(s.sh_name)
            .is_some_and(|n| n.starts_with(".rodata"))
            && va.checked_sub(s.sh_addr).is_some_and(|x| x < s.sh_size)
    })?;
    let start = usize::try_from(s.sh_offset).ok()?;
    let range = start..start.checked_add(usize::try_from(s.sh_size).ok()?)?;
    let delta = usize::try_from(va.checked_sub(s.sh_addr)?).ok()?;
    let data = bytes.get(range)?.get(delta..)?;
    let end = data.iter().take(1024).position(|b| *b == 0)?;
    let text = std::str::from_utf8(data.get(..end)?).ok()?;
    (text.len() >= 3 && !text.chars().any(char::is_control)).then(|| text.to_owned())
}
fn arm64_literal(pc: u64, word: u32) -> Option<u64> {
    // ADR has a signed 21-bit immediate relative to the instruction address.
    if word & 0x9f000000 != 0x10000000 {
        return None;
    }
    let imm = (((word >> 5) & 0x7ffff) << 2) | ((word >> 29) & 3);
    let signed = ((imm << 11) as i32) >> 11;
    pc.checked_add_signed(i64::from(signed))
}
fn disassemble(
    e: &Elf,
    buf: &[u8],
    va: u64,
    rows: &BTreeMap<u64, Value>,
    func: &Value,
) -> Result<Value> {
    ensure!(e.little_endian, "此反汇编后端仅支持小端 ELF");
    let range = file_range(e, va, true).context("地址不在可执行的文件映射中")?;
    let slice = buf.get(range).context("ELF 段超出文件")?;
    let declared = func["size"].as_u64().unwrap_or(0);
    let boundary = rows
        .range((std::ops::Bound::Excluded(va), std::ops::Bound::Unbounded))
        .next()
        .map(|(next, _)| next - va)
        .unwrap_or(slice.len() as u64);
    let section_left = e
        .section_headers
        .iter()
        .filter(|s| s.sh_flags & u64::from(SHF_EXECINSTR) != 0)
        .find_map(|s| {
            s.sh_size
                .checked_sub(va.checked_sub(s.sh_addr)?)
                .filter(|n| *n > 0)
        });
    let len = boundary
        .min(if declared == 0 { u64::MAX } else { declared })
        .min(section_left.unwrap_or(u64::MAX))
        .min(slice.len() as u64) as usize;
    let thumb = func["thumb"].as_bool().unwrap_or(false);
    let (mut offset, mut lines, mut refs, mut stop) = (0, Vec::new(), Vec::new(), None);
    let bytes = &slice[..len.min(8192)];
    let mut prev_page: Option<(u32, u64)> = None;
    while offset < bytes.len() && lines.len() < 4096 {
        let pc = va.checked_add(offset as u64).context("ELF 指令地址溢出")?;
        let (asm, width) = match decode(e.header.e_machine, thumb, &bytes[offset..]) {
            Ok(pair) => pair,
            Err(e) => {
                stop = Some(e.to_string());
                break;
            }
        };
        let Some(raw) = bytes.get(offset..offset + width).filter(|s| !s.is_empty()) else {
            break;
        };
        if e.header.e_machine == EM_AARCH64
            && let Ok(code) = raw.try_into()
        {
            let word = u32::from_le_bytes(code);
            let add = prev_page.take().and_then(|(reg, page)| {
                if word & 0xff800000 != 0x91000000 || ((word >> 5) & 31) != reg {
                    return None;
                }
                let shift = if word & (1 << 22) != 0 { 12 } else { 0 };
                page.checked_add(u64::from((word >> 10) & 4095) << shift)
            });
            if word & 0x9f000000 == 0x90000000 {
                let imm = (((word >> 5) & 0x7ffff) << 2) | ((word >> 29) & 3);
                let delta = i64::from(((imm << 11) as i32) >> 11) << 12;
                prev_page = (pc & !4095)
                    .checked_add_signed(delta)
                    .map(|page| (word & 31, page));
            }
            if let Some(address) = arm64_literal(pc, word).or(add)
                && let Some(text) = referenced_string(e, buf, address)
            {
                refs.push(json!({"from":format!("0x{pc:x}"),"address":format!("0x{address:x}"),"text":text}));
            }
        }
        let target = crate::skeleton::call_name(pc, e.header.e_machine, thumb, raw, rows);
        lines.push(json!({"address":format!("0x{pc:x}"),"bytes":raw.iter().map(|b|format!("{b:02x}")).collect::<Vec<_>>().join(" "),"instruction":asm,"callTarget":target}));
        offset += width;
    }
    Ok(
        json!({"pseudoC":crate::skeleton::render(func["name"].as_str().unwrap_or("unknown"),e.header.e_machine,&lines),"instructions":lines,"rodataReferences":refs,"decodedBytes":offset,"rangeBytes":len,"truncated":offset<len,"stopReason":stop,"sizeFromSymbol":declared!=0 && func["origin"]=="symbol"}),
    )
}
pub(super) async fn run(id: &str, args: &Value, c: &ToolContext) -> Result<Value> {
    let w = c.workspace()?;
    let path = string_arg(args, "path")?;
    let archive = w.get::<Archive>()?;
    let cache = w.get_or_default::<crate::cache::Libraries>();
    let (lib, info) = cache.get(path, &archive)?;
    let e = Elf::parse(&lib.bytes).context("无法解析 ELF 文件头")?;
    let engine = super::rizin::RizinBackend::find(&c.settings);
    let (rows, imports) = lib.index.get_or_init(|| symbols(&e));
    let mut engine_error = None;
    if id == "elf.list_functions" {
        let sections=e.section_headers.iter().filter_map(|s|Some(json!({"name":e.shdr_strtab.get_at(s.sh_name)?,"address":format!("0x{:x}",s.sh_addr),"size":s.sh_size}))).collect::<Vec<_>>();
        return Ok(
            json!({"functions":rows.values().collect::<Vec<_>>(),"imports":imports,"sections":sections,"library":info.as_ref(),"rizinAvailable":engine.available(),"engine":"goblin","engineError":null}),
        );
    }
    let address = string_arg(args, "address")?;
    let va =
        u64::from_str_radix(address.trim_start_matches("0x"), 16).context("地址须为十六进制")?;
    let deferred = match args["engine"].as_str().unwrap_or("auto") {
        "rust" | "disasm" => true,
        "rizin" | "pseudoc" | "auto" => false,
        _ => bail!("未知反编译引擎"),
    };
    let thumb = e.header.e_machine == EM_ARM && va & 1 == 1;
    let va = norm(&e, va);
    let unnamed;
    let func = if let Some(func) = rows.get(&va) {
        func
    } else {
        let alignment = match e.header.e_machine {
            EM_AARCH64 => 4,
            EM_ARM if !thumb => 4,
            EM_ARM => 2,
            _ => 1,
        };
        ensure!(
            va % alignment == 0
                && e.section_headers
                    .iter()
                    .any(|s| s.sh_flags & u64::from(SHF_EXECINSTR) != 0
                        && va.checked_sub(s.sh_addr).is_some_and(|n| n < s.sh_size)),
            "地址未落在有效的可执行节区"
        );
        unnamed = json!({"name":format!("sub_{va:x}"),"address":format!("0x{va:x}"),"size":0,"origin":"address","thumb":thumb,"exported":false});
        &unnamed
    };
    let mut data = disassemble(&e, &lib.bytes, va, rows, func)?;
    data["function"] = func.clone();
    let base = e
        .program_headers
        .iter()
        .filter(|p| p.p_type == PT_LOAD)
        .map(|p| p.p_vaddr.saturating_sub(p.p_offset))
        .min()
        .unwrap_or(0);
    data["moduleOffset"] = json!(format!(
        "0x{:x}",
        va.checked_sub(base).context("无效映像基址")?
    ));
    data["library"] = json!(path);
    data["abi"] = info["abi"].clone();
    data["arch"] = info["arch"].clone();
    data["engine"] = json!("yaxpeax");
    data["rizinAvailable"] = json!(engine.available());
    data["pseudoCEngine"] = json!("skeleton");
    data["rizinDeferred"] = json!(deferred);
    if !deferred {
        match engine.function(&lib, va).await {
            Ok(v) => {
                data["pseudoC"] = v["code"].clone();
                data["annotations"] = v["annotations"].clone();
                data["engine"] = json!("Rizin + rz-ghidra");
                data["pseudoCEngine"] = json!("rizin");
            }
            Err(e) => engine_error = Some(e.to_string()),
        }
    }
    data["decompilerWarning"] = json!(engine_error);
    data["engineError"] = json!(engine_error);
    data["javaDeclarations"] = w
        .get::<NativeDeclarations>()
        .ok()
        .and_then(|d| d.0.get(func["name"].as_str()?).cloned())
        .map_or(json!([]), |x| json!(x));
    Ok(data)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn instruction_widths_and_aarch64_immediates() {
        assert_eq!(
            decode(EM_AARCH64, false, &[0xc0, 0x03, 0x5f, 0xd6]).unwrap(),
            ("ret".into(), 4)
        );
        assert_eq!(decode(EM_ARM, true, &[0x70, 0x47]).unwrap().1, 2);
        assert_eq!(
            decode(EM_ARM, false, &[0x1e, 0xff, 0x2f, 0xe1]).unwrap().1,
            4
        );
        assert_eq!(decode(EM_X86_64, false, &[0xc3]).unwrap().1, 1);
        assert!(decode(EM_AARCH64, false, &[0]).is_err());
        assert_eq!(arm64_literal(0x1000, 0x10000020), Some(0x1004));
    }
}
