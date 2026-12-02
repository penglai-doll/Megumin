"""Verify three plugin types through generated projects and the shipped CLI."""
from pathlib import Path
import argparse,json,os,subprocess,tempfile
def main():
    parser=argparse.ArgumentParser()
    for key in ["cli","apk","out"]:parser.add_argument("--"+key,type=Path,required=True)
    a=parser.parse_args();cli=a.cli.resolve();apk=a.apk.resolve();out=a.out.resolve();out.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="megumin-plugin-qa-") as tmp:
        root=Path(tmp);cfg=root/"config";cfg.mkdir();plugins=root/"plugins";plugins.mkdir()
        env=dict(os.environ,MEGUMIN_CONFIG_DIR=str(cfg),CARGO_TARGET_DIR=str(root/"target"))
        (cfg/"settings.json").write_text(json.dumps({"storage":{"pluginsDir":str(plugins)}}),encoding="utf8")
        def run(args,okay=True):
            r=subprocess.run(list(map(str,args)),cwd=root,env=env,capture_output=True)
            if okay and r.returncode:raise RuntimeError((r.stderr+r.stdout).decode(errors="replace")[-2000:])
            return r
        for kind,name in [('rust','sample-rust'),('wasm','sample-wasm'),('pack','sample-pack')]:
            run([cli,"plugin","new",name,"--kind",kind,"--out",plugins])
            refused=run([cli,"plugin","new",name,"--kind",kind,"--out",plugins],False);assert refused.returncode
        assert (plugins/"sample-rust/sdk/src/lib.rs").is_file()
        run(["cargo","check","--offline","--manifest-path",plugins/"sample-rust/Cargo.toml"])
        run(["cargo","test","--offline","--manifest-path",plugins/"sample-rust/Cargo.toml"])
        print("PASS standalone Rust scaffold and vendored SDK compiled outside the checkout",flush=True)
        def invoke(name,args):
            result=json.loads(run([cli,"tool","run",name,"--apk",apk,"--args",json.dumps(args)]).stdout)
            assert result["ok"],result["summary"];return result["data"]
        assert invoke("example.sample-wasm.hosts",{"text":"https://safe.example.test/demo"})["hosts"]==["safe.example.test"]
        assert invoke("example.sample-pack.rules",{})[0]["id"]=="SAMPLE-PACK-ECB"
        print("PASS generated WASM executed, generated pack rule loaded, all three refused to overwrite existing projects",flush=True)
if __name__=="__main__":main()
