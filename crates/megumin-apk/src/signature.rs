use super::*;
use cms::{
    cert::CertificateChoices,
    content_info::ContentInfo,
    signed_data::{SignedData, SignerIdentifier},
};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use x509_cert::{
    Certificate,
    der::{Decode, Encode},
};

fn certificate(c: &Certificate) -> Result<Value> {
    let t = &c.tbs_certificate;
    Ok(
        json!({"subject":t.subject.to_string(),"issuer":t.issuer.to_string(),"notBefore":t.validity.not_before.to_string(),
        "serialNumber":t.serial_number.to_string(),"notAfter":t.validity.not_after.to_string(),"sha256":format!("{:x}",Sha256::digest(c.to_der()?))}),
    )
}
fn take<'a>(cur: &mut &'a [u8], n: usize) -> Result<&'a [u8]> {
    let (v, rest) = cur
        .split_at_checked(n)
        .context("truncated APK signing block")?;
    *cur = rest;
    Ok(v)
}
fn lp<'a>(cur: &mut &'a [u8]) -> Result<&'a [u8]> {
    let n = u32::from_le_bytes(take(cur, 4)?.try_into()?) as usize;
    take(cur, n)
}
fn signing_block(b: &[u8]) -> Result<Option<&[u8]>> {
    if b.len() < 22 {
        return Ok(None);
    }
    let e = (b.len().saturating_sub(22 + 65535)..=b.len() - 22)
        .rev()
        .find(|&i| {
            b[i..].starts_with(b"PK\x05\x06")
                && i + 22 + u16::from_le_bytes([b[i + 20], b[i + 21]]) as usize == b.len()
        })
        .context("missing ZIP end record")?;
    let cd = u32::from_le_bytes(b[e + 16..e + 20].try_into()?) as usize;
    if cd < 24 || b.get(cd - 16..cd) != Some(b"APK Sig Block 42") {
        return Ok(None);
    }
    let size = usize::try_from(u64::from_le_bytes(b[cd - 24..cd - 16].try_into()?))?;
    let start = cd
        .checked_sub(size.checked_add(8).context("signing size overflow")?)
        .context("bad signing size")?;
    ensure!(
        size >= 24 && b[start..start + 8] == b[cd - 24..cd - 16],
        "mismatched APK signing block sizes"
    );
    Ok(Some(&b[start + 8..cd - 24]))
}
pub(super) fn inspect(a: &Archive, b: &[u8]) -> Result<(Vec<String>, Vec<Value>)> {
    let mut schemes = BTreeSet::new();
    let mut certs = Vec::new();
    let mut chain_certs = Vec::new();
    for f in &a.files {
        let path = f.path.to_ascii_uppercase();
        if path.starts_with("META-INF/")
            && [".RSA", ".EC", ".DSA"]
                .iter()
                .any(|ext| path.ends_with(ext))
        {
            let Some((base, _)) = path.rsplit_once('.') else {
                continue;
            };
            let sf = format!("{base}.SF");
            if !a
                .files
                .iter()
                .any(|member| member.path.eq_ignore_ascii_case(&sf))
            {
                continue;
            }
            let raw = a.read(&f.path)?;
            let ci = ContentInfo::from_der(&raw)?;
            let sd: SignedData = ci.content.decode_as()?;
            if sd.signer_infos.0.is_empty() {
                continue;
            }
            if let Some(set) = sd.certificates {
                for choice in set.0.iter() {
                    if let CertificateChoices::Certificate(c) = choice {
                        let leaf = sd.signer_infos.0.iter().any(|s| match &s.sid {
                            SignerIdentifier::IssuerAndSerialNumber(k) => {
                                k.issuer == c.tbs_certificate.issuer
                                    && k.serial_number == c.tbs_certificate.serial_number
                            }
                            SignerIdentifier::SubjectKeyIdentifier(k) => c
                                .tbs_certificate
                                .get::<x509_cert::ext::pkix::SubjectKeyIdentifier>()
                                .ok()
                                .flatten()
                                .is_some_and(|(_, ext)| ext == *k),
                        });
                        if leaf {
                            certs.push(certificate(c)?);
                        } else {
                            chain_certs.push(certificate(c)?);
                        }
                    }
                }
            }
            schemes.insert("v1".to_owned());
        }
    }
    if let Some(mut pairs) = signing_block(b)? {
        while !pairs.is_empty() {
            let n = usize::try_from(u64::from_le_bytes(take(&mut pairs, 8)?.try_into()?))?;
            let mut val = take(&mut pairs, n)?;
            let kind = u32::from_le_bytes(take(&mut val, 4)?.try_into()?);
            let scheme = match kind {
                0x7109871a => "v2",
                0xf05368c0 => "v3",
                0x1b93ad61 => "v3.1",
                _ => continue,
            };
            let mut signers = lp(&mut val)?;
            ensure!(!signers.is_empty(), "empty signer list");
            while !signers.is_empty() {
                let mut signer = lp(&mut signers)?;
                let mut signed = lp(&mut signer)?;
                let _digests = lp(&mut signed)?;
                let mut chain = lp(&mut signed)?;
                ensure!(!chain.is_empty(), "empty signing certificate list");
                certs.push(certificate(&Certificate::from_der(lp(&mut chain)?)?)?);
                while !chain.is_empty() {
                    chain_certs.push(certificate(&Certificate::from_der(lp(&mut chain)?)?)?);
                }
            }
            schemes.insert(scheme.to_owned());
        }
    }
    certs.extend(chain_certs);
    let mut seen = BTreeSet::new();
    certs.retain(|c| seen.insert(c["sha256"].clone().to_string()));
    Ok((schemes.into_iter().collect(), certs))
}
