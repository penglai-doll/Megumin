import { useState } from 'react';
import { ArrowUpRight, Layers, Timer } from 'lucide-react';
import type { DynamicEvent, ManifestComponent } from '../types/protocol';
import { useObservation } from './controls';

type Flow = {
  id: string;
  url: string;
  timestamp?: string;
  startedAt?: string;
  method: string;
};

export type TimelinePoint = {
  id: string;
  time: string;
  lane: string;
  label: string;
  value: unknown;
};

function categoryBadge(lane: string): string {
  if (lane.includes('网络')) return 'info';
  if (lane.includes('算法')) return 'purple';
  if (lane.includes('告警')) return 'danger';
  if (lane.includes('存储')) return 'warn';
  if (lane.includes('生命周期')) return 'ok';
  return 'gold';
}

export function RuntimeTimelinePanel({
  events,
  flows,
  observations,
  session,
  onFlow,
  onEvent,
  components,
  onComponent,
}: {
  components: ManifestComponent[];
  onComponent: (name: string) => void;
  events: DynamicEvent[];
  flows: Flow[];
  observations: TimelinePoint[];
  session?: string;
  onFlow: (s: string) => void;
  onEvent: (e: DynamicEvent) => void;
}) {
  const [category, filter] = useState('');
  const [selected, choose] = useState<TimelinePoint | null>(null);
  const [stack, show] = useState('');
  const [span, range] = useState(0);
  const call = useObservation();

  const rows: TimelinePoint[] = [
    ...observations,
    ...events.map((e) => ({
      id: e.id,
      time: e.timestamp,
      lane:
        {
          lifecycle: '生命周期',
          storage: '存储',
          network: '网络探针',
          crypto: '算法',
          trace: '方法追踪',
        }[e.category] || '探针',
      label: e.title,
      value: e,
    })),
    ...flows
      .filter((f) => f.startedAt || f.timestamp)
      .map((f) => ({
        id: f.id,
        time: (f.startedAt || f.timestamp)!,
        lane: '网络流量',
        label: f.method + ' ' + f.url,
        value: f,
      })),
  ].sort((a, b) => Date.parse(a.time) - Date.parse(b.time));

  const latest = Math.max(
    0,
    ...rows.map((x) => Date.parse(x.time)).filter(Number.isFinite)
  );

  const visible = rows.filter(
    (r) =>
      (!category || r.lane === category) &&
      (!span || Date.parse(r.time) >= latest - span * 1000)
  );

  const exportedComponents = components.filter((c) => c.exported);

  return (
    <section className="d-panel">
      <div className="d-bar">
        <Timer size={14} style={{ color: 'var(--accent)' }} />
        <select
          className="ui-select"
          style={{ height: 26 }}
          aria-label="事件分类过滤"
          value={category}
          onChange={(e) => filter(e.target.value)}
        >
          <option value="">全部事件分类</option>
          {Array.from(new Set(rows.map((e) => e.lane))).map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>

        <select
          className="ui-select"
          style={{ height: 26 }}
          aria-label="时间窗口"
          value={span}
          onChange={(e) => range(Number(e.target.value))}
        >
          <option value={0}>完整会话</option>
          <option value={10}>最近 10 秒</option>
          <option value={60}>最近 60 秒</option>
        </select>

        <span className="ui-badge">{visible.length} 条记录</span>

        <button
          type="button"
          className="ui-btn sm primary"
          style={{ marginLeft: 'auto' }}
          disabled={!session}
          onClick={() =>
            void call<{ text: string }>('sysmon.dump_activity_stack', {
              sessionId: session,
            })
              .then((r) => show(r.text))
              .catch((e) => show(e instanceof Error ? e.message : String(e)))
          }
        >
          <Layers size={12} /> 抓取 Activity 任务栈
        </button>
      </div>

      <details className="component-index">
        <summary>
          当前样本对外导出组件 ({exportedComponents.length})
        </summary>
        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 5 }}>
          {exportedComponents.map((c) => (
            <div
              key={c.kind + c.name}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <button
                type="button"
                className="ui-btn sm ghost"
                title="在静态工作台打开组件源码"
                onClick={() => onComponent(c.name)}
                style={{ fontFamily: 'var(--font-mono)' }}
              >
                {c.name} <ArrowUpRight size={11} />
              </button>
              <span className="ui-badge">
                {
                  {
                    activity: 'Activity',
                    service: 'Service',
                    receiver: 'Receiver',
                    provider: 'Provider',
                  }[c.kind]
                }
                {' · '}
                {c.permission || '无权限限制'}
              </span>
            </div>
          ))}
        </div>
      </details>

      <div className="timeline-lines">
        {visible.length === 0 ? (
          <div className="ui-empty">
            <div className="ui-empty-icon">
              <Timer size={20} />
            </div>
            <strong>综合事件时间线就绪</strong>
            <p>开启抓包、挂载 Frida 脚本或附加进程后，所有网络请求、存储变更与探针日志会按毫秒时间线自动对齐。</p>
          </div>
        ) : (
          visible.map((r) => (
            <button
              type="button"
              className="timeline-row raw-btn"
              key={r.id}
              onClick={() => {
                choose(r);
                if (r.lane === '网络流量') onFlow(r.id);
                else if (!observations.some((o) => o.id === r.id))
                  onEvent(r.value as DynamicEvent);
              }}
            >
              <time>{r.time.slice(11, 23)}</time>
              <span className={`ui-badge ${categoryBadge(r.lane)}`}>{r.lane}</span>
              <span className="tl-label">{r.label}</span>
            </button>
          ))
        )}
      </div>

      {selected && (
        <pre className="flow-detail">
          {JSON.stringify(selected.value, null, 2)}
        </pre>
      )}
      {stack && <pre className="flow-detail">{stack}</pre>}
    </section>
  );
}
