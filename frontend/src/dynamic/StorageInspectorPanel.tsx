import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Database, Folder, FolderOpen } from 'lucide-react';
import { download, useObservation } from './controls';
import './diagnostics.css';

type Branch = { children: Map<string, Branch>; count: number };

function folders(paths: string[]) {
  const root: Branch = { children: new Map(), count: 0 };
  for (const path of paths) {
    let node = root;
    node.count++;
    for (const part of path.split('/').slice(0, -1)) {
      let child = node.children.get(part);
      if (!child) {
        child = { children: new Map(), count: 0 };
        node.children.set(part, child);
      }
      child.count++;
      node = child;
    }
  }
  return root;
}

function DirectoryBranch({
  node,
  prefix,
  folder,
  select,
}: {
  node: Branch;
  prefix: string;
  folder: string;
  select: (path: string) => void;
}) {
  return (
    <>
      {Array.from(node.children.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, child]) => {
          const path = prefix + name + '/';
          const item = (
            <button
              type="button"
              className="raw-btn"
              aria-pressed={folder === path}
              onClick={() => select(path)}
            >
              {folder === path ? (
                <FolderOpen size={13} style={{ color: 'var(--accent)' }} />
              ) : (
                <Folder size={13} style={{ color: 'var(--dim)' }} />
              )}
              <span>{name}</span>
              <small>{child.count}</small>
            </button>
          );
          return child.children.size ? (
            <details key={path}>
              <summary>{item}</summary>
              <DirectoryBranch
                node={child}
                prefix={path}
                folder={folder}
                select={select}
              />
            </details>
          ) : (
            <div key={path}>{item}</div>
          );
        })}
    </>
  );
}

type FileRow = {
  path: string;
  bytes: number;
  mtime: number;
  permissions: string;
};

type Row = Record<string, unknown>;
type Page = { rows: Row[]; columns: string[]; hasMore: boolean };
type Local = { name:string; databaseBase64:string };
type Tab='文件'|'偏好设置'|'SQLite';
const display=(x:unknown)=>x===null?'NULL':typeof x==='object'?JSON.stringify(x):String(x??'');
const emptyPage:Page={rows:[],columns:[],hasMore:false};
export function StorageInspectorPanel({ session,pkg,device,debuggable,onQuickAttach }: {
 session?:string; pkg:string; device:string; debuggable?:boolean; onQuickAttach:()=>void;
}) {
 const call=useObservation();
 const [tab,pick]=useState<Tab>('文件');
 const [files,setFiles]=useState<FileRow[]>([]);
 const [base,baseline]=useState<FileRow[]|null>(null);
 const [folder,selectFolder]=useState('');
 const [loaded,loadedAt]=useState('');
 const [local,setLocal]=useState<Local>();
 const [name,setName]=useState('');
 const [tables,setTables]=useState<string[]>([]);
 const [table,choose]=useState('');
 const [result,setResult]=useState<Page>(emptyPage);
 const [sql,edit]=useState('');
 const [executed,setExecuted]=useState('');
 const [showSql,setShowSql]=useState(false);
 const [page,pageTo]=useState(0);
 const [search,filter]=useState('');
 const [column,selectColumn]=useState('');
 const [selected,selectRow]=useState<Row>();
 const [err,fail]=useState('');
 const [busy,setBusy]=useState(false);
 const [folderOpen,expand]=useState(false);
 const fileInput=useRef<HTMLInputElement>(null);
 const version=useRef(0);
 const prefFiles=files.filter(f=>/^shared_prefs\/[^/]+\.xml$/.test(f.path)).map(f=>f.path.slice(13));
 const dbFiles=files.filter(f=>/^databases\/[^/]+$/.test(f.path)&&!/-wal$|-shm$|-journal$/.test(f.path)).map(f=>f.path.slice(10));
 const run=useCallback(async (task:(current:()=>boolean)=>Promise<void>)=>{
   const ticket=++version.current;
   const current=()=>ticket===version.current;
   setBusy(true);fail('');selectRow(undefined);setResult(emptyPage);
   let timeout:number|undefined;
   try{
     await Promise.race([task(current),new Promise<never>((_,reject)=>{
       timeout=window.setTimeout(()=>reject(new Error('读取超时。请确认应用仍在运行，关闭写入任务后重试。')),15000);
     })]);
   }catch(e){if(current())fail(e instanceof Error?e.message:String(e))}
   finally{window.clearTimeout(timeout);if(current()){version.current++;setBusy(false)}}
 },[]);
 const list=useCallback((previous?:FileRow[])=>run(async current=>{
   const v=await call<{files:FileRow[];sessionId:string}>('sysmon.list_sandbox_files',{sessionId:session});
   if(!current())return;
   if(!Array.isArray(v.files)||v.sessionId!==session)throw Error('文件列表与当前会话不一致');
   baseline(previous||null);setFiles(v.files);loadedAt(new Date().toLocaleTimeString('zh-CN',{hour12:false}));
 }),[session,run,call]);
 useEffect(()=>{
   if(session && debuggable!==false) void list();
   return ()=>{version.current++};
 },[list,session,debuggable]);
 function prefs(file:string){
   setName(file);selectColumn('');
   void run(async current=>{
     const p=await call<{values:Row;changesSinceLastRead?:string[]}>('sysmon.read_shared_prefs',{sessionId:session,name:file});
     if(!current())return;
     const rows=Object.entries(p.values).map(([k,v])=>({键:k,值:v,类型:typeof v,变更:p.changesSinceLastRead?.includes(k)?'已变更':''}));
     setResult({rows,columns:['键','值','类型','变更'],hasMore:false});
   });
 }
 function db(file:string,requested='',query='',nextPage=0,source=local){
   const changed=name!==file;
   if(changed||requested!==table||query!==executed)filter('');
   setName(file);pageTo(nextPage);choose(requested);setExecuted(query);
   if(changed||!requested&&!query){setTables([]);edit('')}
   if(requested!==table||query!==executed||changed)selectColumn('');
   void run(async current=>{
     const request=(args:Row)=>source
       ?call<Page>('sysmon.query_export',{databaseBase64:source.databaseBase64,...args})
       :call<Page>('sysmon.query_sqlite',{name:file,sessionId:session,includeSchema:true,...args});
     let target=requested;
     if(!target&&!query){
       const catalog=await request({});
       if(!current())return;
       const all=catalog.rows.filter(r=>r.type==='table').map(r=>String(r.name));
       setTables(all);
       if(!all.length)return;
       target=all.find(n=>n!=='android_metadata'&&!n.startsWith('sqlite_'))||all[0];
       choose(target);
     }
     const data=await request({...query?{sql:query}:{table:target},page:nextPage});
     if(current())setResult(data);
   });
 }
 function switchTab(next:Tab){
   if(busy)return;
   pick(next);setName('');setTables([]);choose('');edit('');setExecuted('');pageTo(0);
   filter('');selectColumn('');selectRow(undefined);setResult(emptyPage);fail('');
   if(next==='偏好设置'&&prefFiles.length)prefs(prefFiles[0]);
   if(next==='SQLite'&&dbFiles.length)db(dbFiles[0]);
 }
 async function openFile(file:File){
   if(file.size>1048576||!file.size){fail('请导入 1 MiB 以内的非空 SQLite 单文件导出。');return}
   const opened=++version.current;
   const b=new Uint8Array(await file.arrayBuffer());
   if(opened!==version.current)return;
   let text='';
   for(let i=0;i<b.length;i+=16384)text+=String.fromCharCode(...b.subarray(i,i+16384));
   const next={name:file.name,databaseBase64:btoa(text)};
   setLocal(next);filter('');pick('SQLite');selectColumn('');db(file.name,'','',0,next);
 }
 function refresh(){
   if(tab==='SQLite'&&name)db(name,table,executed,page);
   else if(tab==='偏好设置'&&name)prefs(name);
   else{pick('文件');selectFolder('');void list(loaded?files:undefined)}
 }
 const prior=new Map(base?.map(f=>[f.path,f]));
 const next=new Set(files.map(f=>f.path));
 const tree=useMemo(()=>folders([...new Set([...files,...(base||[])].map(f=>f.path))]),[files,base]);
 const data:Row[]=tab==='文件'?[...files.map(f=>({路径:f.path,大小:f.bytes+' B',修改时间:new Date(f.mtime*1000).toLocaleString(),变更:!base?'':!prior.has(f.path)?'新增':prior.get(f.path)?.mtime!==f.mtime||prior.get(f.path)?.bytes!==f.bytes?'修改':''})),
 ...(base||[]).filter(f=>!next.has(f.path)).map(f=>({路径:f.path,大小:f.bytes+' B',修改时间:'',变更:'删除'}))]:result.rows;
 const columns=tab==='文件'?['路径','大小','修改时间','变更']:result.columns;
 const shown=data.filter(r=>(column?display(r[column]):JSON.stringify(r)).toLowerCase().includes(search.toLowerCase())&&(tab!=='文件'||String(r.路径).startsWith(folder)));
 const canRead=!!session&&debuggable!==false;
 const source=local?'本地导入 · '+local.name:session?'已连接进程 · '+pkg:'当前应用 · '+(pkg||'未选择');
 const empty=search?'本页没有匹配记录':tab==='偏好设置'&&!name?'未发现偏好 XML 文件':tab==='SQLite'?!name?'未发现数据库文件':!tables.length?'数据库中没有表':executed?'查询成功，返回 0 行':'这张表有 '+columns.length+' 列，暂时没有行':folder?'此目录下没有文件':'已完成读取，应用没有文件记录';
 return <section className="storage-reader" aria-label="存储浏览器">
  <header><strong>{source}</strong>
    <button type="button" disabled={busy} className="ui-btn sm" onClick={()=>fileInput.current?.click()}>导入 SQLite</button>
    <input hidden ref={fileInput} type="file" accept=".db,.sqlite,.sqlite3" onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void openFile(f).catch(()=>fail('本地文件读取失败'))}}/>
    {local&&<button type="button" disabled={busy} className="ui-btn sm" onClick={()=>{setLocal(undefined);setShowSql(false);switchTab('文件');if(canRead)void list()}}>返回应用</button>}
  </header>
  {!local&&!canRead?<div className="storage-intro">
   <Database size={27}/>
   <h3>{debuggable===false?'当前 APK 未声明可调试':!device?'先选择设备':'读取自有调试应用的存储'}</h3>
   <p>{debuggable===false?'仅安装或运行应用不能授权读取私有数据。请使用自己的可调试版本，或从应用导出 SQLite 文件。':!device?'在设备投屏中启动专属沙箱，安装并启动你的调试应用。':'连接运行中的自有调试应用后，使用 Android 的 run-as 权限读取文件列表、偏好和数据表。'}</p>
   {debuggable!==false&&<button type="button" className="ui-btn primary" onClick={onQuickAttach} disabled={!pkg||!device}>连接并读取存储</button>}
   <p>也可直接导入自有应用导出的完整、未加密 SQLite 单文件（≤ 1 MiB），无需设备。</p>
  </div>:<>
    <div className="storage-line">
    {!local&&(['文件','偏好设置','SQLite'] as Tab[]).map((t,i)=><button type="button" key={t} disabled={busy} className="ui-btn sm" aria-pressed={tab===t} onClick={()=>switchTab(t)}>{t} {loaded?[files.length,prefFiles.length,dbFiles.length][i]:'—'}</button>)}
    <button className="ui-btn sm" type="button" onClick={refresh} disabled={busy}>{busy?'读取中…':tab==='文件'&&loaded?'刷新并对比变更':'刷新'}</button>
    {tab==='文件'&&loaded&&<small>读取于 {loaded}</small>}
    </div>
    {tab==='文件'&&tree.count>0&&<div className="storage-line"><button type="button" className="ui-btn sm" onClick={()=>expand(v=>!v)}>{folderOpen?'收起目录':'选择目录'}</button><span>{folder||'全部文件'}</span></div>}
    {tab==='文件'&&folderOpen&&<nav className="directory-tree" aria-label="沙箱目录"><button className="raw-btn" onClick={()=>{selectFolder('');selectRow(undefined)}}>根目录</button><DirectoryBranch node={tree} prefix="" folder={folder} select={selectFolder}/></nav>}
    {tab!=='文件'&&!local&&<div className="storage-line">{(tab==='SQLite'?dbFiles:prefFiles).map(f=><button type="button" className="ui-btn sm" key={f} disabled={busy} aria-pressed={name===f} onClick={()=>tab==='SQLite'?db(f):prefs(f)}>{f}</button>)}</div>}
    {tab==='SQLite'&&name&&<>
      <div className="storage-line">{tables.map(t=><button type="button" className="ui-btn sm" key={t} disabled={busy} aria-pressed={!executed&&table===t} onClick={()=>{filter('');edit('');db(name,t)}}>{t}</button>)}
        <button type="button" className="ui-btn sm" aria-expanded={showSql} onClick={()=>setShowSql(v=>!v)}>只读 SQL</button></div>
      {showSql&&<form className="storage-line" onSubmit={e=>{e.preventDefault();if(!busy&&sql.trim()){filter('');db(name,'',sql.trim())}}}>
        <input className="ui-input" aria-label="只读查询" value={sql} placeholder={'SELECT * FROM '+(table||'表名')} onChange={e=>edit(e.target.value)}/>
        <button type="submit" className="ui-btn sm primary" disabled={busy||!sql.trim()}>执行查询</button></form>}
    </>}
    {err?<p role="alert" className="ui-alert">{err}</p>:busy?<p role="status">正在读取{tab}，请稍候…</p>:<>
      {!!columns.length&&<div className="storage-line">
        <select className="ui-input" aria-label="选择筛选列" value={column} onChange={e=>{selectColumn(e.target.value);selectRow(undefined)}}><option value="">所有列</option>{columns.map(c=><option key={c}>{c}</option>)}</select>
        <input className="ui-input" aria-label="筛选本页" value={search} onChange={e=>{filter(e.target.value);selectRow(undefined)}} placeholder="筛选本页…"/>
        <span role="status">{shown.length} / {data.length} 行</span>
        {!!shown.length&&<button type="button" className="ui-btn sm" onClick={()=>download('storage.json',JSON.stringify(shown,null,2),'application/json')}>导出本页</button>}
      </div>}
      {selected&&<details open><summary>所选行</summary><pre>{JSON.stringify(selected,null,2)}</pre></details>}
      {!!columns.length&&<div className="record-grid"><table><thead><tr>{columns.map(c=><th key={c}>{c}</th>)}</tr></thead>
       <tbody>{shown.map((r,i)=><tr key={i} tabIndex={0} aria-selected={selected===r||!!selected&&tab==='文件'&&selected.路径===r.路径} onClick={()=>selectRow(r)} onKeyDown={e=>{if(e.key==='Enter')selectRow(r)}}>{columns.map(c=><td key={c}>{display(r[c])}</td>)}</tr>)}</tbody>
      </table></div>}
      {!shown.length&&<p role="status">{empty}</p>}
      {tab==='SQLite'&&name&&(page>0||result.hasMore)&&<div className="storage-line"><button className="ui-btn sm" disabled={!page} onClick={()=>db(name,table,executed,page-1)}>上一页</button>第 {page+1} 页<button className="ui-btn sm" disabled={!result.hasMore} onClick={()=>db(name,table,executed,page+1)}>下一页</button></div>}
    </>}
  </>}
  {err&&!canRead&&!local&&<p role="alert" className="ui-alert">{err}</p>}
 </section>
}
