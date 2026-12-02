"""Exercise an isolated, newly created Full AVD and a self-built Android telemetry fixture."""
import argparse, hashlib, http.server, json, os, pathlib, secrets, socket, subprocess, tempfile, threading, time, urllib.request, zipfile
from websockets.sync.client import connect
from pathlib import Path
import re
import base64
import ssl
import xml.etree.ElementTree as ET

def freeport():
    with socket.socket() as s:
        s.bind(("127.0.0.1",0))
        return s.getsockname()[1]

def tls_origin(handler, directory):
    from datetime import datetime, timedelta, timezone
    from ipaddress import ip_address
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

    now = datetime.now(timezone.utc)
    def certificate(name, key, issuer, signer, is_ca):
        builder = (x509.CertificateBuilder().subject_name(name).issuer_name(issuer)
                   .public_key(key.public_key()).serial_number(x509.random_serial_number())
                   .not_valid_before(now-timedelta(days=1)).not_valid_after(now+timedelta(days=1))
                   .add_extension(x509.BasicConstraints(ca=is_ca, path_length=0 if is_ca else None), critical=True))
        if not is_ca:
            builder = builder.add_extension(x509.SubjectAlternativeName([x509.IPAddress(ip_address("127.0.0.1"))]), False)
            builder = builder.add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), False)
        return builder.sign(signer, hashes.SHA256())
    ca_key = ec.generate_private_key(ec.SECP256R1())
    leaf_key = ec.generate_private_key(ec.SECP256R1())
    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "MEGUMIN QA origin CA")])
    leaf_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "127.0.0.1")])
    ca = certificate(ca_name, ca_key, ca_name, ca_key, True)
    leaf = certificate(leaf_name, leaf_key, ca_name, ca_key, False)
    cert_file, key_file = directory/"origin.crt", directory/"origin.key"
    cert_file.write_bytes(leaf.public_bytes(serialization.Encoding.PEM))
    key_file.write_bytes(leaf_key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(cert_file, key_file)
    srv = http.server.ThreadingHTTPServer(("127.0.0.1",0), handler)
    srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
    threading.Thread(target=srv.serve_forever,daemon=True).start()
    return srv, ca.public_bytes(serialization.Encoding.PEM).decode("ascii")

def install_guest_ca(device, pem):
    """Accept the public test CA through Android Settings in this fresh QA-owned AVD."""
    expected = ssl.PEM_cert_to_DER_cert(pem)
    store = "/data/misc/user/0/cacerts-added"
    pin = str(100000 + secrets.randbelow(900000))
    device("shell", "locksettings", "set-pin", pin)
    device("shell", "wm", "dismiss-keyguard")

    def trusted():
        for name in device("shell", f"ls {store} 2>/dev/null || true").splitlines():
            if re.fullmatch(r"[0-9a-fA-F]{8}\.\d+", name):
                raw = base64.b64decode(device("shell","base64",store+"/"+name))
                actual = ssl.PEM_cert_to_DER_cert(raw.decode("ascii")) if raw.startswith(b"-----BEGIN") else raw
                if actual == expected:
                    return True
        return False

    def tap(node):
        x1, y1, x2, y2 = map(int, re.findall(r"\d+", node.get("bounds")))
        device("shell", "input", "tap", (x1+x2)//2, (y1+y2)//2)

    latest = []
    pin_sent = False
    for _ in range(38):
        if trusted():
            print("trusted Android user CA SHA-256", hashlib.sha256(expected).hexdigest(), flush=True)
            return
        device("shell", "uiautomator", "dump", "/data/local/tmp/megumin-qa-ui.xml")
        tree = ET.fromstring(device("shell", "cat", "/data/local/tmp/megumin-qa-ui.xml"))
        nodes = list(tree.iter("node"))
        def label(n):
            return (n.get("text") or n.get("content-desc") or "").strip().lower()
        latest = [label(n) for n in nodes if label(n)]
        if not pin_sent and any(n.get("class")=="android.widget.EditText" for n in nodes) and any("pin" in v for v in latest):
            device("shell", "input", "text", pin)
            device("shell", "input", "keyevent", "66")
            pin_sent = True
            continue
        target = None
        if "recent" in latest and "show roots" in latest and not any(n.get("resource-id","").endswith("roots_list") for n in nodes):
            tap(next(n for n in nodes if label(n)=="show roots"))
            time.sleep(.3)
            continue
        if any(n.get("resource-id","").endswith("roots_list") for n in nodes):
            root = next((n for n in nodes if label(n)=="downloads"),None)
            if root is not None:
                tap(root)
                time.sleep(.3)
                continue
        cert_title = next((n for n in nodes if n.get("resource-id")=="android:id/title" and label(n)=="megumin-debug-ca.crt"),None)
        if cert_title is not None:
            focus = next((n for n in nodes if n.get("focused")=="true"),None)
            if focus is not None:
                names = [label(n) for n in focus.iter("node") if n.get("resource-id")=="android:id/title"]
                if names == ["megumin-debug-ca.crt"] or label(focus)=="megumin-debug-ca.crt":
                    device("shell","input","keyevent","KEYCODE_ENTER")
                    time.sleep(.6)
                    continue
            device("shell","input","keyevent","KEYCODE_TAB")
            continue
        for caption in ("open", "install anyway", "ca certificate", "install a certificate", "encryption & credentials", "more security settings", "advanced", "downloads", "show roots"):
            target = next((n for n in nodes if label(n)==caption), None)
            if target is not None: break
        if target is not None:
            print("CA Settings:",label(target),flush=True)
            tap(target)
        else:
            print("CA Settings screen:",latest[:18],flush=True)
            device("shell", "input", "swipe", "320", "1000", "320", "370", "300")
        time.sleep(.4)
    raise AssertionError("public CA was not found in the Android user trust store; last screen: "+str(latest))

def main():
    args=argparse.ArgumentParser()
    for key in ("engine","sandbox","sdk","out"): args.add_argument("--"+key,type=Path,required=True)
    a=args.parse_args();a.out.mkdir(parents=True,exist_ok=True)
    state=tempfile.TemporaryDirectory(prefix="megumin-device-",dir=a.sandbox.parent,ignore_cleanup_errors=True)
    p=Path(state.name);adb=a.sandbox/"sdk/platform-tools/adb.exe";env=dict(os.environ)
    android=p/"android";android.mkdir()
    port=freeport();api=freeport();console=next(n for n in range(5554,5584,2) if canbind(n) and canbind(n+1))
    serial="emulator-"+str(console);env.update(MEGUMIN_CONFIG_DIR=str(p/"state"),MEGUMIN_SANDBOX_DIR=str(a.sandbox),ANDROID_USER_HOME=str(android),ANDROID_EMULATOR_HOME=str(android),ANDROID_SDK_ROOT=str(a.sandbox/"sdk"),ANDROID_ADB_SERVER_PORT=str(port),ADB_VENDOR_KEYS=str(android/"adbkey"),ADB_MDNS_AUTO_CONNECT="",ADB_LOCAL_TRANSPORT_MAX_PORT=str(console+1))
    flags=getattr(subprocess,"CREATE_NO_WINDOW",0)
    def run(args,timeout=45):
        r=subprocess.run(list(map(str,args)),env=env,capture_output=True,timeout=timeout,creationflags=flags)
        if r.returncode:raise RuntimeError(str(args[0])+": "+(r.stderr+r.stdout).decode(errors="replace")[-1200:])
        return r.stdout.decode(errors="replace").strip()
    def device(*args,timeout=15):return run([adb,"-P",port,"-s",serial,*args],timeout)
    run([adb,"keygen",android/"adbkey"])
    daemon=subprocess.Popen([str(adb),"-P",str(port),"--one-device","megumin-qa-no-physical-usb","server","nodaemon"],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=flags)
    (p/"empty-local-appdata").mkdir();(p/"empty-avd-home").mkdir()
    engine_env=env.copy()
    for var in ("ANDROID_HOME","ANDROID_SDK_ROOT"):engine_env.pop(var,None)
    engine_env["LOCALAPPDATA"]=str(p/"empty-local-appdata");engine_env["ANDROID_AVD_HOME"]=str(p/"empty-avd-home")
    if (a.engine.resolve().parent.parent/"sandbox/sandbox-manifest.json").is_file():engine_env.pop("MEGUMIN_SANDBOX_DIR",None)
    engine=subprocess.Popen([str(a.engine),"serve","--port",str(api)],env=engine_env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,creationflags=flags)
    opener=urllib.request.build_opener(urllib.request.ProxyHandler({}));base="http://127.0.0.1:"+str(api)
    def request(path,v=None):
        req=urllib.request.Request(base+path,data=json.dumps(v).encode() if v is not None else None,headers={"Content-Type":"application/json"})
        with opener.open(req,timeout=155) as res:return json.load(res)
    def tool(tool_id,**args):
        r=request("/api/tools/"+tool_id+"/invoke",{"args":args})
        if not r["ok"]:raise RuntimeError(tool_id+": "+r["summary"])
        return r["data"]
    booted=False;session=None
    class Echo(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200);self.send_header("Content-Type","text/plain");self.end_headers();self.wfile.write(b"megumin-device-accepted")
        def log_message(self,*args):pass
    secure, upstream_ca = tls_origin(Echo,p)
    origin=http.server.ThreadingHTTPServer(("127.0.0.1",0),Echo)
    threading.Thread(target=origin.serve_forever,daemon=True).start()
    try:
        wait(lambda:request("/api/health"),15)
        request("/api/settings/permission-mode",{"mode":"interactive"})
        catalog=tool("emulator.detect");assert "Megumin-Lab" in catalog["profiles"]
        host=tool("emulator.check_env");print("profiles",catalog["profiles"],"host",host,flush=True)
        assert Path(host["sdk"]).resolve()==(a.sandbox/"sdk").resolve()
        assert Path(host["adb"]).resolve()==adb.resolve()
        print("launch",tool("emulator.launch",profile="Megumin-Lab",headless=True,port=console),flush=True)
        sdk=a.sdk;tools=next(t for t in sorted((sdk/"build-tools").iterdir(),reverse=True) if (t/"lib/d8.jar").exists());platform=next(x for x in sorted((sdk/"platforms").glob("*/android.jar"),reverse=True) if x.is_file())
        (p/"classes").mkdir();(p/"dex").mkdir()
        (p/"Sample.java").write_text('''package io.megumin.qa;
import android.app.Activity; import android.os.Bundle; import android.util.Log; import android.content.Context; import android.widget.TextView; import android.database.sqlite.SQLiteDatabase;
import java.net.*; import java.io.*;
public class Sample extends Activity implements Runnable {
 volatile boolean active=true;
 protected void onCreate(Bundle b){super.onCreate(b);TextView v=new TextView(this);v.setText("MEGUMIN device telemetry");setContentView(v);
 getSharedPreferences("fixture",0).edit().putString("mode","audit").commit();
 SQLiteDatabase db=openOrCreateDatabase("fixture.db",MODE_PRIVATE,null);db.execSQL("CREATE TABLE IF NOT EXISTS events (value TEXT)");db.execSQL("INSERT INTO events VALUES ('audit')");db.close();new Thread(this).start();}
 public void run(){while(active){try{auditTick();Thread.sleep(1000);}catch(Exception e){Log.w("Fixture","network pending");try{Thread.sleep(800);}catch(Exception ignored){}}}}
 public void auditTick() throws Exception{int o=getIntent().getIntExtra("origin",0), p=getIntent().getIntExtra("proxy",0);if(o==0||p==0)return;
 URL u=new URL((getIntent().getBooleanExtra("tls",false)?"https":"http")+"://127.0.0.1:"+o+"/audit"); StackTraceElement site=new Throwable().getStackTrace()[0];Log.i("MeguminNetwork",u.toString()+" class="+site.getClassName()+" method="+site.getMethodName()+" signature=()V line="+site.getLineNumber());
 HttpURLConnection c=(HttpURLConnection)u.openConnection(new Proxy(Proxy.Type.HTTP,new InetSocketAddress("127.0.0.1",p)));c.setConnectTimeout(2000);c.setReadTimeout(2000);try(InputStream in=c.getInputStream()){String reply=new BufferedReader(new InputStreamReader(in,"UTF-8")).readLine();Log.i("MeguminFixture","accepted "+u.getProtocol()+" "+reply);}finally{c.disconnect();}}
 protected void onDestroy(){active=false;super.onDestroy();}
}''',encoding="utf8")
        (p/"AndroidManifest.xml").write_text('<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="io.megumin.qa" android:versionCode="1" android:versionName="1"><uses-sdk android:minSdkVersion="26" android:targetSdkVersion="30"/><uses-permission android:name="android.permission.INTERNET"/><application android:label="MEGUMIN QA" android:usesCleartextTraffic="true" android:networkSecurityConfig="@xml/qa_network" android:debuggable="true"><activity android:name=".Sample" android:exported="true"/></application></manifest>',encoding="utf8")
        run(["javac","--release","8","-classpath",platform,"-d",p/"classes",p/"Sample.java"])
        run(["java","-cp",tools/"lib/d8.jar","com.android.tools.r8.D8","--min-api","26","--lib",platform,"--output",p/"dex",p/"classes/io/megumin/qa/Sample.class"])
        res = p/"res/xml";res.mkdir(parents=True)
        (res/"qa_network.xml").write_text('<network-security-config><base-config cleartextTrafficPermitted="true"><trust-anchors><certificates src="system"/></trust-anchors></base-config><debug-overrides><trust-anchors><certificates src="user"/></trust-anchors></debug-overrides></network-security-config>',encoding="utf8")
        run([tools/"aapt2.exe","compile","--dir",p/"res","-o",p/"resources.zip"])
        run([tools/"aapt2.exe","link","-I",platform,"--manifest",p/"AndroidManifest.xml","-o",p/"base.apk",p/"resources.zip"])
        with zipfile.ZipFile(p/"base.apk","a") as z:z.write(p/"dex/classes.dex","classes.dex")
        run([tools/"zipalign.exe","-f","4",p/"base.apk",p/"aligned.apk"])
        env["MEGUMIN_QA_PASS"]=secrets.token_hex(16);run(["keytool","-genkeypair","-alias","qa","-keyalg","RSA","-keysize","2048","-validity","2","-keystore",p/"qa.p12","-storepass:env","MEGUMIN_QA_PASS","-dname","CN=Megumin QA"])
        run(["java","-jar",tools/"lib/apksigner.jar","sign","--ks",p/"qa.p12","--ks-pass","env:MEGUMIN_QA_PASS","--out",p/"app.apk",p/"aligned.apk"]);del env["MEGUMIN_QA_PASS"]
        (a.out/"device-fixture.apk").write_bytes((p/"app.apk").read_bytes())
        request("/api/workspace/upload",{"path":str(p/"app.apk")})
        probe=tool("ai.generate_trace_probe",symbol="io.megumin.qa.Sample.auditTick()V")
        wait(lambda:device("shell","getprop","sys.boot_completed",timeout=3)=="1",210);booted=True
        print("booted",serial,"Android",device("shell","getprop","ro.build.version.release"),"fixture SHA-256",hashlib.sha256((p/"app.apk").read_bytes()).hexdigest(),flush=True)
        assert tool("emulator.provision",deviceId=serial,component="adbRoot")["active"]
        for part in ("magisk","lsposed","frida"): print(part,tool("emulator.provision",deviceId=serial,component=part),flush=True)
        ca=tool("traffic.export_ca")["pem"]
        print("ca",tool("emulator.provision",deviceId=serial,component="ca"),flush=True)
        install_guest_ca(device,ca)
        timeout=80;assert "Success" in device("install","-r",p/"app.apk",timeout=timeout)
        proxyport=freeport()
        device("shell","am","start","-W","-n","io.megumin.qa/.Sample","--ei","origin",origin.server_port,"--ei","proxy",proxyport)
        before=device("shell","settings","get","global","http_proxy")
        with connect("ws://127.0.0.1:"+str(api)+"/ws",open_timeout=8) as ws:
            attach=tool("synergy.attach_with_traffic",deviceId=serial,packageName="io.megumin.qa",port=proxyport,autoConfigureAdbProxy=True);session=attach["session"]["sessionId"]
            assert device("shell","settings","get","global","http_proxy")=="127.0.0.1:"+str(proxyport)
            links=wait(lambda:tool("synergy.correlate_flow"),25)
            link=links[0];assert link["line"]==probe["line"] and link["className"]=="io.megumin.qa.Sample"
            assert link["locationKind"]=="methodDeclaration" and link["reportedLine"]>0
            wait(lambda:tool("traffic.get_flow",id=link["flowId"])["responseBody"]["text"]=="megumin-device-accepted",6)
            print("correlation",json.dumps(link),flush=True)
            assert tool("inspector.search_loaded_classes",sessionId=session,prefix="io.megumin.qa")["classes"]
            assert tool("inspector.inspect_instances",sessionId=session,className="io.megumin.qa.Sample")["instanceCount"]>=1
            assert tool("inspector.list_modules",sessionId=session)
            assert "audit" in str(tool("sysmon.read_shared_prefs",sessionId=session,name="fixture.xml"))
            assert tool("sysmon.stream_logcat",sessionId=session,tag="MeguminNetwork")
            assert "audit" in str(tool("sysmon.query_sqlite",sessionId=session,name="fixture.db",table="events"))
            tool("dynamic.trace_method",sessionId=session,symbol=probe["symbol"],line=probe["line"]);deadline=time.monotonic()+20
            while time.monotonic()<deadline:
                ev=json.loads(ws.recv(timeout=10))
                if ev.get("type")=="dynamic.event" and ev["payload"]["payload"].get("source")=="jdwp":break
            else:raise AssertionError("missing live method-entry event")
        tool("synergy.stop",sessionId=session);session=None
        assert device("shell","settings","get","global","http_proxy")==before
        device("shell","am","force-stop","io.megumin.qa")
        secure_port = freeport()
        tool("traffic.start_proxy",deviceId=serial,port=secure_port,autoConfigureAdbProxy=True,upstreamCaPem=upstream_ca)
        try:
            device("shell","am","start","-W","-n","io.megumin.qa/.Sample","--ez","tls","true","--ei","origin",secure.server_port,"--ei","proxy",secure_port)
            wait(lambda: "accepted https megumin-device-accepted" in device("logcat","-d","-s","MeguminFixture:I"),20)
            flow = wait(lambda:next((v for v in tool("traffic.list_flows") if v.get("url","").startswith(f"https://127.0.0.1:{secure.server_port}/audit")),None),10)
            assert tool("traffic.get_flow",id=flow["id"])["responseBody"]["text"]=="megumin-device-accepted"
            print("device TLS: Android debug trust -> managed proxy -> verified HTTPS origin; response accepted by app and present in capture",flush=True)
        finally:
            tool("traffic.stop_proxy")
        assert device("shell","settings","get","global","http_proxy")==before
        with (a.out/"device.png").open("wb") as image:
            subprocess.run([str(adb),"-P",str(port),"-s",serial,"exec-out","screencap","-p"],env=env,stdout=image,check=True,creationflags=flags)
        print("sandbox state",json.dumps(tool("emulator.sandbox_status",deviceId=serial)),flush=True)
        device("shell","touch","/data/local/tmp/megumin-saved")
        print("save",tool("emulator.snapshot",deviceId=serial,action="save",name="Clean-Lab"),flush=True)
        device("shell","rm","/data/local/tmp/megumin-saved")
        print("load",tool("emulator.snapshot",deviceId=serial,action="load",name="Clean-Lab"),flush=True)
        wait(lambda:device("shell","ls","/data/local/tmp/megumin-saved").endswith("megumin-saved"),30)
        print("PASS real emulator, module staging, JDWP, sysmon, traffic, three-way source correlation, proxy restoration, snapshot byte state",flush=True)
    finally:
        if session:
            try:tool("synergy.stop",sessionId=session)
            except Exception:pass
        try:tool("emulator.stop",deviceId=serial)
        except Exception:
            try:device("emu","kill")
            except Exception:pass
        if (p/"state/emulator.log").is_file():(a.out/"emulator.log").write_bytes((p/"state/emulator.log").read_bytes())
        engine.terminate();engine.wait();daemon.terminate();daemon.wait();origin.shutdown();secure.shutdown()
        for _ in range(15):
            if canbind(console) and canbind(console+1):break
            time.sleep(.4)
        state.cleanup()
def canbind(n):
    try:
        with socket.socket() as s:s.bind(("127.0.0.1",n))
        return True
    except OSError:return False
def wait(check,seconds):
    end=time.monotonic()+seconds;err=None
    while time.monotonic()<end:
        try:
            v=check()
            if v:return v
        except Exception as e:err=e
        time.sleep(.5)
    raise TimeoutError(str(err or "condition stayed false"))
if __name__=="__main__":main()
