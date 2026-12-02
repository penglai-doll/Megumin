import {useEffect,useMemo,useRef,useState} from 'react';
import {ChevronRight,ChevronDown,Folder,FileCode,Braces,Box,Bookmark,FileText,Shield} from 'lucide-react';
import type {Annotation,ClassDetail,WorkspaceSnapshot} from '../types/protocol';
import {usePrefs} from '../settings';
import {VirtualList} from './VirtualList';
export function matchesExcluded(name:string,patterns:string[]){return patterns.some(p=>{const base=p.replace(/\.\*$/,'');return !!base&&(name===base||name.startsWith(base+'.'))})}
type Row={key:string;label:string;depth:number;kind:string;group?:boolean;disabled?:boolean;open?:()=>void;menu?:()=>void;hint?:string};
export function ProjectTree({ws,notes,navigate,file,signature,notify}:{ws:WorkspaceSnapshot;notes:Annotation[];navigate:(c:string,line?:number,symbol?:string)=>void;file:(p:string)=>void;signature:()=>void;notify:(s:string)=>void}){
  const {client,settings,save}=usePrefs();
  const [expanded,setExpanded]=useState(new Set(['sources'])),[details,setDetails]=useState<Record<string,ClassDetail>>({});
  const [show,setShow]=useState(false),[filter,setFilter]=useState(''),[menu,setMenu]=useState('');
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(()=>{setDetails({});setExpanded(new Set(['sources']));setMenu('')},[ws.id]);
  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenu('');
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu('');
    };
    const onBlur = () => setMenu('');
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onBlur);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [menu]);
  const grouped=useMemo(()=>{const map=new Map<string,typeof ws.classes>();for(const c of ws.classes){const group=map.get(c.packageName)||[];group.push(c);map.set(c.packageName,group)}return [...map].sort(([a],[b])=>a.localeCompare(b))},[ws.classes]);
  const rows:Row[]=[];
  function toggle(key:string){setExpanded(prev=>{const n=new Set(prev);if(n.has(key))n.delete(key);else n.add(key);return n})}
  const group=(key:string,label:string,kind:string,depth=0,other?:()=>void)=>{rows.push({key,label,kind,depth,group:true,open:()=>{toggle(key);other?.()}});return expanded.has(key)};
  const leaf=(key:string,label:string,kind:string,depth:number,open:()=>void,hint?:string)=>rows.push({key,label,kind,depth,open,hint});
  const alias=(id:string)=>notes.find(n=>n.kind==='rename'&&n.symbol===id)?.text;
  if(group('sources','源代码 ('+ws.classes.length+')','source')){
    for(const [pkg,classes] of grouped){
      const excluded=matchesExcluded(pkg,settings.plugins.excludedPackages);if(!show&&excluded)continue;
      const filtered=classes.filter(c=>c.className.toLowerCase().includes(filter.toLowerCase()));if(!filtered.length)continue;
      const pk='pkg:'+pkg;
      rows.push({key:pk,label:pkg||'默认包',kind:'package',depth:1,group:true,disabled:excluded,open:()=>toggle(pk),menu:()=>setMenu(pkg)});
      if(!expanded.has(pk)&&!filter)continue;
      const names=new Set(filtered.map(c=>c.className)),children=new Map<string,typeof filtered>();
      for(const c of filtered){const i=c.className.lastIndexOf('$');const parent=i>=0&&names.has(c.className.slice(0,i))?c.className.slice(0,i):'';const list=children.get(parent)||[];list.push(c);children.set(parent,list)}
      function addClass(c:typeof filtered[number],depth:number){
        const name=c.className;const detail=details[name];
        const opened=group(name,alias(name)||c.simpleName,'class',depth,()=>{navigate(name);if(!detail)void client.getClassDetail(name).then(d=>{if(d)setDetails(prev=>({...prev,[name]:d}))}).catch(e=>notify(String(e)))});
        if(!opened)return;
        for(const child of children.get(name)||[])addClass(child,depth+1);
        for(const f of detail?.fields||[]){const id=name+'.'+f.name+':'+(f.descriptor||f.fieldType);leaf(id,(alias(id)||f.name)+' · '+f.fieldType,'field',depth+1,()=>navigate(name,detail?.symbolSpans?.find(s=>s.target===id)?.line,id),f.accessFlags.join(' '))}
        for(const m of detail?.methods||[]){const id=name+'.'+m.name+m.signature;leaf(id,(alias(id)||m.name)+m.signature,'method',depth+1,()=>navigate(name,m.lineStart,id),m.accessFlags.join(' '))}
      }
      for(const c of children.get('')||[])addClass(c,2);
    }
  }
  if(group('resources','资源与原生库','resource')){
    const files=ws.files.filter(f=>!['dex','signature'].includes(f.kind));
    for(const name of ['AndroidManifest.xml','resources.arsc'])if(files.some(f=>f.path===name))leaf(name,name,'file',1,()=>file(name));
    for(const prefix of [...new Set(files.filter(f=>f.path.includes('/')).map(f=>f.path.split('/')[0]))].sort()){
      if(group('dir:'+prefix,prefix+'/','package',1))for(const f of files.filter(f=>f.path.startsWith(prefix+'/')))leaf(f.path,f.path.slice(prefix.length+1),'file',2,()=>file(f.path));
    }
  }
  if(group('signature','APK 签名与摘要','signature'))leaf('cert','证书与 SHA-256','file',1,signature);
  if(group('notes','审计告警与书签','bookmark')){
    for(const f of ws.findings)leaf(f.id,f.title,'file',1,()=>f.location.className?navigate(f.location.className,f.location.line):file(f.location.file));
    for(const n of notes.filter(v=>v.kind==='bookmark'))leaf(n.className+n.line,n.text||n.className+' · L'+n.line,'bookmark',1,()=>navigate(n.className,n.line,n.symbol));
  }
  return <aside className="browser-tree"><div className="workspace-toolbar"><strong>项目</strong><input className="field-input" placeholder="筛选类" aria-label="筛选类" value={filter} onChange={e=>setFilter(e.target.value)}/></div>
    <label className="small-check"><input type="checkbox" checked={show} onChange={e=>setShow(e.target.checked)}/>显示已排除包</label>
    {menu&&<div ref={menuRef} className="context-inline"><button type="button" className="ui-btn sm" onClick={()=>{const p=menu+'.*';const old=settings.plugins.excludedPackages;void save({...settings,plugins:{...settings.plugins,excludedPackages:old.includes(p)?old.filter(v=>v!==p):[...old,p]}}).catch(e=>notify(String(e)));setMenu('')}}>{settings.plugins.excludedPackages.includes(menu+'.*')?'取消排除':'排除包'} {menu}</button><button type="button" className="ui-btn sm ghost" aria-label="关闭菜单" onClick={()=>setMenu('')}>×</button></div>}
    <VirtualList rows={rows} label="项目导航树" height={29} render={r=>{const Icon=({source:Braces,package:Folder,class:Box,method:Braces,field:FileText,signature:Shield,bookmark:Bookmark})[r.kind as 'source']||FileCode;return <button className={'tree-row '+(r.disabled?'dim':'')} style={{paddingLeft:9+r.depth*13}} title={r.hint||r.label} onClick={r.open} onContextMenu={r.menu?e=>{e.preventDefault();r.menu?.()}:undefined}>
      {r.group?(expanded.has(r.key)?<ChevronDown size={12}/>:<ChevronRight size={12}/>):<span style={{width:12}}/>}<Icon size={14}/><span>{r.label}</span></button>}}/>
  </aside>;
}
