"""Compare the published tool catalogue across a running HTTP engine and a fresh stdio MCP process."""
import argparse,contextlib,json,os,pathlib,socket,subprocess,tempfile,time,urllib.request
@contextlib.contextmanager
def engine_url(exe):
    with tempfile.TemporaryDirectory() as config,socket.socket() as sock:
        sock.bind(("127.0.0.1",0));port=sock.getsockname()[1];sock.close()
        proc=subprocess.Popen([str(exe),"serve","--port",str(port)],env=dict(os.environ,MEGUMIN_CONFIG_DIR=config),stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        endpoint=f"http://127.0.0.1:{port}"
        try:
            for _ in range(120):
                try:
                    with socket.create_connection(("127.0.0.1",port),timeout=.2):break
                except OSError:time.sleep(.1)
            yield endpoint
        finally:proc.terminate();proc.wait(timeout=8)
def main():
    p=argparse.ArgumentParser();p.add_argument("--engine",type=pathlib.Path,required=True);p.add_argument("--endpoint")
    args=p.parse_args()
    with (contextlib.nullcontext(args.endpoint) if args.endpoint else engine_url(args.engine)) as endpoint:
        check(args,endpoint)
def check(args,endpoint):
    op=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    def http(path,obj=None):
        req=urllib.request.Request(endpoint+path,data=json.dumps(obj).encode() if obj else None,headers={"Content-Type":"application/json","Accept":"application/json, text/event-stream"})
        with op.open(req,timeout=15) as response:return json.load(response)
    rpc=lambda method,params,id:{"jsonrpc":"2.0","id":id,"method":method,"params":params}
    expected={n for plugin in json.loads((pathlib.Path(__file__).resolve().parents[1]/"shared/protocol.json").read_text(encoding="utf8"))["builtinPlugins"] for n in plugin["tools"]}
    gui={item["id"] for item in http("/api/tools")}
    listing=rpc("tools/list",{},2)
    over_http={v["name"] for v in http("/mcp",listing)["result"]["tools"]}
    with tempfile.TemporaryDirectory() as config:
        env=dict(os.environ,MEGUMIN_CONFIG_DIR=config)
        commands=[rpc("initialize",{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"release-check","version":"1"}},1),listing,rpc("tools/call",{"name":"traffic.status","arguments":{}},3)]
        output=subprocess.run([str(args.engine),"mcp","--stdio"],input="".join(json.dumps(x)+"\n" for x in commands),env=env,capture_output=True,text=True,encoding="utf8",timeout=20,check=True)
        replies=[json.loads(line) for line in output.stdout.splitlines() if line.strip()]
        over_stdio={v["name"] for v in next(v for v in replies if v["id"]==2)["result"]["tools"]}
        assert not next(v for v in replies if v["id"]==3)["result"].get("isError")
        cli=json.loads(subprocess.check_output([str(args.engine),"tool","run","traffic.status"],env=env,encoding="utf8"));assert cli["ok"] and cli["data"]["active"] is False
    for origin,names in (("GUI",gui),("HTTP MCP",over_http),("stdio MCP",over_stdio)):
        assert names==expected,(origin,{"missing":sorted(expected-names),"extra":sorted(names-expected)})
    print(f"PASS {len(expected)} built-in tools: GUI API, HTTP MCP and stdio MCP. CLI and stdio read-only probe returned live engine state.")
if __name__=="__main__":main()
