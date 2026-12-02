"""Cross-compile tiny Android ELF fixtures and check both decoders through the packaged CLI."""
import argparse,json,os,shutil,subprocess,tempfile,zipfile
from pathlib import Path,PurePosixPath
def run(args,env=None):return subprocess.run([str(x) for x in args],capture_output=True,check=True,env=env).stdout.decode("utf8",errors="replace")
def main():
    a=argparse.ArgumentParser();a.add_argument("--cli",type=Path,required=True);a.add_argument("--fixture",type=Path,required=True);a.add_argument("--out",type=Path,required=True);a.add_argument("--engine",type=Path);a.add_argument("--wsl",default="Arch");args=a.parse_args()
    report=[];args.out.mkdir(exist_ok=True,parents=True)
    with tempfile.TemporaryDirectory(prefix="native-qa-",dir=args.out.resolve()) as scratch:
        root=Path(scratch);env=dict(os.environ,MEGUMIN_CONFIG_DIR=str(root/"config"))
        if args.engine:
            config=root/"config";config.mkdir();plugins=root/"plugins"
            shutil.copytree(args.engine,plugins/"engines/rizin",copy_function=lambda src,dst:os.link(src,dst))
            (config/"settings.json").write_text(json.dumps({"storage":{"pluginsDir":str(plugins)}}),encoding="utf8")
        source=root/"sample.c";source.write_text('static __attribute__((noinline)) int scale(int x){return x*3+7;} __attribute__((visibility("default"))) int Java_io_megumin_fixture_Main_metric(int x){return scale(x)+1;} __attribute__((visibility("default"))) const char *message(void){return "Megumin ELF read-only fixture";}',encoding="utf8")
        rel=PurePosixPath('/mnt')/root.drive.rstrip(':').lower()/root.as_posix().split(':',1)[1].lstrip('/')
        for triple,abi in [('aarch64-linux-android','arm64-v8a'),('armv7a-linux-androideabi','armeabi-v7a'),('x86_64-linux-android','x86_64')]:
            name=abi+".so";lib="lib/"+abi+"/libsample.so"
            run(["wsl.exe","-d",args.wsl,"--","clang","--target="+triple,"-fuse-ld=lld","-O1","-fPIC","-shared","-nostdlib","-Wl,-s",str(rel/"sample.c"),"-o",str(rel/name)])
            apk=root/(abi+".apk")
            with zipfile.ZipFile(args.fixture) as old,zipfile.ZipFile(apk,"w") as z:
                for n in old.namelist():
                    if not n.startswith("lib/"):z.writestr(n,old.read(n))
                z.write(root/name,lib)
            def tool(id,**a):
                rec=json.loads(run([args.cli,"tool","run",id,"--apk",apk,"--args",json.dumps(dict(path=lib,**a))],env));assert rec["ok"],rec["summary"];return rec["data"]
            pure=tool("elf.list_functions",engine="rust");listing=tool("elf.list_functions")
            assert listing["rizinAvailable"] and not listing["engineError"],listing["engineError"]
            symbol=next(f for f in listing["functions"] if f["name"]=="Java_io_megumin_fixture_Main_metric")
            rust=tool("elf.decompile_function",address=symbol["address"],engine="rust")
            assert rust["instructions"] and rust["decodedBytes"]>0
            enhanced=tool("elf.decompile_function",address=symbol["address"])
            assert enhanced.get("pseudoC") and "return" in enhanced["pseudoC"],enhanced
            candidates=[f for f in listing["functions"] if f["origin"]=="rizin"]
            if not candidates:raise AssertionError((abi,"stripped internal function was not recovered",listing["functions"]))
            internal=tool("elf.get_function_context",address=candidates[0]["address"])
            assert internal["instructions"] and internal.get("pseudoC"),internal
            assert "* 3 + 7" in internal["pseudoC"],internal["pseudoC"]
            strings=[]
            if abi=="arm64-v8a":
                message=next(f for f in pure["functions"] if f["name"]=="message")
                constants=tool("elf.decompile_function",address=message["address"],engine="rust")
                strings=[ref["text"] for ref in constants["rodataReferences"]]
                assert "Megumin ELF read-only fixture" in strings, constants
            result=dict(rodata=strings,abi=abi,exported=symbol["name"],address=symbol["address"],rustInstructions=len(rust["instructions"]),discoveredInternal=candidates[0]["address"],internalPseudoC=internal["pseudoC"],pseudoC=enhanced["pseudoC"])
            report.append(result);print("PASS",abi,len(pure["functions"]),"symbol entries;",len(candidates),"additional recovered entries",flush=True)
    (args.out/"native-engines.json").write_text(json.dumps(report,indent=2,ensure_ascii=False),encoding="utf8")
if __name__=="__main__":main()
