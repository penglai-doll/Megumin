"""Requires Playwright for Python. Drives an isolated WebView2 profile through the packaged exe."""
import os,sys,json,pathlib,tempfile,socket,time,subprocess,urllib.request
from playwright.sync_api import sync_playwright
import argparse
parser=argparse.ArgumentParser(description="Test the packaged MEGUMIN desktop in its native Windows WebView2")
parser.add_argument("--exe",type=pathlib.Path,required=True)
parser.add_argument("--apk",type=pathlib.Path,required=True)
parser.add_argument("--out",type=pathlib.Path,required=True)
parser.add_argument("--phase",choices=["A","B","C","D"],default="D")
args=parser.parse_args()
phase=args.phase;proof=args.out.resolve();proof.mkdir(exist_ok=True,parents=True)
exe=args.exe.resolve();fixture=args.apk.resolve()
cfg=tempfile.TemporaryDirectory(prefix='megumin-settings-')
profile=tempfile.TemporaryDirectory(prefix='megumin-wv-',ignore_cleanup_errors=True)
def start(pw):
    with socket.socket() as s:
        s.bind(('127.0.0.1',0));port=s.getsockname()[1]
    env=dict(os.environ,MEGUMIN_CONFIG_DIR=cfg.name,WEBVIEW2_USER_DATA_FOLDER=profile.name,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=f'--remote-debugging-port={port}')
    proc=subprocess.Popen([str(exe)],env=env,creationflags=subprocess.CREATE_NO_WINDOW)
    client=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for _ in range(160):
        try:
            pages=json.load(client.open(f'http://127.0.0.1:{port}/json/list',timeout=1))
            if any('tauri.localhost' in p.get('url','') for p in pages):break
        except OSError:pass
        if proc.poll() is not None:raise RuntimeError('desktop exited')
        time.sleep(.15)
    else:proc.terminate();raise RuntimeError('WebView2 did not appear')
    br=pw.chromium.connect_over_cdp(f'http://127.0.0.1:{port}')
    page=next(p for c in br.contexts for p in c.pages if 'tauri.localhost' in p.url)
    return proc,br,page
errors=[]
with sync_playwright() as pw:
    for turn in range(2):
        proc,br,page=start(pw)
        try:
            page.on('pageerror',lambda e:errors.append(str(e)))
            page.on('console',lambda m:errors.append(m.text) if m.type=='error' else None)
            page.get_by_text('LIVE RUST',exact=True).wait_for(state='attached')
            assert page.title() and page.url.startswith(('http://tauri.localhost','https://tauri.localhost'))
            assert not page.locator('vite-error-overlay').count()
            if turn==0:
                assert page.get_by_role('button',name='系统设置',exact=True).count()==1
                if phase=='D':page.screenshot(path=str(proof/'default.png'),animations='disabled')
                page.keyboard.press('Control+,')
                dlg=page.get_by_role('dialog')
                assert dlg.get_by_role('button').count()>=8
                if phase=='D':
                    for theme in ('slate','contrast','obsidian'):
                        dlg.get_by_label('主题',exact=True).select_option(theme)
                        page.wait_for_function("t=>document.documentElement.dataset.theme===t",arg=theme)
                dlg.get_by_label('主题',exact=True).select_option('light')
                page.screenshot(path=str(proof/'settings-light.png'))
                dlg.get_by_role('button',name='保存设置').click()
                page.locator('dialog[open]').wait_for(state='hidden')
                page.get_by_role('button',name='中二模式',exact=True).click()
                page.get_by_role('button',name='魔导设定',exact=True).wait_for()
                time.sleep(.2)
            else:
                page.get_by_role('button',name='魔导设定',exact=True).wait_for()
                assert page.locator('html').get_attribute('data-theme')=='light'
                assert page.get_by_text('EXPLOSION!!',exact=True).count()>0
                page.get_by_role('button',name='中二模式',exact=True).click()
                page.get_by_role('button',name='系统设置',exact=True).wait_for()
                endpoint=page.evaluate("window.__TAURI_INTERNALS__.invoke('get_engine_url')")
                reply=page.request.post(endpoint+'/api/workspace/upload',data={'path':str(fixture)})
                assert reply.ok,reply.text()
                page.reload()
                page.get_by_text('io.megumin.fixture',exact=True).first.wait_for()
                page.get_by_role('button',name='一键全量分析',exact=True).first.click()
                page.get_by_text('分析完成',exact=True).first.wait_for()
                page.get_by_role('button',name='静态反编译',exact=True).click()
                page.screenshot(path=str(proof/'static.png'))
                print('WebView2',br.version,page.title(),page.viewport_size,'settings persisted across two desktop launches, real signed multidex APK, full analysis and static viewer',flush=True)
                if phase!='A':
                    page.keyboard.press('Control+Shift+F')
                    search=page.get_by_role('dialog',name='全局搜索')
                    search.get_by_label('搜索表达式').fill('getInstance')
                    search.get_by_role('button',name='打开位置').wait_for()
                    search.get_by_role('button',name='打开位置').click(timeout=15000)
                    page.locator('.source-text').first.wait_for()
                    page.locator('.source-link').filter(has_text='audit').first.click()
                    page.keyboard.press('n')
                    page.get_by_label('重命名符号').fill('VerifiedAudit')
                    page.get_by_role('button',name='保存',exact=True).click()
                    page.locator('.source-link').filter(has_text='VerifiedAudit').first.wait_for()
                    page.screenshot(path=str(proof/'static.png'),animations='disabled')
                    page.keyboard.press('x')
                    page.locator('.reference-pane').wait_for()
                    print('JADX workflow: global search -> Java line -> persistent method alias -> Find Usage',flush=True)

                    if phase=='D':
                        page.get_by_role('button',name='CFG',exact=True).click()
                        page.get_by_role('navigation',name='基本块').get_by_role('button').first.wait_for()
                        assert 'return' in page.locator('.cfg-ops').inner_text()
                        page.screenshot(path=str(proof/'cfg.png'),animations='disabled')
                        page.get_by_role('button',name='定位方法声明').click()
                    if phase in ('C','D'):
                        import http.server, http.client, threading
                        page.keyboard.press('Control+,')
                        dlg=page.get_by_role('dialog');dlg.get_by_role('button',name='智能体',exact=False).click()
                        dlg.get_by_label('操作权限',exact=False).select_option('interactive')
                        dlg.get_by_role('button',name='保存设置').click();dlg.wait_for(state='hidden')
                        page.get_by_role('button',name='动态分析',exact=True).click()
                        page.get_by_role('button',name='三栏审计').click()
                        page.locator('.audit-pane').nth(2).wait_for()
                        assert page.locator('.audit-pane').count()==3
                        bar=page.locator('.dynamic-panes').get_by_role('separator').first
                        bar.focus();bar.press('ArrowRight')
                        if phase=='D':
                            box=bar.bounding_box();assert box is not None
                            x,y=box['x']+box['width']/2,box['y']+box['height']/2
                            page.mouse.move(x,y);page.mouse.down();page.mouse.move(x+35,y,steps=6);page.mouse.up()
                            page.wait_for_function("() => document.querySelector('.dynamic-panes [role=separator]').getAttribute('aria-valuenow')!=='33'")
                        page.get_by_role('button',name='启动抓包').click()
                        try:page.get_by_role('button',name='停止抓包').wait_for(timeout=8000)
                        except Exception:
                            print(page.locator('.dynamic-workbench').inner_text(),flush=True);raise
                        port=page.request.get(endpoint+'/api/traffic/status').json()['port']
                        class Echo(http.server.BaseHTTPRequestHandler):
                            def do_GET(self):
                                self.send_response(200);self.end_headers();self.wfile.write(b'webview2-audit')
                            def log_message(self,*args): pass
                        srv=http.server.HTTPServer(('127.0.0.1',0),Echo)
                        threading.Thread(target=srv.handle_request,daemon=True).start()
                        conn=http.client.HTTPConnection('127.0.0.1',port,timeout=5)
                        conn.request('GET','http://127.0.0.1:'+str(srv.server_port)+'/webview2-audit')
                        assert conn.getresponse().read()==b'webview2-audit';srv.server_close();conn.close()
                        page.get_by_role('button',name='GET',exact=False).filter(has_text='webview2-audit').click()
                        page.locator('.flow-detail').filter(has_text='webview2-audit').first.wait_for()
                        page.screenshot(path=str(proof/'dynamic.png'),animations='disabled')
                        page.get_by_role('button',name='停止抓包').click();page.get_by_role('button',name='启动抓包').wait_for()
                        print('Native dynamic UI: three resizable panes and live HTTP exchange, response body, stop',flush=True)

                    if phase=='D':
                        page.keyboard.press('Control+,')
                        dlg=page.get_by_role('dialog')
                        dlg.get_by_role('button',name='模拟器与运行环境').click()
                        dlg.get_by_role('button',name='保存并检测模拟器').click()
                        dlg.locator('.sandbox-result').filter(has_text='已发现').wait_for(timeout=30000)
                        dlg.get_by_role('button',name='检查虚拟化与磁盘').click()
                        dlg.locator('.sandbox-result').filter(has_text='freeBytes').wait_for()
                        page.screenshot(path=str(proof/'sandbox-settings.png'),animations='disabled')
                        print('Packaged desktop: native emulator discovery and host self-check',flush=True)
            assert not errors,errors
        finally:
            br.close()
            if proc.poll() is None:proc.terminate()
            proc.wait(timeout=10)
print('PASS',phase,flush=True)
