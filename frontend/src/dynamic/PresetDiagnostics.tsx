import {useCallback,useEffect,useRef,useState} from 'react';
import {useObservation} from './controls';
import {usePrefs} from '../settings';
import './diagnostics.css';

const states = {
  absent:'未随包提供',missing:'清单已登记，文件缺失',corrupt:'文件校验失败',
  invalid:'清单缺失或损坏',incompatible:'清单版本不匹配',unavailable:'没有预置环境',
  unverified:'文件通过校验，运行未验证'
};
type Status={owned:boolean;instanceId?:string;readySnapshot:boolean;optionalComponents?:{id:string;label:string;state:keyof typeof states}[]};
type Reading = {checks?:Record<string,{visible:string;process:string}>;state?:string;count?:number;instanceId?:string};
const findings:Record<string,string>={seen:'已检出',not_seen:'未检出',unknown:'未确认',denied:'无权查看',error:'读取失败',absent:'未找到',visible:'可访问',empty:'无匹配记录'};
const caption=(state?:string)=>findings[state||'']||'未检测';
type Context={pause:(v:boolean)=>void;device:string;instanceId?:string;locked:boolean;choose:(device:string,generation?:string)=>void};
export function PresetDiagnostics({pause,device,instanceId,locked,choose}:Context){
 const call=useObservation();
 const {settings}=usePrefs();
 const [data,setData]=useState<Status>();
 const [busy,setBusy]=useState('');
 const [err,fail]=useState('');
 const [confirm,ask]=useState<'save'|'load'>();
 const [report,say]=useState('');
 const [observed,show]=useState<Reading[]>([]);
 const epoch=useRef(0);
 const check=useCallback(async()=>{
  const run=++epoch.current;
  show([]);setData(undefined);ask(undefined);
  setBusy('正在核对预置清单…');fail('');
  try{const v=await call<Status>('emulator.sandbox_status',{target:'preset',instanceId,inventory:true});
    if(epoch.current!==run)return;
    setData(v);
    if(device&&v.owned&&instanceId&&instanceId===v.instanceId){
      setBusy('正在读取可见文件、进程和日志计数…');
      const rows=await Promise.allSettled(['status','modules','logs'].map(k=>
        call<Reading>('frameworks.'+k,{deviceId:device,instanceId})));
      if(epoch.current===run)show(rows.map(r=>r.status==='fulfilled'&&r.value?.instanceId===instanceId?r.value:{state:'error'}));
    }
  }
  catch(e){if(epoch.current===run){setData(undefined);fail(String(e))}}
  finally{if(epoch.current===run)setBusy('')}
 },[call,device,instanceId]);
 useEffect(()=>{void check();return ()=>{epoch.current++}},[check]);
 const enabled=!!device&&!!instanceId&&data?.owned&&data.instanceId===instanceId&&settings.agent.permissionMode!=='safeAudit'&&!busy&&!locked;
 async function action(){
   if(!enabled||!confirm)return;
   const op=++epoch.current;
   if(confirm==='load')pause(true);
   ask(undefined);show([]);fail('');say('');setBusy(confirm==='save'?'正在保存来宾磁盘和内存…':'正在重新连接并核对快照标记…');
   try{
     const r=await call<{deviceId?:string;instanceId?:string;result?:string}>('emulator.snapshot',{deviceId:device,instanceId,action:confirm,name:'Megumin-Ready'});
     if(epoch.current!==op)return;
     if(confirm==='load'){
       if(!r.instanceId||r.deviceId!==device||r.result!=='OK')throw Error('恢复结果未确认');
       choose(device,r.instanceId);
       say('快照已恢复，已验证来宾标记和实例。请刷新应用状态。');
     }else{
       await check();say('已保存快照 Megumin-Ready。可在这里手动恢复。');
     }
   }catch(e){if(epoch.current!==op)return;setData(undefined);fail('快照操作未确认。请重新检查状态，必要时重启专属沙箱。'+String(e))}
   finally{pause(false);setBusy('')}
 }
 return <section className="local-diagnostics">
  <div className="storage-line"><strong>专属沙箱与快照</strong><button className="ui-btn sm" disabled={!!busy} onClick={()=>void check()}>重新检查</button></div>
  <p>{data?.owned&&instanceId?'已核验本次实例 · '+device:'请先从投屏启动专属沙箱。'} 普通沙箱支持投屏和授权调试。</p>
  <div className="storage-line"><span>{data?data.readySnapshot?'已找到快照文件':'还没有快照':'快照状态未确认'}</span>
   <button className="ui-btn sm" disabled={!enabled} onClick={()=>ask('save')}>保存快照</button>
   <button className="ui-btn sm" disabled={!enabled||!data?.readySnapshot} onClick={()=>ask('load')}>恢复快照</button></div>
  {locked&&<p>请先结束当前应用会话，再操作快照。</p>}
  {confirm&&<div className="snapshot-question" role="alert">
   <p>{confirm==='save'?'将保存当前实例的磁盘和内存，同名快照会被替换。':'将重启当前实例，并用快照替换后续变更。'}</p>
   <button className="ui-btn sm" disabled={!!busy} onClick={()=>ask(undefined)}>取消</button>
   <button className="ui-btn sm primary" disabled={!enabled} onClick={()=>void action()}>{confirm==='save'?'确认保存':'确认恢复'}</button>
  </div>}
  {(!!busy||!!report)&&<div role="status">{busy||report}</div>}{err&&<div className="ui-alert" role="alert">{err}</div>}
  <strong>高级组件 · 只读检查</strong>
  <p>发行清单说明随包内容。文件或命令可见、发现同名进程，都不能证明功能可用。普通调试和快照不依赖这三项。</p>
  <div className="readings">{data?.optionalComponents?.map(v=>{
    const check=observed[0]?.checks?.[v.id];
    return <article key={v.id}>
      <div className="inventory-row"><b>{v.label}</b><span>{states[v.state]||'未验证'}</span></div>
      <div className="storage-line"><span>{v.id==='lsposed'?'模块目录':v.id==='magisk'?'命令':'文件或命令'} · {caption(check?.visible||observed[0]?.state)}</span>
        <span>进程 · {caption(check?.process||observed[0]?.state)}</span></div>
    </article>
  })}</div>
  <div className="storage-line"><strong>模块目录</strong>{caption(observed[1]?.state)}<small>仅检查可见性</small></div>
  <div className="storage-line"><strong>框架日志</strong>{observed[2]?.state==='records'?observed[2].count+' 条匹配记录':caption(observed[2]?.state)}</div>
  <p>仅统计最近的 Magisk 与 LSPosed 相关标签。没有匹配记录不能证明组件不存在。未检测时请先启动专属沙箱，再点「重新检查」。</p>
  <details><summary>一键配置与高级入口</summary>
   <p>普通专属环境不适用高级配置。保留原有入口供高级自选环境使用，本次不会执行部署或更改权限。</p>
   <div className="storage-line">{['一键配置沙箱','Magisk 模块','LSPosed 作用域'].map(l=><button key={l} className="ui-btn sm" disabled>{l}</button>)}</div>
  </details>
 </section>
}

const items=[
 ['system','系统版本与架构','Android 版本、API 等级和处理器架构。'],
 ['display','屏幕尺寸与密度','来宾像素和显示密度，可能与投屏分辨率不同。'],
 ['battery','电量与供电','level 为电量，scale 为满电刻度。模拟器使用虚拟电池。'],
 ['space','可用存储','查看 /data 分区，Available 或 Avail 为剩余容量。'],
 ['memory','内存概况','MemTotal 为总内存，MemAvailable 为估计可用内存。'],
 ['uptime','运行时长','从系统上次启动起的时长及平均负载。'],
 ['app','当前应用状态','仅检查当前已打开 APK 的安装和主进程状态。']
] as const;
export function DeviceChecks({device,instanceId,workspace}:{device:string;instanceId:string;workspace?:string}){
 const call=useObservation();
 const [key,select]=useState('system');
 const [text,show]=useState('');
 const [err,fail]=useState('');
 const [busy,wait]=useState(false);
 const [query,filter]=useState('');
 const [copied,say]=useState('');
 const [row,focus]=useState(0);
 const item=items.find(i=>i[0]===key)!;
 const lines=text.split('\n').map((line,i)=>({line,i})).filter(v=>v.line.toLowerCase().includes(query.toLowerCase()));
 async function inspect(id:string){
   select(id);wait(true);show('');fail('');filter('');say('');focus(0);
   try{
     const r=await call<{check:string;text:string}>('emulator.diagnostic',{deviceId:device,instanceId,check:id,...(id==='app'?{workspaceId:workspace}:{})});
     if(r.check!==id||!r.text)throw Error('未确认返回内容');
     show(r.text);
   }catch(e){fail(String(e))}finally{wait(false)}
 }
 return <div className="local-diagnostics device-checks">
  <div className="storage-line">{items.map(([id,title,hint])=><button key={id} className="ui-btn sm" disabled={busy||id==='app'&&!workspace} title={hint} aria-pressed={key===id&&!!text} onClick={()=>void inspect(id)}>{title}</button>)}</div>
  <p>{busy?'正在检查…':text?item[2]:'只读自检 · 选择上面的项目查看结果。下方保留原有终端。'}</p>
  {err&&<p role="alert">{err}</p>}
  {text&&<><div className="storage-line"><input className="ui-input" value={query} placeholder="按行筛选…" aria-label="筛选自检结果" onChange={e=>{filter(e.target.value);focus(0)}}/>
   <span>{lines.length} 行</span>
   <button className="ui-btn sm" disabled={!lines.length} onClick={e=>{const n=(row+1)%lines.length;focus(n);e.currentTarget.closest('.device-checks')?.querySelectorAll('pre span')[n]?.scrollIntoView({block:'nearest'})}}>下一处</button>
   <button className="ui-btn sm" disabled={!lines.length} onClick={()=>void navigator.clipboard.writeText(lines.map(v=>v.line).join('\n')).then(()=>say('已复制'),()=>say('复制失败，请手动选中'))}>复制结果</button>
   <button className="ui-btn sm" onClick={()=>show('')}>收起</button>{copied}</div>
   <pre aria-label="诊断输出">{lines.length?lines.map(({line,i},j)=><span key={i} data-current={j===row}>{i+1}　{line}{'\n'}</span>):'没有匹配的行'}</pre></>}
 </div>
}
