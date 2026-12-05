import { useState } from 'react';
import { Loader2, X, FolderInput } from 'lucide-react';
import { TARGET_SLOT_OPTIONS } from './FolderImportModal.tsx';
import type { ReclassifyPayload } from '../api.ts';
import type { AssetMetaEntry } from '../types.ts';

interface AssetReclassifyModalProps {
  mode: 'edit' | 'mount';
  rel: string;
  currentMeta?: AssetMetaEntry;
  taskId?: string;
  onClose: () => void;
  onSubmit: (payload: ReclassifyPayload) => Promise<void>;
}

function guessInitialDir(rel: string, mode: 'edit' | 'mount'): string {
  const clean = rel.replace(/\\/g, '/');
  const parts = clean.split('/');
  const parent = parts.slice(0, -1).join('/');
  if (mode === 'edit' && TARGET_SLOT_OPTIONS.some((o) => o.dir === parent)) {
    return parent;
  }
  const lower = clean.toLowerCase();
  if (/\.(png|jpg|jpeg|webp)$/.test(lower)) return '02_资产/角色';
  if (/\.(mp4|mov|webm)$/.test(lower)) return '04_视频';
  if (/\.(mp3|wav|m4a|aac|flac)$/.test(lower)) return '02_资产/音色';
  if (/\.csv$/.test(lower)) return '03_分镜';
  return '02_资产';
}

export default function AssetReclassifyModal({
  mode,
  rel,
  currentMeta,
  taskId,
  onClose,
  onSubmit,
}: AssetReclassifyModalProps) {
  const fileName = rel.split('/').pop() || rel;
  const [targetDir, setTargetDir] = useState(currentMeta?.targetDir || guessInitialDir(rel, mode));
  const [entityName, setEntityName] = useState(currentMeta?.entityName || '');
  const [newName, setNewName] = useState(fileName);
  const [note, setNote] = useState(currentMeta?.note || '');
  const [applyEntityPrefix, setApplyEntityPrefix] = useState(mode === 'mount');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function handleSave() {
    setBusy(true);
    setErr('');
    try {
      await onSubmit({
        rel,
        targetDir,
        newName: newName.trim() || fileName,
        entityName: entityName.trim(),
        note: note.trim(),
        applyEntityPrefix,
        taskId,
      });
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : '保存失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="w-full max-w-lg rounded-lg bg-[#111114] border border-zinc-800 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-zinc-800 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h4 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
              <FolderInput className="w-4 h-4 text-amber-400 shrink-0" />
              {mode === 'mount' ? '将遗留资料作为独立资产挂载' : '编辑资产归属与存放位置'}
            </h4>
            <p className="font-mono text-[11px] text-zinc-400 truncate mt-0.5" title={rel}>
              当前路径：{rel}
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-zinc-500 hover:text-zinc-200">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          <div className="space-y-1.5">
            <label className="text-zinc-400 block">目标分类与存放位置</label>
            <select
              value={targetDir}
              onChange={(e) => setTargetDir(e.target.value)}
              className="w-full h-9 bg-[#09090B] border border-zinc-800 rounded-md px-3 text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
            >
              {TARGET_SLOT_OPTIONS.map((opt) => (
                <option key={opt.dir} value={opt.dir}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="text-zinc-400 block">归属人物 / 场景 / 资产编号（如 CH001_陈九、SCN001_古寨）</label>
            <input
              value={entityName}
              onChange={(e) => setEntityName(e.target.value)}
              placeholder="输入它属于哪个人物或场景，方便画布按组并排对比"
              className="w-full h-9 bg-[#09090B] border border-zinc-800 rounded-md px-3 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-amber-500"
            />
            {entityName.trim() && (
              <label className="inline-flex items-center gap-2 text-[11px] text-zinc-400 pt-1 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={applyEntityPrefix}
                  onChange={(e) => setApplyEntityPrefix(e.target.checked)}
                  className="accent-amber-500"
                />
                同步将归属名称加为文件名前缀（自动归入同一人物对比组）
              </label>
            )}
          </div>

          <div className="space-y-1.5">
            <label className="text-zinc-400 block">文件名（自动保留原扩展名）</label>
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="w-full h-9 bg-[#09090B] border border-zinc-800 rounded-md px-3 font-mono text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-zinc-400 block">人工备注（选填）</label>
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="例：一键导入误分到场景，现改归人物陈九的定妆参考"
              className="w-full h-9 bg-[#09090B] border border-zinc-800 rounded-md px-3 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-amber-500"
            />
          </div>

          {err && (
            <div className="p-2.5 rounded border border-rose-900 bg-rose-950/30 text-rose-300">{err}</div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-zinc-800 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-4 rounded-md border border-zinc-800 text-xs text-zinc-300 hover:bg-zinc-900"
          >
            取消
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleSave}
            className="h-9 px-4 inline-flex items-center gap-1.5 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold transition-colors"
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {mode === 'mount' ? '确认挂载为独立资产' : '保存并移动到位'}
          </button>
        </div>
      </div>
    </div>
  );
}
