import { useMemo, useRef, useState } from 'react';
import {
  FolderOpen,
  FileText,
  Loader2,
  X,
  Archive,
  CheckCircle2,
  Sparkles,
  Layers,
  Split,
  HelpCircle,
  ArrowLeft,
} from 'lucide-react';
import { apiImportFolder, type FolderImportResponse } from '../api.ts';

export interface CreateProjectPayload {
  name: string;
  initialScript?: string;
  idea?: string;
  autoFillDraft?: boolean;
}

interface FolderImportModalProps {
  activeProject?: string;
  initialAppendMode?: boolean;
  onClose: () => void;
  onCreateBlank: (payload: CreateProjectPayload) => Promise<void>;
  onFolderImported: (res: FolderImportResponse) => Promise<void>;
}

export interface TargetSlotOption {
  dir: string;
  step: 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S6' | 'S7' | 'S8' | 'UNASSIGNED';
  label: string;
}

export const TARGET_SLOT_OPTIONS: TargetSlotOption[] = [
  { dir: '00_立项', step: 'S1', label: 'S1 · 立项卡/策划 (00_立项)' },
  { dir: '00_立项/授权', step: 'S1', label: 'S1 · 授权资料 (00_立项/授权)' },
  { dir: '01_剧本', step: 'S3', label: 'S2/S3 · 剧本与大纲 (01_剧本)' },
  { dir: '02_资产', step: 'S4', label: 'S4 · 资产清单/文字锁 (02_资产)' },
  { dir: '02_资产/角色', step: 'S4', label: 'S4 · 角色资产图 (02_资产/角色)' },
  { dir: '02_资产/场景', step: 'S4', label: 'S4 · 场景资产图 (02_资产/场景)' },
  { dir: '02_资产/道具', step: 'S4', label: 'S4 · 道具资产图 (02_资产/道具)' },
  { dir: '02_资产/动物', step: 'S4', label: 'S4 · 动物资产图 (02_资产/动物)' },
  { dir: '02_资产/音色', step: 'S4', label: 'S4 · 音色音频 (02_资产/音色)' },
  { dir: '03_分镜', step: 'S5', label: 'S5 · 分镜表 CSV (03_分镜)' },
  { dir: '03_分镜/图', step: 'S6', label: 'S6 · 分镜关键帧 (03_分镜/图)' },
  { dir: '04_视频', step: 'S7', label: 'S7 · 视频片段/提示词 (04_视频)' },
  { dir: '05_成片', step: 'S8', label: 'S8 · 剪辑成片 (05_成片)' },
  { dir: '99_导入留档', step: 'UNASSIGNED', label: '遗留资料留档 (99_导入留档)' },
];

interface MappingRow {
  id: string;
  file: File;
  rawRel: string;
  innerRel: string;
  ext: string;
  included: boolean;
  /** auto-detected step */
  step: TargetSlotOption['step'];
  /** auto-detected target dir */
  targetDir: string;
  /** 'matched' = 归入步骤, 'recorded' = 作为资料留档 */
  disposition: 'matched' | 'recorded';
  /** whether the scanner originally failed to classify it into a main slot */
  originallyUnrecognized: boolean;
  /** human-readable type label (what this asset/file is) */
  assetTypeLabel: string;
  /** optional character/entity tag */
  entityName: string;
  /** whether user manually adjusted this row */
  manuallyEdited: boolean;
}

const IGNORED_SEGMENTS = new Set(['.DS_Store', '.git', '.vscode', 'node_modules', '__MACOSX', 'Thumbs.db']);

function isIgnored(rel: string): boolean {
  const parts = rel.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts.length === 0 || parts.some((p) => IGNORED_SEGMENTS.has(p) || p.startsWith('._'));
}

function inferStepForDir(dir: string, fallback: TargetSlotOption['step'] = 'UNASSIGNED'): TargetSlotOption['step'] {
  const hit = TARGET_SLOT_OPTIONS.find((o) => o.dir === dir);
  return hit ? hit.step : fallback;
}

function analyzeFileForPreview(innerRel: string): {
  step: TargetSlotOption['step'];
  targetDir: string;
  disposition: 'matched' | 'recorded';
  originallyUnrecognized: boolean;
  assetTypeLabel: string;
} {
  const clean = innerRel.replace(/\\/g, '/');
  const parts = clean.split('/');
  const top = parts[0] || '';
  const name = parts[parts.length - 1] || '';
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf('.');
  const ext = dot >= 0 ? lower.slice(dot) : '';

  const isImg = ['.png', '.jpg', '.jpeg', '.webp'].includes(ext);
  const isVid = ['.mp4', '.mov', '.webm'].includes(ext);
  const isAudio = ['.mp3', '.wav', '.m4a', '.aac', '.flac'].includes(ext);

  if (top === '00_立项') {
    if (name.includes('立项卡') || ['流程状态.md', '进度.md', '变更记录.md', '审核记录.md', '画布板.md'].includes(name)) {
      return { step: 'S1', targetDir: '00_立项', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S1 立项卡 / 台账' };
    }
    return { step: 'S1', targetDir: '00_立项', disposition: 'recorded', originallyUnrecognized: true, assetTypeLabel: 'S1 立项辅助资料' };
  }
  if (top === '01_剧本') {
    if (name.includes('骨架') || name.includes('大纲') || name.includes('梗概')) {
      return { step: 'S2', targetDir: '01_剧本', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S2 故事骨架/大纲' };
    }
    if (ext === '.md' || ext === '.txt') {
      return { step: 'S3', targetDir: '01_剧本', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S3 剧本正文' };
    }
    return { step: 'S3', targetDir: '99_导入留档', disposition: 'recorded', originallyUnrecognized: true, assetTypeLabel: 'S3 剧本非文本附件' };
  }
  if (top === '02_资产') {
    if (
      clean.includes('旧稿存档') ||
      name.includes('旧图') ||
      name.includes('待生成') ||
      name.includes('生成登记') ||
      name.includes('审核总清单') ||
      ext === '.json' ||
      name.includes('短链映射')
    ) {
      return { step: 'S4', targetDir: '99_导入留档', disposition: 'recorded', originallyUnrecognized: true, assetTypeLabel: 'S4 辅助台账 / 短链 JSON' };
    }
    if (isImg) {
      const subDir = clean.includes('/场景/')
        ? '02_资产/场景'
        : clean.includes('/道具/')
          ? '02_资产/道具'
          : clean.includes('/动物/')
            ? '02_资产/动物'
            : '02_资产/角色';
      const label =
        subDir === '02_资产/场景'
          ? 'S4 场景参考图'
          : subDir === '02_资产/道具'
            ? 'S4 道具参考图'
            : subDir === '02_资产/动物'
              ? 'S4 动物参考图'
              : 'S4 角色参考图';
      return { step: 'S4', targetDir: subDir, disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: label };
    }
    if (isAudio) {
      return { step: 'S4', targetDir: '02_资产/音色', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S4 音色音频参考' };
    }
    if (name.includes('资产清单') || name.includes('资产提示词')) {
      return { step: 'S4', targetDir: '02_资产', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S4 资产清单 / 文字锁' };
    }
    return { step: 'S4', targetDir: '99_导入留档', disposition: 'recorded', originallyUnrecognized: true, assetTypeLabel: 'S4 资产补充资料' };
  }
  if (top === '03_分镜') {
    if (isImg) return { step: 'S6', targetDir: '03_分镜/图', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S6 分镜关键帧' };
    if (ext === '.csv') return { step: 'S5', targetDir: '03_分镜', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S5 分镜表 CSV' };
    return { step: 'S5', targetDir: '99_导入留档', disposition: 'recorded', originallyUnrecognized: true, assetTypeLabel: 'S5 分镜辅助文稿' };
  }
  if (top === '04_视频') {
    if (clean.includes('抽帧') || clean.includes('核对') || name.includes('贴图对照')) {
      return { step: 'S7', targetDir: '99_导入留档', disposition: 'recorded', originallyUnrecognized: true, assetTypeLabel: 'S7 抽帧/核对/贴图对照' };
    }
    if (isVid) return { step: 'S7', targetDir: '04_视频', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S7 视频生成片段' };
    if (ext === '.md' || ext === '.txt') return { step: 'S7', targetDir: '04_视频', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S7 视频提示词单' };
    return { step: 'S7', targetDir: '99_导入留档', disposition: 'recorded', originallyUnrecognized: true, assetTypeLabel: 'S7 视频辅助附件' };
  }
  if (top === '05_成片') {
    if (isVid) return { step: 'S8', targetDir: '05_成片', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S8 剪辑成片' };
    return { step: 'S8', targetDir: '99_导入留档', disposition: 'recorded', originallyUnrecognized: true, assetTypeLabel: 'S8 成片交付附件' };
  }

  // 非标准自由目录：基于文件名与路径特征自动分析
  if (isVid) {
    if (lower.includes('成片') || lower.includes('final') || lower.includes('终版') || lower.includes('导出')) {
      return { step: 'S8', targetDir: '05_成片', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S8 剪辑成片' };
    }
    return { step: 'S7', targetDir: '04_视频', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S7 视频片段' };
  }
  if (ext === '.csv' && (name.includes('分镜') || name.includes('镜表') || name.includes('生成组'))) {
    return { step: 'S5', targetDir: '03_分镜', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S5 分镜 CSV' };
  }
  if (isImg) {
    if (clean.includes('分镜') || /(^|[_-])k\d+|s\d+_k\d+/i.test(name) || name.includes('首帧')) {
      return { step: 'S6', targetDir: '03_分镜/图', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S6 分镜关键帧' };
    }
    if (clean.includes('场景') || lower.startsWith('scn')) {
      return { step: 'S4', targetDir: '02_资产/场景', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S4 场景参考图' };
    }
    if (clean.includes('道具') || lower.startsWith('pr')) {
      return { step: 'S4', targetDir: '02_资产/道具', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S4 道具参考图' };
    }
    if (clean.includes('动物') || lower.startsWith('an')) {
      return { step: 'S4', targetDir: '02_资产/动物', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S4 动物参考图' };
    }
    if (clean.includes('角色') || clean.includes('人物') || clean.includes('定妆') || clean.includes('参考') || lower.startsWith('ch')) {
      return { step: 'S4', targetDir: '02_资产/角色', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S4 角色参考图' };
    }
    return { step: 'UNASSIGNED', targetDir: '99_导入留档', disposition: 'recorded', originallyUnrecognized: true, assetTypeLabel: '未识别图片（待选角色/场景或留档）' };
  }
  if (isAudio) {
    return { step: 'S4', targetDir: '02_资产/音色', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S4 音色/音频素材' };
  }
  if (ext === '.md' || ext === '.txt') {
    if (name.includes('立项') || name.includes('策划') || name.includes('项目说明') || name.includes('设定')) {
      return { step: 'S1', targetDir: '00_立项', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S1 立项参考' };
    }
    if (name.includes('骨架') || name.includes('大纲') || name.includes('梗概')) {
      return { step: 'S2', targetDir: '01_剧本', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S2 故事骨架' };
    }
    if (name.includes('剧本') || name.includes('台本') || name.includes('正文') || /ep0?\d+|第[一二三四五六七八九十\d]+集/i.test(name)) {
      return { step: 'S3', targetDir: '01_剧本', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S3 短剧剧本' };
    }
    if (name.includes('资产') || name.includes('人设') || name.includes('人物小传') || name.includes('参考')) {
      return { step: 'S4', targetDir: '02_资产', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S4 资产/人设参考' };
    }
    if (name.includes('提示词') || lower.includes('prompt')) {
      return { step: 'S7', targetDir: '04_视频', disposition: 'matched', originallyUnrecognized: false, assetTypeLabel: 'S7 视频提示词' };
    }
  }
  return { step: 'UNASSIGNED', targetDir: '99_导入留档', disposition: 'recorded', originallyUnrecognized: true, assetTypeLabel: '无法自动识别（遗留资料）' };
}

function isScriptOrPitchRow(row: MappingRow): boolean {
  return ['S1', 'S2', 'S3'].includes(row.step) && row.disposition === 'matched';
}

function isAssetOrMediaRow(row: MappingRow): boolean {
  return ['S4', 'S5', 'S6', 'S7', 'S8'].includes(row.step) && row.disposition === 'matched';
}

export default function FolderImportModal({
  activeProject,
  initialAppendMode = false,
  onClose,
  onCreateBlank,
  onFolderImported,
}: FolderImportModalProps) {
  const [tab, setTab] = useState<'blank' | 'folder'>(initialAppendMode && activeProject ? 'folder' : 'blank');
  const [stage, setStage] = useState<'select' | 'preview'>('select');

  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const [rows, setRows] = useState<MappingRow[]>([]);
  const [folderDramaName, setFolderDramaName] = useState('');
  const [appendMode, setAppendMode] = useState(Boolean(initialAppendMode && activeProject));
  const [importStrategy, setImportStrategy] = useState<'all' | 'script-only'>('all');
  const [previewFilter, setPreviewFilter] = useState<'all' | 'script' | 'assets' | 'unrecognized'>('all');
  const [autoExtractPitch, setAutoExtractPitch] = useState(true);
  const [importing, setImporting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Tab 1: 新建一部剧（我只有一个想法 / 我已经有剧本）
  const [blankName, setBlankName] = useState('');
  const [createMode, setCreateMode] = useState<'idea' | 'script'>('idea');
  const [storyIdea, setStoryIdea] = useState('');
  const [autoFillDraft, setAutoFillDraft] = useState(false);
  const [initScript, setInitScript] = useState('');
  const [creatingBlank, setCreatingBlank] = useState(false);

  const stats = useMemo(() => {
    const includedRows = rows.filter((r) => r.included);
    const scriptRows = rows.filter(isScriptOrPitchRow);
    const assetRows = rows.filter(isAssetOrMediaRow);
    const unrecognizedRows = rows.filter((r) => r.originallyUnrecognized || r.disposition === 'recorded');
    const willMatchCount = includedRows.filter((r) => r.disposition === 'matched').length;
    const willRecordCount = includedRows.filter((r) => r.disposition === 'recorded').length;
    const skippedCount = rows.length - includedRows.length;
    return {
      total: rows.length,
      includedCount: includedRows.length,
      scriptCount: scriptRows.length,
      assetCount: assetRows.length,
      unrecognizedCount: unrecognizedRows.length,
      willMatchCount,
      willRecordCount,
      skippedCount,
    };
  }, [rows]);

  const filteredRows = useMemo(() => {
    if (previewFilter === 'script') return rows.filter(isScriptOrPitchRow);
    if (previewFilter === 'assets') return rows.filter(isAssetOrMediaRow);
    if (previewFilter === 'unrecognized') return rows.filter((r) => r.originallyUnrecognized || r.disposition === 'recorded');
    return rows;
  }, [rows, previewFilter]);

  function handlePickFolder(files: FileList | null) {
    setErrorMsg('');
    if (!files || files.length === 0) return;
    const arr = Array.from(files);
    const parsedRows: MappingRow[] = [];
    let detectedRoot = '';

    arr.forEach((file, idx) => {
      const rawRel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      if (isIgnored(rawRel)) return;
      const parts = rawRel.replace(/\\/g, '/').split('/').filter(Boolean);
      if (!detectedRoot && parts.length > 1) detectedRoot = parts[0];
      const innerRel = parts.length > 1 ? parts.slice(1).join('/') : parts[0] || file.name;
      const dot = file.name.lastIndexOf('.');
      const ext = dot >= 0 ? file.name.slice(dot).toLowerCase() : '';
      const analyzed = analyzeFileForPreview(innerRel);

      parsedRows.push({
        id: `row_${idx}_${innerRel}`,
        file,
        rawRel,
        innerRel,
        ext,
        included: true,
        step: analyzed.step,
        targetDir: analyzed.targetDir,
        disposition: analyzed.disposition,
        originallyUnrecognized: analyzed.originallyUnrecognized,
        assetTypeLabel: analyzed.assetTypeLabel,
        entityName: '',
        manuallyEdited: false,
      });
    });

    if (parsedRows.length === 0) {
      setErrorMsg('该文件夹内没有可导入的有效文件（已自动跳过 .DS_Store / .vscode 等系统文件）');
      return;
    }

    if (detectedRoot && !appendMode) {
      setFolderDramaName(detectedRoot.replace(/^《|》$/g, ''));
    }

    // 追加到当前剧目模式：默认勾选资产/分镜/视频（跳过基础立项台账），方便“先导剧本、后导资产”
    if (appendMode) {
      setRows(
        parsedRows.map((r) => ({
          ...r,
          included: !['流程状态.md', '进度.md', '变更记录.md', '审核记录.md', '画布板.md'].includes(r.file.name),
        })),
      );
      setImportStrategy('all');
    } else {
      setRows(parsedRows);
      setImportStrategy('all');
    }
    setPreviewFilter('all');
    setStage('preview');
  }

  function applyStrategy(mode: 'all' | 'script-only') {
    setImportStrategy(mode);
    setRows((prev) =>
      prev.map((r) => {
        if (mode === 'all') {
          return { ...r, included: true };
        }
        // 分离导入：仅默认勾选 S1–S3（立项/骨架/剧本），将资产/分镜图/视频与遗留文件暂缓取消勾选（用户仍可手动单独勾选）
        return { ...r, included: ['S1', 'S2', 'S3'].includes(r.step) && r.disposition === 'matched' };
      }),
    );
  }

  function updateRow(id: string, patch: Partial<MappingRow>) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  async function handleSubmitFolder() {
    const chosen = rows.filter((r) => r.included);
    if (chosen.length === 0) {
      setErrorMsg('请至少勾选一个要导入的文件');
      return;
    }
    setImporting(true);
    setErrorMsg('');
    try {
      const fd = new FormData();
      if (appendMode && activeProject) {
        fd.append('appendToProject', activeProject);
      } else if (folderDramaName.trim()) {
        fd.append('name', folderDramaName.trim());
      }
      fd.append('autoExtractPitch', autoExtractPitch ? 'true' : 'false');
      fd.append('importMode', importStrategy);

      const relPaths: string[] = [];
      const fileOverrides: ({
        step?: MappingRow['step'];
        targetDir?: string;
        disposition?: 'matched' | 'recorded';
        entityName?: string;
      } | null)[] = [];

      for (const row of chosen) {
        fd.append('files', row.file, row.file.name);
        relPaths.push(row.rawRel);
        if (row.manuallyEdited || row.entityName.trim() || row.disposition === 'recorded') {
          fileOverrides.push({
            step: row.step,
            targetDir: row.disposition === 'recorded' ? '99_导入留档' : row.targetDir,
            disposition: row.disposition,
            entityName: row.entityName.trim() || undefined,
          });
        } else {
          fileOverrides.push(null);
        }
      }

      fd.append('relPaths', JSON.stringify(relPaths));
      fd.append('fileOverrides', JSON.stringify(fileOverrides));

      const res = await apiImportFolder(fd);
      await onFolderImported(res);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : '文件夹导入失败');
    } finally {
      setImporting(false);
    }
  }

  async function handleSubmitBlank() {
    setCreatingBlank(true);
    setErrorMsg('');
    try {
      await onCreateBlank({
        name: blankName.trim(),
        initialScript: createMode === 'script' ? initScript : '',
        idea: createMode === 'idea' ? storyIdea.trim() : '',
        autoFillDraft: createMode === 'idea' ? autoFillDraft : false,
      });
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : '创建失败');
    } finally {
      setCreatingBlank(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
      <div className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-lg bg-[#111114] border border-zinc-800 overflow-hidden">
        {/* 顶栏 */}
        <div className="px-6 py-4 border-b border-zinc-800 flex items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-zinc-100">
              {tab === 'folder' && stage === 'preview'
                ? '确认导入文件归属'
                : tab === 'blank'
                  ? '新建一部短剧'
                  : '导入本地剧目文件夹'}
            </h3>
            <p className="text-xs text-zinc-400 mt-0.5 select-none">
              {tab === 'folder' && stage === 'preview'
                ? '导入前可逐项核对每个文件归属的步骤与分类，支持一键全部导入或仅先导入剧本。'
                : tab === 'blank'
                  ? '填一个剧名就能开始；可以只写一句话想法，也可以直接粘贴已有剧本。'
                  : '选择你电脑上已有的剧目文件夹，导演台会自动识别剧本、参考图、分镜和视频。'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="text-zinc-500 hover:text-zinc-200 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 顶部分页标签（选择阶段显示） */}
        {stage === 'select' && (
          <div className="px-6 pt-4 flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex p-0.5 rounded-md bg-[#09090B] border border-zinc-800 text-xs">
              <button
                type="button"
                onClick={() => {
                  setTab('blank');
                  setErrorMsg('');
                }}
                className={`px-3.5 py-1.5 rounded inline-flex items-center gap-1.5 transition-colors ${
                  tab === 'blank' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <FileText className="w-3.5 h-3.5 text-amber-400" />
                新建一部剧
              </button>
              <button
                type="button"
                onClick={() => {
                  setTab('folder');
                  setErrorMsg('');
                }}
                className={`px-3.5 py-1.5 rounded inline-flex items-center gap-1.5 transition-colors ${
                  tab === 'folder' ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <FolderOpen className="w-3.5 h-3.5" />
                导入本地文件夹
              </button>
            </div>

            {tab === 'folder' && activeProject && (
              <div className="inline-flex p-0.5 rounded-md bg-[#09090B] border border-zinc-800 text-xs">
                <button
                  type="button"
                  onClick={() => setAppendMode(false)}
                  className={`px-3 py-1 rounded transition-colors ${
                    !appendMode ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  导入为新剧目
                </button>
                <button
                  type="button"
                  onClick={() => setAppendMode(true)}
                  className={`px-3 py-1 rounded transition-colors ${
                    appendMode ? 'bg-amber-500 text-zinc-950 font-semibold' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  追加资产到 {activeProject}
                </button>
              </div>
            )}
          </div>
        )}

        {/* 隐藏的本地目录选择器（两阶段共用，便于随时重选） */}
        <input
          ref={folderInputRef}
          type="file"
          multiple
          {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
          className="hidden"
          onChange={(e) => handlePickFolder(e.target.files)}
        />

        {/* 主体区域 */}
        <div className="p-6 overflow-y-auto space-y-4 flex-1">
          {tab === 'folder' && stage === 'select' && (
            <>
              <button
                type="button"
                onClick={() => folderInputRef.current?.click()}
                className="w-full py-10 px-4 rounded-lg border border-dashed border-zinc-700 hover:border-amber-500/70 bg-[#09090B] transition-colors flex flex-col items-center justify-center gap-2.5 text-center"
              >
                <FolderOpen className="w-7 h-7 text-amber-400" />
                <div className="text-sm font-medium text-zinc-100">
                  {appendMode && activeProject
                    ? `选择要追加导入到 ${activeProject} 的本地文件夹（可含资产图 / 分镜 / 视频）`
                    : '点击选择本地剧目文件夹（例如《云南续集》）'}
                </div>
                <div className="text-xs text-zinc-500 max-w-lg leading-relaxed">
                  选定后将先进入「导入预览」：自动识别剧本、立项、角色/场景/道具/动物资产、分镜与视频；你可以在正式导入前逐项确认、修改分类或选择仅先导入剧本。
                </div>
              </button>

              {!appendMode && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-end">
                  <div className="space-y-1.5">
                    <label className="text-xs text-zinc-400">剧名（选文件夹后自动填入，可自定义）</label>
                    <input
                      value={folderDramaName}
                      onChange={(e) => setFolderDramaName(e.target.value)}
                      placeholder="例：云南续集"
                      className="w-full h-9 bg-[#09090B] border border-zinc-800 rounded-md px-3 text-sm text-zinc-100 focus:outline-none focus:border-amber-500"
                    />
                  </div>
                  <label className="h-9 px-3 rounded-md border border-zinc-800 bg-[#09090B] flex items-center gap-2 text-xs text-zinc-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={autoExtractPitch}
                      onChange={(e) => setAutoExtractPitch(e.target.checked)}
                      className="accent-amber-500"
                    />
                    <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span className="truncate">自动抽取立项信息回填 S1 立项卡</span>
                  </label>
                </div>
              )}
            </>
          )}

          {tab === 'folder' && stage === 'preview' && (
            <>
              {/* 顶部控制条：返回重选 + 剧名/追加目标 + 分离/一键导入模式切换 */}
              <div className="p-3.5 rounded-lg border border-zinc-800 bg-[#09090B] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => setStage('select')}
                      className="h-8 px-2.5 inline-flex items-center gap-1 rounded border border-zinc-800 bg-[#111114] hover:bg-zinc-800 text-xs text-zinc-300"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      重选目录
                    </button>
                    {appendMode && activeProject ? (
                      <span className="text-xs text-amber-400 font-medium">
                        追加目标：{activeProject}（保留原有剧本与文件，绝不覆盖）
                      </span>
                    ) : (
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-zinc-400">剧名</span>
                        <input
                          value={folderDramaName}
                          onChange={(e) => setFolderDramaName(e.target.value)}
                          placeholder="自动读取文件夹名"
                          className="h-8 w-44 bg-[#111114] border border-zinc-800 rounded px-2.5 text-xs text-zinc-100 focus:outline-none focus:border-amber-500"
                        />
                      </div>
                    )}
                  </div>

                  {/* 分离导入 vs 一键全部导入 */}
                  {!appendMode && (
                    <div className="inline-flex p-0.5 rounded-md bg-[#111114] border border-zinc-800 text-xs">
                      <button
                        type="button"
                        onClick={() => applyStrategy('all')}
                        className={`px-3 py-1 rounded inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                          importStrategy === 'all'
                            ? 'bg-amber-500 text-zinc-950 font-semibold'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        <Layers className="w-3.5 h-3.5" />
                        一键全部导入
                      </button>
                      <button
                        type="button"
                        onClick={() => applyStrategy('script-only')}
                        className={`px-3 py-1 rounded inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                          importStrategy === 'script-only'
                            ? 'bg-zinc-100 text-zinc-950 font-semibold'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        <Split className="w-3.5 h-3.5" />
                        仅先导剧本（资产稍后选）
                      </button>
                    </div>
                  )}
                </div>

                {/* 资产包检测提示 */}
                {stats.assetCount > 0 && !appendMode && (
                  <div className="text-[11px] text-zinc-400 flex flex-wrap items-center gap-2 pt-2 border-t border-zinc-800/80">
                    <span>
                      已检测到 <span className="font-mono text-zinc-200">{stats.scriptCount}</span> 份立项/剧本文件、
                      <span className="font-mono text-amber-400">{stats.assetCount}</span> 份资产/分镜/视频文件、
                      <span className="font-mono text-zinc-200">{stats.unrecognizedCount}</span> 份无法识别或留档资料。
                    </span>
                    <span className="text-zinc-500">
                      {importStrategy === 'script-only'
                        ? '当前已仅勾选剧本与立项，你可以单独勾选需要的资产，或导入剧本后再点「追加资产」分批导入。'
                        : '当前将按下方预览位置全量分配；导入后仍可随时在画布修改任意资产的分类或归属人物。'}
                    </span>
                  </div>
                )}
              </div>

              {/* 分类筛选条 */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="inline-flex p-0.5 rounded bg-[#09090B] border border-zinc-800">
                  {(
                    [
                      ['all', `全部扫描 (${stats.total})`],
                      ['script', `立项与剧本 (${stats.scriptCount})`],
                      ['assets', `资产/分镜/视频 (${stats.assetCount})`],
                      ['unrecognized', `无法识别/留档 (${stats.unrecognizedCount})`],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setPreviewFilter(key)}
                      className={`px-2.5 py-1 rounded transition-colors whitespace-nowrap ${
                        previewFilter === key
                          ? 'bg-zinc-800 text-zinc-100 font-medium'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-3 text-[11px]">
                  <button
                    type="button"
                    onClick={() =>
                      setRows((prev) =>
                        prev.map((r) =>
                          filteredRows.some((f) => f.id === r.id) ? { ...r, included: true } : r,
                        ),
                      )
                    }
                    className="text-zinc-300 hover:text-amber-400 underline underline-offset-2"
                  >
                    全选当前列表
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setRows((prev) =>
                        prev.map((r) =>
                          filteredRows.some((f) => f.id === r.id) ? { ...r, included: false } : r,
                        ),
                      )
                    }
                    className="text-zinc-400 hover:text-zinc-200 underline underline-offset-2"
                  >
                    取消全选当前列表
                  </button>
                </div>
              </div>

              {/* 映射列表（支持逐项勾选、手动归档/留档切换、目标目录修改与归属人物填写） */}
              <div className="rounded-lg border border-zinc-800 bg-[#09090B] overflow-hidden">
                <div className="max-h-[42vh] overflow-y-auto divide-y divide-zinc-800/80">
                  {filteredRows.length === 0 ? (
                    <div className="py-10 text-center text-xs text-zinc-500">当前筛选分类下暂无文件</div>
                  ) : (
                    filteredRows.map((row) => {
                      const isVisualAsset = row.targetDir.startsWith('02_资产/') || row.targetDir === '03_分镜/图';
                      return (
                        <div
                          key={row.id}
                          className={`px-4 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 text-xs transition-opacity ${
                            row.included ? '' : 'opacity-45'
                          }`}
                        >
                          {/* 左：勾选框 + 文件路径 + 识别说明 */}
                          <div className="flex items-start gap-2.5 min-w-0 flex-1">
                            <input
                              type="checkbox"
                              checked={row.included}
                              onChange={(e) => updateRow(row.id, { included: e.target.checked })}
                              className="mt-1 accent-amber-500 shrink-0"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className={`font-mono text-[11px] font-semibold shrink-0 ${
                                    row.disposition === 'matched' ? 'text-emerald-400' : 'text-amber-400'
                                  }`}
                                >
                                  {row.disposition === 'recorded' ? '留档' : row.step}
                                </span>
                                <span className="font-mono text-zinc-100 truncate" title={row.innerRel}>
                                  {row.innerRel}
                                </span>
                              </div>
                              <div className="text-[11px] text-zinc-500 mt-0.5 flex flex-wrap items-center gap-1.5">
                                {row.originallyUnrecognized && row.disposition === 'recorded' ? (
                                  <span className="inline-flex items-center gap-1 text-amber-400/90">
                                    <HelpCircle className="w-3 h-3" />
                                    {row.assetTypeLabel}
                                  </span>
                                ) : (
                                  <span>{row.assetTypeLabel}</span>
                                )}
                                {row.manuallyEdited && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="text-amber-400">已人工指定</span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* 右：无法识别项提供「手动归档 / 作为资料留档」切换；已识别项直接可改目标位置与归属人物 */}
                          <div className="flex flex-wrap items-center gap-2 shrink-0 pl-6 lg:pl-0">
                            {row.originallyUnrecognized && (
                              <div className="inline-flex p-0.5 rounded bg-[#111114] border border-zinc-800 text-[11px]">
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateRow(row.id, {
                                      disposition: 'recorded',
                                      targetDir: '99_导入留档',
                                      step: 'UNASSIGNED',
                                      manuallyEdited: true,
                                    })
                                  }
                                  className={`px-2 py-0.5 rounded whitespace-nowrap ${
                                    row.disposition === 'recorded'
                                      ? 'bg-amber-500/20 text-amber-300 font-medium'
                                      : 'text-zinc-400 hover:text-zinc-200'
                                  }`}
                                >
                                  作为资料留档
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateRow(row.id, {
                                      disposition: 'matched',
                                      targetDir:
                                        row.targetDir === '99_导入留档'
                                          ? ['.png', '.jpg', '.jpeg', '.webp'].includes(row.ext)
                                            ? '02_资产/角色'
                                            : '00_立项'
                                          : row.targetDir,
                                      step:
                                        row.targetDir === '99_导入留档'
                                          ? ['.png', '.jpg', '.jpeg', '.webp'].includes(row.ext)
                                            ? 'S4'
                                            : 'S1'
                                          : inferStepForDir(row.targetDir, 'S1'),
                                      manuallyEdited: true,
                                    })
                                  }
                                  className={`px-2 py-0.5 rounded whitespace-nowrap ${
                                    row.disposition === 'matched'
                                      ? 'bg-emerald-500/20 text-emerald-300 font-medium'
                                      : 'text-zinc-400 hover:text-zinc-200'
                                  }`}
                                >
                                  手动归档
                                </button>
                              </div>
                            )}

                            {row.disposition === 'matched' && (
                              <>
                                <select
                                  aria-label={`修改 ${row.innerRel} 目标目录`}
                                  value={row.targetDir}
                                  onChange={(e) => {
                                    const dir = e.target.value;
                                    const isRec = dir === '99_导入留档';
                                    updateRow(row.id, {
                                      targetDir: dir,
                                      step: inferStepForDir(dir),
                                      disposition: isRec ? 'recorded' : 'matched',
                                      manuallyEdited: true,
                                    });
                                  }}
                                  className="h-7 bg-[#111114] border border-zinc-800 rounded px-2 text-[11px] text-zinc-200 focus:outline-none focus:border-amber-500"
                                >
                                  {TARGET_SLOT_OPTIONS.map((opt) => (
                                    <option key={opt.dir} value={opt.dir}>
                                      {opt.label}
                                    </option>
                                  ))}
                                </select>

                                {isVisualAsset && (
                                  <input
                                    value={row.entityName}
                                    onChange={(e) =>
                                      updateRow(row.id, {
                                        entityName: e.target.value,
                                        manuallyEdited: true,
                                      })
                                    }
                                    placeholder="归属人物/编号(选填)"
                                    className="h-7 w-32 bg-[#111114] border border-zinc-800 rounded px-2 text-[11px] text-zinc-200 placeholder:text-zinc-600 focus:outline-none focus:border-amber-500"
                                  />
                                )}
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </>
          )}

          {tab === 'blank' && (
            <div className="space-y-5">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-300">剧名（留空将自动按日期命名）</label>
                <input
                  value={blankName}
                  onChange={(e) => setBlankName(e.target.value)}
                  placeholder="例：雨夜茶馆"
                  className="w-full h-10 bg-[#16161B] border border-zinc-600/80 hover:border-zinc-500 rounded-md px-3 text-sm text-zinc-50 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-500/30"
                />
              </div>

              {/* 两条清晰路径：只有想法 vs 已有剧本 */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setCreateMode('idea')}
                  className={`p-3.5 rounded-lg border text-left transition-colors ${
                    createMode === 'idea'
                      ? 'border-amber-500 bg-amber-500/10'
                      : 'border-zinc-800 bg-[#09090B] hover:border-zinc-700'
                  }`}
                >
                  <div className="text-sm font-medium text-zinc-100">我只有一个想法</div>
                  <div className="text-xs text-zinc-400 mt-1 leading-relaxed">
                    从空白立项开始，写一句话故事构思，一步步往下拍。
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setCreateMode('script')}
                  className={`p-3.5 rounded-lg border text-left transition-colors ${
                    createMode === 'script'
                      ? 'border-amber-500 bg-amber-500/10'
                      : 'border-zinc-800 bg-[#09090B] hover:border-zinc-700'
                  }`}
                >
                  <div className="text-sm font-medium text-zinc-100">我已经有剧本</div>
                  <div className="text-xs text-zinc-400 mt-1 leading-relaxed">
                    直接粘贴现成剧本，跳过空白立项直接进入剧本审校。
                  </div>
                </button>
              </div>

              {createMode === 'idea' ? (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-zinc-300">
                      一句话说说你想拍什么故事（选填）
                    </label>
                    <textarea
                      rows={4}
                      value={storyIdea}
                      onChange={(e) => setStoryIdea(e.target.value)}
                      placeholder="例：一位回乡守老茶馆的年轻人，在雨夜接待了一位声称来自二十年前的神秘客人…"
                      className="w-full bg-[#16161B] border border-zinc-600/80 hover:border-zinc-500 rounded-md p-3 text-sm text-zinc-50 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-500/30"
                    />
                  </div>
                  <label className="flex items-start gap-2.5 p-3 rounded-md border border-zinc-800 bg-[#09090B] text-xs text-zinc-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={autoFillDraft}
                      onChange={(e) => setAutoFillDraft(e.target.checked)}
                      className="mt-0.5 accent-amber-500 shrink-0"
                    />
                    <span className="leading-relaxed">
                      创建时顺便根据想法生成一份立项草稿
                      <span className="text-zinc-500">（自动补全的内容会标注「示例」，不会混用其他剧目，随时可改；不勾选则保留纯空白）</span>
                    </span>
                  </label>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-zinc-300">粘贴你的剧本正文</label>
                  <textarea
                    rows={7}
                    value={initScript}
                    onChange={(e) => setInitScript(e.target.value)}
                    placeholder="把现成剧本正文粘贴到这里…"
                    className="w-full bg-[#16161B] border border-zinc-600/80 hover:border-zinc-500 rounded-md p-3 text-sm text-zinc-50 placeholder:text-zinc-500 focus:outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-500/30"
                  />
                </div>
              )}
            </div>
          )}

          {errorMsg && (
            <div className="p-3 rounded-md border border-rose-900 bg-rose-950/30 text-xs text-rose-300">
              {errorMsg}
            </div>
          )}
        </div>

        {/* 底部操作栏 */}
        <div className="px-6 py-4 border-t border-zinc-800 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-zinc-400 flex flex-wrap items-center gap-2.5">
            {tab === 'folder' && stage === 'preview' ? (
              <>
                <span className="inline-flex items-center gap-1 text-emerald-400 font-mono tabular-nums">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  归入步骤 {stats.willMatchCount}
                </span>
                <span className="text-zinc-700" aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1 text-amber-400 font-mono tabular-nums">
                  <Archive className="w-3.5 h-3.5" />
                  遗留资料留档 {stats.willRecordCount}
                </span>
                {stats.skippedCount > 0 && (
                  <>
                    <span className="text-zinc-700" aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums text-zinc-500">暂缓跳过 {stats.skippedCount}</span>
                  </>
                )}
              </>
            ) : (
              <span>已上传的剧目与文件在升级中永久保留，支持随时整包 ZIP 下载或删除清空。</span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded-md border border-zinc-800 text-xs text-zinc-300 hover:bg-zinc-900"
            >
              取消
            </button>
            {tab === 'folder' ? (
              stage === 'select' ? (
                <button
                  type="button"
                  onClick={() => folderInputRef.current?.click()}
                  className="h-9 px-4 inline-flex items-center gap-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-semibold transition-colors"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  选择文件夹并预览映射
                </button>
              ) : (
                <button
                  type="button"
                  disabled={importing || stats.includedCount === 0}
                  onClick={handleSubmitFolder}
                  className="h-9 px-4 inline-flex items-center gap-1.5 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold transition-colors"
                >
                  {importing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {importing
                    ? '正在导入…'
                    : appendMode
                      ? `确认追加导入（${stats.includedCount} 项）`
                      : importStrategy === 'script-only'
                        ? `先导入剧本与立项（${stats.includedCount} 项）`
                        : `确认一键导入（${stats.includedCount} 项）`}
                </button>
              )
            ) : (
              <button
                type="button"
                disabled={creatingBlank}
                onClick={handleSubmitBlank}
                className="h-9 px-5 inline-flex items-center gap-1.5 rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-zinc-800 disabled:text-zinc-500 text-zinc-950 text-xs font-semibold transition-colors"
              >
                {creatingBlank && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                开始做这部剧
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
