"""Prepare a clean offline SDK image and audit component inventory for the Full profile."""
import argparse
import concurrent.futures
import hashlib
import json
import lzma
import os
import pathlib
import shutil
import time
import urllib.request
import zipfile
import xml.etree.ElementTree as ET

def digest(path, algorithm="sha256"):
    with path.open("rb") as source:
        return hashlib.file_digest(source, algorithm).hexdigest()

def fetch(url, dest, size, algorithm, expected):
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size == size and (not expected or digest(dest, algorithm) == expected):
        return dest
    part = dest.with_suffix(dest.suffix + ".part")
    for attempt in range(18):
        offset = part.stat().st_size if part.exists() else 0
        if offset == size:
            if expected and digest(part, algorithm) != expected:
                raise ValueError(f"{dest.name}: checksum mismatch")
            part.replace(dest)
            print("verified", dest.name, size, flush=True)
            return dest
        if offset > size:
            raise ValueError(f"{part}: inconsistent length")
        request = urllib.request.Request(url, headers={"Range": f"bytes={offset}-", "User-Agent": "MEGUMIN-Sandbox/0.2"})
        try:
            with urllib.request.urlopen(request, timeout=45) as response:
                resume = response.status == 206
                if resume and not response.headers.get("Content-Range", "").startswith(f"bytes {offset}-"):
                    raise ValueError("invalid Content-Range")
                with part.open("ab" if resume else "wb") as output:
                    shutil.copyfileobj(response, output, 1024*1024)
        except (OSError, EOFError) as err:
            print(dest.name, "retry", attempt + 1, str(err), flush=True)
            time.sleep(min(4, attempt+1))
    raise RuntimeError(f"incomplete download: {dest}")

def main():
    args = argparse.ArgumentParser()
    args.add_argument("--sdk", type=pathlib.Path, required=True)
    args.add_argument("--output", type=pathlib.Path, required=True)
    args.add_argument("--cache", type=pathlib.Path, required=True)
    p = args.parse_args()
    out = p.output.resolve()
    cache = p.cache.resolve()
    image = "x86_64-30_r16.zip"
    google = "https://dl.google.com/android/repository/sys-img/google_apis/"
    index = ET.fromstring(urllib.request.urlopen(google+"sys-img2-3.xml",timeout=20).read())
    archive = next(a for node in index.iter("remotePackage") if node.get("path")=="system-images;android-30;google_apis;x86_64" for a in node.findall(".//complete") if a.findtext("url")==image)
    system_hash = archive.findtext("checksum")
    if system_hash != "6ae21030eaadc041078444d3798e4b399f3e787d":
        raise ValueError("Google image differs from release pin")
    rows = [
        ("image", google+image, int(archive.findtext("size")), "sha1", system_hash),
        ("magisk", "https://github.com/topjohnwu/Magisk/releases/download/v31.1/Magisk-v31.1.apk",10679283,"sha256","89cefac0a318afa39fb3880c45c87b036c05bc1ebf02a7a715b7f8d7c26ac6e7"),
        ("lsposed","https://github.com/LSPosed/LSPosed/releases/download/v1.9.2/LSPosed-v1.9.2-7024-zygisk-release.zip",2462055,"sha256","0ebc6bcb465d1c4b44b7220ab5f0252e6b4eb7fe43da74650476d2798bb29622"),
        ("frida","https://github.com/frida/frida/releases/download/17.9.5/frida-server-17.9.5-android-x86_64.xz",31629420,"sha256","ee704ccd869d4bec611c83b696fb2b3253362c861dff8b7906b636fdeaa0fe60")]
    with concurrent.futures.ThreadPoolExecutor(4) as pool:
        jobs = {name:pool.submit(fetch,url,cache/url.rsplit("/",1)[1],size,alg,expected) for name,url,size,alg,expected in rows}
        downloads = {name:future.result() for name,future in jobs.items()}
    image_path=out/"sdk/system-images/android-30/google_apis/x86_64"
    image_path.mkdir(parents=True,exist_ok=True)
    with zipfile.ZipFile(downloads["image"]) as z:
        for item in z.infolist():
            rel=pathlib.PurePosixPath(item.filename)
            if rel.parts[0]!="x86_64" or ".." in rel.parts or item.is_dir(): continue
            dst=image_path.joinpath(*rel.parts[1:])
            dst.parent.mkdir(parents=True,exist_ok=True)
            with z.open(item) as src,dst.open("wb") as target: shutil.copyfileobj(src,target,1024*1024)
    for name in ["emulator","platform-tools","licenses"]:
        if (p.sdk/name).is_dir():
            shutil.copytree(p.sdk/name,out/"sdk"/name,dirs_exist_ok=True)
    (out/"modules").mkdir(parents=True,exist_ok=True)
    for name in ["magisk","lsposed","frida"]:
        shutil.copy2(downloads[name],out/"modules"/downloads[name].name)
    binary=out/"modules"/downloads["frida"].stem
    with lzma.open(downloads["frida"],"rb") as src,binary.open("wb") as target:
        shutil.copyfileobj(src,target,1024*1024)
    profile = out/"profiles"/"Megumin-Lab.avd"
    profile.mkdir(parents=True,exist_ok=True)
    (profile/"config.ini").write_text("AvdId=Megumin-Lab\navd.ini.displayname=Megumin Lab\nabi.type=x86_64\nhw.cpu.arch=x86_64\nhw.cpu.ncore=2\nhw.ramSize=2048\nhw.lcd.width=720\nhw.lcd.height=1280\nhw.lcd.density=320\nhw.gpu.enabled=yes\nhw.gpu.mode=auto\nhw.keyboard=yes\nhw.sensors.orientation=yes\nhw.audioInput=no\ndisk.dataPartition.size=2G\nimage.sysdir.1=system-images/android-30/google_apis/x86_64/\ntag.id=google_apis\ntag.display=Google APIs\nPlayStore.enabled=false\n",encoding="utf8")
    parts=[{"id":name,"source":url,"version":v,"license":lic,"upstreamChecksum":expected,"upstreamAlgorithm":alg,"archiveSha256":digest(downloads[name])} for (name,url,size,alg,expected),(v,lic) in zip(rows,[("API 30 r16","Android SDK / bundled NOTICE"),("31.1","GPL-3.0"),("1.9.2-7024","GPL-3.0"),("17.9.5","See licenses/frida.txt")])]
    for name in ["emulator","platform-tools"]:
        rev=(p.sdk/name/"source.properties").read_text(errors="replace")
        version=next((l.split("=",1)[1].strip() for l in rev.splitlines() if l.startswith("Pkg.Revision")),"unknown")
        parts.append({"id":name,"version":version,"source":"https://developer.android.com/studio","license":"See SDK component LICENSE/NOTICE"})
    notice_dir = out/"licenses"
    notice_dir.mkdir(exist_ok=True)
    for name,url in [
        ("magisk","https://raw.githubusercontent.com/topjohnwu/Magisk/v31.1/LICENSE"),
        ("lsposed","https://raw.githubusercontent.com/LSPosed/LSPosed/v1.9.2/LICENSE"),
        ("frida","https://raw.githubusercontent.com/frida/frida-core/17.9.5/COPYING")]:
        with urllib.request.urlopen(url,timeout=30) as response:
            (notice_dir/(name+".txt")).write_bytes(response.read())
    files=[]
    for file in sorted(out.rglob("*")):
        if file.is_file() and file != out/"sandbox-manifest.json":
            files.append({"path":file.relative_to(out).as_posix(),"bytes":file.stat().st_size,"sha256":digest(file)})
    (out/"sandbox-manifest.json").write_text(json.dumps({"schemaVersion":1,"profile":"Megumin-Lab","abi":"x86_64","components":parts,"files":files},indent=2),encoding="utf8")
    print("Full sandbox ready",len(files),"files",sum(f["bytes"] for f in files),"bytes",flush=True)

if __name__=="__main__":
    main()
