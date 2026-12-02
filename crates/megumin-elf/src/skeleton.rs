//! Conservative pseudocode for decoded instructions without a recovered type signature.
use super::*;
use std::collections::BTreeMap;

fn identifier(name: &str) -> String {
    let mut s: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if s.is_empty() || s.starts_with(|c: char| c.is_ascii_digit()) {
        s.insert(0, '_');
    }
    s
}
fn call_target(pc: u64, machine: u16, thumb: bool, bytes: &[u8]) -> Option<u64> {
    let offset = match (machine, bytes) {
        (EM_AARCH64, [a, b, c, d]) => {
            let word = u32::from_le_bytes([*a, *b, *c, *d]);
            if word >> 26 != 0b100101 {
                return None;
            }
            i64::from(((word << 6) as i32) >> 4)
        }
        (EM_ARM, [a, b, c, d]) if !thumb => {
            let word = u32::from_le_bytes([*a, *b, *c, *d]);
            if (word >> 24) & 15 != 11 || word >> 28 == 15 {
                return None;
            }
            8 + i64::from(((word << 8) as i32) >> 6)
        }
        (EM_ARM, [a, b, c, d]) if thumb => {
            let first = u16::from_le_bytes([*a, *b]);
            let last = u16::from_le_bytes([*c, *d]);
            if first & 0xf800 != 0xf000 || last & 0xd000 != 0xd000 {
                return None;
            }
            let sign = (first >> 10) & 1;
            let i1 = 1 ^ ((last >> 13) & 1) ^ sign;
            let i2 = 1 ^ ((last >> 11) & 1) ^ sign;
            let imm = u32::from(sign) << 24
                | u32::from(i1) << 23
                | u32::from(i2) << 22
                | u32::from(first & 0x3ff) << 12
                | u32::from(last & 0x7ff) << 1;
            4 + i64::from(((imm << 7) as i32) >> 7)
        }
        (EM_386 | EM_X86_64, [0xe8, a, b, c, d]) => {
            5 + i64::from(i32::from_le_bytes([*a, *b, *c, *d]))
        }
        _ => return None,
    };
    pc.checked_add_signed(offset)
}

pub(super) fn call_name(
    pc: u64,
    machine: u16,
    thumb: bool,
    bytes: &[u8],
    rows: &BTreeMap<u64, Value>,
) -> Option<String> {
    let va = call_target(pc, machine, thumb, bytes)?;
    Some(
        rows.get(&va)
            .and_then(|f| f["name"].as_str())
            .map(identifier)
            .unwrap_or_else(|| format!("sub_{va:x}")),
    )
}
fn reg(s: &str) -> bool {
    matches!(
        s,
        "sp" | "lr"
            | "fp"
            | "rax"
            | "eax"
            | "ebx"
            | "rbx"
            | "rcx"
            | "ecx"
            | "rdx"
            | "edx"
            | "rdi"
            | "edi"
            | "rsi"
            | "esi"
            | "rsp"
            | "esp"
            | "rbp"
            | "ebp"
    ) || s.as_bytes().first().is_some_and(|b| b"rwx".contains(b))
        && s.get(1..).is_some_and(|n| {
            !n.is_empty()
                && n.bytes().all(|b| b.is_ascii_digit())
                && n.parse::<u8>().is_ok_and(|n| n < 32)
        })
}
fn operand(s: &str) -> Option<&str> {
    let s = s.strip_prefix('#').unwrap_or(s);
    let n = s.strip_prefix('-').unwrap_or(s);
    (reg(s)
        || n.parse::<u64>().is_ok()
        || n.strip_prefix("0x")
            .is_some_and(|h| u64::from_str_radix(h, 16).is_ok()))
    .then_some(s)
}
fn alias32(s:&str,machine:u16)->Option<String>{
    match machine {
        EM_AARCH64 if reg(s)=>s.strip_prefix('w').map(|n|format!("x{n}")),
        EM_X86_64 if reg(s)=>s.strip_prefix('e').map(|n|format!("r{n}")),
        _=>None,
    }
}
fn read_operand(s:&str,machine:u16)->Option<String>{
    if matches!(s,"xzr"|"wzr") && machine==EM_AARCH64{return Some("0".into());}
    let value=operand(s)?;
    Some(alias32(value,machine).map_or_else(||value.to_string(),|r|format!("(uint32_t){r}")))
}
fn assign(dest:&str,expr:&str,machine:u16)->String{
    if let Some(full)=alias32(dest,machine){format!("{full} = (uint32_t)({expr});")}
    else{format!("{dest} = {expr};")}
}
fn lift(asm: &str, machine: u16) -> Option<String> {
    let (op, args) = asm.split_once(' ')?;
    let args: Vec<_> = args.split(',').map(str::trim).collect();
    let dest = *args.first()?;
    if !reg(dest) {
        return None;
    }
    if matches!(machine, EM_ARM | EM_AARCH64) && matches!(op, "ldr" | "str") {
        // Only lift non-indexed SP-relative word loads/stores with a literal offset.
        let mem = asm
            .split_once(',')?
            .1
            .trim()
            .strip_prefix('[')?
            .strip_suffix(']')?;
        let (base, off) = mem.split_once(',').unwrap_or((mem, "0"));
        if base.trim() != "sp" {
            return None;
        }
        let off = operand(off.trim())?;
        if reg(off) {
            return None;
        }
        let width = if dest.starts_with('x') { 64 } else { 32 };
        let slot = format!("*(uint{width}_t *)(sp + ({off}))");
        return Some(if op == "ldr" {
            assign(dest,&slot,machine)
        } else {
            format!("{slot} = {};",read_operand(dest,machine)?)
        });
    }
    let rhs = read_operand(args.get(1)?,machine)?;
    if matches!(op, "mov" | "movs" | "movz") && args.len() == 2 {
        return Some(assign(dest,&rhs,machine));
    }
    let op = match op {
        "add" | "adds" => "+",
        "sub" | "subs" => "-",
        "mul" if machine != EM_X86_64 && machine != EM_386 => "*",
        "and" => "&",
        "orr" | "or" => "|",
        "eor" | "xor" => "^",
        "lsl" | "shl" => "<<",
        "lsr" | "shr" => ">>",
        _ => return None,
    };
    match args.as_slice() {
        [_, _] => Some(assign(dest,&format!("{} {op} {rhs}",read_operand(dest,machine)?),machine)),
        [_, _, last] => Some(assign(dest,&format!("{rhs} {op} {}",read_operand(last,machine)?),machine)),
        _ => None,
    }
}
pub(super) fn render(name: &str, machine: u16, lines: &[Value]) -> String {
    let result = match machine {
        EM_AARCH64 => "x0",
        EM_ARM => "r0",
        EM_X86_64 => "rax",
        EM_386 => "eax",
        _ => "result",
    };
    let mut registers = std::collections::BTreeSet::new();
    registers.insert(result.to_owned());
    for row in lines {
        let asm = row["instruction"].as_str().unwrap_or("");
        if lift(asm, machine).is_some() {
            registers.extend(
                asm.split(|c: char| !c.is_ascii_alphanumeric())
                    .filter(|s| reg(s)).map(|s|alias32(s,machine).unwrap_or_else(||s.to_owned())),
            );
        }
    }
    let mut body = format!(
        "/* 指令骨架，参数、返回类型、寄存器别名及控制流待确认 */\nuintptr_t {}(/* unknown */) {{\n    uintptr_t {};\n",
        identifier(name),
        registers.into_iter().collect::<Vec<_>>().join(", ")
    );
    for row in lines {
        let asm = row["instruction"].as_str().unwrap_or("");
        let pc = row["address"].as_str().unwrap_or("");
        let statement = if let Some(target) = row["callTarget"].as_str() {
            format!("{result} = {target}(/* unknown */);")
        } else if asm == "ret" || asm == "bx lr" || asm.starts_with("ret ") {
            format!("return {result};")
        } else if let Some(statement) = lift(asm, machine) {
            statement
        } else {
            // Keep unlifted operations verbatim rather than inferring locals or control flow.
            format!("/* {} */", asm.replace("*/", "* /"))
        };
        body.push_str(&format!("    /* {pc} */ {statement}\n"));
    }
    if lines.is_empty() {
        body.push_str("    /* 此地址未解码出指令 */\n");
    }
    body.push('}');
    body
}
#[test]
fn direct_calls_use_signed_pc_relative_offsets() {
    assert_eq!(
        lift("str x0, [sp, #0x18]", EM_AARCH64).unwrap(),
        "*(uint64_t *)(sp + (0x18)) = x0;"
    );
    assert_eq!(lift("add x0, x1, #3", EM_AARCH64).unwrap(), "x0 = x1 + 3;");
    assert_eq!(
        call_target(0x1000, EM_AARCH64, false, &[255, 255, 255, 151]),
        Some(0xffc)
    );
    assert_eq!(
        call_target(0x1000, EM_X86_64, false, &[232, 0, 0, 0, 0]),
        Some(0x1005)
    );
    assert_eq!(
        call_target(0x1000, EM_ARM, true, &[0, 240, 0, 248]),
        Some(0x1004)
    );
}
