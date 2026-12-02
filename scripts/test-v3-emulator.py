"""Exercise the shipped desktop against a private Android AVD and signed, tappable QA app."""
import argparse, contextlib, hashlib, importlib.util, json, os, re, secrets, shutil, subprocess, tempfile, time, zipfile
from pathlib import Path
import xml.etree.ElementTree as ET
import http.server,threading
from playwright.sync_api import sync_playwright, expect
spec=importlib.util.spec_from_file_location("desktop_qa",Path(__file__).with_name("test-v3-webview2.py"))
qa=importlib.util.module_from_spec(spec);spec.loader.exec_module(qa)
def command(args,env,timeout=90):
    r=subprocess.run([str(v) for v in args],capture_output=True,env=env,timeout=timeout,creationflags=subprocess.CREATE_NO_WINDOW)
    if r.returncode: raise RuntimeError((r.stderr+r.stdout).decode(errors="replace")[-1400:])
    return r.stdout.decode(errors="replace").strip()
def fixture(root,sdk,env,origin):
    tool=next(reversed(sorted((sdk/"build-tools").glob("*/aapt.exe")))).parent
    jar=next(reversed(sorted((sdk/"platforms").glob("*/android.jar"))))
    for name in ["classes","dex"]: (root/name).mkdir()
    pkg="io.megumin.v3qa"
    (root/"AndroidManifest.xml").write_text(f'<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="{pkg}"><uses-sdk android:minSdkVersion="26" android:targetSdkVersion="30"/><uses-permission android:name="android.permission.INTERNET"/><application android:usesCleartextTraffic="true" android:debuggable="true" android:label="触控验收"><activity android:name=".Main" android:exported="true"><intent-filter><action android:name="android.intent.action.MAIN"/><category android:name="android.intent.category.LAUNCHER"/></intent-filter></activity></application></manifest>',encoding="utf8")
    (root/"Main.java").write_text("""package io.megumin.v3qa;
import android.app.Activity; import android.os.Bundle; import android.widget.Button; import android.view.View; import android.util.Log;
public class Main extends Activity implements View.OnClickListener, Runnable {
 private android.os.Handler timer=new android.os.Handler(); public void run(){
 if(android.os.Looper.myLooper()==android.os.Looper.getMainLooper()){Log.i("MeguminNetwork","https://telemetry.example.test/qa");new Thread(this).start();timer.postDelayed(this,650);return;}
 try{String proxy=android.provider.Settings.Global.getString(getContentResolver(),"http_proxy");if(proxy==null||!proxy.startsWith("127.0.0.1:"))return;
 int port=Integer.parseInt(proxy.substring(proxy.lastIndexOf(':')+1));
 java.net.URL url=new java.net.URL("http://127.0.0.1:QA_ORIGIN/proof");
 java.net.HttpURLConnection conn=(java.net.HttpURLConnection)url.openConnection(new java.net.Proxy(java.net.Proxy.Type.HTTP,new java.net.InetSocketAddress("127.0.0.1",port)));
 conn.setConnectTimeout(1200);conn.setReadTimeout(1200);try(java.io.InputStream in=conn.getInputStream()){int b=in.read();if(b==77){Log.i("MeguminNetwork",url.toString());java.security.MessageDigest.getInstance("SHA-256").digest(new byte[]{(byte)b});Log.i("MeguminCrypto","SHA-256");}}finally{conn.disconnect();}
 }catch(Exception ignored){} } public void onDestroy(){timer.removeCallbacks(this);super.onDestroy();}
 public void onCreate(Bundle b){super.onCreate(b);Button v=new Button(this);v.setText("VERIFY INPUT");v.setOnClickListener(this);setContentView(v);timer.postDelayed(this,800);}
 public void onClick(View v){((Button)v).setText("INPUT VERIFIED");getSharedPreferences("proof",0).edit().putString("result","tapped").commit();
 android.database.sqlite.SQLiteDatabase db=openOrCreateDatabase("proof.db",0,null);db.execSQL("CREATE TABLE IF NOT EXISTS proof(event TEXT)");db.execSQL("INSERT INTO proof VALUES ('tapped')");db.close();Log.w("MeguminTrace","durationMs=4");}
}""".replace("QA_ORIGIN",str(origin)),encoding="utf8")
    run=lambda a:command(a,env)
    run(["javac","--release","8","-encoding","UTF-8","-classpath",jar,"-d",root/"classes",root/"Main.java"])
    run(["java","-cp",tool/"lib/d8.jar","com.android.tools.r8.D8","--min-api","26","--lib",jar,"--output",root/"dex",root/"classes/io/megumin/v3qa/Main.class"])
    run([tool/"aapt.exe","package","-f","-M",root/"AndroidManifest.xml","-I",jar,"-F",root/"base.apk"])
    with zipfile.ZipFile(root/"base.apk","a") as z:z.write(root/"dex/classes.dex","classes.dex")
    run([tool/"zipalign.exe","-f","4",root/"base.apk",root/"aligned.apk"])
    env["MEGUMIN_QA_PASSWORD"]=secrets.token_hex(14)
    run(["keytool","-genkeypair","-alias","qa","-keyalg","RSA","-validity","2","-keystore",root/"qa.p12","-storepass:env","MEGUMIN_QA_PASSWORD","-dname","CN=MEGUMIN local UI test"])
    run(["java","-jar",tool/"lib/apksigner.jar","sign","--ks",root/"qa.p12","--ks-pass","env:MEGUMIN_QA_PASSWORD","--out",root/"test.apk",root/"aligned.apk"])
    del env["MEGUMIN_QA_PASSWORD"];return root/"test.apk"
def main():
    ap=argparse.ArgumentParser()
    for key in ["exe","sandbox","out"]:ap.add_argument("--"+key,type=Path,required=True)
    ap.add_argument("--triage",action="store_true");a=ap.parse_args();out=a.out.resolve();out.mkdir(parents=True,exist_ok=True);bundle=a.sandbox.resolve();sdk=Path(os.environ.get("ANDROID_HOME",Path(os.environ["LOCALAPPDATA"])/"Android/Sdk"))
    with tempfile.TemporaryDirectory(prefix="v3-qa-",dir=bundle.parent,ignore_cleanup_errors=True) as tmp:
        class LocalReply(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200);self.send_header("Content-Length","7");self.end_headers();self.wfile.write(b"MEGUMIN")
            def log_message(self,*args):pass
        echo=http.server.ThreadingHTTPServer(("127.0.0.1",0),LocalReply)
        threading.Thread(target=echo.serve_forever,daemon=True).start()
        root=Path(tmp);env=dict(os.environ);apk=fixture(root,sdk,env,echo.server_port);android=root/"android";avds=android/"avd";avds.mkdir(parents=True);name="V3QA"+secrets.token_hex(4)
        avd=avds/(name+".avd");avd.mkdir();(avd/"config.ini").write_text((bundle/"profiles/Megumin-Lab.avd/config.ini").read_text().replace("Megumin-Lab",name),encoding="utf8")
        (avds/(name+".ini")).write_text(f"avd.ini.encoding=UTF-8\npath={avd}\ntarget=android-30\n",encoding="utf8")
        env.update(ANDROID_USER_HOME=str(android),ANDROID_EMULATOR_HOME=str(android),ANDROID_AVD_HOME=str(avds),ANDROID_HOME=str(bundle/"sdk"),ANDROID_SDK_ROOT=str(bundle/"sdk"),ANDROID_ADB_SERVER_PORT=str(qa.free_port()),ADB_VENDOR_KEYS=str(android/"adbkey"),ADB_MDNS_AUTO_CONNECT="",MEGUMIN_SANDBOX_DIR=str(bundle))
        adb=bundle/"sdk/platform-tools/adb.exe";shell=lambda args:command([adb,*args],env);shell(["start-server"])
        cfg=root/"settings";cfg.mkdir();s=json.loads(Path("shared/settings-defaults.json").read_text(encoding="utf8"));s["appearance"].update(onboardingCompleted=True,experience="expert");s["storage"]["baseDir"]=str(root/"data");s["agent"].update(permissionMode="interactive",mcpPort=qa.free_port());(cfg/"settings.json").write_text(json.dumps(s),encoding="utf8")
        try:
            with sync_playwright() as pw,qa.desktop(pw,a.exe.resolve(),cfg,root/"webview",env) as (page,proc):
                endpoint=page.evaluate("window.__TAURI_INTERNALS__.invoke('get_engine_url')")
                upload=page.request.post(endpoint+"/api/workspace/upload",data={"path":str(apk)});assert upload.ok,upload.text()
                page.reload();page.get_by_role("button",name=re.compile("^(动态分析|现界观测)$")).click()
                page.get_by_label("模拟器配置").select_option(name);page.get_by_role("button",name="启动模拟器",exact=True).click()
                screen=page.get_by_label("设备实时画面");screen.wait_for(state="visible",timeout=240000)
                serial=page.get_by_label("投屏设备").input_value();assert shell(["-s",serial,"emu","avd","name"]).splitlines()[0]==name
                def xml():
                    shell(["-s",serial,"shell","uiautomator","dump","/data/local/tmp/v3-screen.xml"])
                    return shell(["-s",serial,"shell","cat","/data/local/tmp/v3-screen.xml"])
                def node(text):
                    for _ in range(6):
                        tree=ET.fromstring(xml());n=next((n for n in tree.iter("node") if n.get("text","").upper()==text),None)
                        if n is not None:return n
                        time.sleep(.4)
                    raise AssertionError(text+" missing from Android UI tree")
                def tap():
                    bounds=list(map(int,re.findall(r"\d+",node("VERIFY INPUT").get("bounds"))));x=(bounds[0]+bounds[2])/2;y=(bounds[1]+bounds[3])/2
                    box=screen.bounding_box();w,h=screen.evaluate("e=>[e.width,e.height]");scale=min(box["width"]/w,box["height"]/h)
                    page.mouse.click(box["x"]+(box["width"]-w*scale)/2+x*scale,box["y"]+(box["height"]-h*scale)/2+y*scale)
                page.screenshot(path=str(out/"dynamic-live.png"),animations="disabled")
                tap();node("INPUT VERIFIED");(out/"device-after-input.xml").write_text(xml(),encoding="utf8")
                print("PASS private AVD launched from the desktop, signed APK installed and cold-started, live PNG canvas click changed device UI",flush=True)
                page.get_by_role("button",name="附加进程",exact=True).click();page.get_by_role("button",name="断开进程",exact=True).wait_for(timeout=25000)
                page.get_by_role("button",name="四宫格",exact=True).click();expect(page.locator(".dv-groupview")).to_have_count(4)
                screen.wait_for(state="visible")
                boxes=screen.evaluate("""c=>{const a=c.getBoundingClientRect(),b=c.parentElement.getBoundingClientRect();return {canvas:[a.width,a.height],stage:[b.width,b.height],frame:[c.width,c.height]}}""")
                assert all(abs(a-b)<2 for a,b in zip(boxes["canvas"],boxes["stage"])),boxes
                assert boxes["frame"]==[720,1280],boxes
                page.screenshot(path=str(out/"dynamic-live-grid.png"),animations="disabled")
                page.get_by_role("button",name="ADB 终端",exact=True).click();page.get_by_role("button",name="屏幕尺寸",exact=True).click();expect(page.locator(".xterm-screen")).to_have_count(1)
                answer=page.evaluate("""async a=>await new Promise((resolve,reject)=>{let w=new WebSocket(a[0].replace(/^http/,'ws')+'/ws/terminal?deviceId='+a[1]);w.onopen=()=>w.send('size');w.onmessage=e=>{resolve(JSON.parse(e.data));w.close()};w.onerror=reject})""",[endpoint,serial])
                assert "720x1280" in answer["output"],answer
                page.get_by_role("button",name="添加窗口",exact=True).click()
                page.get_by_role("menuitem",name="存储与 SQLite").click()
                storage=page.locator('[data-panel="storage"]')
                storage.get_by_role("button",name="读取快照").click()
                storage.get_by_role("button",name=re.compile("shared_prefs")).click()
                expect(storage.locator("td").filter(has_text="proof.xml").first).to_be_visible()
                storage.get_by_role("button",name="SQLite",exact=True).click()
                storage.get_by_label("存储文件名").fill("proof.db")
                storage.get_by_placeholder("只读 SELECT 查询").fill("SELECT event FROM proof")
                storage.get_by_role("button",name="读取",exact=True).click()
                expect(storage.get_by_text("tapped",exact=True)).to_be_visible()
                def tool(id,args):
                    res=page.request.post(endpoint+"/api/tools/"+id+"/invoke",data={"args":args}).json();assert res["ok"],res["summary"];return res["data"]
                session=tool("dynamic.attach",{"deviceId":serial,"packageName":"io.megumin.v3qa"})["sessionId"];arg={"sessionId":session}
                logs=tool("sysmon.stream_logcat",dict(**arg,level="W"))
                marker=next(r for r in reversed(logs) if r["tag"]=="MeguminTrace")
                from datetime import datetime
                assert abs(datetime.fromisoformat(marker["timestamp"].replace("Z","+00:00")).timestamp()-int(shell(["-s",serial,"shell","date","+%s"]).strip()))<90,marker
                (out/"logcat-clock.json").write_text(json.dumps(marker,indent=2,ensure_ascii=False),encoding="utf8")
                assert tool("sysmon.read_shared_prefs",dict(**arg,name="proof.xml"))["values"]["result"]=="tapped"
                assert any(f["path"].endswith("proof.xml") for f in tool("sysmon.list_sandbox_files",arg)["files"])
                assert tool("sysmon.query_sqlite",dict(**arg,name="proof.db",sql="SELECT event FROM proof"))[0]["event"]=="tapped"
                assert any(r["path"].endswith(".so") for r in tool("inspector.list_modules",arg))
                app_class="io.megumin.v3qa.Main"
                found=tool("inspector.search_loaded_classes",dict(**arg,prefix="io.megumin.v3qa"))
                assert app_class in found["classes"],found
                loaded=tool("inspector.describe_class",dict(**arg,className=app_class))
                assert "ClassLoader" in loaded["loaderType"] and any(m["name"]=="onCreate" for m in loaded["methods"]),loaded
                (out/"class-loader.json").write_text(json.dumps(loaded,indent=2,ensure_ascii=False),encoding="utf8")
                assert "magisk" in tool("frameworks.status",{"deviceId":serial})
                tool("dynamic.detach",arg);print("PASS real ADB terminal, app-scoped Logcat/SQLite/preferences/file index/maps, framework inventory and live four-panel layout",flush=True)
                if a.triage:
                    page.get_by_role("button",name="断开进程",exact=True).click()
                    cfg=page.request.get(endpoint+"/api/settings").json()
                    cfg["settings"]["analysis"].update(includeQuickDynamic=True,dynamicTimeoutSec=4,dynamicAutoInstall=False)
                    assert page.request.put(endpoint+"/api/settings",data=cfg).ok
                    r=page.request.post(endpoint+"/api/explosion/run",data={},timeout=100000)
                    assert r.ok,r.text();report=r.json();evidence=report["dynamicTriage"]
                    (out/"quick-triage.json").write_text(json.dumps(evidence,ensure_ascii=False,indent=2),encoding="utf8")
                    assert evidence["status"]=="completed",evidence
                    assert "telemetry.example.test" in evidence["hosts"] and evidence["eventCount"]>0,evidence
                    assert evidence["flowCount"]>0 and "SHA-256" in evidence["algorithms"],evidence
                    assert tool("traffic.status",{})["active"] is False
                    page.get_by_role("button",name="添加窗口",exact=True).click()
                    page.get_by_role("menuitem",name="网络流量").click()
                    traffic=page.locator('[data-panel="traffic"]')
                    traffic.get_by_label("展开 127.0.0.1",exact=True).click()
                    path_filter=traffic.locator("aside button").filter(has_text="/proof").first
                    path_filter.click()
                    expect(path_filter).to_have_attribute("aria-pressed","true")
                    traffic.locator("main .tree-row,main .flow-main,main .flow-row").filter(has_text="/proof").first.click()
                    page.screenshot(path=str(out/"traffic-live.png"),animations="disabled")
                    print("PASS optional live dynamic stage, PID-scoped metadata and owned proxy teardown",flush=True)
                page.get_by_role("button",name="关闭窗口").click();proc.wait(timeout=15)
        finally:
            for line in shell(["devices"]).splitlines()[1:]:
                candidate=line.split()[0] if line.split() else ""
                if candidate.startswith("emulator-"):
                    with contextlib.suppress(Exception):
                        if shell(["-s",candidate,"emu","avd","name"]).splitlines()[0]==name:shell(["-s",candidate,"emu","kill"])
            shell(["kill-server"]);echo.shutdown();echo.server_close()
if __name__=="__main__":main()
