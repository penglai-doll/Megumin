// NODE_PATH=<playwright modules> node scripts/test-screen-panel.cjs [screenshot directory]
// Bundle the production component in memory. No engine, device or network is needed.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '../frontend');
const input = path.join(root, 'screen-fixture.tsx').replaceAll('\\', '/');
const origin = 'http://screen.invalid';
const output = process.argv[2] && path.resolve(process.argv[2]);

const entry = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {EmulatorScreenPanel} from './src/dynamic/EmulatorScreenPanel';
import {SettingsProvider, usePrefs} from './src/settings';
import './src/index.css';
import './src/workspace.css';
const device = 'emulator-5554';
const noop = () => {};
window.api = [];
const client = {
  baseUrl: location.origin, isLive: true,
  async requestJson(url, options) {
    const args = JSON.parse(options.body);
    window.api.push([url, args]);
    return {deviceId:device, instanceId:args.instanceId, installed:true, launched:true};
  },
  async invokeTool(name, args) {
    window.api.push([name,args]);
    return {ok:true, data:{instanceId:args.instanceId, packageName:'com.example.qa',
      installed:true, processId:window.pid || null}};
  }
};
function Fixture() {
  const {settings, preview} = usePrefs();
  const [props, change] = React.useState({device, workspace:''});
  window.updatePanel = change;
  window.permission = mode => preview({...settings, agent:{...settings.agent, permissionMode:mode}});
  return <EmulatorScreenPanel devices={[{id: device, name:'合成测试'}]}
      choose={noop} refresh={noop} {...props}/>;
}
createRoot(document.getElementById('root')).render(
  <React.StrictMode><SettingsProvider client={client}>
    <Fixture/>
  </SettingsProvider></React.StrictMode>
);`;

function fakeTransport() {
  window.touch = [];
  window.sockets = [];
  window.fallback = false;
  window.confirmCalls = 0;
  window.confirm = () => { window.confirmCalls++; return Promise.resolve(false); };
  window.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    constructor(url) {
      this.url = url;
      window.sockets.push(this);
      setTimeout(() => {
        if (this.readyState !== 1) return;
        if (url.includes('/ws/touch/')) {
          this.onmessage({data: window.fallback ? 'unsupported' : url.includes('instanceId=') ? 'pointer' : 'ready'});
          return;
        }
        const c = document.createElement('canvas');
        c.width = 320;
        c.height = 640;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#142f42';
        ctx.fillRect(0, 0, 320, 640);
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 22px sans-serif';
        ctx.fillText('触控测试 · 合成画面', 35, 70);
        ctx.font = '16px sans-serif';
        for (let i = 0; i < 8; i++) {
          ctx.fillStyle = '#23455b'; ctx.fillRect(35, 145 + i * 58, 250, 42);
          ctx.fillStyle = '#d3e8f5'; ctx.fillText('手势区域 0' + (i + 1), 52, 172 + i * 58);
        }
        const data = atob(c.toDataURL().split(',')[1]);
        const png = Uint8Array.from([4, ...Array.from(data, c => c.charCodeAt(0))]);
        this.onmessage({data: JSON.stringify({type:'meta', mode:'png', width:320, height:640,
          deviceWidth:640, deviceHeight:1280})});
        this.onmessage({data: png.buffer});
      }, 10);
    }
    send(body) {
      window.touch.push(JSON.parse(body));
      setTimeout(() => { if (this.readyState === 1) this.onmessage({data:'ok'}); }, 33);
    }
    close() {
      this.readyState = 3;
      setTimeout(() => this.onclose?.(), 0);
    }
  };
}

async function run() {
  process.chdir(root);
  const {build} = await import(pathToFileURL(path.join(root,'node_modules/vite/dist/node/index.js')));
  const {output: files} = await build({
    root, logLevel:'error',
    plugins: [{
      name:'test-entry', enforce:'pre',
      resolveId(id) { if (id === input) return id; },
      load(id) { if (id === input) return entry; },
    }],
    build:{write:false, cssCodeSplit:false, rollupOptions:{input}},
  });
  const main = files.find(f => f.isEntry);
  const css = files.filter(f => f.fileName.endsWith('.css')).map(f => f.source).join('\n');
  const browser = await chromium.launch({channel: process.env.BROWSER_CHANNEL || 'msedge'});
  const page = await browser.newPage({viewport:{width:430, height:840}});
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('console', m => { if (['warning','error'].includes(m.type())) errors.push(m.text()); });
  page.on('pageerror', e => errors.push(String(e)));
  await page.route('**/*', async route => {
    const u = new URL(route.request().url());
    assert.equal(u.origin, origin);
    if (u.pathname === '/') {
      return route.fulfill({contentType:'text/html', body: `<!doctype html>
        <html><head><meta charset="utf-8"><title>Megumin 投屏验证</title><style>${css}</style></head>
        <body><div id="root"></div><script type="module" src="/${main.fileName}"></script></body></html>`});
    }
    const asset = files.find(f => '/' + f.fileName === u.pathname);
    assert.ok(asset, 'unexpected request ' + u.pathname);
    return route.fulfill({contentType:'application/javascript', body:asset.code});
  });
  await page.addInitScript(fakeTransport);
  const canvas = page.getByLabel('设备实时画面');
  const shot = async name => {
    if (output) await page.screenshot({path:path.join(output, name + '.png'), animations:'disabled'});
  };
  try {
    await page.goto(origin + '/');
    assert.equal(page.url(), origin + '/');
    assert.match(await page.title(), /投屏验证/);
    assert.equal(await page.locator('vite-error-overlay').count(), 0);
    await canvas.waitFor({state:'visible'});
    await page.getByRole('button', {name: '投屏性能详情'}).click();
    await page.getByText('连续触控', {exact:true}).waitFor();
    await page.getByText('PNG 兼容帧').waitFor();
    await shot('screen-synthetic');
    const box = await canvas.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y + 100);
    await page.mouse.down();
    await page.mouse.move(x, y - 100, {steps:16});
    await page.waitForFunction(() => window.touch.some(t => t.phase === 'move'));
    const first = await page.evaluate(() => window.touch[0]);
    assert.equal(first.phase, 'down');
    assert.equal(first.x, 320);
    await page.mouse.up();
    await page.waitForFunction(() => window.touch.at(-1).phase === 'up');
    await page.waitForTimeout(100);
    await page.mouse.down();
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.mouse.up();
    await page.waitForFunction(() => window.touch.at(-1).phase === 'cancel');
    await page.getByTitle(/展开文字输入框/).click();
    const draft = page.locator('input');
    await draft.fill('未发送的草稿');
    await page.evaluate(() => document.getElementById('root').setAttribute('inert',''));
    await page.waitForFunction(() => window.sockets.every(s => s.readyState === 3));
    await page.evaluate(() => {
      window.fallback = true;
      document.getElementById('root').removeAttribute('inert');
    });
    await page.getByText('兼容滑动', {exact:true}).waitFor();
    assert.equal(await draft.inputValue(), '未发送的草稿');
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - 44);
    await page.mouse.up();
    const api = await page.evaluate(() => window.api);
    assert.equal(api.length, 1);
    assert.equal(api[0][0], '/api/dynamic/input');
    assert.equal(api[0][1].action, 'swipe');
    for (const [width, height] of [[240,400], [320,540], [455,820]]) {
      await page.setViewportSize({width, height});
      await page.getByTitle('投屏与模拟器选项').click();
      await page.getByText('PNG 无损截图', {exact:true}).waitFor();
      const geometry = await page.locator('.screen-panel').evaluate(p => [p.clientWidth, p.scrollWidth]);
      assert.ok(geometry[1] <= geometry[0] + 1, JSON.stringify(geometry));
      await shot('screen-menu-' + width);
      await page.keyboard.press('Escape');
    }
    const button = name => page.getByRole('button', {name, exact:true});
    const dialog = page.locator('dialog.screen-confirm[open]');
    const cancel = async () => {
      await dialog.getByRole('button', {name:'取消', exact:true}).click();
      await dialog.waitFor({state:'detached'});
    };
    await page.evaluate(() => window.updatePanel(props => ({...props,sessionActive:true})));
    await button('分段滚动…').click();
    await cancel();
    await button('分段滚动…').click();
    await button('确认开启分段滚动').click();
    await page.getByText('分段滚动', {exact:true}).waitFor();
    await button('关闭分段滚动').click();
    await button('分段滚动…').waitFor();
    const sample = {device:'emulator-5554', workspace:'w1', workspacePackage:'com.example.qa', instanceId:'i1'};
    const change = props => page.evaluate(p => window.updatePanel(p), props);
    const install = async () => {
      await button('安装并启动').click();
      await dialog.waitFor();
      assert.match(await dialog.innerText(), /com\.example\.qa/);
      assert.match(await dialog.innerText(), /emulator-5554/);
      assert.equal(await dialog.locator(':focus').textContent(), '取消');
    };
    await page.evaluate(() => { window.api = []; window.fallback = false; });
    await change(sample);
    await page.getByText('移出或取消会松手，可能触发点击。').waitFor();
    await page.getByText(/ACTION_CANCEL/).waitFor();
    await page.evaluate(() => window.sockets.find(s => s.readyState === 1 && s.url.includes('/ws/touch/')).close());
    await button('重试拖动').click();
    await page.getByText('实时拖动', {exact:true}).waitFor();
    await install();
    await cancel();
    await install();
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'detached'});
    for (const patch of [{workspace:'w2'}, {device:'emulator-5560'}, {instanceId:'i2'}, {externalBusy:true}]) {
      await install();
      await change({...sample, ...patch});
      await dialog.waitFor({state:'detached'});
      await change(sample);
    }
    await install();
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await dialog.waitFor({state:'detached'});
    await install();
    await page.evaluate(() => { document.getElementById('root').inert = true; });
    await dialog.waitFor({state:'detached'});
    await page.evaluate(() => { document.getElementById('root').inert = false; });
    await install();
    await page.evaluate(() => window.permission('safeAudit'));
    await dialog.waitFor({state:'detached'});
    assert.ok(await button('安装并启动').isDisabled());
    await page.evaluate(() => window.permission('interactive'));
    for (const name of ['冷启动专属沙箱…', '关闭当前模拟器']) {
      await page.getByTitle('投屏与模拟器选项').click();
      await button(name).click();
      await cancel();
    }
    await button('更多操作').click();
    for (const name of ['重启应用','强制停止','清除数据']) {
      await button(name).click();
      await dialog.getByText('com.example.qa').waitFor();
      await cancel();
    }
    await install();
    assert.deepEqual(await page.evaluate(() => window.api), []);
    await button('确认安装并启动').evaluate(el => { el.click(); el.click(); });
    await page.getByText('未检测到进程', {exact:true}).waitFor();
    const args = {target:'preset',instanceId:'i1',workspaceId:'w1'};
    assert.deepEqual(await page.evaluate(() => window.api),
      [['/api/dynamic/quick-launch',args],['emulator.sandbox_status',args]]);
    await page.evaluate(() => { window.pid = 4242; });
    await button('刷新运行状态').click();
    await page.getByText('运行中 · PID 4242', {exact:true}).waitFor();
    assert.equal(await page.evaluate(() => window.confirmCalls), 0);
    assert.deepEqual(errors, []);
    console.log('PASS screen: gestures, visibility, fallback, menus, confirmations, stale context, PID refresh');
  } finally {
    await browser.close();
  }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
