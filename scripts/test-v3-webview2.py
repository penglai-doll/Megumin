"""Run the release desktop against isolated settings and a private WebView2 profile."""
import argparse
import contextlib
import ctypes
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
import time
import urllib.request

from playwright.sync_api import sync_playwright, expect

def free_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]

@contextlib.contextmanager
def desktop(pw, exe, config, profile, extra_env=None):
    port = free_port()
    env = dict(os.environ, MEGUMIN_CONFIG_DIR=str(config), WEBVIEW2_USER_DATA_FOLDER=str(profile),
               WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=f"--remote-debugging-port={port}")
    env.update(extra_env or {})
    proc = subprocess.Popen([str(exe)], env=env, creationflags=subprocess.CREATE_NO_WINDOW)
    browser = None
    try:
        http = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        for _ in range(200):
            try:
                pages = json.load(http.open(f"http://127.0.0.1:{port}/json/list", timeout=1))
                if any("tauri.localhost" in p.get("url", "") for p in pages):
                    break
            except OSError:
                pass
            if proc.poll() is not None:
                raise RuntimeError(f"desktop exited with {proc.returncode}")
            time.sleep(.15)
        else:
            raise RuntimeError("WebView2 did not start")
        browser = pw.chromium.connect_over_cdp(f"http://127.0.0.1:{port}")
        for _ in range(100):
            page = next((p for c in browser.contexts for p in c.pages if "tauri.localhost" in p.url),None)
            if page: break
            # Pump browser discovery events while WebView2 finishes its initial navigation.
            candidates=[p for c in browser.contexts for p in c.pages]
            if candidates: candidates[0].wait_for_timeout(100)
            else: browser.new_browser_cdp_session().send("Target.getTargets")
        else: raise RuntimeError("WebView2 page did not finish navigating")
        page.set_default_timeout(12000)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda msg: errors.append(msg.text) if msg.type=="error" else None)
        yield page, proc
        assert not errors, errors
    finally:
        if browser:
            browser.close()
        if proc.poll() is None:
            proc.terminate()
        proc.wait(timeout=15)

def native_window(proc):
    user32=ctypes.windll.user32
    matches=[]
    @ctypes.WINFUNCTYPE(ctypes.c_bool,ctypes.c_void_p,ctypes.c_void_p)
    def collect(hwnd, _):
        owner=ctypes.c_ulong()
        user32.GetWindowThreadProcessId(hwnd,ctypes.byref(owner))
        name=ctypes.create_unicode_buffer(128)
        user32.GetWindowTextW(hwnd,name,128)
        if owner.value==proc.pid and user32.IsWindowVisible(hwnd) and name.value.startswith("MEGUMIN"):
            matches.append(hwnd)
        return True
    user32.EnumWindows(collect,0)
    assert len(matches)==1,matches
    return matches[0]

def title_gestures(page,proc):
    from ctypes import wintypes
    u=ctypes.windll.user32;hwnd=native_window(proc)
    u.SetThreadDpiAwarenessContext.argtypes=[ctypes.c_void_p]
    u.SetThreadDpiAwarenessContext.restype=ctypes.c_void_p
    context=u.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))
    def rect():
        r=wintypes.RECT();assert u.GetWindowRect(hwnd,ctypes.byref(r));return (r.left,r.top,r.right,r.bottom)
    def destination():
        anchor=page.locator("header").get_by_text("MEGUMIN",exact=True).first.bounding_box()
        view=page.evaluate("({w:innerWidth,h:innerHeight})");client=wintypes.RECT()
        assert u.GetClientRect(hwnd,ctypes.byref(client))
        at=wintypes.POINT(round((anchor["x"]+anchor["width"]/2)*client.right/view["w"]),round((anchor["y"]+anchor["height"]/2)*client.bottom/view["h"]))
        u.ClientToScreen(hwnd,ctypes.byref(at));return at.x,at.y
    cursor=wintypes.POINT();u.GetCursorPos(ctypes.byref(cursor));raised=False
    def click():
        u.mouse_event(2,0,0,0,0);time.sleep(.045);u.mouse_event(4,0,0,0,0)
    try:
        page.bring_to_front();u.SetForegroundWindow(hwnd);page.wait_for_timeout(150)
        if u.GetForegroundWindow()!=hwnd:
            own=ctypes.windll.kernel32.GetCurrentThreadId()
            peers={u.GetWindowThreadProcessId(h,None) for h in (hwnd,u.GetForegroundWindow()) if h}
            attached=[t for t in peers if t!=own and u.AttachThreadInput(own,t,True)]
            try:
                u.BringWindowToTop(hwnd);u.SetForegroundWindow(hwnd);u.SetActiveWindow(hwnd)
            finally:
                for t in attached:u.AttachThreadInput(own,t,False)
            page.wait_for_timeout(150)
        if u.GetForegroundWindow()!=hwnd:
            raised=bool(u.SetWindowPos(hwnd,-1,0,0,0,0,0x53))
            x,y=destination()
            if u.GetAncestor(u.WindowFromPoint(wintypes.POINT(x,y)),2)==hwnd:
                u.SetCursorPos(x,y);click();page.wait_for_timeout(180)
        if u.GetForegroundWindow()!=hwnd:
            page.locator("header").get_by_text("MEGUMIN",exact=True).first.dblclick()
            page.wait_for_timeout(350)
            assert u.IsZoomed(hwnd),"targeted WebView2 double-click did not maximize"
            page.get_by_role("button",name="还原窗口").click()
            print("PASS targeted WebView2 double-click confirmed by Win32; physical drag not measured in this launch (foreground unavailable)",flush=True)
            return
        if u.IsZoomed(hwnd):u.ShowWindow(hwnd,9);page.wait_for_timeout(120)
        initial=rect();x,y=destination()
        assert u.GetAncestor(u.WindowFromPoint(wintypes.POINT(x,y)),2)==hwnd,"title drag must land inside the QA desktop"
        u.SetCursorPos(x,y);u.mouse_event(2,0,0,0,0)
        try:
            for d in (8,17,25,38,51):time.sleep(.045);u.SetCursorPos(x+d,y+d)
        finally:u.mouse_event(4,0,0,0,0)
        page.wait_for_timeout(200);moved=rect();assert abs(moved[0]-initial[0])>14 and abs(moved[1]-initial[1])>14,(initial,moved)
        page.evaluate("""() => {
          window.gestureEvents=[];
          for(const name of ['mousedown','mouseup','click','dblclick']) document.addEventListener(name,
            e=>window.gestureEvents.push([name,e.detail,e.target.tagName,e.target.textContent.slice(0,25)]),true);
        }""")
        time.sleep(.6);u.SetCursorPos(*destination());click();time.sleep(.055);click();page.wait_for_timeout(450)
        assert u.IsZoomed(hwnd),("native title double-click",page.evaluate("window.gestureEvents"),rect())
        page.get_by_role("button",name="还原窗口").click();page.wait_for_timeout(150)
        print("PASS native title drag and double-click maximize confirmed by Win32 geometry",flush=True)
    finally:
        if raised:u.SetWindowPos(hwnd,-2,0,0,0,0,0x13)
        u.SetCursorPos(cursor.x,cursor.y)
        if context:u.SetThreadDpiAwarenessContext(context)

def phase_one(page, proc, out, data):
    wizard = page.get_by_role("dialog", name="选择工作方式")
    wizard.wait_for()
    next_step = wizard.get_by_role("button", name="下一步")
    assert next_step.is_disabled()
    page.screenshot(path=str(out/"onboarding.png"))
    wizard.get_by_role("button", name="专业模式").click()
    assert next_step.is_disabled()
    wizard.get_by_role("button", name="中二红魔").click()
    next_step.click()
    wizard = page.locator(".onboard")
    wizard.get_by_role("button", name="羊皮纸浅色").click()
    wizard.get_by_placeholder("系统应用数据目录").fill(str(data))
    wizard.get_by_role("button", name="下一步").click()
    wizard.get_by_role("button", name="暂时跳过").click()
    wizard.get_by_role("button", name="开始使用").click()
    wizard.wait_for(state="detached")
    assert page.locator("header.desktop-titlebar").bounding_box()["height"] == 44
    for name in ["最小化","最大化","关闭窗口"]:
        assert page.get_by_role("button",name=name,exact=True).count()==1
    page.get_by_role("button",name="最大化",exact=True).click()
    page.get_by_role("button",name="还原窗口").click()
    page.get_by_role("button",name="最大化",exact=True).wait_for()
    hwnd = native_window(proc)
    page.get_by_role("button",name="最小化",exact=True).click()
    page.wait_for_timeout(175)
    assert ctypes.windll.user32.IsIconic(hwnd)
    ctypes.windll.user32.ShowWindow(hwnd,9)
    page.bring_to_front()
    endpoint = page.evaluate("window.__TAURI_INTERNALS__.invoke('get_engine_url')")
    prefs = page.request.get(endpoint+"/api/settings").json()["settings"]
    assert prefs["appearance"]["experience"]=="expert" and prefs["appearance"]["onboardingCompleted"]
    assert prefs["storage"]["baseDir"]==str(data)
    assert not prefs["analysis"]["includeQuickDynamic"]
    stats = page.request.get(endpoint+"/api/storage/stats").json()
    assert Path(stats[0]["path"])==data and len(stats)==6
    print("PASS mandatory choices, theme preview, API skip, persistent settings, storage resolution, native maximize and restore",flush=True)

def phase_two(page,out,endpoint,fixture,root):
    import base64, hashlib, zipfile
    
    apk=root/"Dossier.apk"
    png=base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lRcAAAAASUVORK5CYII=")
    # AAPT resolves the icon through an actual compiled resource table.
    sdk=Path(os.environ.get("ANDROID_HOME",Path(os.environ["LOCALAPPDATA"])/"Android/Sdk"))
    aapt=next(reversed(sorted((sdk/"build-tools").glob("*/aapt.exe"))))
    platform=next(reversed(sorted((sdk/"platforms").glob("*/android.jar"))))
    res=root/"res"/"drawable";res.mkdir(parents=True);(res/"sample_icon.png").write_bytes(png)
    manifest=root/"AndroidManifest.xml"
    manifest.write_text('<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="io.megumin.dossier"><uses-permission android:name="android.permission.CAMERA"/><application android:icon="@drawable/sample_icon" android:label="Dossier QA"/></manifest>',encoding="utf8")
    subprocess.run([str(aapt),"package","-f","--no-crunch","-M",str(manifest),"-S",str(res.parent),"-I",str(platform),"-F",str(apk)],check=True)
    with zipfile.ZipFile(apk,"a") as z,zipfile.ZipFile(fixture) as old:
        for n in old.namelist():
            if n.endswith((".dex",".so")):z.writestr(n,old.read(n))
        z.writestr("assets/endpoints.txt","https://api.sample.test/a?token=private-test-value 192.0.2.1")
    page.get_by_role("button",name="添加 APK").click()
    page.locator('input[type=file]').set_input_files(str(apk))
    page.get_by_role("tab",name="Dossier QA").wait_for()
    page.get_by_role("button",name="魔导档案",exact=True).click()
    page.locator(".dossier").get_by_text(hashlib.md5(apk.read_bytes()).hexdigest()).wait_for()
    match=page.request.post(endpoint+"/api/tools/dossier.get_full_profile/invoke",data={"args":{}}).json()
    assert any(r["value"]=="192.0.2.1" for r in match["data"]["indicators"]),match["data"]["indicators"]
    page.locator(".dossier td").filter(has_text="192.0.2.1").first.wait_for()
    assert page.locator(".sample-tab img").first.evaluate("i=>i.complete && i.naturalWidth>0")
    assert "private-test-value" not in page.locator(".dossier").inner_text()
    for suffix in ["","-1"]:
        page.get_by_role("button",name="导出 JSON",exact=True).click()
        output=root/"data"/"exports"/("io.megumin.dossier-ioc"+suffix+".json")
        expect(page.get_by_role("status").filter(has_text=str(output))).to_be_visible()
        assert any(x["value"]=="192.0.2.1" for x in json.loads(output.read_text("utf8")))
    page.get_by_role("status").filter(has_text="已导出至").click()
    print("PASS native export reached the configured folder twice, retained both evidence files",flush=True)
    page.screenshot(path=str(out/"dossier.png"),animations="disabled")
    page.get_by_role("tab",name="Fixture App").click()
    page.get_by_role("button",name="秘术法典",exact=True).click()
    page.get_by_role("button",name="添加窗口").click()
    page.get_by_role("menuitem",name="Smali 指令").click()
    source=page.locator(".dv-tab").filter(has_text="Smali").first
    group=page.locator(".dv-groupview").first
    source.wait_for()
    rect=group.bounding_box()
    source.drag_to(group,force=True,target_position={"x":int(rect["width"]-12),"y":int(rect["height"]*.52)})
    expect(page.locator(".dv-groupview")).to_have_count(2)
    print("PASS native drag of Smali tab to right-hand docking zone",flush=True)
    page.get_by_role("button",name="四宫格",exact=True).click()
    expect(page.locator(".dv-groupview")).to_have_count(4)
    boxes=[p.bounding_box() for p in page.locator('.dv-groupview').all()]
    assert len({round(b["x"]) for b in boxes})==2 and len({round(b["y"]) for b in boxes})==2,boxes
    page.screenshot(path=str(out/"static-grid.png"),animations="disabled")
    page.get_by_role("button",name="添加窗口").click()
    page.get_by_role("menuitem",name="引用与调用树").click()
    page.get_by_role("status").filter(has_text="已聚焦").wait_for()
    page.get_by_role("button",name="添加窗口").click()
    page.get_by_role("menuitem",name="Smali 指令").click()
    assert page.locator('[data-panel="smali"]').count()==2
    page.wait_for_timeout(400)
    page.get_by_role("tab",name="Dossier QA").click()
    page.locator(".dossier h1").get_by_text("Dossier QA").wait_for()
    page.get_by_role("tab",name="Fixture App").click()
    expect(page.locator(".dv-groupview")).to_have_count(4)
    page.get_by_role("button",name="关闭样本 Dossier.apk").click()
    expect(page.locator(".sample-tab")).to_have_count(1)
    print("PASS 2 APKs, compiled app icon, hashes, IOC redaction, restored independent tabs, 2x2, singleton and multi-instance panels",flush=True)

def phase_three(page,out,endpoint,engine,root,bundled=False):
    if engine:
        settings=page.request.get(endpoint+"/api/settings").json()
        plugin_root=root/"engine-test"
        plugin_root.mkdir(exist_ok=True)
        import shutil
        def local_copy(src,dst):
            try: os.link(src,dst)
            except OSError: shutil.copy2(src,dst)
        shutil.copytree(engine,plugin_root/"engines"/"rizin",copy_function=local_copy)
        settings["settings"]["storage"]["pluginsDir"]=str(plugin_root)
        assert page.request.put(endpoint+"/api/settings",data=settings).ok
    page.get_by_role("button",name="恢复默认布局").click()
    page.get_by_role("button",name="添加窗口").click()
    page.get_by_role("menuitem",name="ELF 原生库").click()
    elf=page.locator(".elf-work").last
    try:
        elf.locator("aside button").filter(has_text="JNI_OnLoad").first.click()
        elf.get_by_text("ret",exact=True).wait_for()
    except Exception:
        print("ELF panel",elf.inner_text(timeout=1500),flush=True)
        page.screenshot(path=str(out/"native-error.png"))
        raise
    elf.get_by_role("button",name="伪 C",exact=True).click()
    if engine or bundled:
        expect(elf.locator("pre")).to_contain_text("return")
    else:
        elf.get_by_text("当前使用内置反汇编",exact=False).wait_for()
    elf.locator("aside button").filter(has_text="JNI_OnLoad").click(button="right")
    elf.get_by_role("button",name="发给豆之助生成观测方案").click()
    elf.locator(".native-draft").get_by_text("原生观测方案",exact=False).wait_for()
    page.screenshot(path=str(out/"native-elf.png"),animations="disabled")
    print("PASS ELF machine instructions, function context, observation card"+(", bundled Rizin pseudocode" if engine or bundled else ", standalone Rust fallback"),flush=True)

def check_source_panels(page):
    page.get_by_role("button",name="现界观测",exact=True).click()
    for _ in range(2):
        page.get_by_role("button",name="添加窗口",exact=True).click()
        page.get_by_role("menuitem",name="静态源码对照").click()
    panels=page.locator('[data-panel="source"]')
    expect(panels).to_have_count(2)
    active=page.get_by_role("combobox",name="当前对照类")
    original=active.input_value()
    different=next(v for v in active.locator("option").evaluate_all("xs=>xs.map(x=>x.value)") if v!=original)
    active.select_option(different)
    expect(active).to_have_value(different)
    values=panels.locator('select[aria-label="当前对照类"]').evaluate_all("xs=>xs.map(x=>x.value)")
    assert sorted(values)==sorted([original,different]),values
    page.wait_for_timeout(500)
    page.get_by_role("button",name="秘术法典",exact=True).click()
    page.get_by_role("button",name="现界观测",exact=True).click()
    source_tabs=page.locator(".dv-tab").filter(has_text="静态源码对照")
    expect(source_tabs).to_have_count(2)
    for name in [original,different]:
        target=f"静态源码对照 · {name.split('.')[-1]}"
        source_tabs.filter(has_text=target).click()
        expect(page.get_by_role("combobox",name="当前对照类")).to_have_value(name)
    print("PASS two independent dynamic source windows retained their class selections",flush=True)

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--exe",type=Path,required=True)
    parser.add_argument("--apk",type=Path,required=True)
    parser.add_argument("--engine",type=Path)
    parser.add_argument("--expect-bundled-engine",action="store_true")
    parser.add_argument("--native-gestures",action="store_true")
    parser.add_argument("--phase",type=int,default=1)
    parser.add_argument("--out",type=Path,required=True)
    args=parser.parse_args()
    out=args.out.resolve();out.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="megumin-v3-",ignore_cleanup_errors=True) as root, sync_playwright() as pw:
        root=Path(root)
        cfg=root/"settings";cfg.mkdir()
        # Bind the test engine to its own port even when the analyst has another desktop open.
        cfg.joinpath("settings.json").write_text(json.dumps({"agent":{"mcpPort":free_port()}}),encoding="utf-8")
        with desktop(pw,args.exe.resolve(),cfg,root/"webview",{"ANDROID_ADB_SERVER_PORT":str(free_port())}) as (page,proc):
            phase_one(page,proc,out,root/"data")
            if args.native_gestures: title_gestures(page,proc)
        with desktop(pw,args.exe.resolve(),cfg,root/"webview",{"ANDROID_ADB_SERVER_PORT":str(free_port())}) as (page,proc):
            page.get_by_role("button",name="咏唱设定").wait_for()
            assert not page.locator(".onboard").count()
            endpoint=page.evaluate("window.__TAURI_INTERNALS__.invoke('get_engine_url')")
            result=page.request.post(endpoint+"/api/workspace/upload",data={"path":str(args.apk.resolve())})
            assert result.ok,result.text()
            page.reload()
            page.get_by_text(result.json()["summary"]["packageName"],exact=True).first.wait_for()
            assert page.locator("html").get_attribute("data-theme")=="light"
            assert page.locator(".sigil-wrap img").is_hidden()
            assert not page.locator("vite-error-overlay").count()
            page.screenshot(path=str(out/"overview-light.png"),animations="disabled")
            print("PASS restarted native desktop, live APK, light theme and SVG sigil",flush=True)
            if args.phase>=2:
                phase_two(page,out,endpoint,args.apk.resolve(),root)
            if args.phase>=3:
                phase_three(page,out,endpoint,args.engine,root,args.expect_bundled_engine)
            if args.phase>=5:
                check_source_panels(page)
                prefs=page.request.get(endpoint+"/api/settings").json()
                prefs["settings"]["analysis"]["includeQuickDynamic"]=True
                assert page.request.put(endpoint+"/api/settings",data=prefs).ok
                report=page.request.post(endpoint+"/api/explosion/run",data={},timeout=30000).json()
                assert report["status"]=="completed" and report["dynamicTriage"]["status"]=="skipped",report
                (out/"no-device.json").write_text(json.dumps(report["dynamicTriage"],ensure_ascii=False,indent=2),encoding="utf8")
                print("PASS optional dynamic stage skipped without a device and retained the static report",flush=True)
            page.get_by_role("button",name="关闭窗口").click()
            proc.wait(timeout=15)

if __name__=="__main__":
    main()
