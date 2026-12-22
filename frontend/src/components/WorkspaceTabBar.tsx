import { FileBox, Plus, X } from 'lucide-react';
import type { WorkspaceTab } from '../types/protocol';
export function WorkspaceTabBar({
  tabs,
  active,
  base,
  disabled,
  activate,
  close,
  add,
}: {
  tabs: WorkspaceTab[];
  active: string;
  base: string;
  disabled: boolean;
  activate: (id: string) => void;
  close: (id: string) => void;
  add: () => void;
}) {
  return (
    <div className="sample-bar" data-tauri-drag-region="false">
      <div role="tablist" aria-label="已打开的 APK 与 DEX" className="sample-tabs">
        {tabs.map((tab) => (
          <div
            className="sample-tab"
            data-selected={active === tab.id}
            key={tab.id}
          >
            <button
              role="tab"
              aria-selected={active === tab.id}
              disabled={disabled}
              title={tab.fileName + ' · ' + (tab.packageName||'仅静态阅读')}
              onClick={() => activate(tab.id)}
            >
              {tab.iconUrl ? (
                <img alt="" src={base + tab.iconUrl} />
              ) : (
                <FileBox size={14} />
              )}
              <span>{tab.appName || tab.fileName}</span>
            </button>
            <button
              aria-label={'关闭样本 ' + tab.fileName}
              disabled={disabled}
              onClick={() => close(tab.id)}
            >
              <X size={12} />
            </button>
          </div>
        ))}
      </div>
      <button
        className="sample-add"
        disabled={disabled}
        aria-label="添加 APK"
        title="添加 APK 或标准 DEX"
        onClick={add}
      >
        <Plus size={16} />
      </button>
    </div>
  );
}
