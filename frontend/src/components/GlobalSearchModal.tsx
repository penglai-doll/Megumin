import {useEffect,useRef,useState} from 'react';
import {usePrefs} from '../settings';
import {VirtualList} from './VirtualList';
import {Search,X} from 'lucide-react';
export type SearchHit={scope:string;className:string;file:string;line:number;snippet:string;preview:string[];previewStart:number};
const kinds={class:'类名',method:'方法',field:'字段',code:'反编译代码',string:'常量字符串',resource:'资源 / XML',comment:'批注'};
export function GlobalSearchModal({close,openHit,initialQuery=''}:{close:()=>void;openHit:(h:SearchHit)=>void;initialQuery?:string}){
 const {client}=usePrefs(),dialog=useRef<HTMLDialogElement>(null);
 const [q,term]=useState(initialQuery),[prefix,setPrefix]=useState(''),[scopes,setScopes]=useState(Object.keys(kinds)),[regex,re]=useState(false),[sensitive,cs]=useState(false),[ignore,ex]=useState(true),[offset,page]=useState(0);
 const [rows,results]=useState<SearchHit[]>([]),[total,count]=useState(0),[chosen,select]=useState(0),[error,notice]=useState('');
 useEffect(()=>{const d=dialog.current!;d.showModal();return()=>d.close()},[]);
 useEffect(()=>{page(0)},[q,prefix,scopes,regex,sensitive,ignore]);
 useEffect(()=>{let live=true;const ctrl=new AbortController();const timer=setTimeout(async()=>{
   if(!q.trim()){results([]);count(0);return}try{
    const params=new URLSearchParams({q,scopes:scopes.join(','),caseSensitive:String(sensitive),regex:String(regex),ignoreExcluded:String(ignore),packagePrefix:prefix,limit:'100',offset:String(offset)});
    const data=await client.requestJson<{items:SearchHit[];total:number}>('/api/static/search?'+params,{signal:ctrl.signal});
    if(live){results(data.items);count(data.total);select(0);notice('')}
   }catch(e){if(live && !ctrl.signal.aborted){notice(e instanceof Error ? e.message : String(e));results([]);count(0)}}
 },180);return()=>{live=false;clearTimeout(timer);ctrl.abort()}},[client,q,scopes,regex,sensitive,ignore,prefix,offset]);
 const hit=rows[chosen];function go(row?:SearchHit){if(row){openHit(row);close()}}
 return <dialog ref={dialog} className="workspace-modal search-modal" aria-label="全局搜索" onClick={e=>{if(e.target===dialog.current)close()}} onCancel={e=>{e.preventDefault();close()}} onKeyDown={e=>{if(e.key==='Enter'&&e.target instanceof HTMLInputElement&&e.target.type==='text'){go(hit);e.preventDefault()}if(e.key==='ArrowDown'||e.key==='ArrowUp'){select(Math.max(0,Math.min(rows.length-1,chosen+(e.key==='ArrowDown'?1:-1))));e.preventDefault()}}}>
 <header className="modal-heading"><Search size={18}/><h2>全局搜索</h2><button aria-label="关闭搜索" onClick={close}><X size={17}/></button></header>
 <div className="search-options"><input autoFocus className="field-input" aria-label="搜索表达式" placeholder="搜索符号、代码或资源…" value={q} onChange={e=>term(e.target.value)}/><input className="field-input" aria-label="限定包前缀" placeholder="限定包前缀" value={prefix} onChange={e=>setPrefix(e.target.value)}/>
 <div>{Object.entries(kinds).map(([k,l])=><label key={k}><input type="checkbox" checked={scopes.includes(k)} onChange={()=>setScopes(s=>s.includes(k)?s.filter(x=>x!==k):[...s,k])}/>{l}</label>)}</div>
 <div><label><input type="checkbox" checked={regex} onChange={e=>re(e.target.checked)}/>正则</label><label><input type="checkbox" checked={sensitive} onChange={e=>cs(e.target.checked)}/>区分大小写</label><label><input type="checkbox" checked={ignore} onChange={e=>ex(e.target.checked)}/>忽略已排除包</label></div></div>
 <div className="search-result"><VirtualList rows={rows} label="搜索结果" render={(r,i)=><button className={'tree-row '+(i===chosen?'selected':'')} onClick={()=>select(i)} onDoubleClick={()=>go(r)}><b>{kinds[r.scope as keyof typeof kinds]}</b><span>{r.className||r.file} {r.line?'· L'+r.line:''}　{r.snippet}</span></button>}/></div>
 <pre className="search-preview">{hit?.preview.map((s,i)=><div key={i} className={hit.previewStart+i===hit.line?'match-line':''}>{hit.previewStart?hit.previewStart+i+'　':''}{s}</div>)}</pre>
 <footer className="workspace-toolbar"><span role="status">{error||total+' 项命中'}</span><button className="command" disabled={!offset} onClick={()=>page(offset-100)}>上一页</button><button className="command" disabled={offset+100>=total} onClick={()=>page(offset+100)}>下一页</button><button className="command primary" disabled={!hit} onClick={()=>go(hit)}>打开位置</button></footer></dialog>
}
