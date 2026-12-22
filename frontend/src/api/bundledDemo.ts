export const demoHash = 'bebbf3c6800449e57b7fa10c94b344f63aa9df0213d685247f58a2d0cbdf35d1';
export async function bundledDemo() {
  const invoke = window.__TAURI_INTERNALS__?.invoke;
  if (!invoke) throw Error('请使用桌面便携版');
  const bytes = new Uint8Array(await invoke<number[]>('bundled_demo'));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(digest, n => n.toString(16).padStart(2, '0')).join('') !== demoHash)
    throw Error('随包示例校验失败，未打开文件');
  return new File([bytes], 'TouchLab.apk', {type: 'application/vnd.android.package-archive'});
}
