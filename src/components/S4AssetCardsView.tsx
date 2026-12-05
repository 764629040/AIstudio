import { useMemo, useState } from 'react';
import { Eye, Image as ImageIcon, Layers, Sparkles, X } from 'lucide-react';
import { mediaUrl } from '../api.ts';
import type { FileEntry, StarAdoption } from '../types.ts';

export interface ParsedS4Asset {
  id: string;
  code: string;
  name: string;
  category: string;
  visualLock: string;
  forbidden: string;
  status: string;
  anchor: string;
  extraFields: { label: string; value: string }[];
  thumbRel?: string;
  isStarred: boolean;
}

function stripInline(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^[-*•]\s+/, '')
    .trim();
}

function normalizeCategory(heading: string, code: string): string {
  if (/角色|人物/.test(heading) || /^CH\d+/i.test(code)) return '角色';
  if (/场景|环境/.test(heading) || /^SCN\d+/i.test(code)) return '场景';
  if (/道具|物品/.test(heading) || /^PR\d+/i.test(code)) return '道具';
  if (/动物|生物/.test(heading) || /^AN\d+/i.test(code)) return '动物';
  if (/音色|声音/.test(heading) || /^VO\d+/i.test(code)) return '音色';
  return heading.replace(/资产$/, '').trim() || '资产';
}

export function parseS4AssetMarkdown(
  markdown: string,
  allImageFiles: FileEntry[] = [],
  stars: Record<string, StarAdoption> = {},
): ParsedS4Asset[] {
  const lines = (markdown || '').split(/\r?\n/);
  const assets: ParsedS4Asset[] = [];
  let currentSection = '资产';
  let current: ParsedS4Asset | null = null;

  const findAssetThumb = (code: string, name: string): { rel?: string; isStarred: boolean } => {
    const codeLower = code.toLowerCase();
    const nameLower = name.toLowerCase();
    for (const st of Object.values(stars)) {
      const r = (st?.rel || '').toLowerCase();
      if (!r) continue;
      if ((codeLower && r.includes(codeLower)) || (nameLower && nameLower.length >= 2 && r.includes(nameLower))) {
        return { rel: st.rel, isStarred: true };
      }
    }
    const candidates = allImageFiles.filter((f) => f.rel.startsWith('02_资产/'));
    const match = candidates.find((f) => {
      const low = f.rel.toLowerCase();
      return (codeLower && low.includes(codeLower)) || (nameLower && nameLower.length >= 2 && low.includes(nameLower));
    });
    return { rel: match?.rel, isStarred: false };
  };

  const pushCurrent = () => {
    if (!current) return;
    const thumb = findAssetThumb(current.code, current.name);
    current.thumbRel = thumb.rel;
    current.isStarred = thumb.isStarred;
    if (!current.status) {
      current.status = thumb.isStarred ? '已定稿 ★采用' : thumb.rel ? '待选定稿图' : '待生成参考图';
    }
    assets.push(current);
    current = null;
  };

  for (const raw of lines) {
    const t = raw.trim();
    if (!t || /^>\s*(?:状态|锁定时间|上游依据|本版改了什么)/.test(t)) continue;

    const h2 = t.match(/^##\s+(.+)$/);
    if (h2) {
      pushCurrent();
      currentSection = stripInline(h2[1]);
      continue;
    }

    const h3 = t.match(/^#{3,4}\s+(.+)$/);
    if (h3) {
      pushCurrent();
      const rawTitle = stripInline(h3[1]);
      const parts = rawTitle.split(/[｜|·\-—:：]\s*/).filter(Boolean);
      let code = '';
      let name = rawTitle;
      if (parts.length >= 2 && /^[A-Za-z]{1,5}\d+/i.test(parts[0])) {
        code = parts[0].toUpperCase();
        name = parts.slice(1).join(' · ');
      } else {
        const cm = rawTitle.match(/\b([A-Za-z]{2,4}\d{2,4})\b/);
        if (cm) {
          code = cm[1].toUpperCase();
          name = rawTitle.replace(cm[0], '').replace(/^[｜|·\-—\s:：]+|[｜|·\-—\s:：]+$/g, '') || code;
        }
      }
      const category = normalizeCategory(currentSection, code);
      current = {
        id: `${code || category}_${assets.length + 1}`,
        code: code || `${category}${String(assets.length + 1).padStart(2, '0')}`,
        name,
        category,
        visualLock: '',
        forbidden: '',
        status: '',
        anchor: '',
        extraFields: [],
        isStarred: false,
      };
      continue;
    }

    if (current) {
      const kv = t.match(/^(?:[-*•]|\d+\.)?\s*\*\*([^*]{1,28})\*\*\s*[:：]\s*(.+)$/) ||
        t.match(/^(?:[-*•]|\d+\.)\s+([^:：]{1,20})[:：]\s*(.+)$/);
      if (kv) {
        const label = stripInline(kv[1]);
        const value = stripInline(kv[2]);
        if (/文字锁|外观|造型|设定|描述|画面/.test(label)) {
          current.visualLock = current.visualLock ? `${current.visualLock}；${value}` : value;
        } else if (/禁忌|禁止|避免|不可/.test(label)) {
          current.forbidden = current.forbidden ? `${current.forbidden}；${value}` : value;
        } else if (/状态|定稿|采用/.test(label)) {
          current.status = value;
        } else if (/空间锚点|锚点|方位|位置/.test(label)) {
          current.anchor = value;
        } else {
          current.extraFields.push({ label, value });
        }
      } else if (!t.startsWith('#') && !t.startsWith('|') && !/^-{3,}$/.test(t)) {
        const plain = stripInline(t);
        if (plain) {
          current.visualLock = current.visualLock ? `${current.visualLock} ${plain}` : plain;
        }
      }
    }
  }
  pushCurrent();

  return assets;
}

interface S4AssetCardsViewProps {
  project: string;
  markdown: string;
  viewMode: 'cards' | 'list';
  allImageFiles: FileEntry[];
  stars: Record<string, StarAdoption>;
  onSwitchToEdit?: () => void;
}

export default function S4AssetCardsView({
  project,
  markdown,
  viewMode,
  allImageFiles,
  stars,
  onSwitchToEdit,
}: S4AssetCardsViewProps) {
  const assets = useMemo(
    () => parseS4AssetMarkdown(markdown, allImageFiles, stars),
    [markdown, allImageFiles, stars],
  );
  const [categoryFilter, setCategoryFilter] = useState<string>('全部');
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [pinnedAsset, setPinnedAsset] = useState<ParsedS4Asset | null>(null);

  const categories = useMemo(() => {
    const set = new Set<string>();
    assets.forEach((a) => set.add(a.category));
    return ['全部', ...Array.from(set)];
  }, [assets]);

  const visibleAssets = useMemo(
    () => (categoryFilter === '全部' ? assets : assets.filter((a) => a.category === categoryFilter)),
    [assets, categoryFilter],
  );

  if (assets.length === 0) {
    return (
      <div className="rounded-xl spotlight-card p-8 text-center space-y-2 select-none">
        <Layers className="w-6 h-6 mx-auto text-zinc-500" />
        <p className="text-sm text-zinc-200">暂未解析到结构化资产卡片</p>
        <p className="text-xs text-zinc-400">可切到「编辑」补充角色或场景条目（如 CH001｜陈九、SCN001｜雨夜破祠堂）。</p>
        {onSwitchToEdit && (
          <button
            type="button"
            onClick={onSwitchToEdit}
            className="mt-2 h-8 px-3.5 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold"
          >
            去编辑资产清单
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* 分类筛选：胶囊标签样式 + 「筛选」前缀，与上方图标段控视图切换清晰区分 */}
      <div className="flex flex-wrap items-center gap-2 select-none">
        <span className="text-[11px] font-medium text-zinc-500 shrink-0">筛选</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {categories.map((cat) => {
            const count = cat === '全部' ? assets.length : assets.filter((a) => a.category === cat).length;
            const active = categoryFilter === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`px-3 py-1 rounded-full text-xs border transition-colors whitespace-nowrap ${
                  active
                    ? 'border-amber-500/70 bg-amber-500/15 text-amber-300 font-medium'
                    : 'border-zinc-800 bg-[#10121A] text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                }`}
              >
                {cat}
                <span className={`ml-1.5 font-mono text-[11px] tabular-nums ${active ? 'text-amber-300/80' : 'text-zinc-500'}`}>
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {viewMode === 'cards' ? (
        /* 自适应多列网格：宽屏 4 列、中屏 3 列、窄屏 2 列，等宽等高、默认极简（编号+名称+状态+缩略图） */
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-4">
          {visibleAssets.map((asset) => {
            const isHovered = hoveredId === asset.id;
            const isAdopted = asset.isStarred;
            const shortStatus = asset.isStarred
              ? '已采用 ★'
              : asset.thumbRel
                ? '待选图'
                : '待出图';
            const badgeClass = isAdopted
              ? 'border-emerald-700/70 bg-emerald-950/50 text-emerald-300'
              : 'border-amber-700/60 bg-amber-950/40 text-amber-300';

            return (
              <article
                key={asset.id}
                onMouseEnter={() => setHoveredId(asset.id)}
                onMouseLeave={() => setHoveredId((prev) => (prev === asset.id ? null : prev))}
                onClick={() => setPinnedAsset(asset)}
                className="relative group rounded-xl spotlight-card cursor-pointer transition-all duration-150 hover:border-amber-400/70 flex flex-col h-full"
              >
                {/* 等比缩略图槽位 */}
                <div className="aspect-[4/3] w-full rounded-t-xl overflow-hidden bg-[#181B28] border-b border-zinc-700/50 relative flex items-center justify-center shrink-0">
                  {asset.thumbRel ? (
                    <img
                      src={mediaUrl(project, asset.thumbRel)}
                      alt={`${asset.code} ${asset.name}`}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover object-top"
                    />
                  ) : (
                    <div className="flex flex-col items-center justify-center gap-1.5 text-zinc-500 px-3 text-center select-none">
                      <ImageIcon className="w-5 h-5 text-zinc-600" />
                      <span className="font-mono text-xs text-zinc-300 tracking-wide">{asset.code}</span>
                    </div>
                  )}
                  <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/70 border border-zinc-700/70 font-mono text-[10px] text-amber-300">
                    {asset.code}
                  </span>
                  <span className={`absolute top-2 right-2 px-1.5 py-0.5 rounded border text-[10px] font-medium ${badgeClass}`}>
                    {shortStatus}
                  </span>
                </div>

                {/* 极简卡片底栏：仅名称 + 类别 + 详情入口（文字锁/禁忌词/锚点收进悬停浮层与点击侧栏） */}
                <div className="px-3.5 py-3 flex items-center justify-between gap-2 mt-auto">
                  <div className="min-w-0">
                    <h4 className="text-sm font-semibold text-zinc-50 truncate">{asset.name}</h4>
                    <div className="text-[11px] text-zinc-400 mt-0.5">{asset.category}</div>
                  </div>
                  <span className="inline-flex items-center gap-1 text-[11px] text-zinc-400 group-hover:text-amber-300 shrink-0 transition-colors">
                    <Eye className="w-3.5 h-3.5" />
                  </span>
                </div>

                {/* 悬停浮层：完整文字锁 + 禁忌词 + 空间锚点 */}
                {isHovered && (
                  <div
                    role="tooltip"
                    className="pointer-events-none absolute left-0 top-full mt-2 z-40 w-72 p-3.5 rounded-xl border border-amber-500/50 bg-[#0D0F18] shadow-2xl space-y-2 text-xs"
                  >
                    <div className="flex items-baseline justify-between gap-2 pb-1.5 border-b border-zinc-800">
                      <div className="font-semibold text-zinc-50 truncate">
                        <span className="font-mono text-amber-400 mr-1.5">{asset.code}</span>
                        {asset.name}
                      </div>
                      <span className="text-[11px] text-zinc-400 shrink-0">{asset.category}</span>
                    </div>
                    {asset.visualLock && (
                      <div className="space-y-0.5">
                        <div className="text-[11px] text-zinc-500">文字锁</div>
                        <p className="text-zinc-200 leading-relaxed">{asset.visualLock}</p>
                      </div>
                    )}
                    {asset.forbidden && (
                      <div className="space-y-0.5">
                        <div className="text-[11px] text-zinc-500">禁忌词</div>
                        <p className="text-rose-300 leading-relaxed">{asset.forbidden}</p>
                      </div>
                    )}
                    {asset.anchor && (
                      <div className="space-y-0.5">
                        <div className="text-[11px] text-zinc-500">空间锚点</div>
                        <p className="text-zinc-200 leading-relaxed">{asset.anchor}</p>
                      </div>
                    )}
                    {asset.extraFields.map((ef) => (
                      <div key={ef.label} className="space-y-0.5">
                        <div className="text-[11px] text-zinc-500">{ef.label}</div>
                        <p className="text-zinc-300 leading-relaxed">{ef.value}</p>
                      </div>
                    ))}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      ) : (
        /* 列表视图：紧凑高密度清单，点击同样滑出右侧详情栏 */
        <div className="rounded-xl spotlight-card divide-y divide-zinc-700/45 overflow-hidden">
          {visibleAssets.map((asset) => {
            const statusTone = asset.isStarred || /已定稿|已采用|★/.test(asset.status)
              ? 'text-emerald-400'
              : 'text-amber-400';
            return (
              <div
                key={asset.id}
                onClick={() => setPinnedAsset(asset)}
                className="px-4 py-3 hover:bg-[#2b3044]/80 transition-colors cursor-pointer grid grid-cols-1 md:grid-cols-12 gap-3 items-center"
              >
                <div className="md:col-span-3 flex items-center gap-3 min-w-0">
                  {asset.thumbRel ? (
                    <img
                      src={mediaUrl(project, asset.thumbRel)}
                      alt={asset.name}
                      referrerPolicy="no-referrer"
                      className="w-10 h-10 rounded-md object-cover border border-zinc-700 shrink-0"
                    />
                  ) : (
                    <div className="w-10 h-10 rounded-md bg-[#181B28] border border-zinc-700/70 flex items-center justify-center font-mono text-[10px] text-amber-300 shrink-0">
                      {asset.code.slice(0, 5)}
                    </div>
                  )}
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-zinc-50 truncate">{asset.name}</div>
                    <div className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                      <span className="font-mono text-amber-400/90">{asset.code}</span>
                      <span aria-hidden="true">·</span>
                      <span>{asset.category}</span>
                    </div>
                  </div>
                </div>
                <div className="md:col-span-6 space-y-0.5 min-w-0 text-xs">
                  {asset.visualLock && (
                    <p className="text-zinc-200 leading-relaxed line-clamp-1">{asset.visualLock}</p>
                  )}
                  {(asset.forbidden || asset.anchor) && (
                    <p className="text-[11px] text-zinc-400 truncate">
                      {asset.forbidden ? `禁忌：${asset.forbidden}` : `锚点：${asset.anchor}`}
                    </p>
                  )}
                </div>
                <div className="md:col-span-3 flex items-center md:justify-end gap-3 text-xs">
                  <span className={`font-medium ${statusTone}`}>{asset.status}</span>
                  <span className="text-[11px] text-zinc-400 hover:text-amber-300 inline-flex items-center gap-1 shrink-0">
                    <Sparkles className="w-3 h-3" />
                    详情
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* 点击卡片固定右侧详情抽屉（不遮挡左侧网格） */}
      {pinnedAsset && (
        <>
          <div className="fixed inset-0 z-40 bg-black/45" onClick={() => setPinnedAsset(null)} />
          <aside
            aria-label="资产详情侧栏"
            className="fixed inset-y-0 right-0 z-50 w-full sm:w-96 bg-[#0D0E14] border-l border-zinc-700/90 shadow-2xl flex flex-col"
          >
            <div className="px-5 py-4 border-b border-zinc-800 bg-[#12141E] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-zinc-50 truncate">
                  <span className="font-mono text-amber-400 mr-2">{pinnedAsset.code}</span>
                  {pinnedAsset.name}
                </div>
                <div className="text-[11px] text-zinc-400 mt-0.5">
                  {pinnedAsset.category} · {pinnedAsset.status}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPinnedAsset(null)}
                aria-label="关闭详情侧栏"
                className="h-7 w-7 inline-flex items-center justify-center rounded border border-zinc-700 text-zinc-400 hover:text-zinc-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 p-5 space-y-4 text-xs overflow-y-auto">
              {pinnedAsset.thumbRel && (
                <img
                  src={mediaUrl(project, pinnedAsset.thumbRel)}
                  alt={pinnedAsset.name}
                  referrerPolicy="no-referrer"
                  className="w-full max-h-60 object-contain rounded-lg bg-[#141722] border border-zinc-700/60"
                />
              )}
              {pinnedAsset.visualLock && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-zinc-400">文字锁</div>
                  <p className="text-zinc-100 leading-relaxed">{pinnedAsset.visualLock}</p>
                </div>
              )}
              {pinnedAsset.forbidden && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-zinc-400">禁忌词</div>
                  <p className="text-rose-300 leading-relaxed">{pinnedAsset.forbidden}</p>
                </div>
              )}
              {pinnedAsset.anchor && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-zinc-400">空间锚点</div>
                  <p className="text-zinc-200 leading-relaxed">{pinnedAsset.anchor}</p>
                </div>
              )}
              {pinnedAsset.extraFields.map((ef) => (
                <div key={ef.label} className="space-y-1">
                  <div className="text-[11px] font-medium text-zinc-400">{ef.label}</div>
                  <p className="text-zinc-200 leading-relaxed">{ef.value}</p>
                </div>
              ))}
            </div>
          </aside>
        </>
      )}
    </div>
  );
}
