import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  HardDrive,
  Link2,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Smartphone,
  Square,
  Wrench,
} from 'lucide-react';
import { usePrefs } from '../settings';

type Device = { id: string; name: string };
export type DetectedRuntimePaths = {
  sdkPath?: string | null;
  adbPath?: string | null;
  sandboxDir?: string | null;
};
type Catalog = {
  profiles: string[];
  endpoints: { address: string; family: string }[];
  devices: Device[];
  bundled: boolean;
  sdkPath?: string | null;
  adbPath?: string | null;
  sandboxDir?: string | null;
  adbError?: string | null;
};
type EnvInfo = {
  arch?: string;
  os?: string;
  sdk?: string | null;
  adb?: string | null;
  freeBytes?: number | null;
  acceleration?: string;
};
type Component = {
  id: string;
  version: string;
  source: string;
  license: string;
  archiveSha256?: string;
};
type SetupStep = {
  id: string;
  label: string;
  ok: boolean;
  skipped?: boolean;
  detail?: string | null;
};

function formatGiB(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '未知';
  return `${(bytes / 1073741824).toFixed(1)} GB 可用`;
}

function summarizeAccel(raw?: string): { ok: boolean; text: string } {
  if (!raw) return { ok: false, text: '未检测' };
  const lower = raw.toLowerCase();
  if (
    lower.includes('whpx') ||
    lower.includes('hax') ||
    lower.includes('aehd') ||
    lower.includes('kvm') ||
    lower.includes('hvf') ||
    lower.includes('is installed and usable')
  ) {
    return { ok: true, text: '硬件虚拟化可用' };
  }
  if (lower.includes('unavailable')) return { ok: false, text: '未找到模拟器程序' };
  const first = raw.split(/\r?\n/).find((l) => l.trim()) || raw;
  return { ok: false, text: first.slice(0, 48) };
}

export function EmulatorPanel({
  persist,
  onDetectedPaths,
}: {
  persist: () => Promise<void>;
  onDetectedPaths?: (paths: DetectedRuntimePaths) => void;
}) {
  const { client } = usePrefs();
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [envInfo, setEnvInfo] = useState<EnvInfo | null>(null);
  const [components, setComponents] = useState<Component[]>([]);
  const [profile, setProfile] = useState('');
  const [device, setDevice] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [snapshot, setSnapshot] = useState('Megumin-Ready');
  const [component, setComponent] = useState('adbRoot');
  const [mirror, setMirror] = useState('');
  const [setupSteps, setSetupSteps] = useState<SetupStep[]>([]);
  const [result, setResult] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [confirm, setConfirm] = useState(false);

  const call = useCallback(
    async <T,>(id: string, args: Record<string, unknown> = {}): Promise<T> => {
      const rec = await client.invokeTool('emulator.' + id, args);
      if (!rec.ok) throw Error(rec.summary);
      return rec.data as T;
    },
    [client]
  );

  const detect = useCallback(
    async (saveFirst = false) => {
      if (!client.isLive) return;
      setDetecting(true);
      setResult('');
      try {
        if (saveFirst) await persist();
        const [c, sb, env] = await Promise.all([
          call<Catalog>('detect'),
          call<{ components?: Component[]; sandboxDir?: string | null }>('sandbox_status').catch(
            () => ({ components: [], sandboxDir: null })
          ),
          call<EnvInfo>('check_env').catch(() => null),
        ]);
        setCatalog(c);
        setComponents(sb.components || []);
        setEnvInfo(env);
        onDetectedPaths?.({
          sdkPath: c.sdkPath ?? env?.sdk ?? null,
          adbPath: c.adbPath ?? env?.adb ?? null,
          sandboxDir: c.sandboxDir ?? sb.sandboxDir ?? null,
        });
        setProfile((prev) =>
          prev && c.profiles.includes(prev)
            ? prev
            : c.profiles.includes('Megumin-Lab')
              ? 'Megumin-Lab'
              : c.profiles[0] || ''
        );
        setDevice((prev) => {
          const found =
            c.devices.find((d) => d.id === prev) ||
            c.devices.find((d) => d.id.startsWith('emulator-')) ||
            c.devices[0];
          return found?.id || '';
        });
        setEndpoint((prev) =>
          prev && c.endpoints.some((e) => e.address === prev)
            ? prev
            : c.endpoints[0]?.address || ''
        );
        setStatusMsg(
          `已自动发现 ${c.profiles.length} 个 AVD 配置、${c.devices.length} 台在线设备${
            c.bundled ? ' · 离线 Megumin-Lab 沙箱已就绪' : ''
          }`
        );
      } catch (e) {
        setResult(e instanceof Error ? e.message : String(e));
      } finally {
        setDetecting(false);
      }
    },
    [call, client.isLive, onDetectedPaths, persist]
  );

  useEffect(() => {
    void detect(false);
    // Auto-detect once when the runtime settings tab opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client.isLive]);

  async function perform(fn: () => Promise<unknown>, refreshAfter = false) {
    setBusy(true);
    setResult('');
    setStatusMsg('');
    try {
      const v = await fn();
      if (typeof v === 'string') {
        setStatusMsg(v);
      } else if (v && typeof v === 'object' && 'message' in v && typeof (v as { message?: unknown }).message === 'string') {
        setStatusMsg((v as { message: string }).message);
      } else {
        setResult(JSON.stringify(v, null, 2));
      }
      if (refreshAfter) await detect(false);
    } catch (e) {
      setResult(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function runOneClickSetup() {
    if (!device) return;
    setBusy(true);
    setResult('');
    setStatusMsg('');
    try {
      const res = await call<{
        ready?: boolean;
        caSystemTrusted?: boolean;
        fridaRunning?: boolean;
        steps?: SetupStep[];
      }>('setup_sandbox', { deviceId: device });
      setSetupSteps(res.steps || []);
      setStatusMsg(
        res.ready
          ? '沙箱环境已全部配齐（ADB Root + 系统级 CA + Frida Server 就绪）'
          : '已完成沙箱环境自动配置，请查看下方分步状态'
      );
      await detect(false);
    } catch (e) {
      setResult(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const accel = summarizeAccel(envInfo?.acceleration);

  return (
    <section className="sandbox-panel sandbox-panel-top">
      <div className="sandbox-top-bar">
        <div>
          <strong style={{ fontSize: 13 }}>运行环境实时状态</strong>
          <small style={{ display: 'block', color: 'var(--dim)', marginTop: 2 }}>
            {detecting
              ? '正在自动探测本机沙箱、SDK、ADB 与运行中的设备…'
              : statusMsg || '打开设置已自动探测运行环境，无需手动填写路径'}
          </small>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="command"
            disabled={!client.isLive || busy || detecting}
            onClick={() => void detect(false)}
          >
            <RefreshCw size={13} /> {detecting ? '探测中…' : '刷新检测'}
          </button>
          <button
            type="button"
            className="command"
            disabled={!client.isLive || busy || detecting}
            onClick={() => void detect(true)}
            title="保存下方修改的路径配置并重新探测"
          >
            保存路径并重检
          </button>
        </div>
      </div>

      {/* Live Environment Summary Cards */}
      <div className="env-summary-grid">
        <div className="env-stat-card">
          <div className="env-stat-head">
            <HardDrive size={13} />
            <span>离线沙箱</span>
            <span className={`ui-badge ${catalog?.bundled ? 'ok' : 'warn'}`}>
              {catalog?.bundled ? '已就绪' : '未发现'}
            </span>
          </div>
          <code title={catalog?.sandboxDir || ''}>
            {catalog?.sandboxDir || '可在下方选择离线 sandbox 目录'}
          </code>
        </div>
        <div className="env-stat-card">
          <div className="env-stat-head">
            <Cpu size={13} />
            <span>SDK / ADB</span>
            <span className={`ui-badge ${catalog?.adbPath ? 'ok' : 'warn'}`}>
              {catalog?.adbPath ? '已探测' : '未配置'}
            </span>
          </div>
          <code title={catalog?.sdkPath || catalog?.adbPath || ''}>
            {catalog?.sdkPath || catalog?.adbPath || '留空将自动探测本机路径'}
          </code>
        </div>
        <div className="env-stat-card">
          <div className="env-stat-head">
            <Smartphone size={13} />
            <span>在线设备</span>
            <span className={`ui-badge ${(catalog?.devices.length || 0) > 0 ? 'ok' : ''}`}>
              {catalog?.devices.length || 0} 台
            </span>
          </div>
          <code>
            {catalog?.devices.length
              ? catalog.devices.map((d) => d.id).join(', ')
              : '尚未启动模拟器或连接真机'}
          </code>
        </div>
        <div className="env-stat-card">
          <div className="env-stat-head">
            <CheckCircle2 size={13} />
            <span>虚拟化与磁盘</span>
            <span className={`ui-badge ${accel.ok ? 'ok' : 'warn'}`}>
              {accel.ok ? '加速正常' : '需检查'}
            </span>
          </div>
          <code title={envInfo?.acceleration || ''}>
            {accel.text} · {formatGiB(envInfo?.freeBytes)}
          </code>
        </div>
      </div>

      {/* Quick Control Rows */}
      <div className="sandbox-controls-block">
        <div className="setting-field">
          <span>AVD 配置</span>
          <div className="inline-control-row">
            <select
              aria-label="AVD 配置"
              value={profile}
              onChange={(e) => setProfile(e.target.value)}
            >
              <option value="">
                {catalog?.profiles.length ? '选择 AVD' : '未发现本地 AVD'}
              </option>
              {(catalog?.profiles || []).map((p) => (
                <option key={p} value={p}>
                  {p === 'Megumin-Lab' ? 'Megumin-Lab（内置沙箱 · 推荐）' : p}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="command primary"
              disabled={!client.isLive || busy || !profile}
              onClick={() =>
                void perform(
                  () => call('launch', { profile }).then(() => `已启动模拟器 ${profile}`),
                  true
                )
              }
            >
              <Play size={13} /> 启动 AVD
            </button>
            <button
              type="button"
              className="command"
              disabled={!client.isLive || busy || !device.startsWith('emulator-')}
              onClick={() =>
                void perform(
                  () => call('stop', { deviceId: device }).then(() => `已关闭 ${device}`),
                  true
                )
              }
            >
              <Square size={12} /> 关闭
            </button>
          </div>
        </div>

        <div className="setting-field">
          <span>当前设备与环境配齐</span>
          <div className="inline-control-row">
            <select
              aria-label="已连接的设备"
              value={device}
              onChange={(e) => setDevice(e.target.value)}
            >
              <option value="">
                {catalog?.devices.length ? '选择设备' : '暂无在线设备'}
              </option>
              {(catalog?.devices || []).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} · {d.id}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="command primary"
              disabled={!client.isLive || busy || !device}
              onClick={() => void runOneClickSetup()}
              title="自动启用 ADB Root、安装系统级 CA 证书、部署并启动 Frida Server 与 27042 端口转发"
            >
              <Wrench size={13} /> 一键配齐环境 (Root + CA + Frida)
            </button>
          </div>
        </div>

        {catalog && catalog.endpoints.length > 0 && (
          <div className="setting-field">
            <span>本机第三方模拟器端口</span>
            <div className="inline-control-row">
              <select
                aria-label="本机模拟器端口"
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
              >
                {catalog.endpoints.map((d) => (
                  <option value={d.address} key={d.address}>
                    {d.family} · {d.address}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="command"
                disabled={!client.isLive || busy || !endpoint}
                onClick={() =>
                  void perform(
                    () =>
                      call('bind', { address: endpoint }).then(
                        () => `已连接模拟器端口 ${endpoint}`
                      ),
                    true
                  )
                }
              >
                <Link2 size={13} /> 绑定连接
              </button>
            </div>
          </div>
        )}

        <div className="setting-field">
          <span>快速启动快照</span>
          <div className="inline-control-row">
            <input
              aria-label="快照名"
              value={snapshot}
              onChange={(e) => setSnapshot(e.target.value)}
              placeholder="Megumin-Ready"
            />
            <button
              type="button"
              className="command"
              disabled={!client.isLive || busy || !device}
              onClick={() =>
                void perform(() =>
                  call('snapshot', {
                    deviceId: device,
                    action: 'save',
                    name: snapshot || 'Megumin-Ready',
                  }).then(() => `快照 ${snapshot || 'Megumin-Ready'} 已保存`)
                )
              }
            >
              <Save size={13} /> 保存
            </button>
            {!confirm ? (
              <button
                type="button"
                className="command"
                disabled={!client.isLive || busy || !device}
                onClick={() => setConfirm(true)}
              >
                <RotateCcw size={13} /> 恢复
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="command primary"
                  disabled={!client.isLive || busy || !device}
                  onClick={() => {
                    setConfirm(false);
                    void perform(() =>
                      call('snapshot', {
                        deviceId: device,
                        action: 'load',
                        name: snapshot || 'Megumin-Ready',
                      }).then(() => `已恢复快照 ${snapshot || 'Megumin-Ready'}`)
                    );
                  }}
                >
                  确认覆盖恢复
                </button>
                <button
                  type="button"
                  className="command"
                  onClick={() => setConfirm(false)}
                >
                  取消
                </button>
              </>
            )}
            <button
              type="button"
              className="command"
              disabled={!client.isLive || busy || !device}
              onClick={() =>
                void perform(() =>
                  call('snapshot', { deviceId: device, action: 'list' })
                )
              }
            >
              列表
            </button>
          </div>
        </div>
      </div>

      {setupSteps.length > 0 && (
        <div className="sandbox-steps-box">
          {setupSteps.map((s) => (
            <div key={s.id} className="setup-step-row">
              <CheckCircle2
                size={13}
                style={{
                  color: s.ok ? 'var(--ok)' : s.skipped ? 'var(--dim)' : 'var(--warn)',
                  flexShrink: 0,
                  marginTop: 2,
                }}
              />
              <div style={{ minWidth: 0 }}>
                <span style={{ fontWeight: 600 }}>{s.label}</span>{' '}
                <span className={`ui-badge ${s.ok ? 'ok' : s.skipped ? '' : 'warn'}`}>
                  {s.ok ? '已就绪' : s.skipped ? '跳过' : '未完成'}
                </span>
                {s.detail && (
                  <small style={{ color: 'var(--dim)', display: 'block', marginTop: 2 }}>
                    {s.detail}
                  </small>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Advanced Component Controls collapsed by default */}
      <details className="sandbox-advanced">
        <summary>高级单步组件管理、资产校验与离线下载（{components.length} 项随包组件）</summary>
        <div className="sandbox-advanced-body">
          <div className="setting-field">
            <span>单步装配组件</span>
            <div className="inline-control-row">
              <select
                aria-label="沙箱组件"
                value={component}
                onChange={(e) => setComponent(e.target.value)}
              >
                {Object.entries({
                  adbRoot: 'ADB Root 提权',
                  ca: '自动安装系统级 CA 证书',
                  frida: '部署并启动 Frida Server (x86_64)',
                  magisk: '安装 Magisk 管理器',
                  lsposed: '安装 / 推送 LSPosed 模块包',
                }).map(([v, k]) => (
                  <option value={v} key={v}>
                    {k}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="command"
                disabled={
                  !client.isLive ||
                  busy ||
                  !device ||
                  (!catalog?.bundled && !['adbRoot', 'ca'].includes(component))
                }
                onClick={() =>
                  void perform(
                    () => call('provision', { deviceId: device, component }),
                    true
                  )
                }
              >
                执行装配
              </button>
            </div>
          </div>

          <div className="setting-field">
            <span>自定义下载镜像（可选）</span>
            <div className="inline-control-row">
              <input
                value={mirror}
                placeholder="留空默认使用 GitHub 官方源"
                onChange={(e) => setMirror(e.target.value)}
              />
              <button
                type="button"
                className="command"
                disabled={
                  !client.isLive ||
                  busy ||
                  !['magisk', 'lsposed', 'frida'].includes(component)
                }
                onClick={() =>
                  void perform(() =>
                    call('download', {
                      component,
                      ...(mirror ? { mirror } : {}),
                    })
                  )
                }
              >
                下载组件
              </button>
            </div>
          </div>

          <div className="pane-controls">
            <button
              type="button"
              className="command"
              disabled={!client.isLive || busy || !catalog?.bundled}
              onClick={() => void perform(() => call('verify'))}
            >
              校验离线沙箱资产完整性
            </button>
            <button
              type="button"
              className="command"
              disabled={!client.isLive || busy}
              onClick={() =>
                void perform(() =>
                  call('sandbox_status', device ? { deviceId: device } : {})
                )
              }
            >
              查看完整状态 JSON
            </button>
          </div>

          {components.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {components.map((c) => (
                <div key={c.id} className="sandbox-component">
                  <strong>
                    {c.id} · {c.version}
                  </strong>
                  <small>
                    {c.license} · {c.source}
                  </small>
                </div>
              ))}
            </div>
          )}
        </div>
      </details>

      {result && (
        <pre role="status" className="sandbox-result">
          {result}
        </pre>
      )}
    </section>
  );
}
