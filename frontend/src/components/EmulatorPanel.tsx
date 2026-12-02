import { useState } from 'react';
import { usePrefs } from '../settings';
type Device = { id: string; name: string };
type Catalog = {
  profiles: string[];
  endpoints: { address: string; family: string }[];
  devices: Device[];
  bundled: boolean;
};
type Component = {
  id: string;
  version: string;
  source: string;
  license: string;
  archiveSha256?: string;
};
export function EmulatorPanel({ persist }: { persist: () => Promise<void> }) {
  const { client } = usePrefs();
  const [catalog, setCatalog] = useState<Catalog | null>(null),
    [components, setComponents] = useState<Component[]>([]),
    [profile, setProfile] = useState(''),
    [device, setDevice] = useState(''),
    [endpoint, setEndpoint] = useState(''),
    [snapshot, setSnapshot] = useState('Clean-Lab'),
    [component, setComponent] = useState('adbRoot'),
    [mirror, setMirror] = useState(''),
    [result, setResult] = useState(''),
    [busy, setBusy] = useState(false),
    [confirm, setConfirm] = useState(false);
  async function call<T>(
    id: string,
    args: Record<string, unknown> = {}
  ): Promise<T> {
    const rec = await client.invokeTool('emulator.' + id, args);
    if (!rec.ok) throw Error(rec.summary);
    return rec.data as T;
  }
  async function perform(fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      const v = await fn();
      setResult(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
    } catch (e) {
      setResult(String(e));
    } finally {
      setBusy(false);
    }
  }
  const button = (
    label: string,
    fn: () => Promise<unknown>,
    disabled = false
  ) => (
    <button
      type="button"
      className="command"
      disabled={!client.isLive || busy || disabled}
      onClick={() => void perform(fn)}
    >
      {label}
    </button>
  );
  async function detect() {
    await persist();
    const c = await call<Catalog>('detect');
    setCatalog(c);
    setProfile(
      c.profiles.includes(profile)
        ? profile
        : c.profiles.includes('Megumin-Lab')
          ? 'Megumin-Lab'
          : c.profiles[0] || ''
    );
    const dev =
      c.devices.find((d) => d.id === device) ||
      c.devices.find((d) => d.id.startsWith('emulator-'));
    setDevice(dev?.id || '');
    setEndpoint(c.endpoints[0]?.address || '');
    const status = await call<{ components: Component[] }>('sandbox_status');
    setComponents(status.components);
    return (
      '已发现 ' +
      c.profiles.length +
      ' 个 AVD、' +
      c.devices.length +
      ' 台 ADB 设备'
    );
  }
  return (
    <section className="sandbox-panel">
      <div className="pane-controls">
        {button('保存并检测模拟器', detect)}
        {button('检查虚拟化与磁盘', () => call('check_env'))}
      </div>
      {catalog && (
        <>
          <label className="setting-field">
            <span>AVD 配置</span>
            <select
              value={profile}
              onChange={(e) => setProfile(e.target.value)}
            >
              <option value="">选择 AVD</option>
              {catalog.profiles.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </label>
          <label className="setting-field">
            <span>已连接的设备</span>
            <select value={device} onChange={(e) => setDevice(e.target.value)}>
              <option value="">选择设备</option>
              {catalog.devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} · {d.id}
                </option>
              ))}
            </select>
          </label>
          <div className="pane-controls">
            {button('启动 AVD', () => call('launch', { profile }), !profile)}
            {button(
              '关闭 AVD',
              () => call('stop', { deviceId: device }),
              !device.startsWith('emulator-')
            )}
            {catalog.endpoints.length > 0 && (
              <>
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
                {button(
                  '绑定端口',
                  () => call('bind', { address: endpoint }),
                  !endpoint
                )}
              </>
            )}
          </div>
          <label className="setting-field">
            <span>快照名</span>
            <input
              value={snapshot}
              onChange={(e) => setSnapshot(e.target.value)}
            />
          </label>
          <div className="pane-controls">
            {button(
              '查看快照',
              () => call('snapshot', { deviceId: device, action: 'list' }),
              !device
            )}
            {button(
              '保存快照',
              () =>
                call('snapshot', {
                  deviceId: device,
                  action: 'save',
                  name: snapshot,
                }),
              !device
            )}
            <button
              type="button"
              className="command"
              disabled={busy || !device}
              onClick={() => setConfirm(true)}
            >
              恢复快照
            </button>
            {confirm && (
              <>
                <span>恢复将覆盖当前 AVD 的运行状态。</span>
                {button('确认恢复', () => {
                  setConfirm(false);
                  return call('snapshot', {
                    deviceId: device,
                    action: 'load',
                    name: snapshot,
                  });
                })}
                <button type="button" className="command" onClick={() => setConfirm(false)}>
                  取消恢复
                </button>
              </>
            )}
          </div>
          <div className="pane-controls">
            {button('读取沙箱状态', () =>
              call('sandbox_status', device ? { deviceId: device } : {})
            )}
            {button('校验离线资产', () => call('verify'), !catalog.bundled)}
          </div>
          {components.map((c) => (
            <details key={c.id} className="sandbox-component">
              <summary>
                {c.id}　{c.version}
              </summary>
              <code>{c.archiveSha256}</code>
              <small>
                {c.license} · {c.source}
              </small>
            </details>
          ))}
          <label className="setting-field">
            <span>沙箱组件</span>
            <select
              value={component}
              onChange={(e) => setComponent(e.target.value)}
            >
              {Object.entries({
                adbRoot: '调试镜像 Root',
                magisk: 'Magisk 管理应用',
                lsposed: 'LSPosed 模块包',
                frida: 'Frida Server (x86_64)',
                ca: '测试 CA 证书',
              }).map(([v, k]) => (
                <option value={v} key={v}>
                  {k}
                </option>
              ))}
            </select>
          </label>
          <label className="setting-field">
            <span>下载镜像地址</span>
            <input
              value={mirror}
              placeholder="默认使用上游发布源"
              onChange={(e) => setMirror(e.target.value)}
            />
          </label>
          <div className="pane-controls">
            {button(
              '装配到测试沙箱',
              () => call('provision', { deviceId: device, component }),
              !device || !catalog.bundled
            )}
            {button(
              '下载并校验组件',
              () =>
                call('download', { component, ...(mirror ? { mirror } : {}) }),
              !['magisk', 'lsposed', 'frida'].includes(component)
            )}
          </div>
        </>
      )}
      {result && (
        <pre role="status" className="sandbox-result">
          {result}
        </pre>
      )}
    </section>
  );
}
