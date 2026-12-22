import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, MonitorSmartphone, Play, RefreshCw, X } from 'lucide-react';
import { usePrefs } from '../settings';

type Check = {id: string; label: string; status: 'passed'|'failed'|'unverified'; detail: string};
type Report = {checks?: Check[]; canLaunch?: boolean};
const states = {passed:'通过', failed:'失败', unverified:'未验证'};

export function SandboxControls({device, busy, start, settings, result}: {
  device: string; busy: boolean; start: () => void; settings: () => void; result: string;
}) {
  const { client } = usePrefs();
  const [checks, update] = useState<Check[]>([]);
  const [checking, setChecking] = useState('');
  const [error, fail] = useState('');
  const [allowed, setAllowed] = useState<boolean>();
  const dialog = useRef<HTMLDialogElement>(null);
  const generation = useRef(0);
  const inspect = useCallback(async (id?: string) => {
    if (!client.isLive) return;
    const version = ++generation.current;
    setChecking(id || 'all');
    fail('');
    try {
      const rec = await client.invokeTool('emulator.check_env', {target:'preset', check:id});
      if (generation.current !== version) return;
      if (!rec.ok) throw Error(rec.summary);
      const {checks: rows, canLaunch} = (rec.data || {}) as Report;
      if (!rows?.length || (id && !rows.some(r => r.id === id))) throw Error('引擎未返回预置环境检查结果');
      update(old => id ? old.map(r => rows.find(v => v.id === r.id) ?? r) : rows);
      setAllowed(id ? undefined : canLaunch);
    } catch (e) {
      if (generation.current === version) {
        fail(String(e));
        setAllowed(false);
        update(old => id ? old.map(r => r.id === id ? {...r, status:'unverified', detail:'重试失败'} : r) : []);
      }
    } finally {
      if (generation.current === version) setChecking('');
    }
  }, [client, client.isLive]);
  useEffect(() => {
    void inspect();
    return () => { generation.current++; };
  }, [inspect]);
  const failed = checks.some(c => c.status === 'failed');
  const status = !client.isLive ? '离线示例' : checking ? '自检中' : error || failed || allowed === false
    ? '需检查' : checks.length && checks.every(c => c.status === 'passed') ? '基础检查通过' : '待验证';
  return <>
    <button type="button" className="command environment-button" onClick={() => dialog.current?.showModal()}
      title={device || '选择启动方式及检查预置环境'} aria-haspopup="dialog">
      <MonitorSmartphone size={15}/><span>{device || '专属沙箱'}</span>
      <small>{device ? '已选择' : status}</small><ChevronDown size={13}/>
    </button>
    <dialog className="tool-picker sandbox-dialog" ref={dialog} aria-label="专属沙箱与设备"
      onClick={e => { if (e.target === e.currentTarget) dialog.current?.close(); }}>
      <section>
        <header><strong>专属沙箱 · Megumin-Lab</strong>
          <button type="button" className="command" onClick={() => dialog.current?.close()} aria-label="关闭"><X size={15}/></button></header>
        <p>默认使用随包环境。仅启动模拟器，不安装应用，不配置代理或证书。外接设备需在投屏面板手动选择。</p>
        <div className="check-actions">
          <button type="button" className="command primary" disabled={!client.isLive || busy || !!checking || !!error || failed || allowed === false}
            onClick={start}><Play size={14}/>{busy ? '处理中…' : '启动专属沙箱'}</button>
          <button type="button" className="command" disabled={!client.isLive || busy || !!checking}
            onClick={() => void inspect()}><RefreshCw size={14}/>重新检查</button>
          <small role="status">{status}</small>
        </div>
        {(result || error) && <p role="status">{error || result}</p>}
        <div className="check-list">{checks.map(c =>
          <div key={c.id}>
            <div><b>{c.label}</b><small>{c.detail}</small></div>
            <span data-state={c.status}>{checking === c.id ? '检查中' : states[c.status] ?? states.unverified}</span>
            <button type="button" className="command" disabled={busy || !!checking}
              aria-label={'重试' + c.label} onClick={() => void inspect(c.id)}>重试</button>
          </div>)}</div>
        <p>{client.isLive ? '基础检查只涵盖主机与随包文件。投屏和应用需启动后单独验证。' : '示例模式可阅读合成请求。启动设备需要本地引擎。'}</p>
        <button type="button" className="command" onClick={() => { dialog.current?.close(); settings(); }}>高级设置 · 自选模拟器和组件</button>
      </section>
    </dialog>
  </>;
}
