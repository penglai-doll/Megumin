// Local-only component test. No engine, real app, device or system clipboard is used.
const {chromium}=require('playwright');
const {pathToFileURL}=require('node:url');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../frontend'),input=path.join(root,'storage-fixture.tsx').replaceAll('\\','/');
const origin='http://fixture.invalid', output=process.argv[2]&&path.resolve(process.argv[2]);
const entry=`
import React from 'react';
import {createRoot} from 'react-dom/client';
import {SettingsProvider} from './src/settings';
import {StorageInspectorPanel} from './src/dynamic/StorageInspectorPanel';
import {DeviceChecks} from './src/dynamic/PresetDiagnostics';
import './src/index.css';
import './src/workspace.css';
const client={isLive:true,baseUrl:location.origin,async invokeTool(id,a){
 if(id==='emulator.diagnostic')return a.check==='battery'?{ok:false,summary:'本次实例已变更'}:{ok:true,data:{check:a.check,text:Array.from({length:150},(_,i)=>'中文 第 '+i+' 行').join('\\n')}};
 if(a.sessionId==='slow')return new Promise(resolve=>window.late=()=>resolve({ok:true,data:{files:[{path:'OLD'}],sessionId:'slow'}}));
 if(a.sessionId==='locked')return {ok:false,summary:'数据库正在写入，请稍后再试'};
 if(a.sessionId==='denied')return {ok:false,summary:'Android 未授权调试读取'};
 return {ok:true,data:{sessionId:a.sessionId,files:[]}};
}};
function Fixture(){
 const [session,change]=React.useState('slow');window.selectFixture=change;
 return <div style={{height:500,width:300}}>{session==='checks'?<DeviceChecks instanceId="i" device="d" workspace="w"/>:<StorageInspectorPanel key={session} session={session} pkg={session} device="virtual" debuggable onQuickAttach={()=>{}}/>}</div>
}
createRoot(document.getElementById('root')).render(<SettingsProvider client={client}><Fixture/></SettingsProvider>);
`;
async function run() {
  process.chdir(root);
  const {build} = await import(pathToFileURL(path.join(root,'node_modules/vite/dist/node/index.js')));
  const {output: files} = await build({
    root, logLevel:'error',
    plugins: [{
      name:'storage-entry', enforce:'pre',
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
        <html><head><meta charset="utf-8"><title>Megumin 合成存储状态测试</title><style>${css}</style></head>
        <body><div id="root"></div><script type="module" src="/${main.fileName}"></script></body></html>`});
    }
    const asset = files.find(f => '/' + f.fileName === u.pathname);
    assert.ok(asset, 'unexpected request ' + u.pathname);
    return route.fulfill({contentType:'application/javascript', body:asset.code});
  });
  try{
    await page.goto(origin+'/');
    const has=async (s,timeout=4000)=>page.getByText(s).first().waitFor({timeout});
    const choose=session=>page.evaluate(v=>window.selectFixture(v),session);
    const capture=async name=>{if(output)await page.screenshot({path:path.join(output,name+'.png')})};
    await has(/正在读取文件/);await capture('busy');
    await has(/读取超时/,18500);await capture('timeout');
    await page.evaluate(()=>window.late());await page.waitForTimeout(70);await has(/读取超时/);
    await page.getByRole('button',{name:'刷新'}).click();await has(/正在读取文件/);
    await choose('empty');await has(/没有文件记录/);await page.evaluate(()=>window.late());await page.waitForTimeout(80);assert.ok(!(await page.locator('body').innerText()).includes('OLD'));
    await choose('locked');await has(/正在写入/);await choose('denied');await has(/未授权/);await capture('denied');
    await choose('checks');
    const click=async name=>page.getByRole('button',{name}).click();
    await click('电量与供电');await has(/已变更/);
    await click('系统版本与架构');await has('150 行');
    await page.getByLabel('筛选自检结果').fill('中文 第 14');await has('11 行');await click('下一处');
    await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}}));
    await click('复制结果');await has('已复制');assert.equal(await page.evaluate(()=>window.copied.split('\n').length),11);
    await capture('filtered');assert.deepEqual(errors,[]);
    console.log('PASS synthetic: timeout 15s, retry, late completion, session replacement, empty, busy, denied, 150 Chinese lines, filter, navigation, simulated copy, diagnostic error');
  }finally{await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1});
