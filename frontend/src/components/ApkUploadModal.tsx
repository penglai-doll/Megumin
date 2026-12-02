import React, { useEffect, useRef, useState } from 'react';
import { FileArchive, FolderOpen, Upload, X } from 'lucide-react';
import { MeguminCrest } from './Icons';

interface ApkUploadModalProps {
  open: boolean;
  onClose: () => void;
  isLiveBackend: boolean;
  onUploadFile: (file: File) => Promise<void>;
  onOpenPath: (path: string) => Promise<void>;
}

export const ApkUploadModal: React.FC<ApkUploadModalProps> = ({
  open,
  onClose,
  isLiveBackend,
  onUploadFile,
  onOpenPath,
}) => {
  const [dragging, setDragging] = useState(false);
  const [localPath, setLocalPath] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !loading) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, loading, onClose]);

  if (!open) return null;

  const handleFile = async (file: File) => {
    setError(null);
    setLoading(true);
    try {
      await onUploadFile(file);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载 APK 失败');
    } finally {
      setLoading(false);
    }
  };

  const handlePathSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!localPath.trim()) return;
    setError(null);
    setLoading(true);
    try {
      await onOpenPath(localPath.trim());
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '打开路径失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-[color:var(--surface-high,#13101d)] border border-[#e63946]/35 rounded-2xl shadow-[0_24px_90px_rgba(0,0,0,0.85)] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.08]">
          <div className="flex items-center gap-2.5">
            <MeguminCrest className="w-6 h-6" />
            <div>
              <h3 className="text-sm font-display font-semibold text-white">载入目标 APK</h3>
              <p className="text-[11px] text-[#968ca9]">
                {isLiveBackend
                  ? '直连 Rust 引擎：纯内存解包 AXML / ARSC / 多 DEX / Native ELF'
                  : '当前为前端预览模式 · 启动 Rust 后端后自动切换真机解析'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#968ca9] hover:text-white hover:bg-white/[0.06] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              const file = e.dataTransfer.files[0];
              if (file) void handleFile(file);
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`group flex flex-col items-center justify-center py-9 px-6 rounded-xl border-2 border-dashed transition-all cursor-pointer ${
              dragging
                ? 'border-[#ff5263] bg-[#e63946]/12'
                : 'border-white/[0.12] hover:border-[#e63946]/55 bg-[color:var(--surface-low,#0d0b14)]'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".apk,.xapk,.zip"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleFile(file);
              }}
            />
            <div className="w-12 h-12 rounded-xl bg-[#e63946]/15 border border-[#e63946]/35 flex items-center justify-center mb-3 group-hover:scale-105 transition-transform">
              {loading ? (
                <FileArchive className="w-6 h-6 text-[#fcd34d] animate-pulse" />
              ) : (
                <Upload className="w-6 h-6 text-[#ff5263]" />
              )}
            </div>
            <p className="text-sm font-medium text-white">
              {loading ? '正在解封 APK 归档...' : '拖拽 .apk 文件到此处，或点击选择'}
            </p>
            <p className="text-xs text-[#877d9c] mt-1">
              内置纯 Rust 引擎，无需配置 jadx / apktool / adb 外部目录
            </p>
          </div>

          <form onSubmit={handlePathSubmit} className="space-y-2">
            <label className="text-[11px] uppercase tracking-wider text-[#968ca9] font-medium flex items-center gap-1.5">
              <FolderOpen className="w-3.5 h-3.5 text-[#fcd34d]" />
              或直接输入本机 APK 绝对路径
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={localPath}
                onChange={(e) => setLocalPath(e.target.value)}
                placeholder="E:\Samples\app-release.apk"
                className="flex-1 bg-[color:var(--surface-low,#0d0b14)] border border-white/[0.1] rounded-lg px-3 py-2 text-xs font-mono-code text-white placeholder-[#5e5572] focus:outline-none focus:border-[#e63946]/60"
              />
              <button
                type="submit"
                disabled={loading || !localPath.trim()}
                className="px-4 py-2 rounded-lg text-xs font-semibold bg-[#e63946] hover:bg-[#ff5263] disabled:opacity-40 text-white transition-colors cursor-pointer"
              >
                载入
              </button>
            </div>
          </form>

          {error && (
            <div className="p-3 rounded-lg bg-[#e63946]/15 border border-[#e63946]/40 text-xs text-[#ff8b96]">
              {error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
