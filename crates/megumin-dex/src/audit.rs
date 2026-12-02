//! Constant arguments at audit-relevant calls. Values never propagate across a CFG join.
use super::*;
use droidsaw_dex::{cfg::Cfg, decode::PoolIndex, opcodes::Opcode::*};
pub(super) fn collect(dex: &DexFile, evidence: &mut CodeEvidence) -> Result<()> {
    for class in &dex.class_defs {
        let Some(data) = dex.class_datas.get(&class.class_data_off) else {
            continue;
        };
        let trust = dex
            .type_lists
            .get(&class.interfaces_off)
            .is_some_and(|ifaces| {
                ifaces.iter().any(|t| {
                    dex.get_type_descriptor(*t).ok() == Some("Ljavax/net/ssl/X509TrustManager;")
                })
            });
        for method in data.direct_methods.iter().chain(&data.virtual_methods) {
            let Some(code) = dex.code_items.get(&method.code_off) else {
                continue;
            };
            let Some(m) = droidsaw_dex::method_key_for_idx(dex, method.method_idx) else {
                continue;
            };
            let from = |target: String, pc: u32| Reference {
                kind: "observation",
                owner: class_name(&m.class),
                method: m.name.to_string(),
                signature: m.proto.to_string(),
                target,
                pc: Some(pc),
            };
            if trust
                && matches!(m.name.as_ref(), "checkServerTrusted" | "checkClientTrusted")
                && m.proto.as_ref() == "([Ljava/security/cert/X509Certificate;Ljava/lang/String;)V"
                && code.instructions.iter().any(|i| i.op == ReturnVoid)
                && code
                    .instructions
                    .iter()
                    .all(|i| matches!(i.op, Nop | ReturnVoid))
            {
                evidence.observations.push((
                    from("empty X509TrustManager implementation".into(), 0),
                    Value::Null,
                ));
            }
            let mut selected = BTreeMap::new();
            for i in &code.instructions {
                let Some(PoolIndex::Method(idx)) = i.pool_idx else {
                    continue;
                };
                let Some(k) = droidsaw_dex::method_key_for_idx(dex, idx) else {
                    continue;
                };
                let target = sym(&k);
                if [
                    "javax.crypto.Cipher.getInstance(",
                    "java.security.MessageDigest.getInstance(",
                    "javax.crypto.spec.SecretKeySpec.<init>(",
                    "javax.crypto.spec.IvParameterSpec.<init>(",
                    "android.webkit.WebSettings.setJavaScriptEnabled(",
                    "android.webkit.WebSettings.setAllowFileAccessFromFileURLs(",
                    "android.webkit.WebView.addJavascriptInterface(",
                    "java.lang.String.getBytes(",
                ]
                .iter()
                .any(|p| target.starts_with(p))
                {
                    selected.insert(i.addr, target);
                }
            }
            if selected.is_empty() {
                continue;
            }
            for block in Cfg::build(code)?.blocks {
                let mut regs: BTreeMap<u16, Value> = BTreeMap::new();
                let mut result = None;
                for i in block.instructions {
                    let src = i.src.as_slice();
                    let mut next = None;
                    if let Some(target) = selected.get(&i.addr) {
                        let arg_index = if matches!(i.op, InvokeStatic | InvokeStaticRange)
                            || target.starts_with("java.lang.String.getBytes(")
                        {
                            0
                        } else {
                            1
                        };
                        let reg = if matches!(
                            i.op,
                            InvokeStaticRange | InvokeVirtualRange | InvokeDirectRange
                        ) {
                            src.first().and_then(|r| r.checked_add(arg_index as u16))
                        } else {
                            src.get(arg_index).copied()
                        };
                        let arg = reg.and_then(|r| regs.get(&r)).cloned().unwrap_or_default();
                        if target.starts_with("java.lang.String.getBytes(") {
                            next = arg.as_str().map(|s| json!({"literalBytes":s.len()}));
                        } else {
                            evidence
                                .observations
                                .push((from(target.clone(), i.addr), arg));
                        }
                    }
                    if let Some(dst) = i.dst {
                        let value = match (i.op, i.pool_idx) {
                            (ConstString | ConstStringJumbo, Some(PoolIndex::String(idx))) => {
                                dex.get_string(idx).ok().map(|s| json!(s))
                            }
                            (Const4 | Const16 | Const | ConstHigh16, _) => Some(json!(i.literal)),
                            (
                                Move | MoveFrom16 | Move16 | MoveObject | MoveObjectFrom16
                                | MoveObject16,
                                _,
                            ) => src.first().and_then(|r| regs.get(r)).cloned(),
                            (MoveResultObject, _) => result.take(),
                            _ => None,
                        };
                        if let Some(v) = value {
                            regs.insert(dst, v);
                        } else {
                            regs.remove(&dst);
                        }
                    }
                    if i.op == FillArrayData
                        && i.target.is_some_and(|pc| code.payloads.contains_key(&pc))
                    {
                        if let Some(r) = src.first() {
                            regs.insert(*r, json!({"arrayPayload":true}));
                        }
                    }
                    result = next;
                }
            }
        }
    }
    Ok(())
}
