export async function exportArtifact(
  name: string,
  contents: Blob | string,
  type = 'text/plain'
) {
  const body =
    contents instanceof Blob ? contents : new Blob([contents], { type });
  const invoke = window.__TAURI_INTERNALS__?.invoke;
  if (invoke) {
    let message: string;
    try {
      const path = await invoke<string>(
        'save_export',
        await body.arrayBuffer(),
        { headers: { 'x-megumin-filename': name } }
      );
      message = '已导出至 ' + path;
    } catch (e) {
      message = '导出失败 · ' + String(e);
    }
    window.dispatchEvent(
      new CustomEvent('megumin-export', { detail: message })
    );
    return;
  }
  const url = URL.createObjectURL(body);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1200);
}
