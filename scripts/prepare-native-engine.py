"""Prepare the headless Rizin and rz-ghidra files from the signed-off Cutter distribution."""
from pathlib import Path, PurePosixPath
import argparse
import hashlib
import json
import shutil
import urllib.request
import zipfile

NAME="Cutter-v2.5.0-Windows-x86_64.zip"
URL="https://github.com/rizinorg/cutter/releases/download/v2.5.0/"+NAME
SHA="a04154a03a392dbf5886a629938582f7d23a93636fa0611c3e1c34905b197e69"
def prepare_licenses(out):
    from concurrent.futures import ThreadPoolExecutor
    inventory=json.loads(Path(__file__).with_name("native-engine-licenses.json").read_text(encoding="utf8"))
    def copy(row):
        repo,ref,path,expected=row
        dest=out/"licenses"/repo/path
        def digest(data):return hashlib.sha1(b"blob "+str(len(data)).encode()+bytes(1)+data).hexdigest()
        if dest.exists() and digest(dest.read_bytes())==expected:return
        with urllib.request.urlopen(f"https://raw.githubusercontent.com/rizinorg/{repo}/{ref}/{path}",timeout=45) as stream:data=stream.read(2<<20)
        if digest(data)!=expected:raise ValueError("Unexpected license content: "+path)
        dest.parent.mkdir(parents=True,exist_ok=True);dest.write_bytes(data)
    rows=[(repo,entry["ref"],path,sha) for repo,entry in inventory.items() for path,sha in entry["licenses"].items()]
    with ThreadPoolExecutor(max_workers=4) as pool:list(pool.map(copy,rows))

def prepare(archive,out):
    if not archive.is_file():
        archive.parent.mkdir(parents=True,exist_ok=True)
        with urllib.request.urlopen(URL,timeout=90) as response,archive.with_suffix(".partial").open("wb") as dest:
            shutil.copyfileobj(response,dest)
        if hashlib.file_digest(archive.with_suffix(".partial").open("rb"),"sha256").hexdigest()!=SHA:
            raise ValueError("Cutter download checksum mismatch")
        archive.with_suffix(".partial").replace(archive)
    with archive.open("rb") as f:
        if hashlib.file_digest(f,"sha256").hexdigest()!=SHA:raise ValueError("Cutter archive checksum mismatch")
    out.mkdir(parents=True,exist_ok=True)
    with zipfile.ZipFile(archive) as z:
        for entry in z.infolist():
            if entry.is_dir():continue
            parts=PurePosixPath(entry.filename).parts[1:]
            if not parts or any(p in ("..",".") for p in parts):continue
            rel="/".join(parts)
            if not (rel in ("rizin.exe","z.dll") or (len(parts)==1 and rel.startswith("rz_") and rel.endswith(".dll")) or rel.startswith(("share/rizin/","lib/rizin/plugins/rz_ghidra_sleigh/")) or rel=="lib/rizin/plugins/core_ghidra.dll" or "license" in rel.lower() and rel.startswith("share/")):continue
            dest=out.joinpath(*parts)
            dest.parent.mkdir(parents=True,exist_ok=True)
            with z.open(entry) as inp,dest.open("wb") as target:shutil.copyfileobj(inp,target)
    prepare_licenses(out)
    (out/"upstream.json").write_text(json.dumps({"source":URL,"sha256":SHA,"rizin":"0.9.1","rz-ghidra":"Cutter 2.5.0 release"},indent=2),encoding="utf8")
if __name__=="__main__":
    parser=argparse.ArgumentParser();parser.add_argument("--archive",type=Path,required=True);parser.add_argument("--out",type=Path,required=True)
    args=parser.parse_args();prepare(args.archive,args.out)
