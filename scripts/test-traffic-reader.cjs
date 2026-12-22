// Run against a local Vite dev server, e.g.
// NODE_PATH=<playwright modules> node scripts/test-traffic-reader.cjs http://127.0.0.1:5173 <screenshots-dir>
// Only replaces the dev entry point. The real workbench, Dockview, virtual list,
// selection, request loading and inspector all run against this in-memory client.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const url = new URL(process.argv[2] || 'http://127.0.0.1:5173');
assert.equal(url.protocol, 'http:');
assert.ok(['localhost', '127.0.0.1'].includes(url.hostname));
const output = process.argv[3];
if (output) fs.mkdirSync(output, { recursive: true });

const harness = `
import { DynamicWorkbench } from '/src/views/DynamicWorkbench.tsx';
import { SettingsProvider } from '/src/settings.tsx';
import { ContextMenuProvider } from '/src/components/ContextMenu.tsx';
const flows = Array.from({length: 90}, (_, i) => ({
  id: String(i), method: 'GET', status: i === 4 ? 204 : 200, host: 'orders.example',
  path: '/orders/' + i, url: 'https://orders.example/orders/' + i,
  mime: 'application/json', protocol: 'https', waitMs: 30 + i
}));
const empty = { text: '', bytes: 0, base64: '', truncated: false };
window.delays = {};
window.allowRetry = false;
window.failList = true;
window.calls = [];
const client = {
  isLive: true, baseUrl: location.origin,
  connectWebSocket: () => () => {},
  requestJson: async () => ({}),
  getClassDetail: async () => ({className: 'Example', javaSource: 'class Example {}'}),
  async invokeTool(name, args) {
    window.calls.push(name);
    const ok = data => ({ ok: true, data });
    if (name === 'emulator.detect') return ok({ profiles: [] });
    if (name === 'emulator.check_env') return ok({ checks: [{id: 'fixture', label: 'Fixture', status: 'unverified'}] });
    if (name === 'traffic.status') return ok({ active: false });
    if (name === 'traffic.list_flows') {
      if (window.failList) throw Error('Synthetic list error');
      return ok(flows);
    }
    if (name === 'synergy.correlate_flow' && window.noLinks) throw Error('Plugin disabled');
    if (name === 'synergy.correlate_flow') return ok([{ flowId: '0', eventId: 'e', className: 'Example' }]);
    if (name === 'traffic.diagnose') return ok({});
    if (name !== 'traffic.get_flow') throw Error('Unexpected action: ' + name);
    const i = Number(args.id);
    await new Promise(resolve => setTimeout(resolve, window.delays[i] || 10));
    if (i === 2 && !window.allowRetry) throw Error('Synthetic detail error');
    const text = JSON.stringify({
      id: 'ORDER-' + i, customer: 'Example', price: 20 + i, paid: i % 2 === 0,
      items: Array.from({length: 60}, (_, j) => ({ product: 'item ' + j, quantity: j + 1 })),
      orderStatus: i % 2 === 0 ? 'Ready' : 'Delivered', notes: [null, 'line 1', 'line 2']
    }).replace('null', '9223372036854775807');
    return ok({
      ...flows[i], id: i === 3 ? '99' : String(i),
      requestHeaders: [{ name: 'X-Request', value: 'REQ-' + i }],
      responseHeaders: [{ name: 'X-Response', value: 'RES-' + i }],
      requestBody: empty,
      responseBody: i === 4 ? empty : i === 6 ? { base64: '*', bytes: 12, text: null }
        : { text, bytes: text.length, base64: btoa(text), truncated: false, textTruncated: i === 5 }
    });
  }
};
const noop = () => {};
const p = { workspaceId: 'fixture', workspace: { sha256: 'fixture', classes: [], manifest: {components: []} },
  pkg:'', devices:[], processes:[], probes:[], session:null, events:[], selectedDevice:'',
  selectDevice:noop, refresh:noop, setSession:noop, draft:null, source:null,
  jump:noop, ask:noop, openSettings:noop };
const el = React.createElement;
ReactDOM.createRoot(document.getElementById('root')).render(el(React.StrictMode, {},
  el(SettingsProvider, { client }, el(ContextMenuProvider, {actions:{}}, el(DynamicWorkbench, p)))));
`;

async function run() {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.stack || String(e)));
  page.on('console', msg => { if (['warning', 'error'].includes(msg.type())) errors.push(msg.text()); });
  await page.route('**/*', async route => {
    const target = new URL(route.request().url());
    if (target.origin !== url.origin || /^\/(api|ws|mcp)(\/|$)/.test(target.pathname)) {
      errors.push('Unexpected network request: ' + target.pathname);
      return route.abort();
    }
    if (target.pathname !== '/src/main.tsx') return route.continue();
    const response = await route.fetch();
    const text = await response.text();
    const imports = text.split('ReactDOM.createRoot(')[0].replace(/^import App from .*$/m, '');
    return route.fulfill({ response, body: imports + harness });
  });
  const app = page.locator('.traffic-studio:visible').first();
  const row = i => app.locator('.flow-row').filter({hasText: new RegExp('/orders/' + i + '(?!\\d)')}).first();
  const body = app.locator('.flow-detail');
  const button = name => app.getByRole('button', { name, exact: true });
  const snapshot = async name => {
    if (output) await app.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
  };
  try {
    await page.goto(url.href);
    assert.equal(page.url(), url.href);
    assert.match(await page.title(), /MEGUMIN/);
    await app.waitFor();
    await app.getByText('Synthetic list error').waitFor();
    await page.evaluate(() => { window.failList = false; });
    await button('重试').click();
    await row(0).waitFor();
    await page.evaluate(() => { window.delays[0] = 650; });
    await row(0).click();
    await app.getByText('正在读取请求详情…').waitFor();
    await row(1).click();
    await app.getByText(/ORDER-1/).waitFor();
    await page.waitForTimeout(700);
    assert.match(await body.innerText(), /ORDER-1/);
    assert.match(await body.innerText(), /9223372036854775807/);
    assert.equal(await button('查看源码').count(), 0);
    await page.evaluate(() => { window.delays = { 2: 600 }; });
    await row(2).click();
    await app.getByText('正在读取请求详情…').waitFor();
    assert.equal(await body.count(), 0);
    await row(1).click();
    await page.waitForTimeout(650);
    assert.match(await body.innerText(), /ORDER-1/);
    await page.evaluate(() => { window.delays = {}; });
    await row(2).click();
    await app.getByText('Synthetic detail error').waitFor();
    await page.evaluate(() => { window.allowRetry = true; });
    await button('重新加载').click();
    await app.getByText(/ORDER-2/).waitFor();
    await row(3).click();
    await app.getByText(/记录标识不匹配/).waitFor();
    await row(4).click();
    await app.getByText(/没有正文/).waitFor();
    await row(5).click();
    await app.getByText(/预览已截断/).waitFor();
    await row(6).click();
    await app.getByText(/无法解码/).waitFor();
    await row(0).click();
    await button('查看源码').waitFor();
    await body.evaluate(el => { el.scrollTop = 880; });
    await page.waitForTimeout(100);
    await button('请求').click();
    await app.getByRole('button', { name: /头部/ }).click();
    await button('下一条请求').click();
    await app.getByText('REQ-1').waitFor();
    await button('上一条请求').click();
    await app.getByText('REQ-0').waitFor();
    await button('响应').click();
    await button('正文').click();
    assert.ok(Math.abs(await body.evaluate(el => el.scrollTop) - 880) < 3);
    await button('查找正文').click();
    await app.getByLabel('正文查找词').fill('orderStatus');
    await button('下一条请求').click();
    await body.locator('mark').waitFor();
    assert.equal(await body.locator('mark').innerText(), 'orderStatus');
    assert.match(await body.innerText(), /Delivered/);
    const separator = app.getByRole('separator', { name: '请求列表宽度' });
    const before = Number(await separator.getAttribute('aria-valuenow'));
    await separator.press('ArrowRight');
    assert.equal(Number(await separator.getAttribute('aria-valuenow')), before + 2);
    const rect = await separator.boundingBox();
    await page.mouse.move(rect.x + 4, rect.y + 20);
    await page.mouse.down();
    await page.mouse.move(rect.x - 55, rect.y + 20, { steps: 4 });
    await page.mouse.up();
    assert.ok(Number(await separator.getAttribute('aria-valuenow')) < before);
    await snapshot('reader-wide');
    await button('专注阅读').click();
    assert.equal(await row(1).isVisible(), false);
    await button('恢复分栏').click();
    await button('关闭查找').click();
    await button('返回请求列表').click();
    await button('域名树').click();
    await app.getByRole('complementary', { name: '请求域名树' }).waitFor();
    await button('关闭域名树').click();
    const list = app.locator('.virtual-list');
    await list.evaluate(el => { el.scrollTop = 1400; });
    await page.waitForTimeout(100);
    const previous = await list.evaluate(el => el.scrollTop);
    assert.ok(previous > 1000);
    await page.setViewportSize({ width: 790, height: 580 });
    await page.waitForTimeout(200);
    await row(34).click();
    await body.waitFor();
    assert.equal(await row(34).isVisible(), false);
    assert.match(await body.innerText(), /ORDER-34/);
    await snapshot('reader-narrow');
    await button('返回请求列表').click();
    assert.ok(Math.abs(await list.evaluate(el => el.scrollTop) - previous) < 3);
    await app.getByLabel('筛选主机或路径').fill('/orders/34');
    await row(34).click();
    await button('下一条请求').waitFor();
    assert.ok(await button('下一条请求').isDisabled());
    await button('返回请求列表').click();
    assert.equal(await app.getByLabel('筛选主机或路径').inputValue(), '/orders/34');
    await button('清空搜索').click();
    await list.evaluate(el => { el.scrollTop = el.scrollHeight; });
    await row(89).waitFor();
    const bottom = await list.evaluate(el => el.scrollTop);
    await row(89).click();
    await body.waitFor();
    await button('返回请求列表').click();
    assert.ok(Math.abs(await list.evaluate(el => el.scrollTop) - bottom) < 3, 'Last row offset changed');
    await list.evaluate(el => { el.scrollTop = 0; });
    await app.evaluate(el => Object.assign(el.style, { width: '320px', height: '252px' }));
    await row(0).click();
    await body.waitFor();
    await button('查找正文').click();
    await app.getByLabel('正文查找词').fill('customer');
    await snapshot('reader-small');
    const overflow = await app.locator('.traffic-reader, .traffic-reader-nav, .flow-tabs, .flow-find').evaluateAll(
      els => els.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    assert.deepEqual(overflow, []);
    await button('关闭查找').click();
    await app.getByLabel('正文显示方式').selectOption('hex');
    assert.match(await body.innerText(), /0000 +7b/);
    await app.getByLabel('正文显示方式').selectOption('proto');
    assert.ok((await body.innerText()).length > 0);
    await app.getByLabel('正文显示方式').selectOption('text');
    assert.match(await body.innerText(), /ORDER-0/);
    await button('返回请求列表').click();
    await page.evaluate(() => { window.noLinks = true; });
    await button('更多抓包操作与配置').click();
    await app.getByText('显示全部工作区流量').click();
    await row(0).waitFor();
    assert.equal(await body.count(), 0);
    await app.getByText(/源码关联暂不可用/).waitFor();
    await row(0).click();
    await body.waitFor();
    assert.equal(await button('查看源码').count(), 0);
    await button('返回请求列表').click();
    await page.evaluate(() => { window.noLinks = false; });
    await button('重试关联').click();
    await app.getByText(/源码关联暂不可用/).waitFor({ state: 'hidden' });
    await row(0).click();
    await button('查看源码').waitFor();
    assert.equal(await page.locator('vite-error-overlay').count(), 0);
    const calls = await page.evaluate(() => [...new Set(window.calls)]);
    assert.deepEqual(calls.filter(k => !['emulator.detect','emulator.check_env','traffic.status','traffic.diagnose','traffic.list_flows','traffic.get_flow','synergy.correlate_flow'].includes(k)), []);
    assert.deepEqual(errors, []);
    console.log('PASS', { title: await page.title(), url: page.url(), calls, errors });
  } catch (err) {
    console.error(err.message, errors);
    console.error((await page.locator('body').innerText()).slice(0, 1200));
    if (output) await page.screenshot({ path: path.join(output, 'failure.png') });
    throw err;
  } finally {
    await browser.close();
  }
}
run().catch(err => { console.error(err); process.exitCode = 1; });
