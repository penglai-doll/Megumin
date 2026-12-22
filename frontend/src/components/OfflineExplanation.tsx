import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useObservation } from '../dynamic/controls';
import { usePrefs } from '../settings';
import '../dynamic/diagnostics.css';

export function OfflineExplanation({kind,subject}:{kind:'class'|'request';subject:string}) {
  const call=useObservation();
  const {client}=usePrefs();
  const dialog=useRef<HTMLDialogElement>(null);
  const seq=useRef(0);
  const [text,set]=useState('');
  const cls=kind==='class';
  if(!client.isLive || !subject)return null;
  const open=async()=>{
    const id=++seq.current;
    set('正在核对本地记录…');
    dialog.current?.showModal();
    try {
      const data=await call<{explanation?:string}>(cls?'ai.explain_class':'ai.explain_traffic_flow',
        cls?{className:subject}:{id:subject});
      if(seq.current===id)set(data?.explanation||'没有可用的本地解释，请检查当前记录。');
    }catch{if(seq.current===id)set('未读到当前记录，请确认工作区和插件状态后重试。')}
  };
  return <>
    <button type="button" className="ui-btn sm" onClick={()=>void open()}>{cls?'解释类':'解释请求'}</button>
    {createPortal(<dialog className="local-explanation" ref={dialog} onClose={()=>seq.current++} aria-label="本地解释">
      <header><strong>{cls?'类索引':'请求记录'} · 离线解释</strong>
        <button className="ui-btn sm" onClick={()=>dialog.current?.close()}>关闭</button></header>
      {cls&&<small>{subject}</small>}
      <p role="status">{text}</p>
      <small>依据本地{cls?'类索引和检查结果':'响应状态、正文长度与关联记录'}整理，未调用外部模型。</small>
    </dialog>,document.body)}
  </>;
}
