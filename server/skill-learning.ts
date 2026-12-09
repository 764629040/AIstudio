import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { callStudioTextAI } from './ai-channel.ts';
import { createReverseStorageAdapter } from './reverse-storage.ts';
import { resolveSkillRoot } from './evolution-core.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_ROOT = path.resolve(__dirname, '..');

export const LEARNED_SKILL_CATEGORIES = [
  '故事结构',
  '爆款开场设计',
  '悬念设置',
  '人物塑造',
  '人物关系设计',
  '情绪递进',
  '冲突设计',
  '剧情反转',
  '镜头语言',
  '摄影机调度',
  '场景调度',
  '视觉风格',
  '对白设计',
  '声音设计',
  '结尾设计',
  '通用导演方法',
] as const;

export type LearnedSkillCategory = (typeof LEARNED_SKILL_CATEGORIES)[number];

export interface DefaultSkillFileEntry {
  skillId: string;
  relPath: string;
  title: string;
  zone: 'default';
  readonly: true;
  sha256: string;
  bytes: number;
  summary: string;
}

export interface LearnedSkillSourceCitation {
  itemId: string;
  itemTitle: string;
  extractedAt: string;
  evidenceSummary: string;
}

export interface LearnedSkillVersionSnapshot {
  version: number;
  createdAt: string;
  changeType: 'created' | 'new_version' | 'supplemented' | 'rollback';
  changeNote: string;
  name: string;
  category: LearnedSkillCategory;
  summary: string;
  applicableConditions: string[];
  executionMethod: string[];
  antiPatterns: string[];
  qualityScore: number;
  sourceItemId: string;
  sourceItemTitle: string;
}

export interface LearnedSkillRecord {
  skillId: string;
  slug: string;
  zone: 'learned';
  name: string;
  category: LearnedSkillCategory;
  status: 'active' | 'disabled';
  currentVersion: number;
  summary: string;
  applicableConditions: string[];
  executionMethod: string[];
  antiPatterns: string[];
  qualityScore: number;
  usageCount: number;
  sources: LearnedSkillSourceCitation[];
  versions: LearnedSkillVersionSnapshot[];
  createdAt: string;
  updatedAt: string;
}

export type SkillLearningTaskStatus = 'pending' | 'running' | 'completed' | 'failed';

export interface SkillLearningTask {
  taskId: string;
  itemId: string;
  itemTitle: string;
  trigger: 'auto_after_reverse' | 'manual' | 'retry';
  status: SkillLearningTaskStatus;
  attempts: number;
  inputFingerprint: string;
  createdSkillIds: string[];
  updatedSkillIds: string[];
  skippedDuplicates: string[];
  resultSummary: string;
  engine?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface LearnedSkillRegistryFile {
  schemaVersion: 1;
  updatedAt: string;
  skills: LearnedSkillRecord[];
}

export interface SkillLearningTasksFile {
  schemaVersion: 1;
  updatedAt: string;
  tasks: SkillLearningTask[];
}

export interface SelectedSkillRef {
  zone: 'default' | 'learned';
  skillId: string;
  name: string;
  category: string;
  version?: number;
  reason: string;
  sourceItemIds?: string[];
}

export interface SkillLearningOverview {
  defaultSkillsRoot: string;
  defaultSkillsCount: number;
  defaultSkillsReadonly: true;
  defaultSkills: DefaultSkillFileEntry[];
  learnedSkillsRoot: string;
  learnedSkillsCount: number;
  activeLearnedSkillsCount: number;
  learnedSkills: LearnedSkillRecord[];
  recentTasks: SkillLearningTask[];
  taskStats: {
    pending: number;
    running: number;
    completed: number;
    failed: number;
  };
}

export class DefaultSkillImmutableError extends Error {
  code = 'DEFAULT_SKILL_IMMUTABLE' as const;
  constructor(message = '默认技能为系统官方只读区域，禁止后台学习或外部流程覆盖、修改或删除。') {
    super(message);
    this.name = 'DefaultSkillImmutableError';
  }
}

export interface LearnableReverseItemInput {
  id: string;
  title: string;
  styleTag?: string;
  reusableFormula?: {
    name?: string;
    summary?: string;
    bestFor?: string[];
    beats?: string[];
    antiDriftRules?: string[];
  };
  dimensions?: { dimension: string; extracted: string; directorIntent: string }[];
  deepAnalysis?: {
    observedFacts?: { category: string; timestamp?: string; content: string }[];
    inferences?: { aspect: string; content: string }[];
    dramaUnderstanding?: {
      id: string;
      pillar: string;
      observedFact: string;
      inference: string;
      suggestion: string;
    }[];
    breakdown?: {
      storyStructure?: string;
      openingHook?: string;
      conflictDesign?: string;
      twistAndSuspense?: string;
      shotPacing?: string;
      actingAndAction?: string;
      dialogueAndAudio?: string;
      endingDesign?: string;
      [key: string]: string | undefined;
    } | {
      storyStructure?: string;
      openingHook?: string;
      conflictDesign?: string;
      twistAndSuspense?: string;
      shotPacing?: string;
      actingAndAction?: string;
      dialogueAndAudio?: string;
      endingDesign?: string;
    };
  };
  directorGraph?: {
    story?: {
      premise?: string;
      openingHookReason?: string;
      endingRetentionReason?: string;
      suspenseAndTwists?: string;
      emotionArc?: string;
    };
    characters?: { name: string; role: string }[];
    scenes?: { name: string; sceneType: string }[];
  };
  shots?: {
    clipId?: string;
    shotId: string;
    cameraAndLight?: string;
    continuityNote?: string;
    audioAndSfx?: string;
    generationModeLabel?: string;
  }[];
}

function sha256Text(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export function getDefaultSkillsRoot(): string {
  return resolveSkillRoot(STUDIO_ROOT);
}

/**
 * 区域 B（学习技能）存储根目录：与默认技能目录严格物理隔离。
 * 放在 reverse-lab 数据根目录下的 `_learned_skills/`（前缀 `_` 不被当成反推作品目录扫描）。
 */
export function getLearnedSkillsRoot(activeRoot: string): string {
  const reverseRoot = createReverseStorageAdapter(activeRoot).getRootDir();
  const learnedRoot = path.join(reverseRoot, '_learned_skills');
  assertPathNotInsideDefaultSkills(learnedRoot);
  fs.mkdirSync(path.join(learnedRoot, 'skills'), { recursive: true });
  return learnedRoot;
}

export function assertPathNotInsideDefaultSkills(targetPath: string): void {
  const defRoot = path.resolve(getDefaultSkillsRoot());
  const resolved = path.resolve(targetPath);
  if (resolved === defRoot || resolved.startsWith(defRoot + path.sep)) {
    throw new DefaultSkillImmutableError(
      `安全拦截：禁止写入默认技能目录（${defRoot}），所有 AI 学习成果必须写入独立学习技能区。`,
    );
  }
}

function extractMarkdownTitleAndSummary(content: string, fallbackRel: string): { title: string; summary: string } {
  const lines = content.split(/\r?\n/).map((l) => l.trim());
  const h1 = lines.find((l) => /^#\s+/.test(l))?.replace(/^#\s+/, '').trim();
  const descLine = lines.find((l) => /^description\s*:/i.test(l))?.replace(/^description\s*:/i, '').trim();
  const bodyLines = lines
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('---') && !/^[a-zA-Z_]+:/.test(l))
    .slice(0, 2)
    .join(' ');
  return {
    title: h1 || fallbackRel.replace(/\.md$/i, ''),
    summary: (descLine || bodyLines || fallbackRel).slice(0, 180),
  };
}

/**
 * 区域 A：只读扫描默认官方技能文件并计算逐文件 SHA-256，用于向导调用与防覆盖审计。
 */
export function listDefaultSkillsReadonly(): { root: string; files: DefaultSkillFileEntry[] } {
  const root = path.resolve(getDefaultSkillsRoot());
  if (!fs.existsSync(root)) return { root, files: [] };

  const out: DefaultSkillFileEntry[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (['library', 'references', 'adapters', 'styles'].includes(entry.name)) {
          walk(full);
        }
      } else if (entry.name.endsWith('.md')) {
        const rel = path.relative(root, full).split(path.sep).join('/');
        const buf = fs.readFileSync(full);
        const text = buf.toString('utf8');
        const { title, summary } = extractMarkdownTitleAndSummary(text, rel);
        out.push({
          skillId: `default:${rel}`,
          relPath: rel,
          title,
          zone: 'default',
          readonly: true,
          sha256: sha256Buffer(buf),
          bytes: buf.length,
          summary,
        });
      }
    }
  };
  walk(root);
  out.sort((a, b) => (a.relPath === 'SKILL.md' ? -1 : b.relPath === 'SKILL.md' ? 1 : a.relPath.localeCompare(b.relPath)));
  return { root, files: out };
}

function readDefaultSkillExcerpt(relPath: string, maxChars = 1100): string {
  const root = path.resolve(getDefaultSkillsRoot());
  const full = path.resolve(root, relPath);
  if (full !== root && !full.startsWith(root + path.sep)) return '';
  if (!fs.existsSync(full)) return '';
  const text = fs.readFileSync(full, 'utf8').trim();
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n...(已截断)` : text;
}

function registryPath(activeRoot: string): string {
  return path.join(getLearnedSkillsRoot(activeRoot), 'registry.json');
}

function tasksPath(activeRoot: string): string {
  return path.join(getLearnedSkillsRoot(activeRoot), 'tasks.json');
}

export function loadLearnedSkillsRegistry(activeRoot: string): LearnedSkillRegistryFile {
  return readJsonSafe<LearnedSkillRegistryFile>(registryPath(activeRoot), {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    skills: [],
  });
}

function saveLearnedSkillsRegistry(activeRoot: string, reg: LearnedSkillRegistryFile): void {
  const file = registryPath(activeRoot);
  assertPathNotInsideDefaultSkills(file);
  reg.updatedAt = new Date().toISOString();
  atomicWriteJson(file, reg);
}

export function loadSkillLearningTasks(activeRoot: string): SkillLearningTasksFile {
  return readJsonSafe<SkillLearningTasksFile>(tasksPath(activeRoot), {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    tasks: [],
  });
}

function saveSkillLearningTasks(activeRoot: string, data: SkillLearningTasksFile): void {
  const file = tasksPath(activeRoot);
  assertPathNotInsideDefaultSkills(file);
  data.updatedAt = new Date().toISOString();
  atomicWriteJson(file, data);
}

function renderLearnedSkillMarkdown(skill: LearnedSkillRecord): string {
  return [
    `---`,
    `skillId: ${skill.skillId}`,
    `slug: ${skill.slug}`,
    `zone: learned`,
    `category: ${skill.category}`,
    `version: v${skill.currentVersion}`,
    `status: ${skill.status}`,
    `qualityScore: ${skill.qualityScore}`,
    `updatedAt: ${skill.updatedAt}`,
    `---`,
    ``,
    `# ${skill.name}（学习技能 v${skill.currentVersion}）`,
    ``,
    `> 分类：${skill.category} ｜ 质量评分：${skill.qualityScore}/100 ｜ 已调用：${skill.usageCount} 次`,
    ``,
    `## 核心方法论`,
    skill.summary,
    ``,
    `## 适用条件`,
    ...skill.applicableConditions.map((c) => `- ${c}`),
    ``,
    `## 执行步骤`,
    ...skill.executionMethod.map((s, i) => `${i + 1}. ${s}`),
    ``,
    `## 避坑与禁忌`,
    ...skill.antiPatterns.map((a) => `- ${a}`),
    ``,
    `## 来源作品记录（仅提炼方法，严禁照搬原剧情人物）`,
    ...skill.sources.map((src) => `- [${src.itemId}] ${src.itemTitle}（${src.extractedAt}）：${src.evidenceSummary}`),
    ``,
  ].join('\n');
}

function persistLearnedSkillArtifacts(activeRoot: string, skill: LearnedSkillRecord, versionSnap: LearnedSkillVersionSnapshot): void {
  const skillDir = path.join(getLearnedSkillsRoot(activeRoot), 'skills', skill.skillId);
  assertPathNotInsideDefaultSkills(skillDir);
  fs.mkdirSync(skillDir, { recursive: true });
  atomicWriteJson(path.join(skillDir, `v${versionSnap.version}.json`), versionSnap);
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), renderLearnedSkillMarkdown(skill), 'utf8');
}

function normalizeCategory(raw: unknown): LearnedSkillCategory {
  const s = String(raw || '').trim();
  const found = LEARNED_SKILL_CATEGORIES.find((c) => c === s || s.includes(c) || c.includes(s));
  return found || '通用导演方法';
}

function slugifySkillName(category: string, name: string): string {
  const hash = sha256Text(`${category}:${name}`).slice(0, 8);
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return ascii ? `learned-${ascii}-${hash}` : `learned-skill-${hash}`;
}

export function computeItemLearningFingerprint(item: LearnableReverseItemInput): string {
  const payload = {
    id: item.id,
    styleTag: item.styleTag || '',
    formula: item.reusableFormula || null,
    dimensions: (item.dimensions || []).map((d) => `${d.dimension}:${d.extracted}:${d.directorIntent}`),
    breakdown: item.deepAnalysis?.breakdown || null,
    dramaUnderstanding: (item.deepAnalysis?.dramaUnderstanding || []).map((u) => `${u.id}:${u.observedFact}:${u.inference}`),
    story: item.directorGraph?.story || null,
    shotStructure: (item.shots || []).map((s) => `${s.clipId || s.shotId}|${s.cameraAndLight || ''}|${s.continuityNote || ''}`),
  };
  return sha256Text(JSON.stringify(payload));
}

function buildItemEvidenceSummaryForLearning(item: LearnableReverseItemInput): string {
  const lines: string[] = [];
  lines.push(`【来源作品 ID】${item.id}`);
  lines.push(`【作品风格】${item.styleTag || '未标注'}`);
  if (item.reusableFormula?.name) {
    lines.push(`【已提炼公式】${item.reusableFormula.name} — ${item.reusableFormula.summary || ''}`);
  }
  if (item.reusableFormula?.beats?.length) {
    lines.push(`【叙事节拍】${item.reusableFormula.beats.join(' → ')}`);
  }
  if (item.reusableFormula?.antiDriftRules?.length) {
    lines.push(`【防漂移规则】${item.reusableFormula.antiDriftRules.join('；')}`);
  }
  if (item.directorGraph?.story) {
    const st = item.directorGraph.story;
    if (st.openingHookReason) lines.push(`【开场吸引原因】${st.openingHookReason}`);
    if (st.suspenseAndTwists) lines.push(`【悬念与反转机制】${st.suspenseAndTwists}`);
    if (st.emotionArc) lines.push(`【情绪递进】${st.emotionArc}`);
    if (st.endingRetentionReason) lines.push(`【结尾留存机制】${st.endingRetentionReason}`);
  }
  if (item.deepAnalysis?.breakdown) {
    const bd = item.deepAnalysis.breakdown as Record<string, string | undefined>;
    const keys: [string, string][] = [
      ['storyStructure', '故事结构'],
      ['openingHook', '开头钩子'],
      ['conflictDesign', '冲突设计'],
      ['twistAndSuspense', '悬念与反转'],
      ['shotPacing', '镜头节奏'],
      ['actingAndAction', '表演动作'],
      ['dialogueAndAudio', '对白声音'],
      ['endingDesign', '结尾设计'],
    ];
    for (const [k, label] of keys) {
      if (bd[k]) lines.push(`【${label}】${bd[k]}`);
    }
  }
  if (item.dimensions?.length) {
    lines.push(
      `【拉片九维】\n${item.dimensions
        .slice(0, 9)
        .map((d) => `- ${d.dimension}：${d.extracted}（导演意图：${d.directorIntent}）`)
        .join('\n')}`,
    );
  }
  if (item.shots?.length) {
    lines.push(
      `【镜头技法结构】\n${item.shots
        .slice(0, 8)
        .map(
          (s) =>
            `- [${s.clipId || s.shotId}] ${s.generationModeLabel || ''} | 景别光影：${s.cameraAndLight || ''} | 衔接：${s.continuityNote || ''}`,
        )
        .join('\n')}`,
    );
  }
  return lines.join('\n');
}

const runningTaskIds = new Set<string>();

/**
 * 异常恢复：服务启动或巡检时，将异常中断在 running 状态的学习任务恢复为 pending，绝不伪装成已完成。
 */
export function recoverInterruptedLearningTasks(activeRoot: string): number {
  const store = loadSkillLearningTasks(activeRoot);
  let recovered = 0;
  for (const t of store.tasks) {
    if (t.status === 'running' && !runningTaskIds.has(t.taskId)) {
      t.status = 'pending';
      t.error = '上次后台学习因服务重启中断，已自动恢复为待处理状态。';
      t.updatedAt = new Date().toISOString();
      recovered += 1;
    }
  }
  if (recovered > 0) saveSkillLearningTasks(activeRoot, store);
  return recovered;
}

/**
 * 创建后台学习任务，默认异步在后台执行，绝不阻塞前台反推与改编流程。
 */
export function enqueueSkillLearningForItem(
  activeRoot: string,
  item: LearnableReverseItemInput,
  opts?: {
    trigger?: 'auto_after_reverse' | 'manual' | 'retry';
    force?: boolean;
    autoStartBackground?: boolean;
  },
): { task: SkillLearningTask; deduplicated: boolean } {
  const fingerprint = computeItemLearningFingerprint(item);
  const store = loadSkillLearningTasks(activeRoot);

  if (!opts?.force) {
    const existingSame = store.tasks.find(
      (t) =>
        t.itemId === item.id &&
        t.inputFingerprint === fingerprint &&
        (t.status === 'completed' || t.status === 'running' || t.status === 'pending'),
    );
    if (existingSame) {
      return { task: existingSame, deduplicated: true };
    }
  }

  const now = new Date().toISOString();
  const task: SkillLearningTask = {
    taskId: `learn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    itemId: item.id,
    itemTitle: item.title,
    trigger: opts?.trigger || 'auto_after_reverse',
    status: 'pending',
    attempts: 0,
    inputFingerprint: fingerprint,
    createdSkillIds: [],
    updatedSkillIds: [],
    skippedDuplicates: [],
    resultSummary: '已入队等待后台提炼可复用导演技能',
    createdAt: now,
    updatedAt: now,
  };

  store.tasks = [task, ...store.tasks].slice(0, 200);
  saveSkillLearningTasks(activeRoot, store);

  if (opts?.autoStartBackground !== false) {
    setTimeout(() => {
      void executeSkillLearningTask(activeRoot, task.taskId, item).catch(() => {
        // 失败状态已持久化到 tasks.json，绝不吞掉或伪装成功
      });
    }, 30);
  }

  return { task, deduplicated: false };
}

interface RawExtractedSkillDecision {
  decision: 'create_new' | 'new_version' | 'supplement' | 'skip_duplicate';
  targetSkillId?: string;
  name: string;
  category: string;
  summary: string;
  applicableConditions: string[];
  executionMethod: string[];
  antiPatterns: string[];
  qualityScore: number;
  evidenceSummary: string;
  changeNote?: string;
  skipReason?: string;
}

/**
 * 真正调用 AI 模型从反推结果中提炼通用、可复用的导演技能，并与现有学习技能比对决定新建/升版/补充/去重。
 * 严格遵守：
 * 1) 绝不写入或修改默认技能区（skills/short-drama-director/）。
 * 2) 若模型调用失败或证据不足，明确标记任务为 failed，绝不伪装为已完成。
 */
export async function executeSkillLearningTask(
  activeRoot: string,
  taskId: string,
  item: LearnableReverseItemInput,
  opts?: { simulateFailureError?: string },
): Promise<{
  task: SkillLearningTask;
  createdSkills: LearnedSkillRecord[];
  updatedSkills: LearnedSkillRecord[];
}> {
  const store = loadSkillLearningTasks(activeRoot);
  const task = store.tasks.find((t) => t.taskId === taskId);
  if (!task) throw new Error(`未找到技能学习任务：${taskId}`);
  if (runningTaskIds.has(taskId)) {
    throw new Error(`技能学习任务 ${taskId} 正在执行中，请勿重复并发触发`);
  }

  runningTaskIds.add(taskId);
  task.status = 'running';
  task.attempts += 1;
  task.error = undefined;
  task.updatedAt = new Date().toISOString();
  saveSkillLearningTasks(activeRoot, store);

  try {
    if (opts?.simulateFailureError) {
      throw new Error(opts.simulateFailureError);
    }

    const evidenceText = buildItemEvidenceSummaryForLearning(item);
    if (evidenceText.trim().length < 60) {
      throw new Error('反推作品有效分析素材不足，无法提炼可靠的学习技能');
    }

    const reg = loadLearnedSkillsRegistry(activeRoot);
    const existingLearnedCatalog =
      reg.skills.length > 0
        ? reg.skills
            .map(
              (s) =>
                `- skillId=${s.skillId} | 名称=${s.name} | 分类=${s.category} | 当前版本=v${s.currentVersion} | 状态=${s.status} | 摘要=${s.summary} | 适用=${s.applicableConditions.join('、')}`,
            )
            .join('\n')
        : '（当前学习技能库为空，请提炼 2–3 条最具复用价值的通用导演方法技能）';

    const systemInstruction = `你是 AIstudio 的【全局导演技能提炼引擎】。
你的职责是从单部反推作品的真实分析材料中，提炼**可跨作品复用的通用导演方法论**，写入「学习技能区」。

【铁律（必须严格遵守）】
1. **只提炼方法，严禁照搬原作品具体剧情、人名或具体台词！**
   - 错误示范：“让男主开雪夜出租车对前任说但得加钱”
   - 正确示范：“封闭移动空间+冷暖双色温回忆闪回+职业行话双关金句破防结构”
   - 技能描述、适用条件、执行步骤中不得把原作品具体人物名、特定台词原句当作通用规则写进去。
2. **证据必须真实来自提供的反推材料**，不得凭空杜撰原作品不存在的技法。
3. **与已有学习技能比对**：
   - 若现有学习技能库中已有高度相似主题的技能：
     - 有新角度/新技法深化 → 选 "new_version" 并填准确 targetSkillId（建立新版本，保留旧版可回退）
     - 仅补充适用场景或案例证据 → 选 "supplement" 并填准确 targetSkillId
     - 完全重复无新增价值 → 选 "skip_duplicate" 并说明 skipReason
   - 若属于新方法 → 选 "create_new"
4. **每次提炼 2–3 条最精华、高复用价值的技能**，category 必须从以下 16 个分类中精确选择：
   ${LEARNED_SKILL_CATEGORIES.join('、')}
5. **只允许操作学习技能区，严禁修改默认官方技能。**
6. 严格输出纯 JSON 对象，不要包含 markdown 代码围栏。`;

    const prompt = `【本次反推作品真实分析材料（唯一提炼依据）】
${evidenceText}

【当前全局学习技能库（共 ${reg.skills.length} 条，用于相似性比对与版本演进）】
${existingLearnedCatalog}

请输出纯 JSON：
{
  "overallSummary": "1句话总结从本作品提炼出的通用导演方法",
  "skills": [
    {
      "decision": "create_new | new_version | supplement | skip_duplicate",
      "targetSkillId": "仅当 decision 为 new_version / supplement / skip_duplicate 时填写上方已有 skillId，否则留空字符串",
      "name": "通用方法技能名称（8-22字，不含原作品人名和具体台词）",
      "category": "必须从16个标准分类中选一个",
      "summary": "2句话讲清该导演方法的核心原理与效果（去剧情化、可复用）",
      "applicableConditions": ["适用题材/场景条件1", "适用条件2", "适用条件3"],
      "executionMethod": ["具体可执行步骤1", "步骤2", "步骤3"],
      "antiPatterns": ["常见误区/避坑点1", "避坑点2"],
      "qualityScore": 85,
      "evidenceSummary": "说明本作品哪一处真实观察结构支撑了该方法的提炼（1句话）",
      "changeNote": "若是新建/升版/补充，写明本版本新增了什么方法价值",
      "skipReason": "若为 skip_duplicate 写明原因，否则留空"
    }
  ]
}`;

    const aiRes = await callStudioTextAI({
      activeRoot,
      systemInstruction,
      prompt,
      jsonMode: true,
    });

    const parsed = JSON.parse(aiRes.text || '{}') as {
      overallSummary?: string;
      skills?: RawExtractedSkillDecision[];
    };

    const rawList = Array.isArray(parsed.skills) ? parsed.skills : [];
    if (rawList.length === 0) {
      throw new Error('模型未返回有效的可复用技能提炼结果');
    }

    const now = new Date().toISOString();
    const createdSkills: LearnedSkillRecord[] = [];
    const updatedSkills: LearnedSkillRecord[] = [];
    const skippedDuplicates: string[] = [];

    for (const raw of rawList.slice(0, 4)) {
      if (!raw || typeof raw.name !== 'string' || !raw.name.trim()) continue;
      const decision = raw.decision || 'create_new';
      const category = normalizeCategory(raw.category);
      const name = raw.name.trim().slice(0, 40);
      const summary = String(raw.summary || '').trim();
      const applicableConditions = (Array.isArray(raw.applicableConditions) ? raw.applicableConditions : [])
        .map((x) => String(x || '').trim())
        .filter(Boolean)
        .slice(0, 6);
      const executionMethod = (Array.isArray(raw.executionMethod) ? raw.executionMethod : [])
        .map((x) => String(x || '').trim())
        .filter(Boolean)
        .slice(0, 8);
      const antiPatterns = (Array.isArray(raw.antiPatterns) ? raw.antiPatterns : [])
        .map((x) => String(x || '').trim())
        .filter(Boolean)
        .slice(0, 6);
      const qualityScore = Math.max(50, Math.min(100, Math.round(Number(raw.qualityScore || 82))));
      const evidenceSummary = String(raw.evidenceSummary || '').trim() || `提炼自作品 ${item.id} 的真实反推分析`;

      if (decision === 'skip_duplicate') {
        skippedDuplicates.push(`${name}${raw.skipReason ? `（${raw.skipReason}）` : ''}`);
        continue;
      }

      // 安全护栏：若目标 ID 误指向默认技能，强制拦截！
      if (raw.targetSkillId && String(raw.targetSkillId).startsWith('default:')) {
        throw new DefaultSkillImmutableError(`拦截：学习引擎试图修改默认技能 ${raw.targetSkillId}`);
      }

      const existingTarget =
        (raw.targetSkillId ? reg.skills.find((s) => s.skillId === raw.targetSkillId) : undefined) ||
        reg.skills.find((s) => s.name === name && s.category === category);

      if (existingTarget && (decision === 'new_version' || decision === 'supplement' || existingTarget.name === name)) {
        const nextVer = existingTarget.currentVersion + 1;
        const mergedConditions = Array.from(new Set([...existingTarget.applicableConditions, ...applicableConditions])).slice(0, 8);
        const mergedMethod =
          decision === 'supplement'
            ? Array.from(new Set([...existingTarget.executionMethod, ...executionMethod])).slice(0, 10)
            : executionMethod.length > 0
              ? executionMethod
              : existingTarget.executionMethod;
        const mergedAnti = Array.from(new Set([...existingTarget.antiPatterns, ...antiPatterns])).slice(0, 8);

        const verSnap: LearnedSkillVersionSnapshot = {
          version: nextVer,
          createdAt: now,
          changeType: decision === 'supplement' ? 'supplemented' : 'new_version',
          changeNote: String(raw.changeNote || '').trim() || `融合作品《${item.title}》的实战方法升级至 v${nextVer}`,
          name: decision === 'new_version' ? name : existingTarget.name,
          category,
          summary: summary || existingTarget.summary,
          applicableConditions: mergedConditions,
          executionMethod: mergedMethod,
          antiPatterns: mergedAnti,
          qualityScore: Math.round((existingTarget.qualityScore + qualityScore) / 2),
          sourceItemId: item.id,
          sourceItemTitle: item.title,
        };

        existingTarget.currentVersion = nextVer;
        existingTarget.name = verSnap.name;
        existingTarget.category = verSnap.category;
        existingTarget.summary = verSnap.summary;
        existingTarget.applicableConditions = verSnap.applicableConditions;
        existingTarget.executionMethod = verSnap.executionMethod;
        existingTarget.antiPatterns = verSnap.antiPatterns;
        existingTarget.qualityScore = verSnap.qualityScore;
        existingTarget.updatedAt = now;
        if (!existingTarget.sources.some((s) => s.itemId === item.id)) {
          existingTarget.sources.push({
            itemId: item.id,
            itemTitle: item.title,
            extractedAt: now,
            evidenceSummary,
          });
        }
        existingTarget.versions.push(verSnap);

        persistLearnedSkillArtifacts(activeRoot, existingTarget, verSnap);
        updatedSkills.push(existingTarget);
      } else {
        const slug = slugifySkillName(category, name);
        const skillId = `lsk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const verSnap: LearnedSkillVersionSnapshot = {
          version: 1,
          createdAt: now,
          changeType: 'created',
          changeNote: String(raw.changeNote || '').trim() || `首次从作品《${item.title}》提炼创建`,
          name,
          category,
          summary: summary || evidenceSummary,
          applicableConditions: applicableConditions.length > 0 ? applicableConditions : ['短视频强节奏剧情创作'],
          executionMethod: executionMethod.length > 0 ? executionMethod : ['结合当前作品事实按节拍执行'],
          antiPatterns: antiPatterns.length > 0 ? antiPatterns : ['切忌脱离当前作品设定照搬他作剧情'],
          qualityScore,
          sourceItemId: item.id,
          sourceItemTitle: item.title,
        };

        const rec: LearnedSkillRecord = {
          skillId,
          slug,
          zone: 'learned',
          name: verSnap.name,
          category: verSnap.category,
          status: 'active',
          currentVersion: 1,
          summary: verSnap.summary,
          applicableConditions: verSnap.applicableConditions,
          executionMethod: verSnap.executionMethod,
          antiPatterns: verSnap.antiPatterns,
          qualityScore: verSnap.qualityScore,
          usageCount: 0,
          sources: [
            {
              itemId: item.id,
              itemTitle: item.title,
              extractedAt: now,
              evidenceSummary,
            },
          ],
          versions: [verSnap],
          createdAt: now,
          updatedAt: now,
        };

        reg.skills.unshift(rec);
        persistLearnedSkillArtifacts(activeRoot, rec, verSnap);
        createdSkills.push(rec);
      }
    }

    saveLearnedSkillsRegistry(activeRoot, reg);

    const latestStore = loadSkillLearningTasks(activeRoot);
    const t = latestStore.tasks.find((x) => x.taskId === taskId) || task;
    t.status = 'completed';
    t.createdSkillIds = createdSkills.map((s) => s.skillId);
    t.updatedSkillIds = updatedSkills.map((s) => s.skillId);
    t.skippedDuplicates = skippedDuplicates;
    t.engine = aiRes.engine;
    t.resultSummary =
      String(parsed.overallSummary || '').trim() ||
      `新增 ${createdSkills.length} 条、升版/补充 ${updatedSkills.length} 条、跳过重复 ${skippedDuplicates.length} 条学习技能`;
    t.updatedAt = now;
    t.completedAt = now;
    saveSkillLearningTasks(activeRoot, latestStore);

    return { task: t, createdSkills, updatedSkills };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err || '后台技能学习失败');
    const latestStore = loadSkillLearningTasks(activeRoot);
    const t = latestStore.tasks.find((x) => x.taskId === taskId) || task;
    t.status = 'failed';
    t.error = errMsg;
    t.resultSummary = `学习失败（已保留待重试状态）：${errMsg.slice(0, 120)}`;
    t.updatedAt = new Date().toISOString();
    saveSkillLearningTasks(activeRoot, latestStore);
    throw err;
  } finally {
    runningTaskIds.delete(taskId);
  }
}

export function setLearnedSkillStatus(
  activeRoot: string,
  skillId: string,
  status: 'active' | 'disabled',
): LearnedSkillRecord {
  if (skillId.startsWith('default:')) {
    throw new DefaultSkillImmutableError('默认技能不可停用或修改');
  }
  const reg = loadLearnedSkillsRegistry(activeRoot);
  const skill = reg.skills.find((s) => s.skillId === skillId);
  if (!skill) throw new Error(`未找到学习技能：${skillId}`);
  skill.status = status;
  skill.updatedAt = new Date().toISOString();
  saveLearnedSkillsRegistry(activeRoot, reg);
  const latestSnap = skill.versions[skill.versions.length - 1];
  if (latestSnap) persistLearnedSkillArtifacts(activeRoot, skill, latestSnap);
  return skill;
}

export function rollbackLearnedSkillVersion(
  activeRoot: string,
  skillId: string,
  targetVersion: number,
): LearnedSkillRecord {
  if (skillId.startsWith('default:')) {
    throw new DefaultSkillImmutableError('默认技能不可修改或回退');
  }
  const reg = loadLearnedSkillsRegistry(activeRoot);
  const skill = reg.skills.find((s) => s.skillId === skillId);
  if (!skill) throw new Error(`未找到学习技能：${skillId}`);

  const target = skill.versions.find((v) => v.version === targetVersion);
  if (!target) throw new Error(`学习技能 ${skill.name} 不存在版本 v${targetVersion}`);

  const now = new Date().toISOString();
  const nextVer = skill.currentVersion + 1;
  const rollbackSnap: LearnedSkillVersionSnapshot = {
    ...target,
    version: nextVer,
    createdAt: now,
    changeType: 'rollback',
    changeNote: `从 v${skill.currentVersion} 回退恢复至 v${targetVersion} 的方法内容`,
  };

  skill.currentVersion = nextVer;
  skill.name = rollbackSnap.name;
  skill.category = rollbackSnap.category;
  skill.summary = rollbackSnap.summary;
  skill.applicableConditions = [...rollbackSnap.applicableConditions];
  skill.executionMethod = [...rollbackSnap.executionMethod];
  skill.antiPatterns = [...rollbackSnap.antiPatterns];
  skill.qualityScore = rollbackSnap.qualityScore;
  skill.updatedAt = now;
  skill.versions.push(rollbackSnap);

  saveLearnedSkillsRegistry(activeRoot, reg);
  persistLearnedSkillArtifacts(activeRoot, skill, rollbackSnap);
  return skill;
}

export function getSkillLearningOverview(activeRoot: string): SkillLearningOverview {
  recoverInterruptedLearningTasks(activeRoot);
  const def = listDefaultSkillsReadonly();
  const reg = loadLearnedSkillsRegistry(activeRoot);
  const tasksFile = loadSkillLearningTasks(activeRoot);
  const tasks = tasksFile.tasks || [];

  return {
    defaultSkillsRoot: def.root,
    defaultSkillsCount: def.files.length,
    defaultSkillsReadonly: true,
    defaultSkills: def.files,
    learnedSkillsRoot: getLearnedSkillsRoot(activeRoot),
    learnedSkillsCount: reg.skills.length,
    activeLearnedSkillsCount: reg.skills.filter((s) => s.status === 'active').length,
    learnedSkills: reg.skills,
    recentTasks: tasks.slice(0, 30),
    taskStats: {
      pending: tasks.filter((t) => t.status === 'pending').length,
      running: tasks.filter((t) => t.status === 'running').length,
      completed: tasks.filter((t) => t.status === 'completed').length,
      failed: tasks.filter((t) => t.status === 'failed').length,
    },
  };
}

/**
 * 技能路由与上下文装配：
 * - 从「默认技能（只读）」和「已启用的学习技能」中按用户需求与作品类型挑选最相关的通用导演方法；
 * - 明确隔离「方法论」与「当前作品事实」，严禁将任何来源作品的具体人物与剧情混入当前作品。
 */
export function selectSkillsForDirectorTask(
  activeRoot: string,
  params: {
    currentItemId: string;
    userRequest: string;
    styleTag?: string;
    incrementUsage?: boolean;
  },
): {
  selectedSkills: SelectedSkillRef[];
  methodologyPromptBlock: string;
} {
  const query = `${params.userRequest || ''} ${params.styleTag || ''}`.toLowerCase();
  const selectedSkills: SelectedSkillRef[] = [];
  const promptSections: string[] = [];

  // 1) 从默认官方技能库（只读）匹配 1–2 个核心规范文件
  const def = listDefaultSkillsReadonly();
  const defaultScore = (f: DefaultSkillFileEntry): { score: number; reason: string } => {
    const p = f.relPath.toLowerCase();
    if (p === 'references/director-craft.md') return { score: 6, reason: '默认导演镜头与一致性规范' };
    if (/开头|悬念|反转|剧情|故事|冲突|结尾/.test(query) && p === 'references/story-craft.md') {
      return { score: 10, reason: '默认故事结构、悬念与节奏规范' };
    }
    if (/情绪|情感|哭|表情|表演|眼神/.test(query) && p === 'library/emotional-performance.md') {
      return { score: 9, reason: '默认克制表演与微表情技法库' };
    }
    if (/豆包|即梦|提示词|男主|女主|服装|造型|外貌|场景/.test(query) && p === 'adapters/doubao-creative-video.md') {
      return { score: 9, reason: '默认豆包/即梦生图与视频提示词适配规范' };
    }
    if (/豆包|seedance|视频|提示词/.test(query) && p === 'styles/seedance-craft-core.md') {
      return { score: 8, reason: '默认 Seedance 镜头提示词白描规范' };
    }
    if (/动作|打斗|特效/.test(query) && p === 'library/action-vfx.md') {
      return { score: 8, reason: '默认动作与特效镜头技法库' };
    }
    return { score: p === 'SKILL.md' ? 3 : 1, reason: '默认导演总控方法论' };
  };

  const pickedDefaults = def.files
    .map((f) => ({ file: f, ...defaultScore(f) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 2);

  for (const d of pickedDefaults) {
    selectedSkills.push({
      zone: 'default',
      skillId: d.file.skillId,
      name: d.file.title,
      category: '默认官方技能',
      reason: d.reason,
    });
    const excerpt = readDefaultSkillExcerpt(d.file.relPath, 800);
    if (excerpt) {
      promptSections.push(`- [默认技能·只读] ${d.file.title}（${d.reason}）：\n${excerpt}`);
    }
  }

  // 2) 从全局学习技能库（仅 status === 'active'）匹配 1–3 个最相关通用方法技能
  const reg = loadLearnedSkillsRegistry(activeRoot);
  const activeLearned = reg.skills.filter((s) => s.status === 'active');

  const categoryKeywords: Record<string, RegExp> = {
    故事结构: /故事|结构|节奏|剧情/,
    爆款开场设计: /开头|开场|前3秒|钩子|吸引/,
    悬念设置: /悬念|神秘|钩子|疑问|好奇/,
    人物塑造: /男主|女主|人物|角色|年龄|外貌|服装|工装|造型|人设/,
    人物关系设计: /关系|互动|对手戏|前任|父子|夫妻|情侣/,
    情绪递进: /情绪|氛围|压抑|爆发|克制|虐|暖/,
    冲突设计: /冲突|矛盾|争吵|对峙/,
    剧情反转: /反转|意外|惊喜|颠覆/,
    镜头语言: /镜头|景别|特写|运镜|推拉|构图/,
    摄影机调度: /摄影|机位|角度|过肩|倒影|后视镜/,
    场景调度: /场景|空间|光线|道具|位置/,
    视觉风格: /画风|风格|色调|质感|写实|动画/,
    对白设计: /台词|对白|金句|旁白/,
    声音设计: /声音|音效|配乐|bgm|环境音/,
    结尾设计: /结尾|结局|收尾|留白|闭环/,
  };

  const scoredLearned = activeLearned
    .map((s) => {
      let score = Math.round(s.qualityScore / 25); // 2-4 base score
      const kw = categoryKeywords[s.category];
      if (kw && kw.test(query)) score += 10;
      const haystack = `${s.name} ${s.summary} ${s.applicableConditions.join(' ')}`.toLowerCase();
      for (const token of query.split(/[\s，。！？、；：,.;:]+/).filter((x) => x.length >= 2)) {
        if (haystack.includes(token)) score += 3;
      }
      // 跨作品共享加权：鼓励其他作品提炼的通用方法在当前作品中作为方法论复用
      const hasCrossWorkSource = s.sources.some((src) => src.itemId !== params.currentItemId);
      if (hasCrossWorkSource) score += 2;
      return {
        skill: s,
        score,
        reason:
          kw && kw.test(query)
            ? `命中分类「${s.category}」（学习技能 v${s.currentVersion}）`
            : `全局可复用导演方法（${s.category} · v${s.currentVersion}）`,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  let registryDirty = false;
  for (const item of scoredLearned) {
    const s = item.skill;
    selectedSkills.push({
      zone: 'learned',
      skillId: s.skillId,
      name: s.name,
      category: s.category,
      version: s.currentVersion,
      reason: item.reason,
      sourceItemIds: s.sources.map((src) => src.itemId),
    });
    promptSections.push(
      `- [学习技能 v${s.currentVersion}·${s.category}] ${s.name}：${s.summary}\n  适用条件：${s.applicableConditions.join('；')}\n  执行要点：${s.executionMethod.join('；')}\n  避坑：${s.antiPatterns.join('；')}`,
    );
    if (params.incrementUsage) {
      s.usageCount += 1;
      registryDirty = true;
    }
  }

  if (registryDirty) {
    saveLearnedSkillsRegistry(activeRoot, reg);
  }

  const methodologyPromptBlock =
    promptSections.length > 0
      ? `【全局通用导演方法论（仅提供创作方法，严禁将任何来源作品的人物、场景或剧情当成当前作品事实）】\n${promptSections.join('\n')}`
      : '【全局通用导演方法论】当前暂无额外技能注入，严格依据当前作品事实执行最小化精准改编。';

  return { selectedSkills, methodologyPromptBlock };
}
