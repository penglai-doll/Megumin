// Run against a local production frontend. Uses the offline reader only.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const url = new URL(process.argv[2]);
assert.equal(url.hostname, '127.0.0.1');
url.search = '?sample';
const out = path.resolve(process.argv[3]);
fs.mkdirSync(out, {recursive:true});
const matrix = [[1920,1080,1],[1600,900,1.25],[1920,1080,1.5],[1366,768,1.75],[1280,720,1],[1366,768,1.25]];
async function scenario(browser,[width,height,scale],index) {
  const viewport={width:Math.floor(width/scale),height:Math.floor(height/scale)};
  const context=await browser.newContext({viewport,deviceScaleFactor:scale});
  const p=await context.newPage();
  p.setDefaultTimeout(5000);
  const errors=[];
  const file=name=>path.join(out,name+'.png');
  const shot=async name=>{await p.waitForTimeout(220);await p.screenshot({path:file(name),scale:'css'})};
  p.on('pageerror',e=>errors.push(e.message));
  p.on('console',m=>{if (['warning','error'].includes(m.type())) errors.push(m.text().slice(0,250))});
  await p.route('**/*',route=>{
    const req=new URL(route.request().url());
    if(req.origin===url.origin && !req.pathname.startsWith('/api/')) return route.continue();
    errors.push('Unexpected request '+req.pathname);
    return route.abort();
  });
  const button=name=>p.getByRole('button',{name,exact:true}).first();
  const click=async name=>button(name).click();
  const label=name=>p.getByLabel(name,{exact:true});
  const add=async name=>{
    await click('添加工具');
    await label('搜索工具').fill(name);
    await p.locator('.picker-results button').first().click();
  };
  const layout=async name=>{await click('布局');await click(name);await p.waitForTimeout(100)};
  const reader=p.locator('.flow-detail');
  const fits=async (locator,what)=>{
    await locator.waitFor();
    const box=await locator.boundingBox();
    assert(box && box.x>=-1 && box.y>=-1 && box.x+box.width<=viewport.width+1 && box.y+box.height<=viewport.height+1,what+' '+JSON.stringify(box));
    assert(await locator.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}),what+' obscured');
  };
  try {
    await p.goto(url.href);
    assert.match(await p.title(),/MEGUMIN/);
    await p.locator('.flow-row').first().waitFor();
    assert.equal(await p.locator('vite-error-overlay').count(),0);
    // The launch and error messages share this position. They must shrink the
    // grid, including when the global window has not been resized.
    await p.locator('.dynamic-workbench').evaluate(el=>{
      const status=document.createElement('button');
      status.className='inline-status test-status';
      status.textContent='本地测试提示';
      el.prepend(status);
    });
    await p.waitForTimeout(170);
    const bottom=async locator=>locator.evaluate(el=>el.getBoundingClientRect().bottom);
    assert.ok(await bottom(p.locator('.dynamic-workbench .dv-grid-view').first())<=await bottom(p.locator('.workspace-root'))+1);
    await p.locator('.test-status').evaluate(e=>e.remove());
    await label('筛选主机或路径').fill('catalog');
    await p.locator('.flow-row').first().click();
    await reader.filter({hasText:'"page": 1,'}).waitFor();
    await click('查找正文');
    await label('正文查找词').fill('available');
    assert.match(await reader.innerText(),/"available": false/);
    await click('下一条请求');
    await reader.filter({hasText:'"page": 2,'}).waitFor();
    assert.match(await reader.innerText(),/"available": true/);
    assert.equal(await label('正文查找词').inputValue(),'available');
    await fits(button('查看源码'),'source');
    await fits(button('返回请求列表'),'back');
    if(index===0) await shot('request-comparison');
    await reader.evaluate(e=>e.scrollTop=248);
    await p.waitForTimeout(80);
    await click('查看源码');
    await p.getByText('Java 源码 · ApiClient',{exact:true}).first().waitFor();
    await fits(button('返回动态分析'),'return');
    if(index===1) await shot('source-return');
    await click('返回动态分析');
    assert.equal(await reader.evaluate(e=>e.scrollTop),248);
    assert.equal(await label('筛选主机或路径').inputValue(),'catalog');
    await click('AI 分析助手');
    await p.locator('.assistant-drawer textarea').fill('对照两页的馆藏状态');
    await reader.evaluate(e=>e.scrollTop=0);
    await p.waitForTimeout(100);
    await p.waitForTimeout(180);
    await fits(button('查看源码'),'assistant-open source');
    if(index===3) await shot('narrow-reader');
    await click('关闭分析助手');
    await click('AI 分析助手');
    assert.equal(await p.locator('.assistant-drawer textarea').inputValue(),'对照两页的馆藏状态');
    await click('关闭分析助手');
    await click('返回请求列表');
    await p.locator('.flow-row.selected').waitFor();
    await p.locator('.flow-row.selected').click();
    await reader.filter({hasText:'"page": 2,'}).waitFor();
    await click('添加工具');
    await fits(label('搜索工具'),'tool search');
    const simpleTools=await p.locator('.picker-results button').allTextContents();
    assert.ok(simpleTools.length>10);
    if(index===2) await shot('tool-picker');
    await p.keyboard.press('Escape');
    await click('系统设置');await click('模拟器与运行环境');
    await fits(button('保存设置'),'save');
    await p.getByRole('button',{name:/展开高级设置/}).click();
    await button('刷新检测').scrollIntoViewIfNeeded();await fits(button('刷新检测'),'discovery');
    if(index===3)await shot('narrow-settings');
    await click('取消');
    if (index===2 || index===4) {
      await click('系统设置');
      await label('上手模式').selectOption('expert');
      await label('主题').selectOption(index===2?'light':'contrast');
      await click('保存设置');
      await click('添加工具');
      assert.deepEqual(await p.locator('.picker-results button').allTextContents(),simpleTools);
      await p.keyboard.press('Escape');
      await fits(button('查看源码'),'expert source');
      await shot(index===2?'expert-light':'expert-contrast');
      await p.locator('.dynamic-workbench .dv-default-tab-action').click();
      await layout('双栏');
      assert.equal(await p.locator('.dynamic-workbench .dv-groupview:visible').count(),2);
      await p.waitForTimeout(400);
      await p.reload();
      await p.locator('.dynamic-workbench .dv-groupview:visible').nth(1).waitFor();
      assert.equal(await p.locator('.dynamic-workbench .dv-groupview:visible').count(),2);
    }
    if(index===0||index===3){
      await add('Logcat');await label('搜索日志').fill('first');
      await add('Logcat');await p.locator('input[aria-label="搜索日志"]:visible').last().fill('second');
      const draft=label('Frida JavaScript 脚本编辑器');
      await add('Frida');await draft.fill('// unsaved note');
      await layout('四宫格');assert.equal(await p.locator('.dynamic-workbench .dv-groupview:visible').count(),4);
      if(index===0)await shot('quad');
      await layout('双栏');assert.equal(await p.locator('.dynamic-workbench .dv-groupview:visible').count(),2);
      await layout('专注 / 还原');
      await layout('专注 / 还原');
      await layout('悬浮当前工具');
      assert.equal(await p.locator('.dynamic-workbench .dv-groupview-floating:visible').count(),1);
      await layout('合并为标签');await layout('默认排列');
      await click('插件中心');await click('动态分析');await add('Frida');
      assert.equal(await draft.inputValue(),'// unsaved note');
      assert.deepEqual((await p.locator('input[aria-label="搜索日志"]').evaluateAll(els=>els.map(e=>e.value))).sort(),['first','second']);
      await add('网络请求');
      await reader.filter({hasText:'"page": 2,'}).waitFor();
      assert.equal(await label('正文查找词').inputValue(),'available');
      await click('添加 APK');
      await p.locator('input[type=file]').setInputFiles({name:'second.apk',mimeType:'application/octet-stream',buffer:Buffer.from('synthetic')});
      await p.getByRole('tab',{name:'second',exact:true}).waitFor();await click('动态分析');
      assert.equal(await label('筛选主机或路径').inputValue(),'');
      await p.getByRole('tab',{name:'Crimson Vault',exact:true}).click();
      await add('网络请求');await reader.filter({hasText:'"page": 2,'}).waitFor();
      assert.equal(await label('筛选主机或路径').inputValue(),'catalog');
      await add('Frida');assert.equal(await draft.inputValue(),'// unsaved note');
    }
    assert.deepEqual(errors,[]);
    console.log('PASS',width,height,scale,JSON.stringify(viewport), 'page, content, no overlay, console, comparison, source return, assistant, list, settings', index===0||index===3?'layouts, two logs, draft, sample switch':'');
  }catch(e){
    await shot('error-'+index);
    console.log('FAILED',index,errors,(await p.locator('body').innerText()).slice(0,330));throw e;
  }finally{await context.close()}
}
(async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try{console.log('Edge',browser.version());
 for(const [i,size] of matrix.entries())await scenario(browser,size,i);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
