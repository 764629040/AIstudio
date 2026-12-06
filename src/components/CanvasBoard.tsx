import { useEffect, useRef, useState } from 'react';
import {
  Star,
  RotateCcw,
  Upload,
  Send,
  Maximize2,
  X,
  Image as ImageIcon,
  Pencil,
  FolderPlus,
  MoreHorizontal,
  Sparkles,
  Zap,
  Loader2,
} from 'lucide-react';
import { apiGenerateImageDebug, mediaUrl, type ReclassifyPayload } from '../api.ts';
import AssetReclassifyModal from './AssetReclassifyModal.tsx';
import InfoHint from './InfoHint.tsx';
import type { AssetMetaEntry, FileEntry, StarAdoption } from '../types.ts';

interface CanvasBoardProps {
  project: string;
  stepId: 'S4' | 'S6';
  files: FileEntry[];
  stars: Record<string, StarAdoption>;
  assetMeta?: Record<string, AssetMetaEntry>;
  aspectRatio?: '16:9' | '9:16' | 'auto';
  aspectLabel?: string;
  agentStatus?: string;
  aiChannelEnabled?: boolean;
  viewerMode: boolean;
  onStar: (groupKey: string, rel: string) => void;
  onReject: (rel: string, fixRequest: string) => void;
  onRequestGen: (instruction: string) => void;
  onUpload: (targetDir: string, file: File) => void;
  onReclassify?: (payload: ReclassifyPayload) => Promise<void>;
  onOpenAppendImport?: () => void;
  onOpenMcpGuide?: () => void;
  onRefresh?: () => Promise<void>;
  onNotify?: (msg: string) => void;
}

function StudioImage({
  src,
  alt,
  aspectClass,
  autoFit = false,
}: {
  src: string;
  alt: string;
  aspectClass: string;
  autoFit?: boolean;
}) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div className={`${aspectClass} w-full bg-zinc-900 flex flex-col items-center justify-center gap-2 text-zinc-500 p-4`}>
        <ImageIcon className="w-6 h-6" />
        <span className="text-xs text-center truncate max-w-full">{alt}</span>
      </div>
    );
  }

  return (
    <div className={`${aspectClass} w-full bg-black overflow-hidden flex items-center justify-center`}>
      <img
        src={src}
        alt={alt}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={autoFit ? 'w-full max-h-[320px] object-contain' : 'w-full h-full object-contain'}
      />
    </div>
  );
}

export default function CanvasBoard({
  project,
  stepId,
  files,
  stars,
  assetMeta = {},
  aspectRatio = 'auto',
  aspectLabel = '',
  agentStatus = 'idle',
  aiChannelEnabled = true,
  viewerMode,
  onStar,
  onReject,
  onRequestGen,
  onUpload,
  onReclassify,
  onOpenAppendImport,
  onOpenMcpGuide,
  onRefresh,
  onNotify,
}: CanvasBoardProps) {
  const [zoomImg, setZoomImg] = useState<{ src: string; name: string } | null>(null);
  const [rejectTarget, setRejectTarget] = useState<FileEntry | null>(null);
  const [editAssetTarget, setEditAssetTarget] = useState<FileEntry | null>(null);
  const [rejectNote, setRejectNote] = useState('');
  const [genPrompt, setGenPrompt] = useState('');
  const [genBarOpen, setGenBarOpen] = useState(false);
  const [debugGenBusy, setDebugGenBusy] = useState(false);
  const [canvasMoreOpen, setCanvasMoreOpen] = useState(false);
  const canvasMoreRef = useRef<HTMLDivElement | null>(null);

  async function handleDebugImageGen() {
    const clean = genPrompt.trim();
    if (!clean || debugGenBusy) return;
    setDebugGenBusy(true);
    try {
      const prefix =
        stepId === 'S4'
          ? uploadSubDir.includes('场景')
            ? 'SCN_AI调试'
            : uploadSubDir.includes('道具')
              ? 'PRP_AI调试'
              : 'CH_AI调试'
          : 'S6_AI调试';
      const res = await apiGenerateImageDebug(project, {
        stepId,
        targetDir: stepId === 'S4' ? uploadSubDir : '03_分镜/图',
        filePrefix: prefix,
        prompt: clean,
        aspectRatio,
      });
      setGenPrompt('');
      setGenBarOpen(false);
      await onRefresh?.();
      onNotify?.(`已通过 AI 调试通道生成并写入：${res.rels.join('、')}`);
    } catch (e) {
      onNotify?.(e instanceof Error ? e.message : '调试通道生图失败');
    } finally {
      setDebugGenBusy(false);
    }
  }

  useEffect(() => {
    if (!canvasMoreOpen) return;
    const onDown = (e: PointerEvent) => {
      if (canvasMoreRef.current?.contains(e.target as Node)) return;
      setCanvasMoreOpen(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [canvasMoreOpen]);
  const [uploadSubDir, setUploadSubDir] = useState(stepId === 'S4' ? '02_资产/角色' : '03_分镜/图');
  const [ratioMode, setRatioMode] = useState<'auto' | '16:9' | '9:16'>(aspectRatio);

  useEffect(() => {
    setRatioMode(aspectRatio);
  }, [aspectRatio, project]);

  const imgFiles = files.filter((f) => ['.png', '.jpg', '.jpeg', '.webp'].includes(f.ext));

  // 按资产号或镜号前缀归组做并排对比（如 CH001_陈九_v01.jpg -> CH001_陈九）
  const groups: Record<string, FileEntry[]> = {};
  for (const f of imgFiles) {
    const key = f.name.replace(/_v\d+.*$/i, '').replace(/\.[^.]+$/, '');
    groups[key] = groups[key] || [];
    groups[key].push(f);
  }
  for (const k of Object.keys(groups)) {
    groups[k].sort((a, b) => a.name.localeCompare(b.name));
  }

  const hasImages = Object.keys(groups).length > 0;

  const renderMoreMenu = () => {
    if (viewerMode || stepId !== 'S4') return null;
    return (
      <div ref={canvasMoreRef} className="relative group/canvasmore">
        <button
          type="button"
          onClick={() => setCanvasMoreOpen((v) => !v)}
          aria-label="更多上传选项（批量追加资产文件夹、上传分类目录）"
          className="h-8 px-2.5 inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-[#111116] hover:bg-zinc-900 text-xs text-zinc-400 hover:text-zinc-200 whitespace-nowrap transition-colors"
        >
          <MoreHorizontal className="w-3.5 h-3.5" />
          更多
        </button>
        {!canvasMoreOpen && (
          <div
            role="tooltip"
            className="pointer-events-none opacity-0 group-hover/canvasmore:opacity-100 transition-opacity duration-150 absolute right-0 bottom-full mb-1.5 z-40 px-2.5 py-1.5 rounded-md border border-zinc-700 bg-[#0B0C11] text-[11px] text-zinc-300 shadow-xl whitespace-nowrap"
          >
            内含：上传分类目录 · 批量追加资产文件夹
          </div>
        )}
        {canvasMoreOpen && (
          <div className="absolute right-0 mt-1.5 z-50 w-60 rounded-lg border border-zinc-700 bg-[#111116] shadow-2xl p-2.5 space-y-2.5 text-xs">
              <div className="space-y-1">
                <label className="block text-[11px] text-zinc-400">上传存放分类目录</label>
                <select
                  value={uploadSubDir}
                  onChange={(e) => setUploadSubDir(e.target.value)}
                  aria-label="选择上传分类目录"
                  className="w-full h-8 bg-[#0B0C11] border border-zinc-700 rounded-md px-2 text-xs text-zinc-200 focus:outline-none focus:border-amber-500"
                >
                  <option value="02_资产/角色">放入 02_资产/角色</option>
                  <option value="02_资产/场景">放入 02_资产/场景</option>
                  <option value="02_资产/道具">放入 02_资产/道具</option>
                  <option value="02_资产/动物">放入 02_资产/动物</option>
                </select>
              </div>
              {onOpenAppendImport && (
                <button
                  type="button"
                  onClick={() => {
                    setCanvasMoreOpen(false);
                    onOpenAppendImport();
                  }}
                  className="w-full h-8 px-2.5 inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-xs font-medium text-amber-300 transition-colors"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  批量追加资产文件夹
                </button>
              )}
            </div>
        )}
      </div>
    );
  };

  // S4 无参考图时折叠成单行轻提示条，绝不渲染大空框霸占首屏
  if (stepId === 'S4' && !hasImages) {
    return (
      <section className="space-y-2.5">
        <div className="px-4 py-2.5 rounded-lg border border-zinc-800/90 bg-[#111218] flex flex-wrap items-center justify-between gap-3 select-none">
          <div className="flex items-center gap-2 min-w-0">
            <ImageIcon className="w-4 h-4 text-zinc-500 shrink-0" />
            <span className="text-xs font-medium text-zinc-200">参考图对比</span>
            <InfoHint
              title="资产参考图并排对比"
              lines={[
                '同组多版参考图上传或生成后会在此自动展开并排对比。',
                '点击「采用此版」自动锁定为定稿图，点击「退回」派发给助手重画。',
              ]}
            />
            <span className="text-xs text-zinc-500">· 还没有参考图</span>
          </div>

          {!viewerMode && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <label className="h-8 inline-flex items-center gap-1.5 px-3 rounded-md border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs font-medium text-zinc-200 cursor-pointer whitespace-nowrap transition-colors">
                <Upload className="w-3.5 h-3.5" />
                导入本地图
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) onUpload(uploadSubDir, file);
                    e.target.value = '';
                  }}
                />
              </label>
              <button
                type="button"
                onClick={() => setGenBarOpen((v) => !v)}
                className={`h-8 inline-flex items-center gap-1.5 px-3 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                  genBarOpen
                    ? 'bg-amber-500 text-zinc-950 font-semibold'
                    : 'border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                交给 AI 生成
              </button>
              {renderMoreMenu()}
            </div>
          )}
        </div>

        {!viewerMode && genBarOpen && (
          <div className="px-4 py-3 rounded-lg border border-zinc-800 bg-[#0E1017] flex flex-wrap items-center gap-2">
            <input
              value={genPrompt}
              onChange={(e) => setGenPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && genPrompt.trim()) {
                  if (aiChannelEnabled) {
                    void handleDebugImageGen();
                  } else {
                    onRequestGen(genPrompt.trim());
                    setGenPrompt('');
                    setGenBarOpen(false);
                  }
                }
              }}
              placeholder="描述想生成的角色或场景参考图（例：CH001 陈九半身照，冷暖对比，出 1 张）"
              className="flex-1 min-w-[200px] h-9 rounded-md px-3 text-xs spotlight-input"
            />
            {aiChannelEnabled && (
              <button
                type="button"
                disabled={!genPrompt.trim() || debugGenBusy}
                onClick={() => void handleDebugImageGen()}
                className="h-9 inline-flex items-center gap-1.5 px-3.5 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold whitespace-nowrap"
              >
                {debugGenBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
                {debugGenBusy ? '正在生图…' : '立即调试出图'}
              </button>
            )}
            <button
              type="button"
              disabled={!genPrompt.trim() || debugGenBusy}
              onClick={() => {
                if (genPrompt.trim()) {
                  onRequestGen(genPrompt.trim());
                  setGenPrompt('');
                  setGenBarOpen(false);
                }
              }}
              className="h-9 inline-flex items-center gap-1.5 px-3.5 rounded-md border border-zinc-700 text-zinc-200 hover:bg-zinc-800 disabled:opacity-50 text-xs font-medium whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              发往信箱
            </button>
            {agentStatus === 'idle' && onOpenMcpGuide && (
              <button
                type="button"
                onClick={onOpenMcpGuide}
                className="text-[11px] text-amber-400 hover:text-amber-300 underline underline-offset-2 whitespace-nowrap"
              >
                接入本地助手 →
              </button>
            )}
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4 pb-3 border-b border-zinc-800/80 select-none">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <h3 className="text-base font-semibold text-zinc-100">
            {stepId === 'S4' ? '资产参考图并排对比' : '分镜关键帧并排对比'}
          </h3>
          <InfoHint
            title={stepId === 'S4' ? '资产参考图对比' : '分镜关键帧对比'}
            lines={[
              '同组多版原比例并排审图，不裁剪构图。',
              '点击「采用此版」自动回写定稿台账，点击「退回」可写明修改点重画。',
            ]}
          />
          <span className="text-xs font-mono tabular-nums text-zinc-400">
            {imgFiles.length} 张 · {Object.keys(groups).length} 组
          </span>
          {stepId === 'S6' && aspectLabel && (
            <span className="text-xs font-mono text-zinc-500">· {aspectLabel}</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {stepId === 'S6' && (
            <div className="inline-flex p-0.5 rounded-md bg-[#111114] border border-zinc-800">
              {(
                [
                  ['auto', '原比例'],
                  ['16:9', '16:9 横屏'],
                  ['9:16', '9:16 竖屏'],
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
          )}
          {!viewerMode && (
            <>
              <label className="h-8 inline-flex items-center gap-1.5 px-3 rounded-md border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs font-medium text-zinc-200 cursor-pointer whitespace-nowrap shrink-0 transition-colors">
                <Upload className="w-3.5 h-3.5" />
                导入本地图
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) onUpload(stepId === 'S4' ? uploadSubDir : '03_分镜/图', file);
                    e.target.value = '';
                  }}
                />
              </label>
              <button
                type="button"
                onClick={() => setGenBarOpen((v) => !v)}
                className="h-8 inline-flex items-center gap-1.5 px-3 rounded-md border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-xs font-medium text-amber-300 whitespace-nowrap shrink-0 transition-colors"
              >
                <Sparkles className="w-3.5 h-3.5" />
                交给 AI 生成
              </button>
              {renderMoreMenu()}
            </>
          )}
        </div>
      </div>

      {!viewerMode && genBarOpen && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={genPrompt}
            onChange={(e) => setGenPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && genPrompt.trim()) {
                if (aiChannelEnabled) {
                  void handleDebugImageGen();
                } else {
                  onRequestGen(genPrompt.trim());
                  setGenPrompt('');
                  setGenBarOpen(false);
                }
              }
            }}
            placeholder={
              stepId === 'S4'
                ? '描述你想生成的角色或场景参考图（例：主角侧面半身照，自然光影，出 1 张）'
                : '描述需要生成的分镜画面（例：按分镜表生成第 2 镜关键帧）'
            }
            className="flex-1 min-w-[200px] h-9 rounded-md px-3 text-xs spotlight-input"
          />
          {aiChannelEnabled && (
            <button
              type="button"
              onClick={() => void handleDebugImageGen()}
              disabled={!genPrompt.trim() || debugGenBusy}
              className="h-9 inline-flex items-center gap-1.5 px-3.5 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold whitespace-nowrap shrink-0"
            >
              {debugGenBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
              {debugGenBusy ? '正在生图…' : '立即调试出图'}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              if (genPrompt.trim()) {
                onRequestGen(genPrompt.trim());
                setGenPrompt('');
                setGenBarOpen(false);
              }
            }}
            disabled={!genPrompt.trim() || debugGenBusy}
            className="h-9 inline-flex items-center gap-1.5 px-3.5 rounded-md border border-zinc-700 text-zinc-200 hover:bg-zinc-800 disabled:opacity-50 text-xs font-medium whitespace-nowrap shrink-0"
          >
            <Send className="w-3.5 h-3.5" />
            发往信箱
          </button>
          {agentStatus === 'idle' && onOpenMcpGuide && (
            <button
              type="button"
              onClick={onOpenMcpGuide}
              className="text-[11px] text-amber-400 hover:text-amber-300 underline underline-offset-2 whitespace-nowrap shrink-0"
            >
              接入本地助手 →
            </button>
          )}
        </div>
      )}

      {!hasImages ? (
        <div className="px-4 py-3 rounded-lg border border-zinc-800 bg-[#111114]/60 text-xs text-zinc-400 select-none">
          还没有图片，点击右上角「导入本地图」或「交给 AI 生成」。
        </div>
      ) : (
        <div className="space-y-8">
          {Object.entries(groups).map(([groupKey, list]) => {
            const adopted = stars?.[groupKey]?.rel;
            const isLandscapeGroup = groupKey.startsWith('SCN') || groupKey.startsWith('SC');
            const isS6Landscape = stepId === 'S6' && ratioMode !== '9:16';
            const aspectClass =
              stepId === 'S6'
                ? ratioMode === '16:9'
                  ? 'aspect-video'
                  : ratioMode === '9:16'
                    ? 'aspect-[9/16]'
                    : 'min-h-[180px]'
                : isLandscapeGroup
                  ? 'aspect-video'
                  : 'aspect-[3/4]';
            const gridColsClass =
              stepId === 'S6'
                ? isS6Landscape
                  ? 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3'
                  : 'grid-cols-2 lg:grid-cols-4'
                : isLandscapeGroup
                  ? 'grid-cols-1 md:grid-cols-2'
                  : 'grid-cols-2 lg:grid-cols-4';

            return (
              <div key={groupKey} className="space-y-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div className="flex items-baseline gap-2.5 text-sm">
                    <span className="font-semibold text-zinc-100">{groupKey}</span>
                    <span className="text-zinc-600" aria-hidden="true">·</span>
                    <span className="text-xs text-zinc-400 font-mono tabular-nums">{list.length} 版对比</span>
                    {adopted ? (
                      <>
                        <span className="text-zinc-600" aria-hidden="true">·</span>
                        <span className="text-xs font-medium text-amber-400">
                          ★ 已采用 {adopted.split('/').pop()}
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="text-zinc-600" aria-hidden="true">·</span>
                        <span className="text-xs text-zinc-500">待选定</span>
                      </>
                    )}
                  </div>
                </div>

                <div className={`grid gap-4 ${gridColsClass}`}>
                  {list.map((img) => {
                    const isStar = adopted === img.rel;
                    const src = `${mediaUrl(project, img.rel)}?t=${img.mtime}`;
                    const meta = assetMeta[img.rel];
                    const folderCat = img.rel.split('/').slice(0, -1).pop() || '';
                    return (
                      <article
                        key={img.rel}
                        className={`rounded-lg overflow-hidden border bg-[#111114] transition-colors ${
                          isStar ? 'border-amber-500' : 'border-zinc-800 hover:border-zinc-700'
                        }`}
                      >
                        <div className="relative group">
                          <StudioImage
                            src={src}
                            alt={img.name}
                            aspectClass={aspectClass}
                            autoFit={stepId === 'S6' && ratioMode === 'auto'}
                          />
                          <div className="absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/80 via-black/35 to-transparent pointer-events-none" />
                          <button
                            onClick={() => setZoomImg({ src, name: img.name })}
                            title="放大查看细节"
                            className="absolute top-2.5 right-2.5 h-8 w-8 inline-flex items-center justify-center rounded-md bg-black/70 text-zinc-200 hover:bg-black opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
                          >
                            <Maximize2 className="w-3.5 h-3.5" />
                          </button>
                          <div className="absolute bottom-2 left-2.5 right-2.5 flex items-center justify-between text-xs">
                            <span className="font-mono text-zinc-100 truncate">{img.name}</span>
                            {isStar && <span className="font-semibold text-amber-400 shrink-0 ml-2">★ 采用</span>}
                          </div>
                        </div>

                        <div className="px-3 py-1.5 border-t border-zinc-800/70 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
                          <span className="truncate">
                            {folderCat}
                            {meta?.entityName ? ` · 归属 ${meta.entityName}` : ''}
                            {meta?.note ? ` · ${meta.note}` : ''}
                          </span>
                          {!viewerMode && onReclassify && (
                            <button
                              type="button"
                              onClick={() => setEditAssetTarget(img)}
                              title="修改存放分类、归属人物或文件名"
                              className="inline-flex items-center gap-1 text-zinc-400 hover:text-amber-400 shrink-0 whitespace-nowrap"
                            >
                              <Pencil className="w-3 h-3" />
                              改归属
                            </button>
                          )}
                        </div>

                        {!viewerMode && (
                          <div className="px-3 py-2 flex items-center justify-between gap-2 border-t border-zinc-800/80">
                            <button
                              onClick={() => onStar(groupKey, img.rel)}
                              className={`flex-1 h-8 inline-flex items-center justify-center gap-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                                isStar
                                  ? 'bg-amber-500 text-zinc-950 font-semibold'
                                  : 'bg-zinc-900 hover:bg-zinc-800 text-zinc-200 border border-zinc-800'
                              }`}
                            >
                              <Star className="w-3.5 h-3.5" />
                              {isStar ? '已采用' : '采用此版'}
                            </button>
                            <button
                              onClick={() => {
                                setRejectTarget(img);
                                setRejectNote('');
                              }}
                              className="h-8 px-2.5 inline-flex items-center gap-1 rounded-md bg-zinc-900 hover:bg-rose-950/70 border border-zinc-800 hover:border-rose-800 text-xs text-zinc-300 hover:text-rose-200 whitespace-nowrap transition-colors"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              退回
                            </button>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 大图审片灯箱 */}
      {zoomImg && (
        <div
          className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-6"
          onClick={() => setZoomImg(null)}
        >
          <div className="relative max-w-4xl max-h-[90vh] flex flex-col items-center" onClick={(e) => e.stopPropagation()}>
            <button
              onClick={() => setZoomImg(null)}
              aria-label="关闭预览"
              className="self-end mb-2 h-9 px-3 inline-flex items-center gap-1.5 rounded-md bg-zinc-900 border border-zinc-700 text-xs text-zinc-200 hover:bg-zinc-800"
            >
              <X className="w-4 h-4" /> 关闭
            </button>
            <img
              src={zoomImg.src}
              alt={zoomImg.name}
              referrerPolicy="no-referrer"
              className="max-h-[80vh] rounded-lg border border-zinc-800 object-contain"
            />
            <div className="mt-2.5 text-xs font-mono text-zinc-300">{zoomImg.name}</div>
          </div>
        </div>
      )}

      {/* 精准退回批注弹窗 */}
      {rejectTarget && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-md p-6 rounded-lg bg-[#111114] border border-zinc-800 space-y-4">
            <div>
              <h4 className="text-sm font-semibold text-zinc-100">退回重画 · {rejectTarget.name}</h4>
              <p className="text-xs text-zinc-400 mt-1 select-none">
                修改说明会发给本地助手并记入审核记录，助手生成新版后会自动刷新显示。
              </p>
            </div>
            <textarea
              rows={4}
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value)}
              placeholder="写明哪一处不对、怎么改（例：右眉断疤位置偏低，保持脸型与衣领细节不变）"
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
      {/* 人工修改资产归属与分类弹窗 */}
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
