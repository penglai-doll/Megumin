import {useEffect,useMemo,useState} from 'react';
import {ChevronRight,ChevronDown,Folder,FileCode,Braces,Box,Bookmark,FileText,Shield,Copy,EyeOff,Eye,Sparkles,Search,ArrowUpRight} from 'lucide-react';
import type {Annotation,ClassDetail,WorkspaceSnapshot} from '../types/protocol';
import {usePrefs} from '../settings';
import {VirtualList} from './VirtualList';
import {useContextMenu, type ContextMenuEntry} from './ContextMenu';
export function matchesExcluded(name:string,patterns:string[]){return patterns.some(p=>{const base=p.replace(/\.\*$/,'');return !!base&&(name===base||name.startsWith(base+'.'))})}
type Row={key:string;label:string;depth:number;kind:string;group?:boolean;disabled?:boolean;open?:()=>void;menu?:(e:React.MouseEvent)=>void;hint?:string};
export function ProjectTree({ws,notes,navigate,file,signature,notify,onAskAi}:{ws:WorkspaceSnapshot;notes:Annotation[];navigate:(c:string,line?:number,symbol?:string)=>void;file:(p:string)=>void;signature:()=>void;notify:(s:string)=>void;onAskAi?:(prompt:string)=>void}){
  const {client,settings,save}=usePrefs();
  const ctxMenu = useContextMenu();
  const [expanded,setExpanded]=useState(new Set(['sources'])),[details,setDetails]=useState<Record<string,ClassDetail>>({});
  const [show,setShow]=useState(false),[filter,setFilter]=useState('');
  useEffect(()=>{setDetails({});setExpanded(new Set(['sources']))},[ws.id]);
  const grouped=useMemo(()=>{const map=new Map<string,typeof ws.classes>();for(const c of ws.classes){const group=map.get(c.packageName)||[];group.push(c);map.set(c.packageName,group)}return [...map].sort(([a],[b])=>a.localeCompare(b))},[ws.classes]);
  const rows:Row[]=[];
  function toggle(key:string){setExpanded(prev=>{const n=new Set(prev);if(n.has(key))n.delete(key);else n.add(key);return n})}
  const group=(key:string,label:string,kind:string,depth=0,other?:()=>void)=>{rows.push({key,label,kind,depth,group:true,open:()=>{toggle(key);other?.()}});return expanded.has(key)};
  const leaf=(key:string,label:string,kind:string,depth:number,open:()=>void,hint?:string,menu?:(e:React.MouseEvent)=>void)=>rows.push({key,label,kind,depth,open,hint,menu});
  const alias=(id:string)=>notes.find(n=>n.kind==='rename'&&n.symbol===id)?.text;
  if(group('sources','源代码 ('+ws.classes.length+')','source')){
    for(const [pkg,classes] of grouped){
      const excluded=matchesExcluded(pkg,settings.plugins.excludedPackages);if(!show&&excluded)continue;
      const filtered=classes.filter(c=>c.className.toLowerCase().includes(filter.toLowerCase()));if(!filtered.length)continue;
      const pk='pkg:'+pkg;
      const isExcludedExact = settings.plugins.excludedPackages.includes(pkg+'.*');
      rows.push({
        key:pk,label:pkg||'默认包',kind:'package',depth:1,group:true,disabled:excluded,open:()=>toggle(pk),
        menu:(e)=>{
          const items: ContextMenuEntry[] = [
            { id:'toggle-expand', label: expanded.has(pk) ? '折叠此包' : '展开此包', icon:<Folder size={13}/>, onSelect:()=>toggle(pk) },
            { id:'copy-pkg', label:'复制包名', icon:<Copy size={13}/>, disabled:!pkg, onSelect:()=>ctxMenu.copyText(pkg) },
            { type:'separator', id:'sep-pkg' },
            {
              id:'exclude-pkg',
              label: isExcludedExact ? `取消排除包 (${pkg})` : `排除第三方包 (${pkg})`,
              icon: isExcludedExact ? <Eye size={13}/> : <EyeOff size={13}/>,
              disabled: !pkg,
              onSelect:()=>{
                const p=pkg+'.*';
                const old=settings.plugins.excludedPackages;
                void save({...settings,plugins:{...settings.plugins,excludedPackages:old.includes(p)?old.filter(v=>v!==p):[...old,p]}}).catch(err=>notify(String(err)));
              }
            },
          ];
          ctxMenu.open(e, items, pkg || '默认包');
        }
      });
      if(!expanded.has(pk)&&!filter)continue;
      const names=new Set(filtered.map(c=>c.className)),children=new Map<string,typeof filtered>();
      for(const c of filtered){const i=c.className.lastIndexOf('$');const parent=i>=0&&names.has(c.className.slice(0,i))?c.className.slice(0,i):'';const list=children.get(parent)||[];list.push(c);children.set(parent,list)}
      function addClass(c:typeof filtered[number],depth:number){
        const name=c.className;const detail=details[name];
        const openCls=()=>{toggle(name);navigate(name);if(!detail)void client.getClassDetail(name).then(d=>{if(d)setDetails(prev=>({...prev,[name]:d}))}).catch(e=>notify(String(e)))};
        rows.push({
          key:name,label:alias(name)||c.simpleName,kind:'class',depth,group:true,open:openCls,
          menu:(e)=>{
            const items: ContextMenuEntry[] = [
              { id:'open-cls', label:'打开类源码', icon:<ArrowUpRight size={13}/>, onSelect:()=>navigate(name) },
              { id:'copy-cls', label:'复制完整类名', icon:<Copy size={13}/>, onSelect:()=>ctxMenu.copyText(name) },
              ...(onAskAi ? [
                { type:'separator' as const, id:'sep-cls-ai' },
                { id:'ai-cls', label:'让豆之助分析此类', icon:<Sparkles size={13}/>, accent:true, onSelect:()=>onAskAi(`请分析类 ${name} 的核心逻辑、潜在风险及关键外部调用`) },
              ] : []),
            ];
            ctxMenu.open(e, items, c.simpleName);
          }
        });
        const opened = expanded.has(name);
        if(!opened)return;
        for(const child of children.get(name)||[])addClass(child,depth+1);
        for(const f of detail?.fields||[]){const id=name+'.'+f.name+':'+(f.descriptor||f.fieldType);leaf(id,(alias(id)||f.name)+' · '+f.fieldType,'field',depth+1,()=>navigate(name,detail?.symbolSpans?.find(s=>s.target===id)?.line,id),f.accessFlags.join(' '), (e)=>ctxMenu.open(e,[
          { id:'open-fld', label:'定位字段定义', icon:<ArrowUpRight size={13}/>, onSelect:()=>navigate(name,detail?.symbolSpans?.find(s=>s.target===id)?.line,id) },
          { id:'copy-fld', label:'复制字段符号', icon:<Copy size={13}/>, onSelect:()=>ctxMenu.copyText(id) },
        ], f.name))}
        for(const m of detail?.methods||[]){const id=name+'.'+m.name+m.signature;leaf(id,(alias(id)||m.name)+m.signature,'method',depth+1,()=>navigate(name,m.lineStart,id),m.accessFlags.join(' '), (e)=>ctxMenu.open(e,[
          { id:'open-mth', label:'跳转到方法定义', icon:<ArrowUpRight size={13}/>, onSelect:()=>navigate(name,m.lineStart,id) },
          { id:'copy-mth', label:'复制方法签名', icon:<Copy size={13}/>, onSelect:()=>ctxMenu.copyText(id) },
          ...(onAskAi ? [
            { type:'separator' as const, id:'sep-mth-ai' },
            { id:'ai-mth', label:'让豆之助解释此方法', icon:<Sparkles size={13}/>, accent:true, onSelect:()=>onAskAi(`请解释方法 ${id} 的实现逻辑、参数用途与潜在风险`) },
          ] : []),
        ], m.name + '()'))}
      }
      for(const c of children.get('')||[])addClass(c,2);
    }
  }
  if(!/\.dex$/i.test(ws.fileName)&&group('resources','资源与原生库','resource')){
    const files=ws.files.filter(f=>!['dex','signature'].includes(f.kind));
    for(const name of ['AndroidManifest.xml','resources.arsc'])if(files.some(f=>f.path===name))leaf(name,name,'file',1,()=>file(name),undefined,(e)=>ctxMenu.open(e,[
      { id:'open-f', label:'打开查看', icon:<Search size={13}/>, onSelect:()=>file(name) },
      { id:'copy-f', label:'复制路径', icon:<Copy size={13}/>, onSelect:()=>ctxMenu.copyText(name) },
    ], name));
    for(const prefix of [...new Set(files.filter(f=>f.path.includes('/')).map(f=>f.path.split('/')[0]))].sort()){
      if(group('dir:'+prefix,prefix+'/','package',1))for(const f of files.filter(f=>f.path.startsWith(prefix+'/')))leaf(f.path,f.path.slice(prefix.length+1),'file',2,()=>file(f.path),undefined,(e)=>ctxMenu.open(e,[
        { id:'open-rf', label:f.path.endsWith('.so')?'反汇编 / 反编译原生库':'打开资源文件', icon:<ArrowUpRight size={13}/>, onSelect:()=>file(f.path) },
        { id:'copy-rf', label:'复制包内路径', icon:<Copy size={13}/>, onSelect:()=>ctxMenu.copyText(f.path) },
      ], f.path.split('/').pop()));
    }
  }
  if(!/\.dex$/i.test(ws.fileName)&&group('signature','APK 签名与摘要','signature'))leaf('cert','证书与 SHA-256','file',1,signature);
  if(group('notes','审计告警与书签','bookmark')){
    for(const f of ws.findings)leaf(f.id,f.title,'file',1,()=>f.location.className?navigate(f.location.className,f.location.line):file(f.location.file));
    for(const n of notes.filter(v=>v.kind==='bookmark'))leaf(n.className+n.line,n.text||n.className+' · L'+n.line,'bookmark',1,()=>navigate(n.className,n.line,n.symbol));
  }
  return <aside className="browser-tree"><div className="workspace-toolbar"><strong>项目</strong><input className="field-input" placeholder="筛选类" aria-label="筛选类" value={filter} onChange={e=>setFilter(e.target.value)}/></div>
    <label className="small-check"><input type="checkbox" checked={show} onChange={e=>setShow(e.target.checked)}/>显示已排除包</label>
    <VirtualList rows={rows} label="项目导航树" height={29} render={r=>{const Icon=({source:Braces,package:Folder,class:Box,method:Braces,field:FileText,signature:Shield,bookmark:Bookmark})[r.kind as 'source']||FileCode;return <button className={'tree-row '+(r.disabled?'dim':'')} style={{paddingLeft:9+r.depth*13}} title={r.hint||r.label} onClick={r.open} onContextMenu={r.menu?e=>r.menu?.(e):undefined}>
      {r.group?(expanded.has(r.key)?<ChevronDown size={12}/>:<ChevronRight size={12}/>):<span style={{width:12}}/>}<Icon size={14}/><span>{r.label}</span></button>}}/>
  </aside>;
}
