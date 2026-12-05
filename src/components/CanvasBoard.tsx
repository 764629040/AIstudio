import { useEffect, useState } from 'react';
import { Star, RotateCcw, Upload, Send, Maximize2, X, Image as ImageIcon, Pencil, FolderPlus } from 'lucide-react';
import { mediaUrl, type ReclassifyPayload } from '../api.ts';
import AssetReclassifyModal from './AssetReclassifyModal.tsx';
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
  viewerMode: boolean;
  onStar: (groupKey: string, rel: string) => void;
  onReject: (rel: string, fixRequest: string) => void;
  onRequestGen: (instruction: string) => void;
  onUpload: (targetDir: string, file: File) => void;
  onReclassify?: (payload: ReclassifyPayload) => Promise<void>;
  onOpenAppendImport?: () => void;
  onOpenMcpGuide?: () => void;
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
  viewerMode,
  onStar,
  onReject,
  onRequestGen,
  onUpload,
  onReclassify,
  onOpenAppendImport,
  onOpenMcpGuide,
}: CanvasBoardProps) {
  const [zoomImg, setZoomImg] = useState<{ src: string; name: string } | null>(null);
  const [rejectTarget, setRejectTarget] = useState<FileEntry | null>(null);
  const [editAssetTarget, setEditAssetTarget] = useState<FileEntry | null>(null);
  const [rejectNote, setRejectNote] = useState('');
  const [genPrompt, setGenPrompt] = useState('');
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

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-zinc-800/80 select-none">
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-zinc-100">
            {stepId === 'S4' ? '资产参考图并排对比画布' : '分镜关键帧并排对比画布'}
          </h3>
          <p className="text-xs text-zinc-400 mt-1">
            同组多版并排审图（原比例完整呈现不裁剪），点击「采用」自动回写画布台账，点击「退回」派发给本地 Agent 重画。
            {stepId === 'S6' && aspectLabel ? ` · 立项画幅：${aspectLabel}` : ''}
          </p>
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
            {stepId === 'S4' && onOpenAppendImport && (
              <button
                type="button"
                onClick={onOpenAppendImport}
                className="h-9 inline-flex items-center gap-1.5 px-3 rounded-md border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-xs font-medium text-amber-300 whitespace-nowrap shrink-0 transition-colors"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                批量追加资产文件夹
              </button>
            )}
            {stepId === 'S4' && (
              <select
                value={uploadSubDir}
                onChange={(e) => setUploadSubDir(e.target.value)}
                aria-label="选择上传分类目录"
                className="h-9 bg-[#111114] border border-zinc-800 rounded-md px-2.5 text-xs text-zinc-200 focus:outline-none focus:border-amber-500"
              >
                <option value="02_资产/角色">放入 02_资产/角色</option>
                <option value="02_资产/场景">放入 02_资产/场景</option>
                <option value="02_资产/道具">放入 02_资产/道具</option>
                <option value="02_资产/动物">放入 02_资产/动物</option>
              </select>
            )}
            <label className="h-9 inline-flex items-center gap-1.5 px-3.5 rounded-md border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs font-medium text-zinc-200 cursor-pointer whitespace-nowrap shrink-0 transition-colors">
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
            </>
          )}
        </div>
      </div>

      {!viewerMode && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <input
              value={genPrompt}
              onChange={(e) => setGenPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && genPrompt.trim()) {
                  onRequestGen(genPrompt.trim());
                  setGenPrompt('');
                }
              }}
              placeholder={
                stepId === 'S4'
                  ? '输入生图指令即可激活派发（例：CH001 侧面半身视图出 2 版参考图，落盘 02_资产/角色/）'
                  : '输入分镜图指令即可激活派发（例：按分镜表生成 s01_k02 2 版关键帧，落盘 03_分镜/图/）'
              }
              className="flex-1 min-w-[200px] h-10 bg-[#09090B] border border-zinc-700/80 hover:border-zinc-600 rounded-md px-3.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500/40"
            />
            <button
              onClick={() => {
                if (genPrompt.trim()) {
                  onRequestGen(genPrompt.trim());
                  setGenPrompt('');
                }
              }}
              disabled={!genPrompt.trim()}
              title={!genPrompt.trim() ? '请先在左侧输入生图指令后再派发' : '将指令写入 .pipeline/inbox.json 交给本地 Agent 执行'}
              className="h-10 inline-flex items-center gap-1.5 px-4 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-400 disabled:cursor-not-allowed text-zinc-950 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
            >
              <Send className="w-3.5 h-3.5" />
              派发反重力生图
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400 select-none">
            <span>
              {!genPrompt.trim()
                ? '按钮置灰原因：尚未输入生图指令（输入文字后即刻可点击，指令将写入 .pipeline/inbox.json）。'
                : '指令已就绪：点击后将写入 .pipeline/inbox.json，由本地 Agent 拉取执行并自动热更新画布。'}
            </span>
            {agentStatus === 'idle' && onOpenMcpGuide && (
              <button
                type="button"
                onClick={onOpenMcpGuide}
                className="text-amber-400 hover:text-amber-300 underline underline-offset-2 whitespace-nowrap shrink-0"
              >
                本地 Agent 当前待机（idle），查看 MCP / 接入方式 →
              </button>
            )}
          </div>
        </div>
      )}

      {Object.keys(groups).length === 0 ? (
        <div className="py-14 px-6 text-center rounded-lg border border-dashed border-zinc-800 bg-[#111114]/60">
          <p className="text-sm text-zinc-300">当前尚无参考图</p>
          <p className="text-xs text-zinc-500 mt-1.5">
            可直接把图片放入本地目录 <span className="font-mono text-zinc-300">{stepId === 'S4' ? '02_资产/角色/' : '03_分镜/图/'}</span>，或在上方派发反重力生成，落盘后自动热更新。
          </p>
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
              <p className="text-xs text-zinc-400 mt-1">
                批注会写入 <span className="font-mono text-zinc-300">.pipeline/inbox.json</span> 与审核记录，反重力改完出新版本将自动热更新。
              </p>
            </div>
            <textarea
              rows={4}
              value={rejectNote}
              onChange={(e) => setRejectNote(e.target.value)}
              placeholder="写明哪一处不对、怎么改（例：右眉断疤位置偏低，保持骨相与衣领磨损不变，出 v03）"
              className="w-full bg-[#09090B] border border-zinc-800 rounded-md p-3 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-amber-500"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setRejectTarget(null)}
                className="h-9 px-4 rounded-md border border-zinc-800 text-xs text-zinc-300 hover:bg-zinc-900"
              >
                取消
              </button>
              <button
                disabled={!rejectNote.trim()}
                onClick={() => {
                  onReject(rejectTarget.rel, rejectNote.trim());
                  setRejectTarget(null);
                }}
                className="h-9 px-4 rounded-md bg-rose-600 hover:bg-rose-500 disabled:bg-zinc-800 disabled:text-zinc-500 text-xs font-medium text-white"
              >
                提交退回给反重力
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
