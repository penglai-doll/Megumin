import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Info,
  Layers,
  RefreshCw,
  Shield,
  Square,
  Terminal,
  Wrench,
} from 'lucide-react';
import { useObservation } from './controls';

type FwTab = 'status' | 'magisk' | 'lsposed' | 'logs';

type FwStatus = {
  magisk?: string;
  nativeBridge?: string;
  lsposedPid?: string;
  fridaPid?: string;
};

type FwModule = {
  id: string;
  name?: string;
  version?: string;
  author?: string;
  description?: string;
  enabled?: boolean | string;
};

function isModuleEnabled(mod: FwModule): boolean {
  if (typeof mod.enabled === 'boolean') return mod.enabled;
  if (typeof mod.enabled === 'string') return mod.enabled.toLowerCase() !== 'false';
  return true;
}

export function MagiskLsposedPanel({
  device,
  pkg,
}: {
  device: string;
  pkg?: string;
}) {
  const call = useObservation();
  const [tab, setTab] = useState<FwTab>('status');
  const [status, setStatus] = useState<FwStatus | null>(null);
  const [modules, setModules] = useState<FwModule[]>([]);
  const [readable, setReadable] = useState(true);
  const [logs, setLogs] = useState('');
  const [scopeGuide, setScopeGuide] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [info, setInfo] = useState('');
  const [setupSteps, setSetupSteps] = useState<
    { id: string; label: string; ok: boolean; skipped?: boolean; detail: string }[]
  >([]);

  const hasDevice = Boolean(device) && !device.startsWith('sim-');

  const refresh = useCallback(
    async (targetTab: FwTab = tab) => {
      if (!hasDevice) return;
      setBusy(true);
      setErr('');
      try {
        const args = { deviceId: device };
        if (targetTab === 'status') {
          const r = await call<FwStatus>('frameworks.status', args);
          setStatus(r);
        } else if (targetTab === 'magisk' || targetTab === 'lsposed') {
          const r = await call<{
            readable: boolean;
            modules: FwModule[];
          }>('frameworks.modules', args);
          setReadable(r.readable !== false);
          setModules(r.modules || []);
        } else {
          const r = await call<{ text: string }>('frameworks.logs', args);
          setLogs(r.text || '');
        }
      } catch (e) {
        setErr(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [call, device, hasDevice, tab]
  );

  useEffect(() => {
    if (hasDevice) void refresh(tab);
  }, [hasDevice, device, tab, refresh]);

  async function runSandboxSetup() {
    setBusy(true);
    setErr('');
    setInfo('');
    try {
      const r = await call<{
        steps?: { id: string; label: string; ok: boolean; skipped?: boolean; detail: string }[];
      }>('emulator.setup_sandbox', { deviceId: device });
      setSetupSteps(r.steps || []);
      setInfo('已完成测试设备沙箱环境核检与配置准备');
      await refresh('status');
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function manageFrida(action: 'status' | 'stop') {
    setBusy(true);
    setErr('');
    setInfo('');
    try {
      const r = await call<{ running?: boolean; pid?: string }>(
        'framework.manage_frida_server',
        { deviceId: device, action }
      );
      if (action === 'stop') {
        setInfo('已发送停止信号，frida-server 已停止运行');
      } else {
        setInfo(
          r.running
            ? `检测到 frida-server 正在运行（PID ${r.pid}）`
            : '当前设备未运行 frida-server，可在已配置沙箱中启动后点击查询状态'
        );
      }
      await refresh('status');
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function toggleMagiskModule(mod: FwModule) {
    setBusy(true);
    setErr('');
    setInfo('');
    try {
      const next = !isModuleEnabled(mod);
      await call('framework.toggle_magisk_module', {
        deviceId: device,
        moduleId: mod.id,
        enabled: next,
      });
      setInfo(
        `模块 ${mod.name || mod.id} 已切换为${next ? '启用' : '停用'}状态（重启设备后生效）`
      );
      await refresh('magisk');
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function showLsposedGuide(mod: FwModule) {
    if (!pkg) {
      setErr('请先载入目标 APK 或填写包名');
      return;
    }
    setBusy(true);
    setErr('');
    setInfo('');
    try {
      const r = await call<{ instructions?: string; status?: string }>(
        'framework.set_lsposed_scope',
        {
          deviceId: device,
          moduleId: mod.id,
          packageName: pkg,
        }
      );
      setScopeGuide(
        r.instructions ||
          `请在设备中打开 LSPosed 管理器，选择模块 ${mod.name || mod.id}，手动勾选目标应用 ${pkg} 后重启应用。`
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="d-panel">
      <div className="d-bar">
        <div className="seg-tabs compact">
          {(
            [
              ['status', '运行环境'],
              ['magisk', 'Magisk 模块'],
              ['lsposed', 'LSPosed 作用域'],
              ['logs', '框架日志'],
            ] as [FwTab, string][]
          ).map(([id, label]) => (
            <button
              type="button"
              key={id}
              aria-pressed={tab === id}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="ui-btn sm"
          disabled={!hasDevice || busy}
          onClick={() => void refresh(tab)}
          style={{ marginLeft: 'auto' }}
        >
          <RefreshCw size={12} /> {busy ? '读取中…' : '刷新'}
        </button>
      </div>

      {!hasDevice ? (
        <div className="ui-empty">
          <div className="ui-empty-icon">
            <Layers size={22} />
          </div>
          <strong>尚未连接 Android 设备</strong>
          <p>
            连接模拟器或 USB 调试设备后，可诊断 Magisk、LSPosed 与 frida-server 的运行状态、启停已安装模块并查阅框架日志。
          </p>
        </div>
      ) : (
        <div className="d-panel-scroll">
          {err && (
            <div className="ui-alert" role="alert" style={{ margin: 0 }}>
              <span>{err}</span>
            </div>
          )}
          {info && (
            <div className="ui-alert ok" role="status" style={{ margin: 0 }}>
              <span>{info}</span>
            </div>
          )}

          {tab === 'status' && (
            <>
              <div className="fw-status-grid">
                <div className="fw-stat-card">
                  <small>Magisk / Root 框架</small>
                  <strong>{status?.magisk || '未检出'}</strong>
                  <span className={`ui-badge ${status?.magisk ? 'ok' : ''}`}>
                    {status?.magisk ? '已检出' : '未安装'}
                  </span>
                </div>
                <div className="fw-stat-card">
                  <small>LSPosed / Zygisk</small>
                  <strong>
                    {status?.lsposedPid ? `PID ${status.lsposedPid}` : '未运行'}
                  </strong>
                  <span className={`ui-badge ${status?.lsposedPid ? 'ok' : ''}`}>
                    {status?.lsposedPid ? '运行中' : '未检出'}
                  </span>
                </div>
                <div className="fw-stat-card">
                  <small>frida-server 进程</small>
                  <strong>
                    {status?.fridaPid ? `PID ${status.fridaPid}` : '未运行'}
                  </strong>
                  <span className={`ui-badge ${status?.fridaPid ? 'ok' : 'warn'}`}>
                    {status?.fridaPid ? '运行中' : '未启动'}
                  </span>
                </div>
                <div className="fw-stat-card">
                  <small>Native Bridge / ABI</small>
                  <strong>{status?.nativeBridge || '原生架构'}</strong>
                  <span className="ui-badge info">系统属性</span>
                </div>
              </div>

              <div className="ui-card">
                <div className="ui-card-head">
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <Cpu size={14} style={{ color: 'var(--accent)' }} />
                    测试沙箱环境与 frida-server 控制
                  </span>
                  <span className="ui-badge">{device}</span>
                </div>
                <div style={{ padding: 12, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <button
                    type="button"
                    className="ui-btn sm success"
                    disabled={busy}
                    onClick={() => void runSandboxSetup()}
                  >
                    <Wrench size={12} /> 一键准备分析环境
                  </button>
                  <button
                    type="button"
                    className="ui-btn sm primary"
                    disabled={busy}
                    onClick={() => void manageFrida('status')}
                  >
                    <RefreshCw size={12} /> 查询 frida-server 状态
                  </button>
                  <button
                    type="button"
                    className="ui-btn sm danger"
                    disabled={busy || !status?.fridaPid}
                    onClick={() => void manageFrida('stop')}
                  >
                    <Square size={11} /> 停止 frida-server
                  </button>
                </div>
                {setupSteps.length > 0 && (
                  <div style={{ padding: '0 12px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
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
                            {s.ok ? '就绪' : s.skipped ? '跳过' : '待手动'}
                          </span>
                          <small style={{ color: 'var(--dim)', display: 'block', marginTop: 2 }}>
                            {s.detail}
                          </small>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {tab === 'magisk' && (
            <>
              <div className="ui-alert info" style={{ margin: 0 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Info size={13} />
                  可在此直接启用/停用已安装的 Magisk 模块；刷入新模块 ZIP 请在设备 Magisk 应用中手动操作。
                </span>
              </div>

              {modules.length === 0 ? (
                <div className="ui-empty">
                  <div className="ui-empty-icon">
                    <Shield size={20} />
                  </div>
                  <strong>
                    {readable
                      ? '未检测到已安装的 Magisk 模块'
                      : '当前 ADB shell 无法读取 /data/adb/modules'}
                  </strong>
                  <p>
                    {readable
                      ? '设备模块目录为空。'
                      : '需要已授权限的测试沙箱或 Root 调试环境才可列出 Magisk 模块目录。'}
                  </p>
                </div>
              ) : (
                modules.map((mod) => {
                  const enabled = isModuleEnabled(mod);
                  return (
                    <div className="fw-module-card" key={mod.id}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <strong>{mod.name || mod.id}</strong>
                          {mod.version && <span className="ui-badge">{mod.version}</span>}
                          <span className={`ui-badge ${enabled ? 'ok' : 'warn'}`}>
                            {enabled ? '已启用' : '已停用'}
                          </span>
                        </div>
                        {mod.description && (
                          <small style={{ color: 'var(--dim)', display: 'block', marginTop: 3 }}>
                            {mod.description}
                          </small>
                        )}
                      </div>
                      <button
                        type="button"
                        className={`ui-btn sm ${enabled ? 'danger' : 'success'}`}
                        disabled={busy}
                        onClick={() => void toggleMagiskModule(mod)}
                      >
                        {enabled ? '停用' : '启用'}
                      </button>
                    </div>
                  );
                })
              )}
            </>
          )}

          {tab === 'lsposed' && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <span style={{ color: 'var(--dim)' }}>
                  目标应用包名：<b style={{ color: 'var(--ink)', fontFamily: 'var(--font-mono)' }}>{pkg || '未指定'}</b>
                </span>
                <span className="ui-badge purple">LSPosed 作用域手动配置向导</span>
              </div>

              {scopeGuide && (
                <div className="ui-alert info" role="status" style={{ margin: 0 }}>
                  <span>{scopeGuide}</span>
                </div>
              )}

              {modules.length === 0 ? (
                <div className="ui-empty">
                  <div className="ui-empty-icon">
                    <Layers size={20} />
                  </div>
                  <strong>未读取到框架模块列表</strong>
                  <p>请确认测试沙箱已激活 Zygisk / LSPosed，点击右上角刷新后可生成对应模块的手动作用域指引。</p>
                </div>
              ) : (
                modules.map((mod) => (
                  <div className="fw-module-card" key={mod.id}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <strong>{mod.name || mod.id}</strong>
                        <span className="ui-badge">{mod.id}</span>
                      </div>
                      {mod.description && (
                        <small style={{ color: 'var(--dim)', display: 'block', marginTop: 3 }}>
                          {mod.description}
                        </small>
                      )}
                    </div>
                    <button
                      type="button"
                      className="ui-btn sm primary"
                      disabled={busy || !pkg}
                      onClick={() => void showLsposedGuide(mod)}
                    >
                      查看作用域配置步骤
                    </button>
                  </div>
                ))
              )}
            </>
          )}

          {tab === 'logs' && (
            <div className="ui-card" style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
              <div className="ui-card-head">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Terminal size={14} style={{ color: 'var(--accent)' }} />
                  框架运行日志 (LSPosed / Magisk)
                </span>
              </div>
              <pre
                style={{
                  margin: 0,
                  padding: 12,
                  fontFamily: 'var(--font-mono)',
                  fontSize: 11.5,
                  lineHeight: 1.55,
                  whiteSpace: 'pre-wrap',
                  overflow: 'auto',
                  flex: 1,
                }}
              >
                {logs || '当前设备日志缓冲区暂无 Magisk / LSPosed 框架输出。'}
              </pre>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
