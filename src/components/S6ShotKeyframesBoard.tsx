import { useEffect, useMemo, useState } from 'react';
import {
  Film,
  Image as ImageIcon,
  Maximize2,
  Pencil,
  RotateCcw,
  Sparkles,
  Star,
  Upload,
  X,
  Zap,
  Loader2,
} from 'lucide-react';
import { apiGenerateImageDebug, apiGet, mediaUrl, type ReclassifyPayload } from '../api.ts';
import AssetReclassifyModal from './AssetReclassifyModal.tsx';
import InfoHint from './InfoHint.tsx';
import type { AssetMetaEntry, FileEntry, StarAdoption } from '../types.ts';

interface S6ShotKeyframesBoardProps {
  project: string;
  files: FileEntry[];
  allProjectFiles: FileEntry[];
  stars: Record<string, StarAdoption>;
  assetMeta?: Record<string, AssetMetaEntry>;
  aspectRatio?: '16:9' | '9:16' | 'auto';
  aspectLabel?: string;
  aiChannelEnabled?: boolean;
  viewerMode: boolean;
  onStar: (groupKey: string, rel: string) => void;
  onReject: (rel: string, fixRequest: string) => void;
  onRequestGen: (instruction: string) => void;
  onUpload: (targetDir: string, file: File) => void;
  onReclassify?: (payload: ReclassifyPayload) => Promise<void>;
  onRefresh?: () => Promise<void>;
  onNotify?: (msg: string) => void;
}

interface ParsedShotSlot {
  shotId: string;
  groupId: string;
  duration: string;
  scale: string;
  action: string;
  dialogue: string;
}

function parseS5Shots(raw: string, isMd: boolean): ParsedShotSlot[] {
  if (!raw.trim()) return [];
  let headers: string[] = [];
  let rows: string[][] = [];

  if (isMd) {
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < lines.length - 1; i++) {
      if (lines[i].includes('|') && /^\|?\s*:?-{2,}/.test(lines[i + 1].trim())) {
        headers = lines[i]
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((s) => s.trim());
        for (let j = i + 2; j < lines.length; j++) {
          if (!lines[j].includes('|')) break;
          rows.push(
            lines[j]
              .trim()
              .replace(/^\|/, '')
              .replace(/\|$/, '')
              .split('|')
              .map((s) => s.trim()),
          );
        }
        break;
      }
    }
  } else {
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length >= 2) {
      headers = lines[0].split(',').map((s) => s.trim());
      rows = lines.slice(1).map((l) => l.split(',').map((s) => s.trim()));
    }
  }

  if (headers.length === 0 || rows.length === 0) return [];
  const findCol = (preds: ((h: string) => boolean)[]) => {
    for (const p of preds) {
      const idx = headers.findIndex(p);
      if (idx >= 0) return idx;
    }
    return -1;
  };
  const shotIdx = findCol([(h) => h === '镜号', (h) => h.includes('镜号'), (h) => h.includes('镜头')]);
  const grpIdx = findCol([(h) => h.includes('生成组'), (h) => h.includes('组号')]);
  const durIdx = findCol([(h) => h.includes('时长'), (h) => h.includes('秒')]);
  const scaleIdx = findCol([(h) => h.includes('景别')]);
  const actIdx = findCol([(h) => h.includes('画面'), (h) => h.includes('动作')]);
  const dlgIdx = findCol([(h) => h === '台词', (h) => h.includes('台词')]);

  return rows.map((r, idx) => ({
    shotId: (shotIdx >= 0 ? r[shotIdx] : '') || `s01_k${String(idx + 1).padStart(2, '0')}`,
    groupId: (grpIdx >= 0 ? r[grpIdx] : '') || `GRP${String(idx + 1).padStart(2, '0')}`,
    duration: (durIdx >= 0 ? r[durIdx] : '') || '',
    scale: (scaleIdx >= 0 ? r[scaleIdx] : '') || '',
    action: (actIdx >= 0 ? r[actIdx] : '') || '',
    dialogue: (dlgIdx >= 0 ? r[dlgIdx] : '') || '',
  }));
}

export default function S6ShotKeyframesBoard({
  project,
  files,
  allProjectFiles,
  stars,
  assetMeta = {},
  aspectRatio = '9:16',
  aspectLabel = '',
  aiChannelEnabled = true,
  viewerMode,
  onStar,
  onReject,
  onRequestGen,
  onUpload,
  onReclassify,
  onRefresh,
  onNotify,
}: S6ShotKeyframesBoardProps) {
  const [ratioMode, setRatioMode] = useState<'auto' | '16:9' | '9:16'>(aspectRatio);
  const [s5Raw, setS5Raw] = useState('');
  const [zoomImg, setZoomImg] = useState<{ src: string; name: string } | null>(null);
  const [rejectTarget, setRejectTarget] = useState<FileEntry | null>(null);
  const [rejectNote, setRejectNote] = useState('');
  const [editAssetTarget, setEditAssetTarget] = useState<FileEntry | null>(null);
  const [debugBusyShot, setDebugBusyShot] = useState<string>('');

  async function handleDebugShotGen(shot: ParsedShotSlot) {
    if (debugBusyShot) return;
    setDebugBusyShot(shot.shotId);
    try {
      const prompt = `电影实拍关键帧静帧，镜号 ${shot.shotId}，景别：${shot.scale || '标准景别'}，画面动作：${shot.action || shot.dialogue || '按分镜构图执行'}，真实电影摄影布光，严格对齐人物参考长相与服装一致性`;
      const res = await apiGenerateImageDebug(project, {
        stepId: 'S6',
        targetDir: '03_分镜/图',
        filePrefix: shot.shotId,
        prompt,
        aspectRatio: ratioMode,
      });
      await onRefresh?.();
      onNotify?.(`已通过调试通道生成 ${shot.shotId} 关键帧：${res.rels.join('、')}`);
    } catch (e) {
      onNotify?.(e instanceof Error ? e.message : '调试通道出图失败');
    } finally {
      setDebugBusyShot('');
    }
  }

  useEffect(() => {
    setRatioMode(aspectRatio);
  }, [aspectRatio, project]);

  const s5BoardFile = useMemo(() => {
    const candidates = allProjectFiles
      .filter(
        (f) =>
          f.rel.startsWith('03_分镜/') &&
          !f.rel.startsWith('03_分镜/图/') &&
          (f.ext === '.csv' || f.ext === '.md') &&
          !f.name.includes('生成组') &&
          !/^readme/i.test(f.name),
      )
      .sort((a, b) => Number(b.name.includes('分镜')) - Number(a.name.includes('分镜')) || b.mtime - a.mtime);
    return candidates[0] || null;
  }, [allProjectFiles]);

  useEffect(() => {
    let active = true;
    if (!s5BoardFile) {
      setS5Raw('');
      return;
    }
    apiGet<{ rel: string; content: string }>(
      `/api/projects/${encodeURIComponent(project)}/file?rel=${encodeURIComponent(s5BoardFile.rel)}`,
    )
      .then((d) => {
        if (active) setS5Raw(d.content || '');
      })
      .catch(() => {
        if (active) setS5Raw('');
      });
    return () => {
      active = false;
    };
  }, [project, s5BoardFile?.rel, s5BoardFile?.mtime]);

  const imgFiles = useMemo(
    () => files.filter((f) => ['.png', '.jpg', '.jpeg', '.webp'].includes(f.ext)),
    [files],
  );

  const shots = useMemo(
    () => parseS5Shots(s5Raw, Boolean(s5BoardFile?.rel.toLowerCase().endsWith('.md'))),
    [s5Raw, s5BoardFile],
  );

  // 将 03_分镜/图/ 的关键帧按 S5 镜号一一归槽（如 s01_k01_v01 / s01_k01_v02 -> s01_k01）
  const { shotGroups, unmatchedImgs } = useMemo(() => {
    const usedRels = new Set<string>();
    const mapped = shots.map((shot) => {
      const lowId = shot.shotId.toLowerCase();
      const matched = imgFiles
        .filter((f) => f.name.toLowerCase().includes(lowId))
        .sort((a, b) => a.name.localeCompare(b.name));
      matched.forEach((f) => usedRels.add(f.rel));
      return { shot, images: matched };
    });
    const unmatched = imgFiles.filter((f) => !usedRels.has(f.rel)).sort((a, b) => a.name.localeCompare(b.name));
    return { shotGroups: mapped, unmatchedImgs: unmatched };
  }, [shots, imgFiles]);

  const aspectClass =
    ratioMode === '16:9' ? 'aspect-video' : ratioMode === '9:16' ? 'aspect-[9/16]' : 'aspect-[4/3]';
  const versionGridClass =
    ratioMode === '9:16' ? 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4' : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3';

  const doneShotCount = shotGroups.filter(({ shot, images }) => {
    if (stars?.[shot.shotId]?.rel) return true;
    return images.some((img) => Object.values(stars).some((st) => st?.rel === img.rel));
  }).length;

  return (
    <section className="space-y-4">
      {/* 顶部栏：仅标题 + ⓘ说明 + 数据统计 + 画幅切换 + 批量导入，无常驻解释长句 */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-zinc-800/80 select-none">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <h3 className="text-base font-semibold text-zinc-100">按镜头关键帧对比</h3>
          <InfoHint
            title="S6 分镜关键帧审图"
            lines={[
              '以 S5 分镜脚本的每个镜头为格子，把同一镜头的多个版本关键帧并排对比。',
              '点击「采用此版」锁定该镜关键帧；点击「退回」可写明修改点交给助手重画。',
              aspectLabel ? `当前立项画幅：${aspectLabel}` : '支持切换原比例 / 16:9 / 9:16 审片。',
            ]}
          />
          <span className="text-xs font-mono tabular-nums text-zinc-400">
            {shots.length} 镜 · {imgFiles.length} 张图 · 已采用 {doneShotCount}/{shots.length || 0}
          </span>
          {aspectLabel && (
            <span className="text-[11px] font-mono text-zinc-500">· {aspectLabel}</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex p-0.5 rounded-md bg-[#111116] border border-zinc-800">
            {(
              [
                ['auto', '原比例'],
                ['16:9', '16:9'],
                ['9:16', '9:16'],
              ] as const
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                onClick={() => setRatioMode(m)}
                className={`px-2.5 py-1 rounded text-[11px] transition-colors whitespace-nowrap ${
                  ratioMode === m ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {!viewerMode && (
            <label className="h-8 inline-flex items-center gap-1.5 px-3 rounded-md border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs font-medium text-zinc-200 cursor-pointer whitespace-nowrap shrink-0 transition-colors">
              <Upload className="w-3.5 h-3.5" />
              导入关键帧
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) onUpload('03_分镜/图', file);
                  e.target.value = '';
                }}
              />
            </label>
          )}
        </div>
      </div>

      {/* 主体：一镜一格（严格按 S5 镜号序列排布） */}
      {shots.length === 0 ? (
        <div className="px-4 py-3 rounded-lg border border-zinc-800 bg-[#111116] flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400 select-none">
          <span className="inline-flex items-center gap-2">
            <Film className="w-4 h-4 text-zinc-500" />
            还没有 S5 分镜脚本镜头，先在 S5 拆出镜号后，这里会自动按「一镜一格」排好关键帧槽位。
          </span>
        </div>
      ) : (
        <div className="space-y-3.5">
          {shotGroups.map(({ shot, images }, idx) => {
            const groupKey = shot.shotId;
            const adoptedRel =
              stars?.[groupKey]?.rel ||
              images.find((img) => Object.values(stars).some((st) => st?.rel === img.rel))?.rel;

            return (
              <div key={`${shot.shotId}-${idx}`} className="rounded-xl spotlight-card overflow-hidden">
                {/* 镜头条头：固定列宽对齐（镜号 / 组号 / 时长 / 景别 / 画面摘要 / 状态列 / 操作钮） */}
                <div className="px-4 py-2.5 spotlight-card-header flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-3">
                  <div className="flex items-center gap-2.5 min-w-0 flex-1 overflow-hidden">
                    <span className="font-mono text-xs font-semibold text-amber-300 w-16 shrink-0 truncate">
                      {shot.shotId}
                    </span>
                    {shot.groupId && (
                      <span className="font-mono text-[11px] text-zinc-400 w-12 shrink-0 truncate">
                        {shot.groupId}
                      </span>
                    )}
                    {shot.duration && (
                      <span className="font-mono text-[11px] tabular-nums text-zinc-400 w-8 text-right shrink-0">
                        {shot.duration.endsWith('s') ? shot.duration : `${shot.duration}s`}
                      </span>
                    )}
                    {shot.scale && (
                      <span className="text-[11px] text-zinc-400 w-12 shrink-0 truncate">{shot.scale}</span>
                    )}
                    {(shot.action || shot.dialogue) && (
                      <span
                        title={shot.action || shot.dialogue}
                        className="text-xs text-zinc-200 truncate min-w-0 flex-1"
                      >
                        {shot.action || shot.dialogue}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center justify-end gap-2 shrink-0 select-none">
                    <span
                      className={`w-16 text-right text-[11px] font-medium tabular-nums whitespace-nowrap shrink-0 ${
                        adoptedRel ? 'text-emerald-400' : images.length > 0 ? 'text-amber-300' : 'text-zinc-500'
                      }`}
                    >
                      {adoptedRel ? '★ 已定稿' : images.length > 0 ? `${images.length} 版待选` : '待出图'}
                    </span>

                    {!viewerMode && (
                      <>
                        <label className="h-7 px-2.5 inline-flex items-center gap-1 rounded border border-zinc-700/80 bg-[#161925] hover:bg-zinc-800 text-[11px] text-zinc-200 cursor-pointer whitespace-nowrap">
                          <Upload className="w-3 h-3" />
                          导入本镜
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) {
                                const renamed = file.name.toLowerCase().includes(shot.shotId.toLowerCase())
                                  ? file
                                  : new File([file], `${shot.shotId}_v0${images.length + 1}_${file.name}`, {
                                      type: file.type,
                                    });
                                onUpload('03_分镜/图', renamed);
                              }
                              e.target.value = '';
                            }}
                          />
                        </label>
                        {aiChannelEnabled && (
                          <button
                            type="button"
                            disabled={Boolean(debugBusyShot)}
                            onClick={() => void handleDebugShotGen(shot)}
                            className="h-7 px-2.5 inline-flex items-center gap-1 rounded bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 text-[11px] font-semibold whitespace-nowrap transition-colors"
                          >
                            {debugBusyShot === shot.shotId ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Zap className="w-3 h-3" />
                            )}
                            {debugBusyShot === shot.shotId ? '出图中…' : '调试出图'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            onRequestGen(
                              `为镜号 ${shot.shotId}（${shot.scale || '标准景别'}，${shot.action || shot.dialogue || '按分镜描述'}）生成关键帧，出 2–3 版对比`,
                            )
                          }
                          className="h-7 px-2.5 inline-flex items-center gap-1 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-[11px] text-amber-300 whitespace-nowrap transition-colors"
                        >
                          <Sparkles className="w-3 h-3" />
                          派发信箱
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* 格内关键帧多版对比区：无图时紧凑一行槽位，有图时并排多版卡片 */}
                <div className="p-3.5">
                  {images.length === 0 ? (
                    <div className="px-3.5 py-2.5 rounded-lg border border-dashed border-zinc-700/70 bg-[#141722]/70 flex items-center justify-between gap-2 text-xs text-zinc-400 select-none">
                      <span className="inline-flex items-center gap-2 min-w-0">
                        <ImageIcon className="w-4 h-4 text-zinc-500 shrink-0" />
                        <span className="truncate">{shot.shotId} 暂无关键帧版本</span>
                      </span>
                    </div>
                  ) : (
                    <div className={`grid gap-3 ${versionGridClass}`}>
                      {images.map((img, vIdx) => {
                        const isStar = adoptedRel === img.rel;
                        const src = `${mediaUrl(project, img.rel)}?t=${img.mtime}`;
                        const meta = assetMeta[img.rel];
                        return (
                          <article
                            key={img.rel}
                            className={`rounded-lg overflow-hidden border bg-[#11131B] transition-colors ${
                              isStar ? 'border-amber-500' : 'border-zinc-800 hover:border-zinc-600'
                            }`}
                          >
                            <div className="relative group bg-black">
                              <div className={`${aspectClass} w-full flex items-center justify-center overflow-hidden`}>
                                <img
                                  src={src}
                                  alt={img.name}
                                  referrerPolicy="no-referrer"
                                  className="w-full h-full object-contain"
                                />
                              </div>
                              <button
                                type="button"
                                onClick={() => setZoomImg({ src, name: img.name })}
                                title="放大审图"
                                className="absolute top-2 right-2 h-7 w-7 inline-flex items-center justify-center rounded-md bg-black/75 text-zinc-200 hover:bg-black opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
                              >
                                <Maximize2 className="w-3.5 h-3.5" />
                              </button>
                              <div className="absolute bottom-1.5 left-2 right-2 flex items-center justify-between text-[11px] bg-black/65 px-2 py-0.5 rounded">
                                <span className="font-mono text-zinc-100 truncate">
                                  v{String(vIdx + 1).padStart(2, '0')} · {img.name}
                                </span>
                                {isStar && <span className="text-amber-400 font-semibold shrink-0 ml-1">★</span>}
                              </div>
                            </div>

                            {!viewerMode && (
                              <div className="px-2.5 py-2 flex items-center gap-1.5 border-t border-zinc-800/80">
                                <button
                                  type="button"
                                  onClick={() => onStar(groupKey, img.rel)}
                                  className={`flex-1 h-7 inline-flex items-center justify-center gap-1 rounded text-[11px] font-medium whitespace-nowrap transition-colors ${
                                    isStar
                                      ? 'bg-amber-500 text-zinc-950 font-semibold'
                                      : 'bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-zinc-800'
                                  }`}
                                >
                                  <Star className="w-3 h-3" />
                                  {isStar ? '已采用' : '采用'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setRejectTarget(img);
                                    setRejectNote('');
                                  }}
                                  className="h-7 px-2 inline-flex items-center gap-1 rounded bg-zinc-900 hover:bg-rose-950/70 border border-zinc-800 hover:border-rose-800 text-[11px] text-zinc-300 hover:text-rose-200 whitespace-nowrap"
                                >
                                  <RotateCcw className="w-3 h-3" />
                                  退回
                                </button>
                                {onReclassify && (
                                  <button
                                    type="button"
                                    onClick={() => setEditAssetTarget(img)}
                                    title={meta?.note || '改归属'}
                                    className="h-7 px-1.5 inline-flex items-center rounded border border-zinc-800 bg-zinc-900 hover:text-amber-300 text-zinc-400"
                                  >
                                    <Pencil className="w-3 h-3" />
                                  </button>
                                )}
                              </div>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 未匹配到 S5 镜号的额外分镜图兜底展示 */}
      {unmatchedImgs.length > 0 && (
        <div className="rounded-xl spotlight-card p-4 space-y-3">
          <div className="text-xs font-semibold text-zinc-300 select-none">
            其他分镜图（未含 S5 镜号前缀，{unmatchedImgs.length} 张）
          </div>
          <div className={`grid gap-3 ${versionGridClass}`}>
            {unmatchedImgs.map((img) => {
              const gKey = img.name.replace(/_v\d+.*$/i, '').replace(/\.[^.]+$/, '');
              const isStar = stars?.[gKey]?.rel === img.rel;
              const src = `${mediaUrl(project, img.rel)}?t=${img.mtime}`;
              return (
                <article
                  key={img.rel}
                  className={`rounded-lg overflow-hidden border bg-[#11131B] ${
                    isStar ? 'border-amber-500' : 'border-zinc-800'
                  }`}
                >
                  <div className="relative group bg-black">
                    <div className={`${aspectClass} w-full flex items-center justify-center overflow-hidden`}>
                      <img src={src} alt={img.name} referrerPolicy="no-referrer" className="w-full h-full object-contain" />
                    </div>
                    <button
                      type="button"
                      onClick={() => setZoomImg({ src, name: img.name })}
                      className="absolute top-2 right-2 h-7 w-7 inline-flex items-center justify-center rounded-md bg-black/75 text-zinc-200 opacity-0 group-hover:opacity-100"
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="px-2.5 py-2 flex items-center justify-between gap-2 text-[11px] border-t border-zinc-800/80">
                    <span className="font-mono text-zinc-300 truncate">{img.name}</span>
                    {!viewerMode && (
                      <button
                        type="button"
                        onClick={() => onStar(gKey, img.rel)}
                        className={`px-2 py-0.5 rounded font-medium shrink-0 ${
                          isStar ? 'bg-amber-500 text-zinc-950' : 'bg-zinc-800 text-zinc-200'
                        }`}
                      >
                        {isStar ? '已采用' : '采用'}
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}

      {/* 放大灯箱 */}
      {zoomImg && (
        <div
          className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-6"
          onClick={() => setZoomImg(null)}
        >
          <div className="relative max-w-4xl max-h-[90vh] flex flex-col items-center" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setZoomImg(null)}
              className="self-end mb-2 h-8 px-3 inline-flex items-center gap-1 rounded-md bg-zinc-900 border border-zinc-700 text-xs text-zinc-200"
            >
              <X className="w-3.5 h-3.5" /> 关闭
            </button>
            <img
              src={zoomImg.src}
              alt={zoomImg.name}
              referrerPolicy="no-referrer"
              className="max-h-[80vh] rounded-lg border border-zinc-800 object-contain"
            />
            <div className="mt-2 text-xs font-mono text-zinc-300">{zoomImg.name}</div>
          </div>
        </div>
      )}

      {/* 退回批注弹窗 */}
      {rejectTarget && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-md p-5 rounded-lg bg-[#111114] border border-zinc-800 space-y-4">
            <h4 className="text-sm font-semibold text-zinc-100">退回重画 · {rejectTarget.name}</h4>
            <textarea
              rows={4}
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value)}
              placeholder="写明哪一处不对、怎么改…"
              className="w-full rounded-md p-3 text-sm spotlight-input"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="h-9 px-4 rounded-md border border-zinc-800 text-xs text-zinc-300 hover:bg-zinc-900"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!rejectNote.trim()}
                onClick={() => {
                  onReject(rejectTarget.rel, rejectNote.trim());
                  setRejectTarget(null);
                }}
                className="h-9 px-4 rounded-md bg-rose-600 hover:bg-rose-500 disabled:bg-zinc-800 disabled:text-zinc-500 text-xs font-medium text-white"
              >
                提交重画要求
              </button>
            </div>
          </div>
        </div>
      )}

      {editAssetTarget && onReclassify && (
        <AssetReclassifyModal
          mode="edit"
          rel={editAssetTarget.rel}
          currentMeta={assetMeta[editAssetTarget.rel]}
          onClose={() => setEditAssetTarget(null)}
          onSubmit={onReclassify}
        />
      )}
    </section>
  );
}
