use std::io::{Cursor, Write};
use zip::{ZipWriter, write::SimpleFileOptions};

fn u16le(b: &mut Vec<u8>, v: u16) {
    b.extend(v.to_le_bytes())
}
fn u32le(b: &mut Vec<u8>, v: u32) {
    b.extend(v.to_le_bytes())
}
fn put16(b: &mut [u8], p: usize, n: u16) {
    b[p..p + 2].copy_from_slice(&n.to_le_bytes())
}
fn put32(b: &mut [u8], p: usize, n: u32) {
    b[p..p + 4].copy_from_slice(&n.to_le_bytes())
}
fn put64(b: &mut [u8], p: usize, n: u64) {
    b[p..p + 8].copy_from_slice(&n.to_le_bytes())
}
fn chunk(tag: u16, header: usize, data: Vec<u8>) -> Vec<u8> {
    let mut v = vec![];
    u16le(&mut v, tag);
    u16le(&mut v, header as u16);
    u32le(&mut v, (data.len() + 8) as u32);
    v.extend(data);
    v
}
fn pool(strings: &[&str]) -> Vec<u8> {
    let mut v = vec![];
    u32le(&mut v, strings.len() as u32);
    u32le(&mut v, 0);
    u32le(&mut v, 0x100);
    u32le(&mut v, 28 + 4 * strings.len() as u32);
    u32le(&mut v, 0);
    let mut bytes = vec![];
    for s in strings {
        u32le(&mut v, bytes.len() as u32);
        bytes.push(s.encode_utf16().count() as u8);
        bytes.push(s.len() as u8);
        bytes.extend(s.as_bytes());
        bytes.push(0);
    }
    while bytes.len() % 4 != 0 {
        bytes.push(0);
    }
    v.extend(bytes);
    chunk(1, 28, v)
}
fn axml() -> Vec<u8> {
    let names = [
        "name",
        "debuggable",
        "label",
        "versionCode",
        "versionName",
        "minSdkVersion",
        "targetSdkVersion",
        "exported",
        "allowBackup",
        "usesCleartextTraffic",
        "manifest",
        "package",
        "io.megumin.fixture",
        "android",
        "http://schemas.android.com/apk/res/android",
        "uses-sdk",
        "application",
        "activity",
        "uses-permission",
        "android.permission.CAMERA",
        ".Main",
        "1.0",
    ];
    let idx = |s: &str| names.iter().position(|p| *p == s).unwrap() as u32;
    let mut xml = pool(&names);
    let mut map = vec![];
    for id in [
        0x01010003, 0x0101000f, 0x01010001, 0x0101021b, 0x0101021c, 0x0101020c, 0x01010270,
        0x01010010, 0x01010280, 0x010104ec,
    ] {
        u32le(&mut map, id);
    }
    xml.extend(chunk(0x0180, 8, map));
    let head = || {
        let mut v = vec![];
        u32le(&mut v, 1);
        u32le(&mut v, u32::MAX);
        v
    };
    let ns = |tag| {
        let mut v = head();
        u32le(&mut v, idx("android"));
        u32le(&mut v, 14);
        chunk(tag, 16, v)
    };
    let start = |tag: &str, attrs: &[(&str, u8, u32)]| {
        let mut v = head();
        u32le(&mut v, u32::MAX);
        u32le(&mut v, idx(tag));
        for n in [20, 20, attrs.len() as u16, 0, 0, 0] {
            u16le(&mut v, n)
        }
        for &(name, ty, data) in attrs {
            u32le(&mut v, if name == "package" { u32::MAX } else { 14 });
            u32le(&mut v, idx(name));
            u32le(&mut v, if ty == 3 { data } else { u32::MAX });
            u16le(&mut v, 8);
            v.extend([0, ty]);
            u32le(&mut v, data);
        }
        chunk(0x102, 16, v)
    };
    let end = |tag: &str| {
        let mut v = head();
        u32le(&mut v, u32::MAX);
        u32le(&mut v, idx(tag));
        chunk(0x103, 16, v)
    };
    xml.extend(ns(0x100));
    xml.extend(start(
        "manifest",
        &[
            ("package", 3, 12),
            ("versionCode", 16, 7),
            ("versionName", 3, 21),
        ],
    ));
    xml.extend(start(
        "uses-sdk",
        &[("minSdkVersion", 16, 23), ("targetSdkVersion", 16, 33)],
    ));
    xml.extend(end("uses-sdk"));
    xml.extend(start("uses-permission", &[("name", 3, 19)]));
    xml.extend(end("uses-permission"));
    xml.extend(start(
        "application",
        &[
            ("label", 1, 0x7f010000),
            ("debuggable", 18, u32::MAX),
            ("allowBackup", 18, 0),
            ("usesCleartextTraffic", 18, 0),
        ],
    ));
    xml.extend(start(
        "activity",
        &[("name", 3, 20), ("exported", 18, u32::MAX)],
    ));
    xml.extend(end("activity"));
    xml.extend(end("application"));
    xml.extend(end("manifest"));
    xml.extend(ns(0x101));
    chunk(3, 8, xml)
}
fn arsc() -> Vec<u8> {
    let names = pool(&["string"]);
    let keys = pool(&["app_name"]);
    let mut pkg = vec![0; 280];
    put32(&mut pkg, 0, 0x7f);
    for (i, c) in "io.megumin.fixture".encode_utf16().enumerate() {
        put16(&mut pkg, 4 + i * 2, c);
    }
    put32(&mut pkg, 260, 288);
    put32(&mut pkg, 264, 1);
    put32(&mut pkg, 268, (288 + names.len()) as u32);
    put32(&mut pkg, 272, 1);
    pkg.extend(names);
    pkg.extend(keys);
    let mut spec = vec![1, 0, 0, 0];
    u32le(&mut spec, 1);
    u32le(&mut spec, 0x4000_0000);
    pkg.extend(chunk(0x202, 16, spec));
    let mut t = vec![1, 0, 0, 0];
    u32le(&mut t, 1);
    u32le(&mut t, 88);
    let mut config = vec![0; 64];
    put32(&mut config, 0, 64);
    t.extend(config);
    u32le(&mut t, 0);
    u16le(&mut t, 8);
    u16le(&mut t, 0);
    u32le(&mut t, 0);
    u16le(&mut t, 8);
    t.extend([0, 3]);
    u32le(&mut t, 0);
    pkg.extend(chunk(0x201, 84, t));
    let mut table = vec![];
    u32le(&mut table, 1);
    table.extend(pool(&["Fixture App"]));
    table.extend(chunk(0x200, 288, pkg));
    chunk(2, 12, table)
}
fn dex(source: &str) -> Vec<u8> {
    let class = smali::types::SmaliClass::from_smali(source).unwrap();
    let dex = smali::dex::DexFile::from_smali(&[class]).unwrap();
    dex.to_bytes().to_vec()
}
fn elf() -> Vec<u8> {
    let mut b = vec![0; 0x420];
    b[..7].copy_from_slice(b"\x7fELF\x02\x01\x01");
    put16(&mut b, 16, 3);
    put16(&mut b, 18, 62);
    put32(&mut b, 20, 1);
    put64(&mut b, 32, 64);
    put16(&mut b, 52, 64);
    put16(&mut b, 54, 56);
    put16(&mut b, 56, 4);
    put16(&mut b, 58, 64);
    for (i, (t, flags, off, len, align)) in [
        (1u32, 5, 0u64, 0x420u64, 0x1000u64),
        (2, 4, 0x200, 128, 8),
        (0x6474e551, 6, 0, 0, 16),
        (0x6474e552, 4, 0x200, 128, 8),
    ]
    .into_iter()
    .enumerate()
    {
        let p = 64 + 56 * i;
        put32(&mut b, p, t);
        put32(&mut b, p + 4, flags);
        for (j, v) in [off, off, off, len, len, align].into_iter().enumerate() {
            put64(&mut b, p + 8 + j * 8, v);
        }
    }
    let strtab = b"\0libc.so\0JNI_OnLoad\0__stack_chk_fail\0";
    b[0x300..0x300 + strtab.len()].copy_from_slice(strtab);
    for (i, (t, v)) in [
        (1u64, 1u64),
        (5, 0x300),
        (10, strtab.len() as u64),
        (6, 0x340),
        (11, 24),
        (4, 0x390),
        (0x6ffffffb, 1),
        (0, 0),
    ]
    .into_iter()
    .enumerate()
    {
        put64(&mut b, 0x200 + i * 16, t);
        put64(&mut b, 0x208 + i * 16, v);
    }
    let s = 0x340 + 24;
    put32(&mut b, s, 9);
    b[s + 4] = 0x12;
    put16(&mut b, s + 6, 0xfff1);
    put64(&mut b, s + 8, 0x400);
    put64(&mut b, s + 16, 6);
    let s = s + 24;
    put32(&mut b, s, 20);
    b[s + 4] = 0x12;
    for (i, v) in [1, 3, 1, 0, 2, 0].into_iter().enumerate() {
        put32(&mut b, 0x390 + i * 4, v);
    }
    b[0x400..0x406].copy_from_slice(&[0xb8, 6, 0, 1, 0, 0xc3]);
    b
}
pub fn apk() -> Vec<u8> {
    with_helper("")
}
pub fn with_helper(extra: &str) -> Vec<u8> {
    with_library(extra,"lib/x86_64/libfixture.so",elf(),"")
}
#[allow(dead_code)]
pub fn arm_apk() -> Vec<u8> {
    sized_arm_apk(0x420)
}
#[allow(dead_code)]
pub fn sized_arm_apk(bytes: usize) -> Vec<u8> {
    let mut b = elf();
    b.resize(bytes, 0);
    put64(&mut b,96,bytes as u64); // executable PT_LOAD p_filesz
    put64(&mut b,104,bytes as u64); // p_memsz
    put16(&mut b,18,183);
    let strings=b"\0libc.so\0Java_io_megumin_fixture_Main_metric\0__stack_chk_fail\0";
    b[0x300..0x300+strings.len()].copy_from_slice(strings);
    put64(&mut b,0x228,strings.len() as u64);
    put32(&mut b,0x340+48,45);
    put64(&mut b,0x340+24+16,8);
    put32(&mut b,0x400,0x52800540); // mov w0, #42
    put32(&mut b,0x404,0xd65f03c0); // ret
    with_library("","lib/arm64-v8a/libfixture.so",b,".method public static native metric()I\n.end method\n")
}
fn with_library(extra:&str,lib:&str,bytes:Vec<u8>,native:&str)->Vec<u8> {
    let main = dex(&format!(
        ".class public Lio/megumin/fixture/Main;\n.super Ljava/lang/Object;\n.method public static audit()I\n    .registers 1\n    const-string v0, \"AES/ECB/PKCS5Padding\"\n    invoke-static {{v0}}, Ljavax/crypto/Cipher;->getInstance(Ljava/lang/String;)Ljavax/crypto/Cipher;\n    invoke-static {{}}, Lio/megumin/fixture/Helper;->resource()I\n    move-result v0\n    return v0\n.end method\n{native}",
    ));
    let helper = dex(&format!(
        ".class public Lio/megumin/fixture/Helper;\n.super Ljava/lang/Object;\n.method public static resource()I\n    .registers 1\n    const v0, 0x7f010000\n    {extra}return v0\n.end method\n"
    ));
    let files = [
        ("AndroidManifest.xml", axml()),
        ("resources.arsc", arsc()),
        ("classes.dex", main),
        ("classes2.dex", helper),
        (lib, bytes),
        ("assets/readme.txt", b"embedded fixture".to_vec()),
    ];
    let mut zip = ZipWriter::new(Cursor::new(vec![]));
    for (name, b) in files {
        zip.start_file(name, SimpleFileOptions::default()).unwrap();
        zip.write_all(&b).unwrap();
    }
    zip.finish().unwrap().into_inner()
}
