//! Adapt DEX 041 logical headers to the decoder while retaining physical-file offsets.
//! Only a private parser view is normalized. Disassembly reads the original bytes.
use super::*;
fn word(data: &[u8], off: usize) -> Result<u32> {
    Ok(u32::from_le_bytes(
        data.get(off..off + 4)
            .context("truncated DEX header")?
            .try_into()?,
    ))
}
pub(super) fn parse(bytes: Vec<u8>) -> Result<Vec<(Arc<[u8]>, DexFile)>> {
    let physical: Arc<[u8]> = bytes.into();
    if !physical.starts_with(b"dex\n041\0") {
        let d = DexFile::parse(&physical, None)?;
        return Ok(vec![(physical, d)]);
    }
    let mut view = physical.to_vec();
    let total: u32 = view.len().try_into()?;
    let mut at = 0;
    let mut units = vec![];
    while at < physical.len() {
        let header = physical
            .get(at..at + 120)
            .context("truncated DEX 041 container header")?;
        ensure!(
            &header[..8] == b"dex\n041\0"
                && word(header, 36)? == 120
                && word(header, 112)? == total
                && word(header, 116)? as usize == at,
            "invalid DEX 041 logical header"
        );
        let size = word(header, 32)? as usize;
        let end = at.checked_add(size).context("DEX size overflow")?;
        ensure!(
            size >= 120 && end <= physical.len() && (end == physical.len() || end % 4 == 0),
            "invalid logical DEX bounds"
        );
        ensure!(
            word(header, 8)? == adler2::adler32_slice(&physical[at + 12..end]),
            "logical DEX checksum mismatch"
        );
        for field in [52, 60, 68, 76, 84, 92, 100] {
            let pos = word(header, field)? as usize;
            ensure!(
                pos == 0 || (pos >= at + 120 && pos < physical.len()),
                "invalid DEX 041 section offset"
            );
        }
        // The decoder expects a 112-byte header at zero. Android 041 ID pools and all
        // referenced data already use container-relative offsets, including shared strings.
        view[..112].copy_from_slice(&header[..112]);
        view[32..36].copy_from_slice(&total.to_le_bytes());
        view[36..40].copy_from_slice(&112u32.to_le_bytes());
        let check = adler2::adler32_slice(&view[12..]);
        view[8..12].copy_from_slice(&check.to_le_bytes());
        let d = DexFile::parse(&view, None)?;
        units.push((physical.clone(), d));
        at = end;
    }
    Ok(units)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn two_041_headers_share_a_physical_string_pool() {
        let mut b = vec![0u8; 360];
        for h in [0, 176] {
            let end = if h == 0 { 176 } else { 360 };
            b[h..h + 8].copy_from_slice(b"dex\n041\0");
            for (off, value) in [
                (32, end - h),
                (36, 120),
                (40, 0x12345678),
                (52, h + 124),
                (56, 1),
                (60, h + 120),
                (112, 360),
                (116, h),
            ] {
                b[h + off..h + off + 4].copy_from_slice(&(value as u32).to_le_bytes());
            }
            b[h + 120..h + 124].copy_from_slice(&352u32.to_le_bytes());
            b[h + 124..h + 128].copy_from_slice(&4u32.to_le_bytes());
            for (i, (ty, off)) in [(0u16, h), (1, h + 120), (0x1000, h + 124), (0x2002, 352)]
                .into_iter()
                .enumerate()
            {
                let p = h + 128 + i * 12;
                b[p..p + 2].copy_from_slice(&ty.to_le_bytes());
                b[p + 4] = 1;
                b[p + 8..p + 12].copy_from_slice(&(off as u32).to_le_bytes());
            }
        }
        b[352..360].copy_from_slice(b"\x06shared\0");
        use sha1::{Digest, Sha1};
        for (h, end) in [(0, 176), (176, 360)] {
            let sha = Sha1::digest(&b[h + 32..end]);
            b[h + 12..h + 32].copy_from_slice(&sha);
            let sum = adler2::adler32_slice(&b[h + 12..end]);
            b[h + 8..h + 12].copy_from_slice(&sum.to_le_bytes());
        }
        let units = parse(b.clone()).unwrap();
        assert_eq!(units.len(), 2);
        for (_, d) in units {
            assert_eq!(d.strings[0].as_str_lossy(), "shared");
        }
        b[359] = 1;
        assert!(parse(b).is_err());
    }
}
