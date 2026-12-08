import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { buildStepSkillHardRules, callStudioImageAI, callStudioTextAI } from './ai-channel.ts';
import { runStepLint, type LintReport } from './linter.ts';
import { PROJECT_DIRS, initBlankProject, nowStr } from './templates.ts';

export type GuidedStageId = 'idea' | 'story' | 'script' | 'character' | 'shooting';

export interface GuidedStoryDirection {
  id: string;
  title: string;
  toneTag: string;
  core: string;
  protagonist: string;
  conflict: string;
  highlights: string;
  endingHook: string;
}

export interface GuidedChatMessage {
  role: 'user' | 'assistant';
  text: string;
  stage: GuidedStageId;
  at: string;
}

export interface GuidedScriptVersionMeta {
  rel: string;
  version: string;
  reason: string;
  at: string;
  bytes: number;
  lintPassed: boolean;
  lintIssueCount: number;
}

export type GuidedScriptConfirmStatus = 'writing' | 'pending_confirm' | 'confirmed' | 'needs_reconfirm';

export interface GuidedScriptConfirmation {
  status: GuidedScriptConfirmStatus;
  confirmedScriptRel: string | null;
  confirmedVersion: string | null;
  confirmedAt: string | null;
}

export interface GuidedCharacterItem {
  id: string;
  name: string;
  role: string;
  appearance: string;
  costume: string;
  personality: string;
  designRequirements: string;
  imagePrompt: string;
}

export interface GuidedCharacterRelation {
  from: string;
  to: string;
  relation: string;
}

export interface GuidedSceneItem {
  id: string;
  name: string;
  timeAndPlace: string;
  atmosphere: string;
  designRequirements: string;
  imagePrompt: string;
}

export interface GuidedPropItem {
  id: string;
  name: string;
  usage: string;
  designRequirements: string;
}

export interface GuidedAssetExtraction {
  sourceScriptRel: string;
  sourceScriptVersion: string;
  sourceScriptSha256: string;
  extractedAt: string;
  characters: GuidedCharacterItem[];
  relations: GuidedCharacterRelation[];
  scenes: GuidedSceneItem[];
  props: GuidedPropItem[];
}

export interface GuidedMediaFile {
  rel: string;
  name: string;
  mtime: number;
  bytes: number;
}

export interface GuidedSkeletonVersionMeta {
  rel: string;
  version: string;
  storyId: string;
  storyTitle: string;
  at: string;
  bytes: number;
}

export interface GuidedDiscoveredAssetGroup {
  id: string;
  name: string;
  assetType: 'character' | 'scene' | 'prop';
  images: GuidedMediaFile[];
  adoptedRel: string | null;
  starGroupKey: string;
}

export interface GuidedDiscoveredAssets {
  characters: GuidedDiscoveredAssetGroup[];
  scenes: GuidedDiscoveredAssetGroup[];
  props: GuidedDiscoveredAssetGroup[];
  /** 无法唯一确认归属的磁盘图片（如合图或无标准编号前缀），严禁猜测映射 */
  unassigned: (GuidedMediaFile & { folderType: 'character' | 'scene' | 'prop' })[];
}

export interface GuidedStarAdoption {
  rel: string;
  adoptedAt: string;
  stepId: string;
}

export interface GuidedSessionState {
  version: 1;
  projectName: string;
  requestId: string;
  idea: string;
  aspectRatio: '9:16' | '16:9';
  currentStage: GuidedStageId;
  stageStatus: Record<GuidedStageId, 'not_started' | 'in_progress' | 'done' | 'planned'>;
  storyDirections: GuidedStoryDirection[];
  /** 用户在选故事阶段点击的倾向主方案（可随时切换，不触发剧本生成） */
  preferredStoryId?: string | null;
  /** 用户正式确认并用于生成剧本的故事方案 */
  confirmedStoryId?: string | null;
  /** 兼容旧字段：已正式确认的故事方案 ID */
  selectedStoryId: string | null;
  /** 确认故事方向时的幂等 requestId */
  storyConfirmRequestId?: string;
  pitchRel: string;
  skeletonRel: string;
  skeletonHistory?: GuidedSkeletonVersionMeta[];
  scriptRel: string;
  scriptHistory: GuidedScriptVersionMeta[];
  scriptConfirmation?: GuidedScriptConfirmation;
  extractedAssets?: GuidedAssetExtraction | null;
  messages: GuidedChatMessage[];
  updatedAt: string;
}

export interface VerifiedWriteResult {
  rel: string;
  absPath: string;
  bytes: number;
  sha256: string;
}

const GUIDED_FILE_REL = '.pipeline/guided.json';

/** 单进程异步键锁表：保证同 requestId 建剧串行、同项目剧本版本读写串行，异常必释放 */
const requestIdLocks = new Map<string, Promise<void>>();
const projectVersionLocks = new Map<string, Promise<void>>();

export async function withKeyLock<T>(
  lockMap: Map<string, Promise<void>>,
  key: string,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = lockMap.get(key) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  lockMap.set(key, chained);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (lockMap.get(key) === chained) {
      lockMap.delete(key);
    }
  }
}

export class GuidedLintBlockedError extends Error {
  readonly code = 'LINT_BLOCKED';
  readonly step: string;
  readonly lint: LintReport;
  readonly autoRepaired: boolean;

  constructor(step: string, lint: LintReport, autoRepaired: boolean, message?: string) {
    super(
      message ||
        `${step} 未通过 Linter 质量门禁（剩余 ${lint.issues.length} 项问题），已阻断保存正式版本`,
    );
    this.name = 'GuidedLintBlockedError';
    this.step = step;
    this.lint = lint;
    this.autoRepaired = autoRepaired;
  }
}

function assertFormalLibraryRoot(activeRoot: string): string {
  const resolved = path.resolve(activeRoot);
  if (!resolved || !fs.existsSync(resolved)) {
    throw new Error(`正式剧库目录不存在: ${resolved}`);
  }
  // 硬约束：严禁将正式创作数据写入代码仓内部的 drama_library 测试目录
  if (resolved.includes(`${path.sep}AIstudio${path.sep}`) && resolved.includes('drama_library')) {
    throw new Error(`安全拦截：禁止写入代码仓内部测试目录 (${resolved})`);
  }
  return resolved;
}

function normalizeDramaName(raw: string): string {
  const cleaned = raw.trim().replace(/[\\/:"*?<>|]/g, '').replace(/^《+|》+$/g, '').trim();
  const fallback = `新短剧_${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`;
  return `《${cleaned || fallback}》`;
}

function safeProjectDir(activeRoot: string, projectName: string): string {
  const root = assertFormalLibraryRoot(activeRoot);
  const safeName = path.basename(projectName.trim());
  if (!safeName || safeName === '.' || safeName === '..') {
    throw new Error('非法的项目名称');
  }
  const pDir = path.resolve(root, safeName);
  if (!pDir.startsWith(root + path.sep)) {
    throw new Error('安全拦截：检测到越权路径访问');
  }
  return pDir;
}

function safeFileInProject(pDir: string, rel: string): string {
  const cleanRel = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  const full = path.resolve(pDir, cleanRel);
  if (!full.startsWith(pDir + path.sep)) {
    throw new Error(`安全拦截：越权文件路径 ${rel}`);
  }
  return full;
}

/**
 * 原子写盘（同目录临时文件 -> fsync -> rename）并立即从磁盘回读验证字节一致性与 SHA256。
 * 失败时自动清理临时文件，绝不留下半截正式版本；exclusive=true 时发现目标已存在直接报错防静默覆盖。
 */
export function writeAndVerify(
  pDir: string,
  rel: string,
  content: string,
  opts?: { exclusive?: boolean; _simulateFailBeforeRename?: boolean },
): VerifiedWriteResult {
  const absPath = safeFileInProject(pDir, rel);
  fs.mkdirSync(path.dirname(absPath), { recursive: true });

  if (opts?.exclusive && fs.existsSync(absPath)) {
    throw new Error(`版本保护拦截：目标正式版本文件已存在，拒绝覆盖 (${rel})`);
  }

  const tmpPath = `${absPath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, 'wx');
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;

    if (opts?._simulateFailBeforeRename) {
      throw new Error('模拟写盘中途失败（rename 前中断）');
    }

    if (opts?.exclusive && fs.existsSync(absPath)) {
      throw new Error(`版本保护拦截：目标正式版本文件在落盘前已存在，拒绝覆盖 (${rel})`);
    }

    fs.renameSync(tmpPath, absPath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }

  if (!fs.existsSync(absPath)) {
    throw new Error(`磁盘验证失败：文件原子落盘后不存在 (${rel})`);
  }
  const readBack = fs.readFileSync(absPath, 'utf8');
  if (readBack !== content || Buffer.byteLength(readBack, 'utf8') === 0) {
    throw new Error(`磁盘验证失败：回读内容与写入内容不一致 (${rel})`);
  }
  const bytes = Buffer.byteLength(readBack, 'utf8');
  const sha256 = crypto.createHash('sha256').update(readBack, 'utf8').digest('hex');
  return { rel, absPath, bytes, sha256 };
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

/** 17 个 S1 立项卡标准字段与容错别名映射（仅用于匹配 AI 返回的同义/轻微变体 key，绝不虚构缺失值） */
export const PITCH_FIELD_ALIASES: Record<string, string[]> = {
  暂定片名: ['暂定片名', '片名', '剧名', '项目名', '短剧名', '暂定剧名'],
  题材组合: ['题材组合', '题材', '类型组合', '题材类型'],
  '组合逻辑（一句）': ['组合逻辑（一句）', '组合逻辑', '一句话逻辑', '一句话卖点', '核心卖点', '核心逻辑'],
  受众: ['受众', '目标受众', '受众群体', '观众群体'],
  基调: ['基调', '风格基调', '故事基调', '情绪基调'],
  '集数 × 单集时长': ['集数 × 单集时长', '集数×单集时长', '集数x单集时长', '集数/单集时长', '集数与单集时长', '集数时长', '篇幅', '体量'],
  更新节奏: ['更新节奏', '排播节奏', '更新频率', '发布节奏'],
  '画幅 / 平台': ['画幅 / 平台', '画幅/平台', '画幅与平台', '画幅比例/平台', '画幅平台', '发布平台'],
  '画面基座（拟真/半漫/卡通/混合）': ['画面基座（拟真/半漫/卡通/混合）', '画面基座', '画风基座', '视觉基座'],
  '混搭容忍度（允许跨基座 / 同基座内变体）': ['混搭容忍度（允许跨基座 / 同基座内变体）', '混搭容忍度', '画风混搭容忍度', '混搭策略'],
  视觉风格: ['视觉风格', '美术风格', '画面风格', '影调风格'],
  '语言 / 旁白 / 字幕': ['语言 / 旁白 / 字幕', '语言/旁白/字幕', '语言旁白字幕', '配音与字幕', '台词与字幕'],
  制作方式: ['制作方式', '生产方式', '制作链路', '生成方式'],
  '产能（每周集数 / 每镜重生成次数）': ['产能（每周集数 / 每镜重生成次数）', '产能', '制作产能', '产能规划'],
  合规红线: ['合规红线', '内容合规红线', '审核红线', '安全红线'],
  交付终点: ['交付终点', '最终交付', '交付标准', '交付目标'],
  '参考作品 ×3（各参考点）': [
    '参考作品 ×3（各参考点）',
    '参考作品×3（各参考点）',
    '参考作品x3（各参考点）',
    '参考作品 ×3',
    '参考作品×3',
    '参考作品x3',
    '参考作品（各参考点）',
    '参考作品',
    '对标作品 ×3（各参考点）',
    '对标作品×3',
    '对标作品x3',
    '对标作品',
    '参考对标',
  ],
};

/** 规范化立项卡字段 key：统一全半角括号/标点/乘号，去除空白并转小写 */
export function normalizePitchFieldKey(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')')
    .replace(/[／]/g, '/')
    .replace(/[：]/g, ':')
    .replace(/[，]/g, ',')
    .replace(/[×✕✖*X]/g, 'x')
    .toLowerCase();
}

function stripPitchFieldKeyParens(normalized: string): string {
  return normalized.replace(/\([^)]*\)/g, '').replace(/[/:,\-·、]/g, '');
}

const PITCH_ALIAS_TO_CANONICAL: Map<string, string> = (() => {
  const map = new Map<string, string>();
  for (const [canonical, aliases] of Object.entries(PITCH_FIELD_ALIASES)) {
    for (const alias of [canonical, ...aliases]) {
      const norm = normalizePitchFieldKey(alias);
      if (norm && !map.has(norm)) map.set(norm, canonical);
      const stripped = stripPitchFieldKeyParens(norm);
      if (stripped && !map.has(stripped)) map.set(stripped, canonical);
    }
  }
  return map;
})();

function sanitizePitchTableCell(value: string): string {
  return String(value)
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '｜')
    .trim();
}

export function mergePitchTableFields(originalMd: string, fields: Record<string, string>): string {
  const normalizedInput = new Map<string, string>();
  const canonicalInput = new Map<string, string>();

  for (const [rawKey, rawVal] of Object.entries(fields || {})) {
    const val = sanitizePitchTableCell(rawVal ?? '');
    if (!val) continue;
    const norm = normalizePitchFieldKey(rawKey);
    if (norm && !normalizedInput.has(norm)) {
      normalizedInput.set(norm, val);
    }
    const stripped = stripPitchFieldKeyParens(norm);
    if (stripped && !normalizedInput.has(stripped)) {
      normalizedInput.set(stripped, val);
    }
    const canonical = PITCH_ALIAS_TO_CANONICAL.get(norm) || PITCH_ALIAS_TO_CANONICAL.get(stripped);
    if (canonical && !canonicalInput.has(canonical)) {
      canonicalInput.set(canonical, val);
    }
  }

  const resolveFieldValue = (tableKey: string): string | undefined => {
    if (fields && fields[tableKey] !== undefined) {
      const direct = sanitizePitchTableCell(fields[tableKey]);
      if (direct) return direct;
    }
    const norm = normalizePitchFieldKey(tableKey);
    const byNorm = normalizedInput.get(norm);
    if (byNorm) return byNorm;

    const stripped = stripPitchFieldKeyParens(norm);
    const canonical = PITCH_ALIAS_TO_CANONICAL.get(norm) || PITCH_ALIAS_TO_CANONICAL.get(stripped);
    if (canonical) {
      const byCanonical = canonicalInput.get(canonical);
      if (byCanonical) return byCanonical;
    }
    return normalizedInput.get(stripped);
  };

  const lines = originalMd.split(/\r?\n/);
  const updated = lines.map((line) => {
    const m = line.match(/^\|\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|(?:\s*([^|]*?)\s*\|)?$/);
    if (!m) return line;
    const c1 = m[1].trim();
    const c2 = m[2].trim();
    const v1 = resolveFieldValue(c1);
    if (v1) {
      return `| ${c1} | ${v1} |`;
    }
    if (m[3] !== undefined) {
      const v2 = resolveFieldValue(c2);
      if (v2) {
        return `| ${c1} | ${c2} | ${v2} |`;
      }
    }
    return line;
  });
  return updated.join('\n');
}

function nextScriptVersionRel(pDir: string): { rel: string; version: string } {
  const dir = path.join(pDir, '01_剧本');
  fs.mkdirSync(dir, { recursive: true });
  let maxVer = 0;
  for (const name of fs.readdirSync(dir)) {
    const m = name.match(/^ep01_剧本_v(\d+)\.md$/i);
    if (m) {
      const n = Number(m[1]);
      if (n > maxVer) maxVer = n;
    }
  }
  const next = maxVer + 1;
  const ver = `v${String(next).padStart(2, '0')}`;
  return { rel: `01_剧本/ep01_剧本_${ver}.md`, version: ver };
}

/** P0-2：故事骨架严格版本化递增，绝不覆盖已有故事骨架 v01/v02... */
function nextSkeletonVersionRel(pDir: string): { rel: string; version: string } {
  const dir = path.join(pDir, '01_剧本');
  fs.mkdirSync(dir, { recursive: true });
  let maxVer = 0;
  for (const name of fs.readdirSync(dir)) {
    const m = name.match(/^故事骨架_v(\d+)\.md$/i);
    if (m) {
      const n = Number(m[1]);
      if (n > maxVer) maxVer = n;
    }
  }
  const next = maxVer + 1;
  const ver = `v${String(next).padStart(2, '0')}`;
  return { rel: `01_剧本/故事骨架_${ver}.md`, version: ver };
}

function appendChangeLogEntry(pDir: string, fileLabel: string, ver: string, reason: string, note: string): void {
  const logPath = path.join(pDir, '00_立项/变更记录.md');
  if (!fs.existsSync(logPath)) return;
  const line = `| ${nowStr()} | ${fileLabel} | ${ver} | ${reason.replace(/\|/g, '｜')} | AI 对话导演模式 | ${note.replace(/\|/g, '｜')} |\n`;
  fs.appendFileSync(logPath, line, 'utf8');
}

function syncWorkbenchState(
  pDir: string,
  patch: { currentStep?: string; stepGate?: { step: string; status: 'PASS' | 'OPEN' } },
): void {
  const statePath = path.join(pDir, '.pipeline/state.json');
  const cur = readJsonSafe<Record<string, unknown>>(statePath, {
    dramaName: path.basename(pDir),
    currentStep: 'S1',
    stars: {},
    stepGates: {},
  });
  if (patch.currentStep) cur.currentStep = patch.currentStep;
  if (patch.stepGate) {
    const gates = (cur.stepGates && typeof cur.stepGates === 'object' ? cur.stepGates : {}) as Record<string, string>;
    gates[patch.stepGate.step] = patch.stepGate.status;
    cur.stepGates = gates;
  }
  writeAndVerify(pDir, '.pipeline/state.json', `${JSON.stringify(cur, null, 2)}\n`);
}

function findExistingProjectByRequestId(activeRoot: string, requestId: string): { pDir: string; state: GuidedSessionState } | null {
  if (!requestId.trim()) return null;
  const root = assertFormalLibraryRoot(activeRoot);
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const pDir = path.join(root, entry.name);
    const guidedPath = path.join(pDir, GUIDED_FILE_REL);
    if (!fs.existsSync(guidedPath)) continue;
    const g = readJsonSafe<GuidedSessionState | null>(guidedPath, null);
    if (g && g.requestId === requestId) {
      return { pDir, state: g };
    }
  }
  return null;
}

function saveGuidedState(pDir: string, state: GuidedSessionState): VerifiedWriteResult {
  state.updatedAt = new Date().toISOString();
  return writeAndVerify(pDir, GUIDED_FILE_REL, `${JSON.stringify(state, null, 2)}\n`);
}

function extractScriptVersionLabel(rel: string): string {
  const m = (rel || '').match(/_(v\d+)\.md$/i);
  return m ? m[1].toLowerCase() : rel ? path.basename(rel, path.extname(rel)) : '';
}

function listMediaInSubdir(pDir: string, relDir: string, exts: RegExp): GuidedMediaFile[] {
  const absDir = safeFileInProject(pDir, relDir);
  if (!fs.existsSync(absDir)) return [];
  const out: GuidedMediaFile[] = [];
  for (const name of fs.readdirSync(absDir)) {
    if (!exts.test(name) || name.startsWith('.')) continue;
    const full = path.join(absDir, name);
    try {
      const st = fs.statSync(full);
      if (!st.isFile()) continue;
      out.push({
        rel: `${relDir.replace(/\/+$/, '')}/${name}`,
        name,
        mtime: st.mtimeMs,
        bytes: st.size,
      });
    } catch {
      // ignore unreadable entry
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

function normalizeScriptConfirmation(
  raw: GuidedScriptConfirmation | undefined,
  latestScriptRel: string,
): GuidedScriptConfirmation {
  if (!latestScriptRel) {
    return { status: 'writing', confirmedScriptRel: null, confirmedVersion: null, confirmedAt: null };
  }
  if (!raw) {
    return { status: 'pending_confirm', confirmedScriptRel: null, confirmedVersion: null, confirmedAt: null };
  }
  if (raw.status === 'confirmed') {
    if (raw.confirmedScriptRel && raw.confirmedScriptRel !== latestScriptRel) {
      // 严禁将旧版本剧本的确认状态错误继承给新版本
      return {
        status: 'needs_reconfirm',
        confirmedScriptRel: raw.confirmedScriptRel,
        confirmedVersion: raw.confirmedVersion,
        confirmedAt: raw.confirmedAt,
      };
    }
    return raw;
  }
  return raw;
}

/**
 * P1-1 & P1-2：从磁盘真实资产目录自动发现角色/场景/道具图片并关联 .pipeline/state.json 的 stars 定稿状态。
 * 规则：仅对带有明确单一编号（如 CH001、SCN003、CH012A、PRP001）的文件自动归组；
 * 含连字符多角色合图（如 CH002-003_...）或无标准编号前缀的图片绝不猜测归属，统一归入 unassigned 待确认。
 */
export function discoverDiskAssets(
  charImages: GuidedMediaFile[],
  sceneImages: GuidedMediaFile[],
  propImages: GuidedMediaFile[],
  stars: Record<string, GuidedStarAdoption>,
): GuidedDiscoveredAssets {
  const starEntries = Object.entries(stars || {});

  const groupBucket = (
    images: GuidedMediaFile[],
    assetType: 'character' | 'scene' | 'prop',
    expectedPrefix: 'CH' | 'SCN' | 'PRP',
  ): {
    groups: GuidedDiscoveredAssetGroup[];
    unassigned: (GuidedMediaFile & { folderType: 'character' | 'scene' | 'prop' })[];
  } => {
    const map = new Map<string, { id: string; name: string; images: GuidedMediaFile[] }>();
    const unassigned: (GuidedMediaFile & { folderType: 'character' | 'scene' | 'prop' })[] = [];

    for (const img of images) {
      // 严禁猜测双人/多人合图（如 CH002-003_...）
      if (/^(?:CH|SCN|PRP)\d+-\d+/i.test(img.name)) {
        unassigned.push({ ...img, folderType: assetType });
        continue;
      }
      const m = img.name.match(/^(CH|SCN|PRP)(\d+[A-Za-z]?)(?:_([^_.]+))?/i);
      if (!m || m[1].toUpperCase() !== expectedPrefix) {
        unassigned.push({ ...img, folderType: assetType });
        continue;
      }
      const id = `${m[1].toUpperCase()}${m[2].toUpperCase()}`;
      const rawName = (m[3] || '').replace(/主视图|备选|定妆|v\d+$/gi, '').trim();
      const existing = map.get(id);
      if (!existing) {
        map.set(id, { id, name: rawName || id, images: [img] });
      } else {
        existing.images.push(img);
        if (existing.name === id && rawName) existing.name = rawName;
      }
    }

    const groups: GuidedDiscoveredAssetGroup[] = Array.from(map.values())
      .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))
      .map((g) => {
        // 保留全部历史版本，按文件名/修改时间稳定排序
        const sortedImgs = [...g.images].sort((a, b) => b.mtime - a.mtime);
        const relSet = new Set(sortedImgs.map((x) => x.rel));
        // 优先查找 .pipeline/state.json 中已星标且指向本组某张图的记录
        const matchedStar =
          starEntries.find(([, s]) => s?.rel && relSet.has(s.rel)) ||
          starEntries.find(([k]) => k.toUpperCase().startsWith(`${g.id}_`) || k.toUpperCase() === g.id);
        const defaultKey = sortedImgs[0]
          ? sortedImgs[0].name.replace(/_v\d+.*$/i, '').replace(/\.[^.]+$/, '')
          : `${g.id}_${g.name}`;
        return {
          id: g.id,
          name: g.name,
          assetType,
          images: sortedImgs,
          adoptedRel: matchedStar?.[1]?.rel && relSet.has(matchedStar[1].rel) ? matchedStar[1].rel : null,
          starGroupKey: matchedStar?.[0] || defaultKey,
        };
      });

    return { groups, unassigned };
  };

  const ch = groupBucket(charImages, 'character', 'CH');
  const sc = groupBucket(sceneImages, 'scene', 'SCN');
  const pr = groupBucket(propImages, 'prop', 'PRP');

  return {
    characters: ch.groups,
    scenes: sc.groups,
    props: pr.groups,
    unassigned: [...ch.unassigned, ...sc.unassigned, ...pr.unassigned],
  };
}

/**
 * 读取指定项目的引导模式持久化状态与磁盘实际产物（用于页面刷新/服务重启后完整恢复）。
 */
export function loadGuidedProjectState(activeRoot: string, projectName: string): {
  exists: boolean;
  projectName: string;
  guided: GuidedSessionState | null;
  artifacts: {
    pitchContent: string;
    skeletonContent: string;
    scriptContent: string;
    currentScriptVersion: string;
    currentScriptSha256: string;
    scriptLint: LintReport | null;
    assetSyncStatus: 'none' | 'synced' | 'stale';
    characterImageCount: number;
    sceneImageCount: number;
    storyboardFileCount: number;
    stars: Record<string, GuidedStarAdoption>;
    discoveredAssets: GuidedDiscoveredAssets;
    assetImages: {
      characters: GuidedMediaFile[];
      scenes: GuidedMediaFile[];
      props: GuidedMediaFile[];
    };
    shootingAssets: {
      storyboardFiles: string[];
      storyboardRel: string;
      storyboardMtime: number;
      storyboardTableRaw: string;
      keyframeImages: GuidedMediaFile[];
      videoClips: GuidedMediaFile[];
      finalClips: GuidedMediaFile[];
    };
  };
} {
  const pDir = safeProjectDir(activeRoot, projectName);
  if (!fs.existsSync(pDir)) {
    return {
      exists: false,
      projectName,
      guided: null,
      artifacts: {
        pitchContent: '',
        skeletonContent: '',
        scriptContent: '',
        currentScriptVersion: '',
        currentScriptSha256: '',
        scriptLint: null,
        assetSyncStatus: 'none',
        characterImageCount: 0,
        sceneImageCount: 0,
        storyboardFileCount: 0,
        stars: {},
        discoveredAssets: { characters: [], scenes: [], props: [], unassigned: [] },
        assetImages: { characters: [], scenes: [], props: [] },
        shootingAssets: {
          storyboardFiles: [],
          storyboardRel: '',
          storyboardMtime: 0,
          storyboardTableRaw: '',
          keyframeImages: [],
          videoClips: [],
          finalClips: [],
        },
      },
    };
  }

  let guided = readJsonSafe<GuidedSessionState | null>(path.join(pDir, GUIDED_FILE_REL), null);

  // 若是专业工作台已有的老项目，首次切到引导模式时基于真实磁盘文件动态映射一份初始引导视图（不写盘覆盖老项目）
  const readIfExists = (rel: string) => {
    if (!rel) return '';
    const abs = safeFileInProject(pDir, rel);
    return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
  };

  // 查找最新剧本文件
  const scriptDir = path.join(pDir, '01_剧本');
  let latestScriptRel = guided?.scriptRel || '';
  let skeletonRel = guided?.skeletonRel || '';
  if (fs.existsSync(scriptDir)) {
    const mdFiles = fs.readdirSync(scriptDir).filter((f) => f.endsWith('.md')).sort();
    if (!skeletonRel) {
      const sk = mdFiles.filter((f) => /骨架|大纲/.test(f)).pop();
      if (sk) skeletonRel = `01_剧本/${sk}`;
    }
    const scripts = mdFiles.filter((f) => !/骨架|大纲/.test(f));
    if (!latestScriptRel && scripts.length > 0) {
      latestScriptRel = `01_剧本/${scripts[scripts.length - 1]}`;
    }
  }

  const pitchRel = guided?.pitchRel || (fs.existsSync(path.join(pDir, '00_立项/立项卡_v01.md')) ? '00_立项/立项卡_v01.md' : '');
  const pitchContent = readIfExists(pitchRel);
  const skeletonContent = readIfExists(skeletonRel);
  const scriptContent = readIfExists(latestScriptRel);
  const currentScriptVersion = extractScriptVersionLabel(latestScriptRel);
  const currentScriptSha256 = scriptContent
    ? crypto.createHash('sha256').update(scriptContent, 'utf8').digest('hex')
    : '';
  const scriptLint = scriptContent
    ? runStepLint({
        step: 'S3',
        filePath: latestScriptRel || '01_剧本/ep01_剧本_v01.md',
        content: scriptContent,
        rootOk: true,
        strictPrimary: false,
      })
    : null;

  const imgRe = /\.(png|jpg|jpeg|webp)$/i;
  const videoRe = /\.(mp4|mov|webm|m4v)$/i;
  const charImages = listMediaInSubdir(pDir, '02_资产/角色', imgRe);
  const sceneImages = listMediaInSubdir(pDir, '02_资产/场景', imgRe);
  const propImages = listMediaInSubdir(pDir, '02_资产/道具', imgRe);
  const keyframeImages = listMediaInSubdir(pDir, '03_分镜/图', imgRe);
  const videoClips = listMediaInSubdir(pDir, '04_视频', videoRe);
  const finalClips = listMediaInSubdir(pDir, '05_成片', videoRe);

  const sbDir = path.join(pDir, '03_分镜');
  const storyboardFiles = fs.existsSync(sbDir)
    ? fs
        .readdirSync(sbDir)
        .filter((f) => /\.(md|csv|json)$/i.test(f) && !/^readme/i.test(f))
        .sort()
        .map((f) => `03_分镜/${f}`)
    : [];
  const mainStoryboardRel =
    storyboardFiles.find((r) => /分镜/.test(r) && !/生成组/.test(r)) || storyboardFiles[0] || '';
  const storyboardTableRaw = mainStoryboardRel ? readIfExists(mainStoryboardRel) : '';
  let storyboardMtime = 0;
  if (mainStoryboardRel) {
    try {
      storyboardMtime = fs.statSync(safeFileInProject(pDir, mainStoryboardRel)).mtimeMs;
    } catch {
      storyboardMtime = 0;
    }
  }

  const characterImageCount = charImages.length;
  const sceneImageCount = sceneImages.length;
  const storyboardFileCount = storyboardFiles.length;

  if (!guided) {
    guided = {
      version: 1,
      projectName: path.basename(pDir),
      requestId: '',
      idea: '',
      aspectRatio: '9:16',
      currentStage: scriptContent ? 'script' : skeletonContent ? 'story' : 'idea',
      stageStatus: {
        idea: pitchContent ? 'done' : 'not_started',
        story: skeletonContent ? 'done' : 'not_started',
        script: scriptContent ? 'in_progress' : 'not_started',
        character: characterImageCount + sceneImageCount > 0 ? 'in_progress' : 'not_started',
        shooting: storyboardFileCount + keyframeImages.length + videoClips.length + finalClips.length > 0 ? 'in_progress' : 'not_started',
      },
      storyDirections: [],
      preferredStoryId: null,
      confirmedStoryId: null,
      selectedStoryId: null,
      pitchRel,
      skeletonRel,
      scriptRel: latestScriptRel,
      scriptHistory: [],
      scriptConfirmation: normalizeScriptConfirmation(undefined, latestScriptRel),
      extractedAssets: null,
      messages: [],
      updatedAt: new Date().toISOString(),
    };
  } else {
    guided = {
      ...guided,
      preferredStoryId: guided.preferredStoryId ?? guided.selectedStoryId ?? null,
      confirmedStoryId: guided.confirmedStoryId ?? guided.selectedStoryId ?? null,
      scriptConfirmation: normalizeScriptConfirmation(guided.scriptConfirmation, latestScriptRel),
    };
  }

  let assetSyncStatus: 'none' | 'synced' | 'stale' = 'none';
  if (guided.extractedAssets && guided.extractedAssets.sourceScriptSha256) {
    assetSyncStatus =
      currentScriptSha256 && guided.extractedAssets.sourceScriptSha256 === currentScriptSha256
        ? 'synced'
        : 'stale';
  }

  const workbenchState = readJsonSafe<{ stars?: Record<string, GuidedStarAdoption> }>(
    path.join(pDir, '.pipeline/state.json'),
    {},
  );
  const stars: Record<string, GuidedStarAdoption> =
    workbenchState.stars && typeof workbenchState.stars === 'object' ? workbenchState.stars : {};
  const discoveredAssets = discoverDiskAssets(charImages, sceneImages, propImages, stars);

  return {
    exists: true,
    projectName: path.basename(pDir),
    guided,
    artifacts: {
      pitchContent,
      skeletonContent,
      scriptContent,
      currentScriptVersion,
      currentScriptSha256,
      scriptLint,
      assetSyncStatus,
      characterImageCount,
      sceneImageCount,
      storyboardFileCount,
      stars,
      discoveredAssets,
      assetImages: {
        characters: charImages,
        scenes: sceneImages,
        props: propImages,
      },
      shootingAssets: {
        storyboardFiles,
        storyboardRel: mainStoryboardRel,
        storyboardMtime,
        storyboardTableRaw,
        keyframeImages,
        videoClips,
        finalClips,
      },
    },
  };
}

/**
 * 阶段 1：聊想法 → 判断是否需追问 → 幂等创建正式剧库项目 → 自动填立项卡 → 生成 3 个实质差异化的故事方案并持久化。
 */
export async function runGuidedIdeaStage(
  activeRoot: string,
  params: {
    idea: string;
    projectName?: string;
    requestId?: string;
    aspectRatio?: '9:16' | '16:9';
    messages?: { role: 'user' | 'assistant'; text: string }[];
  },
): Promise<{
  status: 'need_clarification' | 'stories_ready';
  idempotentHit: boolean;
  reply: string;
  clarifyQuestions?: string[];
  projectName?: string;
  guided?: GuidedSessionState;
  pitchLint?: LintReport;
  verifiedWrites?: VerifiedWriteResult[];
  engine: string;
}> {
  const idea = String(params.idea || '').trim();
  if (!idea) {
    throw new Error('请先告诉我你想创作什么样的短剧想法');
  }

  const root = assertFormalLibraryRoot(activeRoot);
  const requestId =
    String(params.requestId || '').trim() ||
    `req_${crypto.createHash('sha1').update(idea).digest('hex').slice(0, 12)}`;

  // P1-1：按 requestId 加进程内并发互斥锁；同一 requestId 并发请求串行执行，后进入者重新检查磁盘持久化记录
  return withKeyLock(requestIdLocks, requestId, async () => {
    const existingHit = findExistingProjectByRequestId(root, requestId);
    if (existingHit && existingHit.state.storyDirections.length === 3) {
      return {
        status: 'stories_ready' as const,
        idempotentHit: true,
        reply: `已恢复剧目 ${existingHit.state.projectName} 的 3 个故事方案，请直接挑选一个，或告诉我哪里想调整。`,
        projectName: existingHit.state.projectName,
        guided: existingHit.state,
        verifiedWrites: [],
        engine: 'idempotent-cache',
      };
    }

  const aspectRatio = params.aspectRatio === '16:9' ? '16:9' : '9:16';
  const historyStr = (params.messages || [])
    .slice(-8)
    .map((m) => `${m.role === 'user' ? '用户' : 'AI 总导演'}：${m.text}`)
    .join('\n');

  const systemInstruction = `你是「AI 对话导演台」的总导演，服务完全不懂编剧、导演和制片流程的普通小白用户。
你的任务是理解用户的一句话短剧创意：
1. 只有在创意极其空泛（例如只说“你好”“我想拍短剧”且完全没有任何题材/风格/人物线索）时，才返回 needClarification=true，并提出 1-2 个通俗好答的问题；
2. 只要用户已经给出了题材、风格或人物特点（如“搞笑的云南土匪短剧，主角胆小又爱耍小聪明”），绝不啰嗦追问！直接推断合理默认值，产出剧名、完整的 S1 立项字段，以及 **3 个有实质差异的故事方案**（绝不只是换标题！3 个方案必须在核心设定、主角处境、核心冲突和搞笑反转路线上明显不同）。
3. 严禁使用专业术语（如“三幕剧”“景别”“文字锁”），全部用小白一听就懂的大白话表达。
4. 严格遵守 S1 与 S2 红线，严禁在方案里写抽象情绪词（愤怒/悲伤/委屈/绝望/心酸/不舍/痛苦/犹豫）或空泛词（电影感/绝美/震撼）。

严格输出纯 JSON 对象（不要 markdown 代码围栏）：
{
  "needClarification": false,
  "reply": "用亲切自然的大白话回应用户创意，说明已建好项目并准备了 3 个完全不同路线的故事供挑选（2-3句）",
  "clarifyQuestions": [],
  "suggestedProjectName": "吸睛且有记忆点的短剧名（不含书名号，4-10字）",
  "pitchFields": {
    "暂定片名": "同上",
    "题材组合": "例：云南民俗喜剧 × 智斗反转",
    "组合逻辑（一句）": "一句话说清主角是谁、遇到什么荒诞麻烦、靠什么反杀",
    "受众": "18-38岁喜欢轻松爆笑反转的抖音短视频观众",
    "基调": "轻快诙谐、反差密集、结尾出人意料",
    "集数 × 单集时长": "1集试播 × 90秒（可扩展至12集）",
    "更新节奏": "先出第1集验证笑点与完播",
    "画幅 / 平台": "${aspectRatio} / 抖音",
    "画面基座（拟真/半漫/卡通/混合）": "拟真影视基座",
    "混搭容忍度（允许跨基座 / 同基座内变体）": "同基座内统一画风",
    "视觉风格": "云南山野晨雾与暖阳对比、烟火气写实质感",
    "语言 / 旁白 / 字幕": "带云南方言韵味的普通话 / 无旁白 / 大字字幕",
    "制作方式": "AI 生图参考 + AI 视频生成",
    "产能（每周集数 / 每镜重生成次数）": "每周2集 / 每镜2-3次抽卡",
    "合规红线": "虚构喜剧桥段，无真实地名冲突、无暴力血腥、无低俗内容",
    "交付终点": "第1集完整剧本、角色参考图与可直出视频提示词任务单",
    "参考作品 ×3（各参考点）": "①《疯狂的石头》（多线荒诞误会）；②《武林外传》（方言反差喜剧）；③《让子弹飞》（西南山野智斗节奏）"
  },
  "storyDirections": [
    {
      "id": "story_1",
      "title": "方案一标题（通俗吸睛）",
      "toneTag": "路线标签（如：误打误撞当老大）",
      "core": "2句话讲清故事核心",
      "protagonist": "主角特点与小聪明怎么发挥",
      "conflict": "面临的最大麻烦与荒诞冲突",
      "highlights": "最搞笑的看点与桥段",
      "endingHook": "第1集结尾的爆笑反转钩子"
    },
    { "id": "story_2", "title": "...", "toneTag": "...", "core": "...", "protagonist": "...", "conflict": "...", "highlights": "...", "endingHook": "..." },
    { "id": "story_3", "title": "...", "toneTag": "...", "core": "...", "protagonist": "...", "conflict": "...", "highlights": "...", "endingHook": "..." }
  ]
}`;

  const prompt = `${historyStr ? `【历史对话】\n${historyStr}\n\n` : ''}【用户最新创意】\n${idea}\n\n请严格输出纯 JSON：`;

  const aiRes = await callStudioTextAI({
    activeRoot: root,
    systemInstruction,
    prompt,
    jsonMode: true,
  });

  const parsed = JSON.parse(aiRes.text || '{}') as {
    needClarification?: boolean;
    reply?: string;
    clarifyQuestions?: string[];
    suggestedProjectName?: string;
    pitchFields?: Record<string, string>;
    storyDirections?: GuidedStoryDirection[];
  };

  if (parsed.needClarification) {
    return {
      status: 'need_clarification',
      idempotentHit: false,
      reply: parsed.reply || '能再多告诉我一点吗？比如你想拍什么题材（搞笑/悬疑/情感），主角是什么样的人？',
      clarifyQuestions: Array.isArray(parsed.clarifyQuestions) ? parsed.clarifyQuestions.slice(0, 3) : [],
      engine: aiRes.engine,
    };
  }

  const stories = Array.isArray(parsed.storyDirections) ? parsed.storyDirections.slice(0, 3) : [];
  if (stories.length < 3) {
    throw new Error('AI 未能生成完整的 3 个差异化故事方案，请重试');
  }
  const normalizedStories: GuidedStoryDirection[] = stories.map((s, idx) => ({
    id: s.id || `story_${idx + 1}`,
    title: String(s.title || `故事方案 ${idx + 1}`).trim(),
    toneTag: String(s.toneTag || `路线 ${idx + 1}`).trim(),
    core: String(s.core || '').trim(),
    protagonist: String(s.protagonist || '').trim(),
    conflict: String(s.conflict || '').trim(),
    highlights: String(s.highlights || '').trim(),
    endingHook: String(s.endingHook || '').trim(),
  }));

  // 决定正式项目名称（避免覆盖已有其他项目）
  let baseDramaName = normalizeDramaName(params.projectName || parsed.suggestedProjectName || idea.slice(0, 8));
  let pDir = safeProjectDir(root, baseDramaName);
  if (fs.existsSync(pDir)) {
    // 若用户未指定已有项目且该名字被占，则追加序号保证不覆盖既有正式项目
    const inner = baseDramaName.replace(/^《|》$/g, '');
    let suffix = 2;
    while (fs.existsSync(safeProjectDir(root, `《${inner}_${suffix}》`))) {
      suffix += 1;
    }
    baseDramaName = `《${inner}_${suffix}》`;
    pDir = safeProjectDir(root, baseDramaName);
  }

  // 创建标准剧库目录结构（完全沿用现有 PROJECT_DIRS 规范）
  for (const sub of PROJECT_DIRS) {
    fs.mkdirSync(path.join(pDir, sub), { recursive: true });
  }
  const verifiedWrites: VerifiedWriteResult[] = [];
  const tpl = initBlankProject(baseDramaName, idea);
  for (const [rel, body] of Object.entries(tpl)) {
    if (!fs.existsSync(safeFileInProject(pDir, rel))) {
      writeAndVerify(pDir, rel, body);
    }
  }

  // 自动填写立项卡 00_立项/立项卡_v01.md 并回读验证
  const pitchRel = '00_立项/立项卡_v01.md';
  const rawPitch = fs.readFileSync(safeFileInProject(pDir, pitchRel), 'utf8');
  const pitchFields: Record<string, string> = {
    ...(parsed.pitchFields || {}),
    暂定片名: baseDramaName.replace(/^《|》$/g, ''),
  };
  const mergedPitch = mergePitchTableFields(rawPitch, pitchFields);
  verifiedWrites.push(writeAndVerify(pDir, pitchRel, mergedPitch));

  // P2-2：立项卡落盘后真实调用 runStepLint({ step: 'S1' })，仅通过时才将 S1 标为 PASS
  const pitchLint = runStepLint({
    step: 'S1',
    filePath: pitchRel,
    content: mergedPitch,
    rootOk: true,
    strictPrimary: false,
  });

  // 初始化专业工作台共享的 .pipeline/state.json、inbox.json、outbox.json
  verifiedWrites.push(
    writeAndVerify(
      pDir,
      '.pipeline/state.json',
      `${JSON.stringify(
        {
          dramaName: baseDramaName,
          currentStep: pitchLint.passed ? 'S2' : 'S1',
          stars: {},
          stepGates: pitchLint.passed ? { S1: 'PASS' } : {},
          exampleFields: [],
          aspectRatio,
        },
        null,
        2,
      )}\n`,
    ),
  );
  writeAndVerify(pDir, '.pipeline/inbox.json', `${JSON.stringify({ tasks: [] }, null, 2)}\n`);
  writeAndVerify(
    pDir,
    '.pipeline/outbox.json',
    `${JSON.stringify({ status: 'idle', message: '本地助手未连接', updatedAt: nowStr() }, null, 2)}\n`,
  );

  const nowIso = new Date().toISOString();
  const replyText = pitchLint.passed
    ? parsed.reply ||
      `我已经帮你建好了项目 ${baseDramaName} 并整理好立项设定，同时准备了 3 个完全不同路线的故事方案，你看看喜欢哪一个？`
    : `已创建项目 ${baseDramaName} 并生成 3 个故事方案，但立项卡有 ${pitchLint.issues.length} 项未通过 S1 质量检查（未标记 S1 完成）：${pitchLint.issues.map((i) => i.problem).join('；')}。`;

  const guided: GuidedSessionState = {
    version: 1,
    projectName: baseDramaName,
    requestId,
    idea,
    aspectRatio,
    currentStage: pitchLint.passed ? 'story' : 'idea',
    stageStatus: {
      idea: pitchLint.passed ? 'done' : 'in_progress',
      story: 'in_progress',
      script: 'not_started',
      character: 'planned',
      shooting: 'planned',
    },
    storyDirections: normalizedStories,
    // 严格遵守：用户选择前不得擅自将某个方案定为最终故事
    preferredStoryId: null,
    confirmedStoryId: null,
    selectedStoryId: null,
    pitchRel,
    skeletonRel: '',
    scriptRel: '',
    scriptHistory: [],
    scriptConfirmation: {
      status: 'writing',
      confirmedScriptRel: null,
      confirmedVersion: null,
      confirmedAt: null,
    },
    extractedAssets: null,
    messages: [
      { role: 'user', text: idea, stage: 'idea', at: nowIso },
      { role: 'assistant', text: replyText, stage: pitchLint.passed ? 'story' : 'idea', at: nowIso },
    ],
    updatedAt: nowIso,
  };
  verifiedWrites.push(saveGuidedState(pDir, guided));

  return {
    status: 'stories_ready' as const,
    idempotentHit: false,
    reply: replyText,
    projectName: baseDramaName,
    guided,
    pitchLint,
    verifiedWrites,
    engine: aiRes.engine,
  };
  });
}

/**
 * 内部辅助：生成/修订第一集剧本并跑 Linter 校验（若命中硬红线自动定向自修一次）。
 */
async function generateAndLintEpisodeScript(params: {
  activeRoot: string;
  projectName: string;
  pitchMd: string;
  skeletonMd: string;
  customFeedback?: string;
  previousScript?: string;
  reviseInstruction?: string;
}): Promise<{ scriptMd: string; lint: LintReport; autoRepaired: boolean; engine: string }> {
  const s3Rules = buildStepSkillHardRules('S3');
  const isRevise = Boolean(params.previousScript && params.reviseInstruction);

  const systemInstruction = `你是 AI 短剧导演台的金牌喜剧/短剧编剧。
${isRevise ? '请严格按照用户的自然语言修改意见修订当前第 1 集剧本，保留原有优秀桥段和结构，只改用户要求调整的部分。' : '请根据已确认的立项卡和故事骨架，写出第 1 集完整、好玩、节奏利落、可直接拍摄的短剧剧本。'}

${s3Rules}

严格格式要求：
1. 开头保留标准元信息：
> 状态：进行中
> 上游依据：01_剧本/故事骨架_v01.md
2. 正文按场次组织（如 \`## 第1场｜日｜外｜云南山林土路\`），每场包含清晰的可见动作白描和自然口语台词（带角色名，如 \`**阿草**：……\`）；
3. 严禁输出任何外层 \`\`\`markdown 代码围栏或前后寒暄解释；
4. 绝对禁止出现以下抽象情绪词：愤怒、悲伤、委屈、绝望、心酸、不舍、痛苦、犹豫、气氛压抑、情绪到位、悲伤欲绝；绝对禁止出现：电影感、4K、8K、绝美、震撼、左边、右边、旁边、对面、身后。`;

  const prompt = isRevise
    ? `【剧目】${params.projectName}
【用户修改意见】
${params.reviseInstruction}

【当前第 1 集剧本全文】
${params.previousScript}

请直接输出修改后的完整第 1 集剧本 Markdown：`
    : `【剧目】${params.projectName}
【S1 立项卡】
${params.pitchMd.slice(0, 1600)}

【已确认的 S2 故事骨架】
${params.skeletonMd}
${params.customFeedback ? `\n【用户补充偏好】\n${params.customFeedback}` : ''}

请直接输出完整的第 1 集剧本 Markdown（约 800-1500 字，3-5 场戏，开头 10 秒必须有强喜剧钩子，结尾留爆笑反转钩子）：`;

  const firstRes = await callStudioTextAI({
    activeRoot: params.activeRoot,
    systemInstruction,
    prompt,
    jsonMode: false,
  });

  let scriptMd = firstRes.text
    .trim()
    .replace(/^```(?:markdown|md)?\r?\n/i, '')
    .replace(/\r?\n```$/, '')
    .trim();
  if (!scriptMd.endsWith('\n')) scriptMd += '\n';

  let lint = runStepLint({
    step: 'S3',
    filePath: '01_剧本/ep01_剧本_v01.md',
    content: scriptMd,
    rootOk: true,
    strictPrimary: false,
  });

  let autoRepaired = false;
  let lastEngine = firstRes.engine;

  // 若机审命中硬红线，自动定向修复一次并复验
  if (!lint.passed && lint.issues.length > 0) {
    const issueList = lint.issues
      .map((it, idx) => `${idx + 1}. [${it.code}] ${it.problem}（摘录：${it.excerpt || '无'}；改法：${it.fix}）`)
      .join('\n');
    const fixRes = await callStudioTextAI({
      activeRoot: params.activeRoot,
      systemInstruction: `你是短剧剧本合规精修编辑。请只修复以下机审拦截项，完整保留其余全部剧情、搞笑桥段和对话，直接输出修复后的完整剧本 Markdown（不要代码围栏）。\n\n${s3Rules}`,
      prompt: `【必须彻底消灭的机审问题】\n${issueList}\n\n【待修剧本全文】\n${scriptMd}\n\n请直接输出修复后的完整剧本：`,
      jsonMode: false,
    });
    const repaired = fixRes.text
      .trim()
      .replace(/^```(?:markdown|md)?\r?\n/i, '')
      .replace(/\r?\n```$/, '')
      .trim();
    if (repaired.length > 200) {
      scriptMd = repaired.endsWith('\n') ? repaired : `${repaired}\n`;
      lint = runStepLint({
        step: 'S3',
        filePath: '01_剧本/ep01_剧本_v01.md',
        content: scriptMd,
        rootOk: true,
        strictPrimary: false,
      });
      autoRepaired = true;
      lastEngine = fixRes.engine;
    }
  }

  return { scriptMd, lint, autoRepaired, engine: lastEngine };
}

/**
 * 阶段 2：用户选定故事方案 → 落盘故事骨架 → 自动生成第一集剧本 → Linter 校验 → 版本落盘 → 回读验证。
 */
export async function runGuidedSelectStory(
  activeRoot: string,
  params: {
    project: string;
    storyId: string;
    customFeedback?: string;
    requestId?: string;
  },
): Promise<{
  projectName: string;
  idempotentHit?: boolean;
  selectedStory: GuidedStoryDirection;
  skeletonWrite: VerifiedWriteResult;
  scriptWrite: VerifiedWriteResult;
  scriptContent: string;
  scriptLint: LintReport;
  autoRepaired: boolean;
  guided: GuidedSessionState;
  reply: string;
  engine: string;
}> {
  const pDir = safeProjectDir(activeRoot, params.project);
  if (!fs.existsSync(pDir)) {
    throw new Error(`找不到项目目录：${params.project}`);
  }
  const reqId = String(params.requestId || '').trim();

  return withKeyLock(projectVersionLocks, pDir, async () => {
    const guided = readJsonSafe<GuidedSessionState | null>(path.join(pDir, GUIDED_FILE_REL), null);
    if (!guided || !Array.isArray(guided.storyDirections) || guided.storyDirections.length === 0) {
      throw new Error('该项目尚未生成候选故事方案，请先在「聊想法」阶段生成方案');
    }

    const chosen = guided.storyDirections.find((s) => s.id === params.storyId);
    if (!chosen) {
      throw new Error(`未找到编号为 ${params.storyId} 的故事方案`);
    }

    // requestId 幂等保护：同一确认请求并发或重试时直接返回已生成的正式成果，绝不重复生成版本
    if (reqId && guided.storyConfirmRequestId === reqId && guided.scriptRel && guided.skeletonRel) {
      const skAbs = safeFileInProject(pDir, guided.skeletonRel);
      const scAbs = safeFileInProject(pDir, guided.scriptRel);
      if (fs.existsSync(skAbs) && fs.existsSync(scAbs)) {
        const scContent = fs.readFileSync(scAbs, 'utf8');
        const skContent = fs.readFileSync(skAbs, 'utf8');
        const lint = runStepLint({
          step: 'S3',
          filePath: guided.scriptRel,
          content: scContent,
          rootOk: true,
          strictPrimary: false,
        });
        return {
          projectName: guided.projectName,
          idempotentHit: true,
          selectedStory: chosen,
          skeletonWrite: {
            rel: guided.skeletonRel,
            absPath: skAbs,
            bytes: Buffer.byteLength(skContent, 'utf8'),
            sha256: crypto.createHash('sha256').update(skContent, 'utf8').digest('hex'),
          },
          scriptWrite: {
            rel: guided.scriptRel,
            absPath: scAbs,
            bytes: Buffer.byteLength(scContent, 'utf8'),
            sha256: crypto.createHash('sha256').update(scContent, 'utf8').digest('hex'),
          },
          scriptContent: scContent,
          scriptLint: lint,
          autoRepaired: false,
          guided,
          reply: `已恢复刚刚确认的方案「${chosen.title}」与对应第 1 集剧本，无需重复生成。`,
          engine: 'idempotent-cache',
        };
      }
    }

    // 1. P0-2：故事骨架严格版本化保存（v01/v02/...），绝不覆盖已有故事骨架；待第 1 集剧本通过 Linter 门禁后再统一落盘
    const { rel: skeletonRel, version: skeletonVersion } = nextSkeletonVersionRel(pDir);
    const skeletonMd = `> 状态：已确认 ${skeletonVersion}
> 上游依据：00_立项/立项卡_v01.md

# 故事骨架｜${guided.projectName}（${skeletonVersion}）

## 一句话故事
- **一句话故事**：${chosen.core}

## 故事三门槛
- **门槛1（主角是谁、想要什么、卡在哪）**：${chosen.protagonist}
- **门槛2（障碍与冲突升级）**：${chosen.conflict}
- **门槛3（结局反转与钩子）**：${chosen.endingHook}

## 三段结构
- **第一段（0–15s 强钩子开场）**：${chosen.title}（${chosen.toneTag}）——${chosen.core}
- **第二段（15–60s 冲突升级与拉扯）**：${chosen.highlights}
- **第三段（60–90s 高潮反转与留钩）**：${chosen.endingHook}
`;

    // 2. 读取正式立项卡，自动生成第 1 集剧本并执行 Linter 校验
    const pitchPath = safeFileInProject(pDir, guided.pitchRel || '00_立项/立项卡_v01.md');
    const pitchMd = fs.existsSync(pitchPath) ? fs.readFileSync(pitchPath, 'utf8') : '';

    const gen = await generateAndLintEpisodeScript({
      activeRoot,
      projectName: guided.projectName,
      pitchMd,
      skeletonMd,
      customFeedback: params.customFeedback,
    });

    // P1-2：自动修复一次后若 Linter 仍未通过，严禁写入正式剧本与故事骨架文件、严禁更新 skeletonRel / scriptRel
    if (!gen.lint.passed) {
      throw new GuidedLintBlockedError(
        'S3',
        gen.lint,
        gen.autoRepaired,
        `第 1 集剧本经自动修复后仍未通过 Linter 检查（剩余 ${gen.lint.issues.length} 项问题），已阻断保存正式版本`,
      );
    }

    // 3. P2-1 + P0-2：Linter 通过后，在项目级锁内分别以 exclusive+原子方式落盘新剧本与新故事骨架，绝不覆盖旧版骨架与旧版剧本
    const { rel: scriptRel, version } = nextScriptVersionRel(pDir);
    const scriptWrite = writeAndVerify(pDir, scriptRel, gen.scriptMd, { exclusive: true });
    const skeletonWrite = writeAndVerify(pDir, skeletonRel, skeletonMd, { exclusive: true });
    appendChangeLogEntry(
      pDir,
      `故事骨架 ${skeletonVersion} + ep01_剧本`,
      version,
      `选定故事方案「${chosen.title}」并生成独立版本（旧版完整保留）`,
      '机审通过',
    );
    syncWorkbenchState(pDir, { currentStep: 'S3', stepGate: { step: 'S2', status: 'PASS' } });

    const nowIso = new Date().toISOString();
    const replyText = `已按你确认的故事方向「${chosen.title}」生成故事骨架（${skeletonVersion}）与第 1 集剧本（${version}，已通过自动质检，历史版本完整保留）！请审阅剧本：满意可直接点击「剧本确认完成，进入定角色」或跟我说“剧本可以了”。`;

    guided.preferredStoryId = chosen.id;
    guided.confirmedStoryId = chosen.id;
    guided.selectedStoryId = chosen.id;
    if (reqId) guided.storyConfirmRequestId = reqId;
    guided.skeletonRel = skeletonRel;
    guided.skeletonHistory = [
      ...(guided.skeletonHistory || []),
      {
        rel: skeletonRel,
        version: skeletonVersion,
        storyId: chosen.id,
        storyTitle: chosen.title,
        at: nowIso,
        bytes: skeletonWrite.bytes,
      },
    ];
    guided.scriptRel = scriptRel;
    guided.currentStage = 'script';
    guided.stageStatus.story = 'done';
    guided.stageStatus.script = 'in_progress';
    guided.scriptConfirmation = {
      status: 'pending_confirm',
      confirmedScriptRel: null,
      confirmedVersion: null,
      confirmedAt: null,
    };
    guided.scriptHistory = [
      ...(guided.scriptHistory || []),
      {
        rel: scriptRel,
        version,
        reason: `基于方案「${chosen.title}」生成初稿`,
        at: nowIso,
        bytes: scriptWrite.bytes,
        lintPassed: true,
        lintIssueCount: 0,
      },
    ];
    guided.messages = [
      ...(guided.messages || []),
      {
        role: 'user' as const,
        text: `我选择方案「${chosen.title}」${params.customFeedback ? `，补充要求：${params.customFeedback}` : ''}`,
        stage: 'story' as const,
        at: nowIso,
      },
      { role: 'assistant' as const, text: replyText, stage: 'script' as const, at: nowIso },
    ].slice(-40);

    saveGuidedState(pDir, guided);

    return {
      projectName: guided.projectName,
      selectedStory: chosen,
      skeletonWrite,
      scriptWrite,
      scriptContent: fs.readFileSync(scriptWrite.absPath, 'utf8'),
      scriptLint: gen.lint,
      autoRepaired: gen.autoRepaired,
      guided,
      reply: replyText,
      engine: gen.engine,
    };
  });
}

/**
 * 阶段 3：自然语言修改第一集剧本 → 严格保留历史版本（生成 v02/v03...）→ Linter 校验 → 回读验证。
 */
export async function runGuidedReviseScript(
  activeRoot: string,
  params: {
    project: string;
    instruction: string;
  },
): Promise<{
  projectName: string;
  previousRel: string;
  newRel: string;
  version: string;
  scriptWrite: VerifiedWriteResult;
  previousContent: string;
  newContent: string;
  scriptLint: LintReport;
  autoRepaired: boolean;
  guided: GuidedSessionState;
  reply: string;
  engine: string;
}> {
  const instruction = String(params.instruction || '').trim();
  if (!instruction) {
    throw new Error('请告诉我你想怎么修改剧本');
  }
  const pDir = safeProjectDir(activeRoot, params.project);
  if (!fs.existsSync(pDir)) {
    throw new Error(`找不到项目目录：${params.project}`);
  }

  // P2-1：同一项目的剧本版本读取、分配与写入严格串行，防止并发生成相同版本号或覆盖旧版
  return withKeyLock(projectVersionLocks, pDir, async () => {
    const loaded = loadGuidedProjectState(activeRoot, params.project);
    const guided = loaded.guided;
    if (!guided || !guided.scriptRel) {
      throw new Error('当前项目还没有第 1 集剧本，请先选择故事方案生成剧本');
    }

    const prevAbs = safeFileInProject(pDir, guided.scriptRel);
    if (!fs.existsSync(prevAbs)) {
      throw new Error(`找不到原剧本文件：${guided.scriptRel}`);
    }
    const previousContent = fs.readFileSync(prevAbs, 'utf8');
    const pitchMd = loaded.artifacts.pitchContent;
    const skeletonMd = loaded.artifacts.skeletonContent;

    const gen = await generateAndLintEpisodeScript({
      activeRoot,
      projectName: guided.projectName,
      pitchMd,
      skeletonMd,
      previousScript: previousContent,
      reviseInstruction: instruction,
    });

    // P1-2：自动修复一次后若仍未通过 Linter，严格阻断保存正式版本，不更新 scriptRel，不影响已有正式版本
    if (!gen.lint.passed) {
      throw new GuidedLintBlockedError(
        'S3',
        gen.lint,
        gen.autoRepaired,
        `剧本修订经自动修复后仍未通过 Linter 检查（剩余 ${gen.lint.issues.length} 项问题），已阻断保存新版本，原有 ${path.basename(guided.scriptRel)} 保持不变`,
      );
    }

    // 严格新建下一个版本号文件（exclusive + 原子 rename），绝不覆盖旧版
    const { rel: newRel, version } = nextScriptVersionRel(pDir);
    const scriptWrite = writeAndVerify(pDir, newRel, gen.scriptMd, { exclusive: true });
    appendChangeLogEntry(
      pDir,
      'ep01_剧本',
      version,
      `按用户意见修改：${instruction.slice(0, 60)}`,
      `保留旧版 ${path.basename(guided.scriptRel)}`,
    );

    const previousRel = guided.scriptRel;
    const wasConfirmed = guided.scriptConfirmation?.status === 'confirmed';
    const nowIso = new Date().toISOString();
    const replyText = `已经按你的要求改好了第 1 集剧本并存成新版（${version}，已通过自动质检，原来的 ${path.basename(previousRel)} 已完整保留）！新版生成后需要你重新确认，满意的话点「剧本确认完成，进入定角色」或跟我说“剧本可以了”。`;

    guided.scriptRel = newRel;
    guided.currentStage = 'script';
    guided.stageStatus.script = 'in_progress';
    // 严格遵守：新版本生成后，绝不错误继承旧版本的“已确认”状态
    guided.scriptConfirmation = {
      status: wasConfirmed ? 'needs_reconfirm' : 'pending_confirm',
      confirmedScriptRel: wasConfirmed ? guided.scriptConfirmation?.confirmedScriptRel || previousRel : null,
      confirmedVersion: wasConfirmed ? guided.scriptConfirmation?.confirmedVersion || extractScriptVersionLabel(previousRel) : null,
      confirmedAt: wasConfirmed ? guided.scriptConfirmation?.confirmedAt || null : null,
    };
    syncWorkbenchState(pDir, { currentStep: 'S3', stepGate: { step: 'S3', status: 'OPEN' } });
    guided.scriptHistory = [
      ...(guided.scriptHistory || []),
      {
        rel: newRel,
        version,
        reason: instruction.slice(0, 80),
        at: nowIso,
        bytes: scriptWrite.bytes,
        lintPassed: true,
        lintIssueCount: 0,
      },
    ];
    guided.messages = [
      ...(guided.messages || []),
      { role: 'user' as const, text: instruction, stage: 'script' as const, at: nowIso },
      { role: 'assistant' as const, text: replyText, stage: 'script' as const, at: nowIso },
    ].slice(-40);

    saveGuidedState(pDir, guided);

    return {
      projectName: guided.projectName,
      previousRel,
      newRel,
      version,
      scriptWrite,
      previousContent,
      newContent: fs.readFileSync(scriptWrite.absPath, 'utf8'),
      scriptLint: gen.lint,
      autoRepaired: gen.autoRepaired,
      guided,
      reply: replyText,
      engine: gen.engine,
    };
  });
}

/**
 * 纯门禁执行函数：将一份候选剧本正文经过 Linter 校验后，仅在通过时才以原子+独占方式落盘为新版本。
 * 供正式流程与真实门禁测试共同使用，确保“Linter 未通过绝不写入正式版本、绝不更新 scriptRel”。
 */
export async function commitVerifiedScriptVersion(
  activeRoot: string,
  params: { project: string; scriptMd: string; reason: string },
): Promise<{ newRel: string; version: string; scriptWrite: VerifiedWriteResult; lint: LintReport }> {
  const pDir = safeProjectDir(activeRoot, params.project);
  if (!fs.existsSync(pDir)) {
    throw new Error(`找不到项目目录：${params.project}`);
  }
  return withKeyLock(projectVersionLocks, pDir, async () => {
    const lint = runStepLint({
      step: 'S3',
      filePath: '01_剧本/ep01_剧本_check.md',
      content: params.scriptMd,
      rootOk: true,
      strictPrimary: false,
    });
    if (!lint.passed) {
      throw new GuidedLintBlockedError('S3', lint, false);
    }
    const guided = readJsonSafe<GuidedSessionState | null>(path.join(pDir, GUIDED_FILE_REL), null);
    if (!guided) throw new Error('未找到项目 guided 状态');
    const { rel: newRel, version } = nextScriptVersionRel(pDir);
    const scriptWrite = writeAndVerify(pDir, newRel, params.scriptMd, { exclusive: true });
    guided.scriptRel = newRel;
    guided.scriptHistory = [
      ...(guided.scriptHistory || []),
      {
        rel: newRel,
        version,
        reason: params.reason,
        at: new Date().toISOString(),
        bytes: scriptWrite.bytes,
        lintPassed: true,
        lintIssueCount: 0,
      },
    ];
    saveGuidedState(pDir, guided);
    return { newRel, version, scriptWrite, lint };
  });
}

/**
 * 选故事阶段：保存用户的倾向主方案（只标记倾向方向，绝不锁定，绝不触发剧本生成）。
 */
export async function runGuidedPreferStory(
  activeRoot: string,
  params: {
    project: string;
    storyId: string | null;
  },
): Promise<{
  projectName: string;
  preferredStoryId: string | null;
  guided: GuidedSessionState;
}> {
  const pDir = safeProjectDir(activeRoot, params.project);
  if (!fs.existsSync(pDir)) {
    throw new Error(`找不到项目目录：${params.project}`);
  }
  return withKeyLock(projectVersionLocks, pDir, async () => {
    const guided = readJsonSafe<GuidedSessionState | null>(path.join(pDir, GUIDED_FILE_REL), null);
    if (!guided) throw new Error('未找到当前项目的引导会话状态');
    if (params.storyId) {
      const exists = guided.storyDirections.some((s) => s.id === params.storyId);
      if (!exists) throw new Error(`未找到编号为 ${params.storyId} 的故事方案`);
    }
    guided.preferredStoryId = params.storyId || null;
    saveGuidedState(pDir, guided);
    return {
      projectName: guided.projectName,
      preferredStoryId: guided.preferredStoryId,
      guided,
    };
  });
}

/**
 * 选故事阶段支持按用户自然语言意见微调/融合 3 个故事方案（支持主选方案 + 融合其他方案创意，绝不锁死）。
 */
export async function runGuidedRefineStories(
  activeRoot: string,
  params: {
    project: string;
    feedback: string;
    preferredStoryId?: string | null;
  },
): Promise<{
  projectName: string;
  storyDirections: GuidedStoryDirection[];
  guided: GuidedSessionState;
  reply: string;
  engine: string;
}> {
  const feedback = String(params.feedback || '').trim();
  if (!feedback) throw new Error('请告诉我你希望怎么调整故事方案');
  const pDir = safeProjectDir(activeRoot, params.project);
  if (!fs.existsSync(pDir)) {
    throw new Error(`找不到项目目录：${params.project}`);
  }

  // P1：复用 projectVersionLocks，保证同一项目的故事微调、选故事与剧本版本写入串行，避免并发丢失更新
  return withKeyLock(projectVersionLocks, pDir, async () => {
    const guided = readJsonSafe<GuidedSessionState | null>(path.join(pDir, GUIDED_FILE_REL), null);
    if (!guided) throw new Error('未找到当前项目的引导会话状态');

    const activePreferredId =
      params.preferredStoryId !== undefined ? params.preferredStoryId : guided.preferredStoryId || null;
    const preferredStory = activePreferredId
      ? guided.storyDirections.find((s) => s.id === activePreferredId) || null
      : null;

    const systemInstruction = `你是 AI 短剧总导演。请根据用户的讨论意见调整 3 个故事方案（用小白听得懂的大白话，绝不写抽象情绪词或专业黑话）。
规则：
1. 如果用户指定了“以某个方案为主并融合另一个方案的设定”（例如“以方案一为主，加上方案二的设定”），必须重点把该主方案打磨成融合后的升级版，同时保留另外两个差异化方案供用户随时对比和切换；
2. 如果用户提出性格、地域特色、笑点等补充意见，必须真正落实到方案内容中；
3. 严禁擅自代替用户决定或宣称已锁定，回复里提醒用户可以继续微调，或点击“确定这个方向，开始写剧本”。
严格输出纯 JSON 对象（无 markdown 围栏）：
{
  "reply": "用大白话说明具体按要求做了哪些融合或调整（2-3句）",
  "storyDirections": [
    { "id": "story_1", "title": "...", "toneTag": "...", "core": "...", "protagonist": "...", "conflict": "...", "highlights": "...", "endingHook": "..." },
    { "id": "story_2", "title": "...", "toneTag": "...", "core": "...", "protagonist": "...", "conflict": "...", "highlights": "...", "endingHook": "..." },
    { "id": "story_3", "title": "...", "toneTag": "...", "core": "...", "protagonist": "...", "conflict": "...", "highlights": "...", "endingHook": "..." }
  ]
}`;

    const prompt = `【原始创意】${guided.idea}
【用户当前倾向的主方案】${preferredStory ? `${preferredStory.id}（${preferredStory.title}）` : '尚未指定，正在对比 3 个方案'}
【当前 3 个故事方案】
${JSON.stringify(guided.storyDirections, null, 2)}

【用户讨论 / 修改 / 融合意见】
${feedback}

请输出更新后的 3 个差异化故事方案纯 JSON：`;

    const aiRes = await callStudioTextAI({
      activeRoot,
      systemInstruction,
      prompt,
      jsonMode: true,
    });
    const parsed = JSON.parse(aiRes.text || '{}') as {
      reply?: string;
      storyDirections?: GuidedStoryDirection[];
    };
    const nextStories = Array.isArray(parsed.storyDirections) ? parsed.storyDirections.slice(0, 3) : [];
    if (nextStories.length < 3) {
      throw new Error('AI 未能返回完整的 3 个故事方案，请重试');
    }

    const nowIso = new Date().toISOString();
    const replyText =
      parsed.reply ||
      '已按你的想法调整好方案！3 个方案依然都可以随时切换对比，确定后点「确定这个方向，开始写剧本」即可。';
    guided.preferredStoryId = activePreferredId;
    guided.storyDirections = nextStories.map((s, idx) => ({
      id: s.id || `story_${idx + 1}`,
      title: String(s.title || `故事方案 ${idx + 1}`).trim(),
      toneTag: String(s.toneTag || `路线 ${idx + 1}`).trim(),
      core: String(s.core || '').trim(),
      protagonist: String(s.protagonist || '').trim(),
      conflict: String(s.conflict || '').trim(),
      highlights: String(s.highlights || '').trim(),
      endingHook: String(s.endingHook || '').trim(),
    }));
    guided.messages = [
      ...(guided.messages || []),
      { role: 'user' as const, text: feedback, stage: 'story' as const, at: nowIso },
      { role: 'assistant' as const, text: replyText, stage: 'story' as const, at: nowIso },
    ].slice(-40);
    saveGuidedState(pDir, guided);

    return {
      projectName: guided.projectName,
      storyDirections: guided.storyDirections,
      guided,
      reply: replyText,
      engine: aiRes.engine,
    };
  });
}

/**
 * 精准识别用户的明确剧本确认意图。
 * 严格排除任何包含修改/否定/补充要求的句子，杜绝把普通修改意见误判为确认。
 */
export function isExplicitScriptConfirmIntent(raw: string): boolean {
  const text = String(raw || '').trim();
  if (!text || text.length > 40) return false;
  // 包含任何修改/转折/补充意图词时，绝不判为确认
  const reviseGuard =
    /但是|不过|再改|修改|调整|换成|增加|删掉|加上|不够|差点|太|有点|能不能|可以再|帮我改|重写|加强|突出|多一点|少一点|觉得还|有问题|\?|？/;
  if (reviseGuard.test(text)) return false;

  const confirmPattern =
    /^(剧本)?(可以了|没问题了?|挺好的?|就这版吧?|定稿了?|确认(这个版本|剧本|通过|完成)?|我确认(这个版本|这版|剧本)?|通过了?|可以进入下一步了?|进入下一步吧?|进入定角色吧?|开始定角色吧?|好，?可以了|行，?就这样吧?)[！!。.~～]*$/;
  return confirmPattern.test(text);
}

/**
 * 阶段 3：用户明确确认当前版本剧本（支持按钮点击或总导演对话明确确认），持久化确认状态并同步 S3 闸门。
 */
export async function runGuidedConfirmScript(
  activeRoot: string,
  params: {
    project: string;
    confirmText?: string;
  },
): Promise<{
  projectName: string;
  confirmedScriptRel: string;
  confirmedVersion: string;
  guided: GuidedSessionState;
  reply: string;
}> {
  const pDir = safeProjectDir(activeRoot, params.project);
  if (!fs.existsSync(pDir)) {
    throw new Error(`找不到项目目录：${params.project}`);
  }

  return withKeyLock(projectVersionLocks, pDir, async () => {
    const loaded = loadGuidedProjectState(activeRoot, params.project);
    const guided = loaded.guided;
    if (!guided || !guided.scriptRel) {
      throw new Error('当前项目还没有第 1 集剧本，无法确认');
    }
    const scriptAbs = safeFileInProject(pDir, guided.scriptRel);
    if (!fs.existsSync(scriptAbs)) {
      throw new Error(`找不到当前剧本文件：${guided.scriptRel}`);
    }
    const scriptMd = fs.readFileSync(scriptAbs, 'utf8');
    const lint = runStepLint({
      step: 'S3',
      filePath: guided.scriptRel,
      content: scriptMd,
      rootOk: true,
      strictPrimary: false,
    });
    if (!lint.passed) {
      throw new GuidedLintBlockedError(
        'S3',
        lint,
        false,
        `当前剧本尚有 ${lint.issues.length} 项质量检查未通过，请先修复后再确认`,
      );
    }

    const ver = extractScriptVersionLabel(guided.scriptRel) || 'v01';
    const nowIso = new Date().toISOString();
    const userLabel = String(params.confirmText || '').trim() || `确认当前剧本（${ver}），进入定角色`;
    const replyText = `已正式确认第 1 集剧本（${ver}）！现在可以进入第 4 步「定角色」，查看角色与场景资料并正式生成参考图。如果后续再修改剧本，新版本会需要你重新确认。`;

    guided.scriptConfirmation = {
      status: 'confirmed',
      confirmedScriptRel: guided.scriptRel,
      confirmedVersion: ver,
      confirmedAt: nowIso,
    };
    guided.stageStatus.script = 'done';
    if (guided.stageStatus.character === 'planned' || guided.stageStatus.character === 'not_started') {
      guided.stageStatus.character = 'in_progress';
    }
    guided.currentStage = 'character';
    guided.messages = [
      ...(guided.messages || []),
      { role: 'user' as const, text: userLabel, stage: 'script' as const, at: nowIso },
      { role: 'assistant' as const, text: replyText, stage: 'character' as const, at: nowIso },
    ].slice(-40);

    saveGuidedState(pDir, guided);
    syncWorkbenchState(pDir, { currentStep: 'S4', stepGate: { step: 'S3', status: 'PASS' } });

    return {
      projectName: guided.projectName,
      confirmedScriptRel: guided.scriptRel,
      confirmedVersion: ver,
      guided,
      reply: replyText,
    };
  });
}

function buildAssetDesignMarkdown(projectName: string, ext: GuidedAssetExtraction): string {
  const lines: string[] = [
    `> 状态：已同步自 ${ext.sourceScriptRel}（${ext.sourceScriptVersion}）`,
    `> 上游依据：${ext.sourceScriptRel}`,
    `> 提取时间：${ext.extractedAt}`,
    '',
    `# 角色、场景与道具设定｜${projectName}`,
    '',
    '## 一、角色设定',
  ];
  for (const ch of ext.characters) {
    lines.push(
      `### ${ch.id}｜${ch.name}（${ch.role}）`,
      `- **外貌特征**：${ch.appearance}`,
      `- **服装造型**：${ch.costume}`,
      `- **性格与行为特征**：${ch.personality}`,
      `- **角色设计要求**：${ch.designRequirements}`,
      `- **参考生图提示词**：${ch.imagePrompt}`,
      '',
    );
  }
  lines.push('## 二、角色关系');
  if (ext.relations.length === 0) {
    lines.push('- 暂无明确双人关系标注', '');
  } else {
    for (const rel of ext.relations) {
      lines.push(`- **${rel.from} ↔ ${rel.to}**：${rel.relation}`);
    }
    lines.push('');
  }
  lines.push('## 三、场景设定');
  for (const sc of ext.scenes) {
    lines.push(
      `### ${sc.id}｜${sc.name}`,
      `- **时间与地点**：${sc.timeAndPlace}`,
      `- **视觉氛围**：${sc.atmosphere}`,
      `- **场景设计要求**：${sc.designRequirements}`,
      `- **参考生图提示词**：${sc.imagePrompt}`,
      '',
    );
  }
  lines.push('## 四、关键道具');
  if (ext.props.length === 0) {
    lines.push('- 暂无关键道具', '');
  } else {
    for (const pr of ext.props) {
      lines.push(
        `### ${pr.id}｜${pr.name}`,
        `- **剧中用途**：${pr.usage}`,
        `- **道具设计要求**：${pr.designRequirements}`,
        '',
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

/**
 * 阶段 3 -> 阶段 4 上下游联动：从当前最新版本剧本真实提取角色、角色关系、场景、道具及设计要求。
 * 业务规则：无论剧本是否已确认，都允许提取与提前查看；明确记录来源文件、版本与 SHA256，绝不拿旧版冒充新版。
 */
export async function runGuidedExtractAssets(
  activeRoot: string,
  params: { project: string },
): Promise<{
  projectName: string;
  extractedAssets: GuidedAssetExtraction;
  assetDocWrite: VerifiedWriteResult;
  guided: GuidedSessionState;
  engine: string;
}> {
  const pDir = safeProjectDir(activeRoot, params.project);
  if (!fs.existsSync(pDir)) {
    throw new Error(`找不到项目目录：${params.project}`);
  }

  return withKeyLock(projectVersionLocks, pDir, async () => {
    const loaded = loadGuidedProjectState(activeRoot, params.project);
    const guided = loaded.guided;
    if (!guided || !guided.scriptRel || !loaded.artifacts.scriptContent) {
      throw new Error('当前项目还没有剧本正文，请先在第 2-3 步生成第 1 集剧本');
    }

    const scriptRel = guided.scriptRel;
    const scriptVersion = loaded.artifacts.currentScriptVersion || extractScriptVersionLabel(scriptRel) || 'v01';
    const scriptSha256 = loaded.artifacts.currentScriptSha256;

    const systemInstruction = `你是 AI 短剧美术总监与制片统筹。请严格根据给定剧本全文，真实提取剧中出现的角色、角色关系、场景与关键道具（严禁凭空捏造剧本中不存在的人物或场景）。
要求：
1. 角色编号用 CH001、CH002...，场景编号用 SCN001、SCN002...，道具编号用 PRP001、PRP002...；
2. 每个角色和场景都给出清晰、具体、可直接用于生图的视觉描述与中文生图提示词（禁止抽象情绪词，全部写具体外貌、服饰材质、光线与空间元素）；
3. 严格输出纯 JSON 对象（无 markdown 围栏）：
{
  "characters": [
    {
      "id": "CH001",
      "name": "角色名",
      "role": "主角/反派/配角",
      "appearance": "年龄、体型、发型、面貌特征",
      "costume": "具体服装颜色、材质、配饰",
      "personality": "行为表现特征",
      "designRequirements": "造型设计要点与一致性注意事项",
      "imagePrompt": "完整中文定妆生图提示词（含人物正面半身/全身、服装细节、干净背景、电影级自然光）"
    }
  ],
  "relations": [
    { "from": "角色A", "to": "角色B", "relation": "两人关系与戏剧张力" }
  ],
  "scenes": [
    {
      "id": "SCN001",
      "name": "场景名称",
      "timeAndPlace": "时间（日/夜）与具体地点",
      "atmosphere": "光线、色调、环境质感",
      "designRequirements": "空间布局与美术设计要求",
      "imagePrompt": "完整中文场景概念图生图提示词（无人物、构图清晰、电影级实拍质感）"
    }
  ],
  "props": [
    {
      "id": "PRP001",
      "name": "道具名",
      "usage": "在剧本中的具体作用",
      "designRequirements": "材质、大小与辨识度要求"
    }
  ]
}`;

    const prompt = `【剧目】${guided.projectName}
【来源剧本】${scriptRel}（${scriptVersion}）
【立项视觉基调参考】
${(loaded.artifacts.pitchContent || '').slice(0, 800)}

【剧本全文】
${loaded.artifacts.scriptContent}

请输出严格纯 JSON：`;

    const aiRes = await callStudioTextAI({
      activeRoot,
      systemInstruction,
      prompt,
      jsonMode: true,
    });
    const parsed = JSON.parse(aiRes.text || '{}') as Partial<GuidedAssetExtraction>;
    const characters: GuidedCharacterItem[] = (Array.isArray(parsed.characters) ? parsed.characters : [])
      .filter((c) => c && String(c.name || '').trim())
      .map((c, idx) => ({
        id: String(c.id || `CH${String(idx + 1).padStart(3, '0')}`).trim(),
        name: String(c.name || '').trim(),
        role: String(c.role || '主要角色').trim(),
        appearance: String(c.appearance || '').trim(),
        costume: String(c.costume || '').trim(),
        personality: String(c.personality || '').trim(),
        designRequirements: String(c.designRequirements || '').trim(),
        imagePrompt: String(c.imagePrompt || '').trim(),
      }));
    const scenes: GuidedSceneItem[] = (Array.isArray(parsed.scenes) ? parsed.scenes : [])
      .filter((s) => s && String(s.name || '').trim())
      .map((s, idx) => ({
        id: String(s.id || `SCN${String(idx + 1).padStart(3, '0')}`).trim(),
        name: String(s.name || '').trim(),
        timeAndPlace: String(s.timeAndPlace || '').trim(),
        atmosphere: String(s.atmosphere || '').trim(),
        designRequirements: String(s.designRequirements || '').trim(),
        imagePrompt: String(s.imagePrompt || '').trim(),
      }));
    const props: GuidedPropItem[] = (Array.isArray(parsed.props) ? parsed.props : [])
      .filter((p) => p && String(p.name || '').trim())
      .map((p, idx) => ({
        id: String(p.id || `PRP${String(idx + 1).padStart(3, '0')}`).trim(),
        name: String(p.name || '').trim(),
        usage: String(p.usage || '').trim(),
        designRequirements: String(p.designRequirements || '').trim(),
      }));
    const relations: GuidedCharacterRelation[] = (Array.isArray(parsed.relations) ? parsed.relations : [])
      .filter((r) => r && String(r.from || '').trim() && String(r.to || '').trim())
      .map((r) => ({
        from: String(r.from || '').trim(),
        to: String(r.to || '').trim(),
        relation: String(r.relation || '').trim(),
      }));

    if (characters.length === 0 && scenes.length === 0) {
      throw new Error('未能从当前剧本提取出有效的角色或场景信息，请重试');
    }

    const extractedAssets: GuidedAssetExtraction = {
      sourceScriptRel: scriptRel,
      sourceScriptVersion: scriptVersion,
      sourceScriptSha256: scriptSha256,
      extractedAt: new Date().toISOString(),
      characters,
      relations,
      scenes,
      props,
    };

    const assetDocMd = buildAssetDesignMarkdown(guided.projectName, extractedAssets);
    const assetDocWrite = writeAndVerify(pDir, '02_资产/角色与场景设定_v01.md', assetDocMd);

    guided.extractedAssets = extractedAssets;
    if (guided.stageStatus.character === 'planned' || guided.stageStatus.character === 'not_started') {
      guided.stageStatus.character = 'in_progress';
    }
    saveGuidedState(pDir, guided);

    return {
      projectName: guided.projectName,
      extractedAssets,
      assetDocWrite,
      guided,
      engine: aiRes.engine,
    };
  });
}

/**
 * 阶段 4：真实调用生图服务为指定角色/场景生成参考图，原子落盘到 02_资产/ 并回读验证。
 * 业务规则：区分“提前查看资料”与“正式生成资产图”；默认要求剧本已确认后再正式生图，失败返回真实原因绝不伪造成功。
 */
export async function runGuidedGenerateAssetImage(
  activeRoot: string,
  params: {
    project: string;
    assetType: 'character' | 'scene' | 'prop';
    assetId: string;
    assetName: string;
    prompt: string;
    aspectRatio?: '9:16' | '16:9' | 'auto';
  },
): Promise<{
  projectName: string;
  assetType: 'character' | 'scene' | 'prop';
  assetId: string;
  rel: string;
  bytes: number;
  sha256: string;
  engine: string;
  sourceScriptVersion: string;
}> {
  const pDir = safeProjectDir(activeRoot, params.project);
  if (!fs.existsSync(pDir)) {
    throw new Error(`找不到项目目录：${params.project}`);
  }
  const cleanPrompt = String(params.prompt || '').trim();
  if (!cleanPrompt) {
    throw new Error('缺少生图描述 prompt，无法生成资产图');
  }

  return withKeyLock(projectVersionLocks, pDir, async () => {
    const loaded = loadGuidedProjectState(activeRoot, params.project);
    const guided = loaded.guided;
    if (!guided) {
      throw new Error('未找到当前项目的引导会话状态');
    }
    // 合理确认门槛：剧本未确认或修改后待重新确认时，阻止正式生图（但允许在 S4 提前查看/更新提取资料）
    if (guided.scriptConfirmation?.status !== 'confirmed') {
      throw new Error(
        '当前剧本尚未确认，暂未解锁正式资产图生成。你可以先在第 4 步查看或更新角色/场景资料，确认剧本后即可一键生成正式参考图。',
      );
    }

    const subDir =
      params.assetType === 'scene'
        ? '02_资产/场景'
        : params.assetType === 'prop'
          ? '02_资产/道具'
          : '02_资产/角色';
    const ratio = params.aspectRatio || guided.aspectRatio || '9:16';
    const size =
      params.assetType === 'scene' && ratio === '16:9'
        ? '1792x1024'
        : ratio === '16:9'
          ? '1792x1024'
          : ratio === '9:16'
            ? '1024x1792'
            : '1024x1024';

    const imgRes = await callStudioImageAI({
      activeRoot,
      prompt: cleanPrompt,
      size,
      count: 1,
    });
    const firstBuf = imgRes.buffers?.[0];
    if (!firstBuf || firstBuf.length === 0) {
      throw new Error('生图服务未返回有效图片数据');
    }

    const destDirAbs = safeFileInProject(pDir, subDir);
    fs.mkdirSync(destDirAbs, { recursive: true });
    const safeId = String(params.assetId || 'AST').replace(/[^a-zA-Z0-9_-]/g, '');
    const safeName = String(params.assetName || '资产')
      .replace(/[\\/:"*?<>|\s]+/g, '_')
      .slice(0, 24);
    const prefix = `${safeId}_${safeName}`;
    const existing = fs.readdirSync(destDirAbs).filter((f) => f.startsWith(prefix));
    const vNum = String(existing.length + 1).padStart(2, '0');
    const fileName = `${prefix}_v${vNum}.png`;
    const rel = `${subDir}/${fileName}`;
    const absPath = safeFileInProject(pDir, rel);

    // 原子落盘二进制图片并回读校验
    const tmpPath = `${absPath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
    try {
      fs.writeFileSync(tmpPath, firstBuf);
      fs.renameSync(tmpPath, absPath);
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
      throw err;
    }

    const readBack = fs.readFileSync(absPath);
    if (!readBack || readBack.length === 0) {
      throw new Error(`图片落盘校验失败：${rel} 为空文件`);
    }
    const sha256 = crypto.createHash('sha256').update(readBack).digest('hex');

    appendChangeLogEntry(
      pDir,
      `${params.assetType === 'scene' ? '场景图' : params.assetType === 'prop' ? '道具图' : '角色图'} ${prefix}`,
      `v${vNum}`,
      `来源剧本 ${loaded.artifacts.currentScriptVersion || 'v01'}`,
      `生图引擎 ${imgRes.engine}`,
    );

    guided.stageStatus.character = 'in_progress';
    saveGuidedState(pDir, guided);

    return {
      projectName: guided.projectName,
      assetType: params.assetType,
      assetId: safeId,
      rel,
      bytes: readBack.length,
      sha256,
      engine: imgRes.engine,
      sourceScriptVersion: loaded.artifacts.currentScriptVersion || 'v01',
    };
  });
}
