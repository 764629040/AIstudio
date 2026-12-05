import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Film,
  GripVertical,
  Image as ImageIcon,
  Layers,
  MessageSquarePlus,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Video,
} from 'lucide-react';
import { mediaUrl } from '../api.ts';
import InfoHint from './InfoHint.tsx';
import type { FileEntry, StarAdoption } from '../types.ts';

export interface S5ShotMedia {
  imageRel?: string;
  videoRel?: string;
}

interface S5StoryboardStudioProps {
  project: string;
  headers: string[];
  bodyRows: string[][];
  mode: 'cards' | 'timeline';
  allProjectFiles: FileEntry[];
  stars: Record<string, StarAdoption>;
  aspectRatio?: '16:9' | '9:16' | 'auto';
  viewerMode: boolean;
  onUpdateCell: (rowIdx: number, colIdx: number, val: string) => void;
  onReorderRows: (fromIdx: number, toIdx: number) => void;
  onSendShotNote?: (shotId: string, note: string) => Promise<void>;
}

function findColIdx(headers: string[], predicates: ((h: string) => boolean)[]): number {
  for (const pred of predicates) {
    const idx = headers.findIndex(pred);
    if (idx >= 0) return idx;
  }
  return -1;
}

function parseSeconds(raw: string): number {
  const m = String(raw || '').match(/(\d+(?:\.\d+)?)/);
  return m ? Math.max(0.5, Number(m[1])) : 3;
}

function formatTimecode(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
}

export default function S5StoryboardStudio({
  project,
  headers,
  bodyRows,
  mode,
  allProjectFiles,
  stars,
  aspectRatio = '9:16',
  viewerMode,
  onUpdateCell,
  onReorderRows,
  onSendShotNote,
}: S5StoryboardStudioProps) {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [expandedCards, setExpandedCards] = useState<Record<number, boolean>>({});
  const [editingCell, setEditingCell] = useState<{ idx: number; field: 'dialogue' | 'action' } | null>(null);
  const [openNotes, setOpenNotes] = useState<Record<number, boolean>>({});
  const [noteDrafts, setNoteDrafts] = useState<Record<number, string>>({});
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [hoverZoomIdx, setHoverZoomIdx] = useState<number | null>(null);

  // 粗剪预览播放器状态
  const [isPlaying, setIsPlaying] = useState(false);
  const [playheadSec, setPlayheadSec] = useState(0);
  const playTimerRef = useRef<number | null>(null);

  const cols = useMemo(() => {
    return {
      group: findColIdx(headers, [(h) => h.includes('生成组'), (h) => h.includes('组号')]),
      shot: findColIdx(headers, [(h) => h === '镜号', (h) => h.includes('镜号'), (h) => h.includes('镜头')]),
      dur: findColIdx(headers, [(h) => h.includes('时长'), (h) => h.includes('秒')]),
      scale: findColIdx(headers, [(h) => h.includes('景别')]),
      camera: findColIdx(headers, [(h) => h.includes('运镜'), (h) => h.includes('机位')]),
      action: findColIdx(headers, [(h) => h.includes('画面动作'), (h) => h.includes('画面'), (h) => h.includes('动作')]),
      dialogue: findColIdx(headers, [(h) => h === '台词', (h) => h.includes('台词')]),
      sound: findColIdx(headers, [(h) => h.includes('声音'), (h) => h.includes('音效')]),
      keyframe: findColIdx(headers, [(h) => h.includes('分镜图')]),
      assets: findColIdx(headers, [(h) => h.includes('引用资产'), (h) => h.includes('资产')]),
    };
  }, [headers]);

  const mediaPool = useMemo(() => {
    const images = allProjectFiles.filter((f) => ['.png', '.jpg', '.jpeg', '.webp'].includes(f.ext));
    const videos = allProjectFiles.filter((f) => ['.mp4', '.mov', '.webm'].includes(f.ext));
    return { images, videos };
  }, [allProjectFiles]);

  const shots = useMemo(() => {
    let cursor = 0;
    return bodyRows.map((row, idx) => {
      const group = cols.group >= 0 ? (row[cols.group] || '').trim() : '';
      const shotId = cols.shot >= 0 ? (row[cols.shot] || '').trim() : `K${String(idx + 1).padStart(2, '0')}`;
      const dur = cols.dur >= 0 ? parseSeconds(row[cols.dur] || '3') : 3;
      const scale = cols.scale >= 0 ? (row[cols.scale] || '').trim() : '';
      const camera = cols.camera >= 0 ? (row[cols.camera] || '').trim() : '';
      const action = cols.action >= 0 ? (row[cols.action] || '').trim() : '';
      const dialogue = cols.dialogue >= 0 ? (row[cols.dialogue] || '').trim() : '';
      const sound = cols.sound >= 0 ? (row[cols.sound] || '').trim() : '';
      const kfCode = cols.keyframe >= 0 ? (row[cols.keyframe] || '').trim() : '';
      const assetsText = cols.assets >= 0 ? (row[cols.assets] || '').trim() : '';

      const tokens = [shotId, kfCode, group]
        .map((t) => t.toLowerCase())
        .filter((t) => t.length >= 2);

      // 优先匹配已定稿分镜图 -> 03_分镜/图 -> 02_资产 引用图
      let imageRel: string | undefined;
      for (const st of Object.values(stars)) {
        const low = (st?.rel || '').toLowerCase();
        if (low && tokens.some((tok) => low.includes(tok))) {
          imageRel = st.rel;
          break;
        }
      }
      if (!imageRel) {
        const sbImg = mediaPool.images.find(
          (f) => f.rel.startsWith('03_分镜/') && tokens.some((tok) => f.rel.toLowerCase().includes(tok)),
        );
        imageRel = sbImg?.rel;
      }
      if (!imageRel && assetsText) {
        const firstAssetCode = assetsText.split(/[;；、,\s]+/).find((a) => a.length >= 3)?.toLowerCase();
        if (firstAssetCode) {
          const assetImg = mediaPool.images.find((f) => f.rel.toLowerCase().includes(firstAssetCode));
          imageRel = assetImg?.rel;
        }
      }

      const matchedVideo = mediaPool.videos.find((f) => {
        const low = f.rel.toLowerCase();
        return tokens.some((tok) => low.includes(tok));
      });

      const startSec = cursor;
      cursor += dur;

      return {
        idx,
        row,
        group: group || 'GRP01',
        shotId: shotId || `s01_k${String(idx + 1).padStart(2, '0')}`,
        dur,
        startSec,
        endSec: cursor,
        scale,
        camera,
        action,
        dialogue,
        sound,
        kfCode,
        assetsText,
        media: { imageRel, videoRel: matchedVideo?.rel } as S5ShotMedia,
      };
    });
  }, [bodyRows, cols, mediaPool, stars]);

  const totalDuration = useMemo(
    () => shots.reduce((sum, s) => sum + s.dur, 0),
    [shots],
  );

  useEffect(() => {
    if (selectedIdx >= shots.length && shots.length > 0) {
      setSelectedIdx(shots.length - 1);
    }
  }, [shots.length, selectedIdx]);

  // 粗剪预览自动推进播放头
  useEffect(() => {
    if (!isPlaying || shots.length === 0 || totalDuration <= 0) {
      if (playTimerRef.current) {
        window.clearInterval(playTimerRef.current);
        playTimerRef.current = null;
      }
      return;
    }
    const tickMs = 100;
    playTimerRef.current = window.setInterval(() => {
      setPlayheadSec((prev) => {
        const next = prev + tickMs / 1000;
        if (next >= totalDuration) {
          setIsPlaying(false);
          return 0;
        }
        const hit = shots.findIndex((s) => next >= s.startSec && next < s.endSec);
        if (hit >= 0) setSelectedIdx(hit);
        return next;
      });
    }, tickMs);
    return () => {
      if (playTimerRef.current) {
        window.clearInterval(playTimerRef.current);
        playTimerRef.current = null;
      }
    };
  }, [isPlaying, shots, totalDuration]);

  const activeShot = shots[selectedIdx] || shots[0];

  function selectShot(idx: number) {
    const target = shots[idx];
    if (!target) return;
    setSelectedIdx(idx);
    setPlayheadSec(target.startSec);
  }

  function handleDrop(targetIdx: number) {
    if (dragIndex !== null && dragIndex !== targetIdx) {
      onReorderRows(dragIndex, targetIdx);
      setSelectedIdx(targetIdx);
    }
    setDragIndex(null);
    setDragOverIndex(null);
  }

  const coreColSet = useMemo(
    () => new Set([cols.group, cols.shot, cols.dur, cols.scale, cols.dialogue, cols.action].filter((i) => i >= 0)),
    [cols],
  );

  if (shots.length === 0) {
    return (
      <div className="rounded-xl spotlight-card p-8 text-center text-xs text-zinc-400 select-none">
        当前分镜表还没有镜头行，可点击上方「加一镜」开始排镜。
      </div>
    );
  }

  const isPortrait = aspectRatio === '9:16';

  return (
    <div className="space-y-2.5 min-w-0">
      {/* 1. 分镜总览胶片条（紧凑高度，可点击定位 + 拖拽换位） */}
      <div className="rounded-xl spotlight-card px-3 py-2 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs select-none">
          <div className="flex items-center gap-2 text-zinc-200 font-medium">
            <Film className="w-3.5 h-3.5 text-amber-400" />
            <span>分镜总览胶片条</span>
            <InfoHint
              title="分镜排序"
              lines={['拖拽胶片帧或下方横卡左侧把手即可重排镜头顺序并自动同步时间线。']}
            />
            <span className="font-mono text-[11px] tabular-nums text-zinc-400">
              {shots.length} 镜 · {Number.isInteger(totalDuration) ? totalDuration : totalDuration.toFixed(1)}s
            </span>
          </div>
        </div>

        <div className="flex items-stretch gap-2 overflow-x-auto pb-0.5 storyboard-scroll">
          {shots.map((shot) => {
            const isSelected = shot.idx === selectedIdx;
            const isOver = dragOverIndex === shot.idx && dragIndex !== shot.idx;
            return (
              <div
                key={`${shot.shotId}_${shot.idx}`}
                draggable={!viewerMode}
                onDragStart={() => setDragIndex(shot.idx)}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverIndex(shot.idx);
                }}
                onDragLeave={() => setDragOverIndex((prev) => (prev === shot.idx ? null : prev))}
                onDrop={(e) => {
                  e.preventDefault();
                  handleDrop(shot.idx);
                }}
                onDragEnd={() => {
                  setDragIndex(null);
                  setDragOverIndex(null);
                }}
                onClick={() => selectShot(shot.idx)}
                className={`w-28 shrink-0 rounded-lg border px-2 py-1.5 cursor-pointer transition-all select-none ${
                  isOver
                    ? 'border-amber-400 bg-amber-500/15 scale-[1.02]'
                    : isSelected
                      ? 'border-amber-400/90 bg-[#2d3349]'
                      : 'border-zinc-700/60 bg-[#181B28] hover:border-zinc-500'
                }`}
              >
                <div className="h-9 rounded overflow-hidden bg-[#10131D] border border-zinc-800/80 mb-1 relative flex items-center justify-center">
                  {shot.media.imageRel ? (
                    <img
                      src={mediaUrl(project, shot.media.imageRel)}
                      alt={shot.shotId}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  ) : shot.media.videoRel ? (
                    <video
                      src={mediaUrl(project, shot.media.videoRel)}
                      muted
                      preload="metadata"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <span className="font-mono text-[10px] text-zinc-500">{shot.shotId}</span>
                  )}
                  <span className="absolute bottom-0.5 right-1 px-1 rounded bg-black/75 font-mono text-[9px] tabular-nums text-amber-300">
                    {shot.dur}s
                  </span>
                </div>
                <div className="flex items-center justify-between gap-1 text-[10px]">
                  <span className="font-mono text-zinc-200 truncate">{shot.shotId}</span>
                  <span className="font-mono text-zinc-500 shrink-0">{shot.group}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 2. 一镜一横卡列表（默认紧凑只读扫读，单卡 <= 110px，1440×900 首屏可见 >= 5 镜） */}
      {mode === 'cards' && (
        <div className="space-y-2">
          {shots.map((shot) => {
            const isSelected = shot.idx === selectedIdx;
            const isExpanded = Boolean(expandedCards[shot.idx]);
            const isNoteOpen = Boolean(openNotes[shot.idx]);
            const isOver = dragOverIndex === shot.idx && dragIndex !== shot.idx;
            const isHoverZoom = hoverZoomIdx === shot.idx;
            const isEditingDialogue = editingCell?.idx === shot.idx && editingCell.field === 'dialogue';
            const isEditingAction = editingCell?.idx === shot.idx && editingCell.field === 'action';
            const dialogueText = (shot.row[cols.dialogue] ?? '').trim();
            const actionText = (shot.row[cols.action] ?? '').trim();

            return (
              <article
                key={`${shot.shotId}_${shot.idx}`}
                draggable={!viewerMode}
                onDragStart={() => setDragIndex(shot.idx)}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverIndex(shot.idx);
                }}
                onDragLeave={() => setDragOverIndex((prev) => (prev === shot.idx ? null : prev))}
                onDrop={(e) => {
                  e.preventDefault();
                  handleDrop(shot.idx);
                }}
                onDragEnd={() => {
                  setDragIndex(null);
                  setDragOverIndex(null);
                }}
                onClick={() => selectShot(shot.idx)}
                className={`rounded-xl spotlight-card px-3 py-2.5 transition-all ${
                  isOver
                    ? 'ring-2 ring-amber-400 bg-[#2e344b]'
                    : isSelected
                      ? 'border-amber-400/75'
                      : ''
                }`}
              >
                {/* 默认紧凑只读单行扫读区（<= 78px，无杂乱多框、无歧义上下箭头） */}
                <div className="flex items-center gap-3 min-w-0">
                  {/* 左侧：拖拽把手 + 紧凑缩略图 */}
                  <div className="flex items-center gap-2 shrink-0">
                    {!viewerMode && (
                      <div
                        title="拖拽调整镜头顺序"
                        className="cursor-grab active:cursor-grabbing text-zinc-500 hover:text-amber-300 flex flex-col items-center select-none"
                      >
                        <GripVertical className="w-3.5 h-3.5" />
                        <span className="font-mono text-[9px] tabular-nums">{String(shot.idx + 1).padStart(2, '0')}</span>
                      </div>
                    )}

                    <div
                      className="relative rounded-md overflow-visible shrink-0 w-16 h-12"
                      onMouseEnter={() => setHoverZoomIdx(shot.idx)}
                      onMouseLeave={() => setHoverZoomIdx((prev) => (prev === shot.idx ? null : prev))}
                    >
                      <div className="w-full h-full rounded-md overflow-hidden bg-[#141722] border border-zinc-700/70 relative flex items-center justify-center">
                        {shot.media.videoRel ? (
                          <video
                            src={mediaUrl(project, shot.media.videoRel)}
                            muted
                            loop
                            playsInline
                            preload="metadata"
                            onMouseEnter={(e) => {
                              void e.currentTarget.play().catch(() => {});
                            }}
                            onMouseLeave={(e) => {
                              e.currentTarget.pause();
                              e.currentTarget.currentTime = 0;
                            }}
                            className="w-full h-full object-cover"
                          />
                        ) : shot.media.imageRel ? (
                          <img
                            src={mediaUrl(project, shot.media.imageRel)}
                            alt={shot.shotId}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <span className="font-mono text-[10px] text-zinc-300 select-none">
                            {shot.kfCode || shot.shotId.replace(/^s\d+_/i, '')}
                          </span>
                        )}
                        <span className="absolute bottom-0.5 right-0.5 px-1 rounded bg-black/80 font-mono text-[9px] tabular-nums text-amber-300">
                          {shot.dur}s
                        </span>
                      </div>

                      {isHoverZoom && (shot.media.imageRel || shot.media.videoRel) && (
                        <div className="pointer-events-none hidden sm:block absolute left-full ml-3 top-1/2 -translate-y-1/2 z-50 w-64 rounded-xl overflow-hidden border border-amber-400/70 bg-[#0A0C12] shadow-2xl p-1.5">
                          {shot.media.videoRel ? (
                            <video
                              src={mediaUrl(project, shot.media.videoRel)}
                              muted
                              autoPlay
                              loop
                              playsInline
                              className="w-full max-h-72 object-contain rounded-lg bg-black"
                            />
                          ) : (
                            <img
                              src={mediaUrl(project, shot.media.imageRel!)}
                              alt={shot.shotId}
                              referrerPolicy="no-referrer"
                              className="w-full max-h-72 object-contain rounded-lg bg-black"
                            />
                          )}
                          <div className="px-2 py-1 text-[11px] text-zinc-300 flex items-center justify-between">
                            <span className="font-mono text-amber-300">{shot.shotId}</span>
                            <span>{shot.scale} · {shot.dur}s</span>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* 中间：镜号 + 台词（单行省略，悬停出全文，点击进编辑）+ 画面动作（单行省略，悬停出全文，点击进编辑） */}
                  <div className="flex-1 min-w-0 grid grid-cols-1 md:grid-cols-12 gap-2 items-center">
                    <div className="md:col-span-2 min-w-0 select-none">
                      <div className="font-mono text-xs font-semibold text-amber-300 truncate">{shot.shotId}</div>
                      <div className="text-[10px] text-zinc-400 truncate mt-0.5">
                        {shot.group} · {shot.scale || '未填景别'}
                      </div>
                    </div>

                    {/* 台词列：默认只读单行省略，悬停显示全文，点击变多行编辑框 */}
                    {cols.dialogue >= 0 && (
                      <div className="md:col-span-4 min-w-0 relative group/dlg">
                        {isEditingDialogue && !viewerMode ? (
                          <textarea
                            autoFocus
                            rows={2}
                            value={shot.row[cols.dialogue] ?? ''}
                            placeholder="无台词（纯画面）"
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => onUpdateCell(shot.idx, cols.dialogue, e.target.value)}
                            onBlur={() => setEditingCell(null)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') setEditingCell(null);
                            }}
                            className="w-full rounded-md px-2.5 py-1.5 text-xs spotlight-input resize-y leading-relaxed"
                          />
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (!viewerMode) setEditingCell({ idx: shot.idx, field: 'dialogue' });
                            }}
                            title={dialogueText || '无台词（点击编辑）'}
                            className="w-full text-left px-2 py-1 rounded-md hover:bg-[#2a3044]/70 transition-colors min-w-0"
                          >
                            <span className="block text-[10px] text-zinc-500 leading-none mb-1 select-none">台词</span>
                            <span className={`block text-xs truncate ${dialogueText ? 'text-zinc-100' : 'text-zinc-500'}`}>
                              {dialogueText || '无台词（纯画面）'}
                            </span>
                          </button>
                        )}
                        {!isEditingDialogue && dialogueText.length > 12 && (
                          <div
                            role="tooltip"
                            className="pointer-events-none opacity-0 group-hover/dlg:opacity-100 transition-opacity duration-150 absolute left-0 bottom-full mb-1.5 z-40 w-72 p-2.5 rounded-lg border border-zinc-700 bg-[#0B0C12] text-xs leading-relaxed text-zinc-100 shadow-2xl whitespace-pre-wrap"
                          >
                            {dialogueText}
                          </div>
                        )}
                      </div>
                    )}

                    {/* 画面动作列：默认只读单行省略，悬停显示全文，点击变多行编辑框 */}
                    {cols.action >= 0 && (
                      <div className={`${cols.dialogue >= 0 ? 'md:col-span-6' : 'md:col-span-10'} min-w-0 relative group/act`}>
                        {isEditingAction && !viewerMode ? (
                          <textarea
                            autoFocus
                            rows={2}
                            value={shot.row[cols.action] ?? ''}
                            placeholder="描述镜头内的核心画面与人物动作…"
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => onUpdateCell(shot.idx, cols.action, e.target.value)}
                            onBlur={() => setEditingCell(null)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') setEditingCell(null);
                            }}
                            className="w-full rounded-md px-2.5 py-1.5 text-xs spotlight-input resize-y leading-relaxed"
                          />
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (!viewerMode) setEditingCell({ idx: shot.idx, field: 'action' });
                            }}
                            title={actionText || '点击填写画面动作'}
                            className="w-full text-left px-2 py-1 rounded-md hover:bg-[#2a3044]/70 transition-colors min-w-0"
                          >
                            <span className="block text-[10px] text-zinc-500 leading-none mb-1 select-none">画面动作</span>
                            <span className={`block text-xs truncate ${actionText ? 'text-zinc-200' : 'text-zinc-500'}`}>
                              {actionText || '点击填写画面动作…'}
                            </span>
                          </button>
                        )}
                        {!isEditingAction && actionText.length > 16 && (
                          <div
                            role="tooltip"
                            className="pointer-events-none opacity-0 group-hover/act:opacity-100 transition-opacity duration-150 absolute left-0 bottom-full mb-1.5 z-40 w-80 p-2.5 rounded-lg border border-zinc-700 bg-[#0B0C12] text-xs leading-relaxed text-zinc-100 shadow-2xl whitespace-pre-wrap"
                          >
                            {actionText}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* 右侧：仅保留「展开细节」与「备注」，去掉歧义上下箭头 */}
                  <div className="flex items-center gap-1.5 shrink-0 select-none">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setExpandedCards((prev) => ({ ...prev, [shot.idx]: !prev[shot.idx] }));
                      }}
                      className={`h-7 px-2.5 rounded border text-[11px] whitespace-nowrap transition-colors ${
                        isExpanded
                          ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                          : 'border-zinc-700/70 bg-[#1A1E2B] hover:border-zinc-500 text-zinc-300'
                      }`}
                    >
                      {isExpanded ? '收起细节' : '展开细节'}
                    </button>
                    {!viewerMode && onSendShotNote && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenNotes((prev) => ({ ...prev, [shot.idx]: !prev[shot.idx] }));
                        }}
                        className={`h-7 px-2.5 inline-flex items-center gap-1 rounded border text-[11px] whitespace-nowrap transition-colors ${
                          isNoteOpen
                            ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                            : 'border-zinc-700/70 bg-[#1A1E2B] hover:border-amber-400/60 text-zinc-300 hover:text-amber-300'
                        }`}
                      >
                        <MessageSquarePlus className="w-3 h-3" />
                        备注
                      </button>
                    )}
                  </div>
                </div>

                {/* 展开细节：收拢生成组号、时长、景别、完整画面动作、完整台词及所有其余列 */}
                {isExpanded && (
                  <div
                    className="mt-2.5 pt-2.5 border-t border-zinc-700/50 space-y-2.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {cols.group >= 0 && (
                        <div className="space-y-0.5">
                          <label className="text-[10px] text-zinc-400 select-none block">生成组号</label>
                          <input
                            value={shot.row[cols.group] ?? ''}
                            readOnly={viewerMode}
                            onChange={(e) => onUpdateCell(shot.idx, cols.group, e.target.value)}
                            className="w-full h-8 rounded px-2.5 font-mono text-xs spotlight-input"
                          />
                        </div>
                      )}
                      {cols.dur >= 0 && (
                        <div className="space-y-0.5">
                          <label className="text-[10px] text-zinc-400 select-none block">时长(秒)</label>
                          <input
                            value={shot.row[cols.dur] ?? ''}
                            readOnly={viewerMode}
                            onChange={(e) => onUpdateCell(shot.idx, cols.dur, e.target.value)}
                            className="w-full h-8 rounded px-2.5 font-mono tabular-nums text-xs spotlight-input"
                          />
                        </div>
                      )}
                      {cols.scale >= 0 && (
                        <div className="space-y-0.5">
                          <label className="text-[10px] text-zinc-400 select-none block">景别</label>
                          <input
                            value={shot.row[cols.scale] ?? ''}
                            readOnly={viewerMode}
                            onChange={(e) => onUpdateCell(shot.idx, cols.scale, e.target.value)}
                            className="w-full h-8 rounded px-2.5 text-xs spotlight-input"
                          />
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {cols.dialogue >= 0 && (
                        <div className="space-y-0.5">
                          <label className="text-[10px] text-zinc-400 select-none block">台词（完整）</label>
                          <textarea
                            rows={2}
                            value={shot.row[cols.dialogue] ?? ''}
                            readOnly={viewerMode}
                            placeholder="无台词（纯画面）"
                            onChange={(e) => onUpdateCell(shot.idx, cols.dialogue, e.target.value)}
                            className="w-full rounded px-2.5 py-1.5 text-xs spotlight-input resize-y leading-relaxed"
                          />
                        </div>
                      )}
                      {cols.action >= 0 && (
                        <div className="space-y-0.5">
                          <label className="text-[10px] text-zinc-400 select-none block">画面动作（完整）</label>
                          <textarea
                            rows={2}
                            value={shot.row[cols.action] ?? ''}
                            readOnly={viewerMode}
                            placeholder="描述镜头内的核心画面与人物动作…"
                            onChange={(e) => onUpdateCell(shot.idx, cols.action, e.target.value)}
                            className="w-full rounded px-2.5 py-1.5 text-xs spotlight-input resize-y leading-relaxed"
                          />
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {headers.map((h, ci) => {
                        if (coreColSet.has(ci)) return null;
                        return (
                          <div key={ci} className="space-y-0.5">
                            <label className="text-[10px] text-zinc-400 select-none block">{h}</label>
                            <input
                              value={shot.row[ci] ?? ''}
                              readOnly={viewerMode}
                              onChange={(e) => onUpdateCell(shot.idx, ci, e.target.value)}
                              className="w-full h-8 rounded px-2.5 text-xs spotlight-input"
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* 单镜备注发给本地助手 */}
                {!viewerMode && isNoteOpen && onSendShotNote && (
                  <div className="mt-2.5 pt-2.5 border-t border-zinc-700/50 flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                    <input
                      value={noteDrafts[shot.idx] || ''}
                      onChange={(e) => setNoteDrafts((prev) => ({ ...prev, [shot.idx]: e.target.value }))}
                      placeholder={`对 ${shot.shotId} 写一条修改意见发给本地助手…`}
                      className="flex-1 min-w-0 h-8 rounded px-2.5 text-xs spotlight-input"
                    />
                    <button
                      type="button"
                      disabled={!(noteDrafts[shot.idx] || '').trim()}
                      onClick={async () => {
                        const txt = (noteDrafts[shot.idx] || '').trim();
                        if (!txt) return;
                        await onSendShotNote(shot.shotId, txt);
                        setNoteDrafts((prev) => ({ ...prev, [shot.idx]: '' }));
                        setOpenNotes((prev) => ({ ...prev, [shot.idx]: false }));
                      }}
                      className="h-8 px-3 rounded bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold whitespace-nowrap"
                    >
                      发给助手
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* 3. 底部粗剪预览框 + 可拖拽时间线轨道（剪辑软件式粗剪工作区） */}
      {activeShot && (
        <div className="rounded-xl spotlight-card overflow-hidden">
          <div className="px-4 py-2.5 spotlight-card-header flex flex-wrap items-center justify-between gap-2 text-xs select-none">
            <div className="flex items-center gap-2 font-medium text-zinc-100">
              <Layers className="w-3.5 h-3.5 text-amber-400" />
              <span>粗剪预览与时间线</span>
              <span className="font-mono text-[11px] tabular-nums text-amber-300">
                {formatTimecode(playheadSec)} / {formatTimecode(totalDuration)}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => selectShot(Math.max(0, selectedIdx - 1))}
                disabled={selectedIdx <= 0}
                aria-label="上一镜"
                className="h-7 w-7 inline-flex items-center justify-center rounded border border-zinc-700 bg-[#181B28] hover:bg-zinc-800 disabled:opacity-40 text-zinc-200"
              >
                <SkipBack className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setIsPlaying((p) => !p)}
                className="h-7 px-3 inline-flex items-center gap-1.5 rounded bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold"
              >
                {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                {isPlaying ? '暂停粗剪' : '试播粗剪'}
              </button>
              <button
                type="button"
                onClick={() => selectShot(Math.min(shots.length - 1, selectedIdx + 1))}
                disabled={selectedIdx >= shots.length - 1}
                aria-label="下一镜"
                className="h-7 w-7 inline-flex items-center justify-center rounded border border-zinc-700 bg-[#181B28] hover:bg-zinc-800 disabled:opacity-40 text-zinc-200"
              >
                <SkipForward className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="p-4 space-y-4">
            {/* 预览监视器 */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
              <div className="md:col-span-5 flex justify-center">
                <div
                  className={`relative rounded-lg overflow-hidden bg-black border border-zinc-700/80 flex items-center justify-center ${
                    isPortrait ? 'w-44 h-64' : 'w-full h-48'
                  }`}
                >
                  {activeShot.media.videoRel ? (
                    <video
                      key={activeShot.media.videoRel}
                      src={mediaUrl(project, activeShot.media.videoRel)}
                      controls
                      muted
                      autoPlay={isPlaying}
                      className="w-full h-full object-contain"
                    />
                  ) : activeShot.media.imageRel ? (
                    <img
                      src={mediaUrl(project, activeShot.media.imageRel)}
                      alt={activeShot.shotId}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <div className="p-4 text-center space-y-2 select-none">
                      <div className="font-mono text-xs text-amber-400">
                        {activeShot.group} · {activeShot.shotId}
                      </div>
                      <div className="text-xs text-zinc-200 leading-relaxed line-clamp-4">
                        {activeShot.action || '等待分镜关键帧或视频片段'}
                      </div>
                      <div className="text-[11px] text-zinc-500">
                        {activeShot.scale} · {activeShot.camera || '固定'} · {activeShot.dur}s
                      </div>
                    </div>
                  )}
                  {activeShot.dialogue && (
                    <div className="absolute inset-x-2 bottom-2 px-2.5 py-1 rounded bg-black/80 text-center text-[11px] text-zinc-50 leading-snug">
                      {activeShot.dialogue}
                    </div>
                  )}
                </div>
              </div>

              <div className="md:col-span-7 space-y-2 text-xs">
                <div className="flex flex-wrap items-center gap-2 text-zinc-300">
                  <span className="font-mono font-semibold text-amber-300">{activeShot.group}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono text-zinc-100">{activeShot.shotId}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{activeShot.dur}s</span>
                  <span aria-hidden="true">·</span>
                  <span>{activeShot.scale || '景别待定'}</span>
                  {activeShot.camera && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-zinc-400">{activeShot.camera}</span>
                    </>
                  )}
                </div>
                <p className="text-sm text-zinc-100 leading-relaxed">
                  {activeShot.action || '暂未填写画面动作'}
                </p>
                {activeShot.dialogue && (
                  <div className="text-xs text-amber-200/95">台词：「{activeShot.dialogue}」</div>
                )}
                {activeShot.sound && (
                  <div className="text-[11px] text-zinc-400">声音：{activeShot.sound}</div>
                )}
                {activeShot.assetsText && (
                  <div className="text-[11px] text-zinc-400 font-mono">引用资产：{activeShot.assetsText}</div>
                )}
              </div>
            </div>

            {/* 可拖拽换位的比例时间线轨道 */}
            <div className="space-y-1.5 select-none">
              <div className="flex items-center justify-between text-[11px] text-zinc-400">
                <span>画面轨道（拖拽色块直接重排顺序）</span>
                <span className="font-mono tabular-nums">总长 {Number.isInteger(totalDuration) ? totalDuration : totalDuration.toFixed(1)}s</span>
              </div>
              <div className="w-full rounded-lg bg-[#121520] border border-zinc-800 p-1.5 flex items-stretch gap-1 overflow-x-auto">
                {shots.map((shot) => {
                  const pct = totalDuration > 0 ? Math.max(12, (shot.dur / totalDuration) * 100) : 100 / shots.length;
                  const isSel = shot.idx === selectedIdx;
                  const isOver = dragOverIndex === shot.idx && dragIndex !== shot.idx;
                  return (
                    <div
                      key={`tl_${shot.shotId}_${shot.idx}`}
                      draggable={!viewerMode}
                      onDragStart={() => setDragIndex(shot.idx)}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragOverIndex(shot.idx);
                      }}
                      onDragLeave={() => setDragOverIndex((prev) => (prev === shot.idx ? null : prev))}
                      onDrop={(e) => {
                        e.preventDefault();
                        handleDrop(shot.idx);
                      }}
                      onDragEnd={() => {
                        setDragIndex(null);
                        setDragOverIndex(null);
                      }}
                      onClick={() => selectShot(shot.idx)}
                      style={{ flexGrow: shot.dur, minWidth: `${Math.min(110, Math.max(72, pct * 2))}px` }}
                      className={`rounded-md px-2.5 py-2 border cursor-pointer transition-all ${
                        isOver
                          ? 'border-amber-400 bg-amber-500/25'
                          : isSel
                            ? 'border-amber-400 bg-amber-500/20 text-zinc-50'
                            : 'border-zinc-700/70 bg-[#1E2233] hover:border-zinc-500 text-zinc-300'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1 text-[11px] font-mono">
                        <span className="truncate font-semibold">{shot.shotId}</span>
                        <span className="tabular-nums text-amber-300 shrink-0">{shot.dur}s</span>
                      </div>
                      <div className="text-[10px] text-zinc-400 truncate mt-0.5">
                        {shot.group} · {shot.scale || '中景'}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
