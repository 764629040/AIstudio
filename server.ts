import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import chokidar, { type FSWatcher } from 'chokidar';
import multer from 'multer';
import {
  STAGE_ADVISOR_SPECS,
  buildGlobalContextForAdvisor,
  buildStepSkillHardRules,
  callStudioImageAI,
  callStudioTextAI,
  loadAiChannelConfig,
  saveAiChannelConfig,
  testAiChannelConnection,
  toPublicAiChannelView,
  type AiChannelConfig,
} from './server/ai-channel.ts';
import {
  downloadUnifiedMediaVideo,
  getMediaParserServiceStatus,
  parseMediaLinkUnified,
  stopMediaParserService,
  warmUpMediaParserService,
} from './server/media-parser-service.ts';
import {
  aiAssistReverseLab,
  analyzeVideoIntoReverseLab,
  applyAdaptationProposalForReverseItem,
  applyLocalPromptDraftForReverseItem,
  applyUpdatedShotsToReverseItem,
  assertSafeReverseId,
  attachLocalVideoToReverseParseJob,
  auditReverseShotsConsistency,
  buildOrRefreshDirectorGraphForReverseItem,
  clearDirectorWorkspaceChat,
  clearReverseItemChat,
  confirmPublishKitForCurrentVersion,
  createReverseItemSnapshot,
  CrossWorkContextError,
  DefaultSkillImmutableError,
  deleteIndependentSkill,
  deleteReverseItem,
  diagnoseMediaGenerationChannels,
  duplicateReverseItem,
  generateOriginalAdaptationForReverseItem,
  generatePublishKitForReverseItem,
  generateSingleShotReferenceImage,
  generateSingleShotVideo,
  getBrowserAuthStatus,
  getDirectorWorkspaceForReverseItem,
  getGlobalReviewForReverseItem,
  getIndependentSkillContent,
  getReverseItem,
  getReverseLinkParseJob,
  getReverseStorageStatus,
  getShotMediaStatesForReverseItem,
  getSimilarWorksForReverseItem,
  getSkillLearningOverview,
  inspectReferenceLink,
  listIndependentSkills,
  listLocalPromptDraftsForReverseItem,
  listReverseItems,
  proposeAdaptationForReverseItem,
  proposeLocalPromptForReverseItem,
  PublishKitOverwriteBlockedError,
  recoverInterruptedLearningTasks,
  ReferenceImageStaleError,
  rejectAdaptationProposalForReverseItem,
  rejectLocalPromptDraftForReverseItem,
  remixProjectFromReverseItem,
  restoreOriginalShotsOfReverseItem,
  restoreReverseItemVersion,
  resumeReverseLinkParseJobWithBrowser,
  retrySkillLearningTaskById,
  ReverseAiAnalysisError,
  ReverseLinkBlockedError,
  reverseLabRoot,
  ReverseStorageModeBlockedError,
  rollbackLearnedSkillVersion,
  runGlobalReviewForReverseItem,
  runReverseStorageIntegrityAudit,
  runSimilarWorksForReverseItem,
  saveBrowserAuthConfig,
  saveReverseItemAsIndependentSkill,
  setLearnedSkillStatus,
  ShotGenerationBusyError,
  ShotLockedForGenerationError,
  startReverseLinkParseJob,
  testGenerateReverseShots,
  testGenerateReverseVideos,
  triggerSkillLearningForReverseItem,
  updateGlobalReviewIssueForReverseItem,
  updatePublishKitOfReverseItem,
  updateReverseItemDetails,
} from './server/reverse-lab.ts';
import {
  runDirectorReview,
  loadReviewReport,
  updateReviewFindingStatus,
  getReviewReportWithStaleCheck,
} from './server/reverse-review.ts';
import {
  exportReverseLabBackupZip,
  restoreReverseLabBackupZip,
  ReverseBackupConflictError,
  ReverseBackupVerificationError,
} from './server/reverse-backup.ts';
import {
  GuidedLintBlockedError,
  loadGuidedProjectState,
  runGuidedConfirmScript,
  runGuidedExtractAssets,
  runGuidedGenerateAssetImage,
  runGuidedIdeaStage,
  runGuidedPreferStory,
  runGuidedRefineStories,
  runGuidedReviseScript,
  runGuidedSelectStory,
} from './server/guided-director.ts';
import {
  runL2Analysis,
} from './server/l2/l2-engine.ts';
import {
  listL2Analyses,
  loadL2Analysis,
} from './server/l2/l2-store.ts';
import {
  loadL1Analysis,
  computeL1Fingerprint,
  projectRootFromL2Module,
} from './server/l2/l1-reader.ts';
import { registerBuiltinExecutableSkills } from './server/director/index.ts';
import {
  readLatestReverseSkillRun,
  runReversePlotEventPipeline,
  runReverseSkillPipeline,
} from './server/director/reverse-skill-pipeline.ts';
import { readPlotEventUnderstanding } from './server/director/skills/reverse-plot-event-understanding.skill.ts';
import { buildRegistry } from './server/director/skill-registry.ts';
import {
  KernelError,
  buildWorkContext,
  capabilities as kernelCapabilities,
  extractWorkModel as kernelExtractWorkModel,
  readWorkModel as kernelReadWorkModel,
  readExtractLedger as kernelReadExtractLedger,
} from './server/director/kernel.ts';
import {
  proposeShotRevision,
  applyShotRevision,
  checkShotConsistency,
  reconcileAllApplyingProposals,
} from './server/director/local-shot-director.ts';
import {
  assetTaskScheduler,
  cancelAssetTask,
  enqueueAssetTasks,
  listProjectAssetTasks,
  recoverAssetTasksOnStartup,
  retryAssetTasks,
  type AssetTaskType,
} from './server/asset-task-queue.ts';
import {
  bindVideoToShot,
  buildAndSavePromptPack,
  checkFfmpegEnvironment,
  confirmStoryboard,
  exportFinalCutMp4,
  generateStoryboardFromScript,
  loadShotProductionState,
  saveFinalCutOrder,
  updatePromptPackShot,
  updateSingleShotText,
} from './server/shot-production.ts';

import {
  STEPS,
  PROJECT_DIRS,
  ALLOWED_UPLOAD_DIRS,
  S1_DECISION_QUESTIONS,
  initTemplates,
  initBlankProject,
  initStepStarterFile,
  initCleanImportLedgers,
  nowStr,
} from './server/templates.ts';
import {
  runStepLint,
  pickLatestLogicalUnitFiles,
  type LintReport,
  type S7Protocol,
} from './server/linter.ts';
import {
  classifyImportedFile,
  extractPitchFieldsFromText,
  isSilentArchiveFile,
  mergePitchFieldsIntoCard,
  shouldIgnoreRel,
  stripLeadingFolder,
  type ClassifiedItem,
} from './server/importer.ts';
import {
  enqueueEvolution,
  getEvolutionState,
  resolveEvolutionRoot,
  resolveSkillRoot,
  rollbackEvolution,
} from './server/evolution-core.mjs';

interface ZipArchiveInstance {
  on: (event: 'error', listener: (err: Error) => void) => void;
  pipe: (dest: Response) => void;
  directory: (dirpath: string, destpath: string) => void;
  append: (source: string | Buffer, data: { name: string }) => void;
  finalize: () => Promise<void> | void;
}
type ZipArchiveCtor = new (options?: { zlib?: { level?: number } }) => ZipArchiveInstance;
type ArchiverLegacyFn = (format: 'zip', options?: { zlib?: { level?: number } }) => ZipArchiveInstance;

const require = createRequire(import.meta.url);
const archiverMod = require('archiver') as {
  ZipArchive?: ZipArchiveCtor;
  default?: ArchiverLegacyFn;
} | ArchiverLegacyFn;

function createZipArchive(options?: { zlib?: { level?: number } }): ZipArchiveInstance {
  if (typeof archiverMod === 'function') {
    return archiverMod('zip', options);
  }
  if (archiverMod.ZipArchive) {
    return new archiverMod.ZipArchive(options);
  }
  if (typeof archiverMod.default === 'function') {
    return archiverMod.default('zip', options);
  }
  throw new Error('ZIP 打包引擎初始化失败');
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const PRIMARY_ROOT = '/Volumes/SD/VSCode/豆包/AI 短剧';
const LOCAL_SANDBOX_ROOT = path.resolve(__dirname, 'drama_library');

function resolveInitialRoot(): string {
  if (process.env.DRAMA_ROOT && process.env.DRAMA_ROOT.trim()) {
    return path.resolve(process.env.DRAMA_ROOT.trim());
  }
  if (fs.existsSync(PRIMARY_ROOT)) {
    return PRIMARY_ROOT;
  }
  fs.mkdirSync(LOCAL_SANDBOX_ROOT, { recursive: true });
  return LOCAL_SANDBOX_ROOT;
}

const activeRoot = resolveInitialRoot();

// Pre-seed showcase drama 《雾锁镇雄》 ONLY on first empty boot; never overwrite or recreate after user edits/deletions
function seedDemoDramaIfEmpty() {
  if (path.resolve(activeRoot) !== path.resolve(LOCAL_SANDBOX_ROOT)) return;
  const seedMarker = path.join(activeRoot, '.studio_seeded');
  if (fs.existsSync(seedMarker)) return;
  const existing = fs
    .readdirSync(activeRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'));
  if (existing.length > 0) {
    fs.writeFileSync(seedMarker, nowStr(), 'utf8');
    return;
  }

  const demoName = '《雾锁镇雄》';
  const pDir = path.join(activeRoot, demoName);
  for (const sub of PROJECT_DIRS) {
    fs.mkdirSync(path.join(pDir, sub), { recursive: true });
  }
  const tpl = initTemplates(demoName);
  for (const [rel, body] of Object.entries(tpl)) {
    fs.writeFileSync(path.join(pDir, rel), body, 'utf8');
  }

  // Copy generated studio stills into real local project folders (no JS .jpg import!)
  const seedImages: [string, string][] = [
    ['src/assets/images/ch001_v01_1796448572403.jpg', '02_资产/角色/CH001_陈九_v01.jpg'],
    ['src/assets/images/ch001_v02_1796448575981.jpg', '02_资产/角色/CH001_陈九_v02.jpg'],
    ['src/assets/images/scn001_v01_1796448574737.jpg', '02_资产/场景/SCN001_雨夜破祠堂_v01.jpg'],
    ['src/assets/images/shot_k01_v01_1796448575351.jpg', '03_分镜/图/ep01_s01_k01_v01.jpg'],
    ['src/assets/images/shot_k03_v01_1796448577085.jpg', '03_分镜/图/ep01_s01_k03_v01.jpg'],
  ];
  for (const [srcRel, destRel] of seedImages) {
    const srcFull = path.resolve(__dirname, srcRel);
    const destFull = path.join(pDir, destRel);
    if (fs.existsSync(srcFull)) {
      fs.mkdirSync(path.dirname(destFull), { recursive: true });
      fs.copyFileSync(srcFull, destFull);
    }
  }

  const ts = nowStr();
  fs.writeFileSync(
    path.join(pDir, '.pipeline/state.json'),
    JSON.stringify(
      {
        dramaName: demoName,
        currentStep: 'S4',
        stars: {
          CH001_陈九: {
            rel: '02_资产/角色/CH001_陈九_v02.jpg',
            adoptedAt: ts,
            stepId: 'S4',
          },
          SCN001_雨夜破祠堂: {
            rel: '02_资产/场景/SCN001_雨夜破祠堂_v01.jpg',
            adoptedAt: ts,
            stepId: 'S4',
          },
          ep01_s01_k01: {
            rel: '03_分镜/图/ep01_s01_k01_v01.jpg',
            adoptedAt: ts,
            stepId: 'S6',
          },
        },
        stepGates: {
          S1: 'PASS',
          S2: 'PASS',
          S3: 'PASS',
        },
      },
      null,
      2,
    ),
    'utf8',
  );

  fs.writeFileSync(
    path.join(pDir, '.pipeline/inbox.json'),
    JSON.stringify(
      {
        tasks: [
          {
            id: 'task_demo_001',
            created_at: new Date().toISOString(),
            step: 'S4',
            action: 'request_generate',
            target: { file: '02_资产/角色/' },
            payload: {
              instruction: 'CH001 陈九 v02 领口磨损感已确认，请补充侧面半身视图用于 S6 侧脸镜绑定。',
            },
            status: 'pending',
          },
        ],
      },
      null,
      2,
    ),
    'utf8',
  );

  fs.writeFileSync(
    path.join(pDir, '.pipeline/outbox.json'),
    JSON.stringify(
      {
        status: 'idle',
        message: '已就绪，监听 .pipeline/inbox.json 等待谷歌反重力或 AI 试跑指令',
        updatedAt: ts,
      },
      null,
      2,
    ),
    'utf8',
  );

  fs.appendFileSync(
    path.join(pDir, '00_立项/画布板.md'),
    `| ${ts} | CH001_陈九 ★ | 02_资产/角色/CH001_陈九_v02.jpg | 已同步 | S5/S6 引用镜待复审 |\n| ${ts} | SCN001_雨夜破祠堂 ★ | 02_资产/场景/SCN001_雨夜破祠堂_v01.jpg | 已同步 | S5/S6 引用镜待复审 |\n`,
    'utf8',
  );
  fs.appendFileSync(
    path.join(pDir, '00_立项/审核记录.md'),
    `| ${ts} | S1 | A1–A7 | PASS | 00_立项/立项卡_v01.md | - | - | - | 17 字段齐备，人工放行 | 已放行 |\n| ${ts} | S2 | B1–B8 | PASS | 01_剧本/故事骨架_v01.md | - | - | - | 三门槛与三段结构齐备 | 已放行 |\n| ${ts} | S3 | C1–C12 | PASS | 01_剧本/ep01_剧本_v01.md | - | - | - | 配音稿均 ≤15 字且无情绪词 | 已放行 |\n`,
    'utf8',
  );
  fs.writeFileSync(seedMarker, ts, 'utf8');
}

seedDemoDramaIfEmpty();
try {
  recoverInterruptedLearningTasks(activeRoot);
} catch {
  // ignore non-fatal startup recovery warning
}
try {
  const rec = reconcileAllApplyingProposals(activeRoot);
  if (rec.reconciledApplied > 0 || rec.rolledBackPending > 0 || rec.needsRecovery.length > 0) {
    console.log(
      `[local-director] 启动恢复对账：补记 applied ${rec.reconciledApplied}，回滚 pending ${rec.rolledBackPending}，待人工恢复 ${rec.needsRecovery.length}`,
    );
  }
} catch {
  // 启动恢复对账失败不阻塞服务启动
}

// ---------- 安全路径与文件工具 ----------
function safeProjectPath(projectName: string, ...subPaths: string[]): string {
  const cleanProj = path.basename(projectName);
  if (!cleanProj || cleanProj === '.' || cleanProj === '..' || cleanProj.includes('/') || cleanProj.includes('\\')) {
    throw new Error('非法剧目名称');
  }
  const rootAbs = path.resolve(activeRoot);
  const projectAbs = path.resolve(rootAbs, cleanProj);
  if (!projectAbs.startsWith(rootAbs + path.sep)) {
    throw new Error('非法路径越界');
  }
  if (subPaths.length === 0) return projectAbs;
  const fullAbs = path.resolve(projectAbs, ...subPaths);
  if (fullAbs !== projectAbs && !fullAbs.startsWith(projectAbs + path.sep)) {
    throw new Error('非法子路径越界');
  }
  return fullAbs;
}

function sanitizeFilename(raw: string): string {
  const base = path.basename(raw).replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').trim();
  if (!base || base === '.' || base === '..') return `file_${Date.now()}`;
  return base;
}

function getLanIp(): string {
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return '127.0.0.1';
}

function checkRoot() {
  let exists = false;
  let writable = false;
  try {
    exists = fs.existsSync(activeRoot);
    if (exists) {
      fs.accessSync(activeRoot, fs.constants.W_OK);
      writable = true;
    }
  } catch {
    writable = false;
  }
  const isPrimary = path.resolve(activeRoot) === path.resolve(PRIMARY_ROOT);
  return {
    primaryRoot: PRIMARY_ROOT,
    activeRoot,
    isPrimary,
    exists,
    writable,
    ok: exists && writable && isPrimary,
  };
}

function readJsonSafe<T>(file: string, fallback: T): T {
  try {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    // ignore malformed json
  }
  return fallback;
}

function writeJson(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

interface FileEntry {
  name: string;
  rel: string;
  ext: string;
  size: number;
  mtime: number;
}

function listFilesRecursive(dir: string, baseDir: string): FileEntry[] {
  if (!fs.existsSync(dir)) return [];
  const results: FileEntry[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full, baseDir));
    } else {
      const stat = fs.statSync(full);
      results.push({
        name: entry.name,
        rel: path.relative(baseDir, full).split(path.sep).join('/'),
        ext: path.extname(entry.name).toLowerCase(),
        size: stat.size,
        mtime: stat.mtimeMs,
      });
    }
  }
  return results.sort((a, b) => b.mtime - a.mtime);
}

function nextVersionPath(relPath: string, projectDir: string): string {
  const parsed = path.parse(relPath);
  const match = parsed.name.match(/^(.*)_v(\d+)$/);
  let stem = parsed.name;
  let num = 1;
  if (match) {
    stem = match[1];
    num = Number(match[2]) + 1;
  }
  let candidate = '';
  do {
    const vStr = String(num).padStart(2, '0');
    candidate = path.posix.join(parsed.dir.split(path.sep).join('/'), `${stem}_v${vStr}${parsed.ext}`);
    num += 1;
  } while (fs.existsSync(path.join(projectDir, candidate)));
  return candidate;
}

function updateFlowStatus(projectDir: string, stepId: string, status: string, versionLabel?: string, note?: string) {
  const statusFile = path.join(projectDir, '00_立项/流程状态.md');
  if (!fs.existsSync(statusFile)) return;
  const lines = fs.readFileSync(statusFile, 'utf8').split(/\r?\n/);
  const updated = lines.map((line) => {
    if (line.startsWith(`| ${stepId} `)) {
      const cells = line.split('|').map((c) => c.trim());
      if (cells.length >= 6) {
        cells[2] = status;
        if (versionLabel !== undefined && versionLabel !== '') cells[3] = versionLabel;
        if (status === '已完成' && !cells[4]) cells[4] = nowStr();
        if (status !== '已完成') cells[4] = '';
        if (note !== undefined) cells[5] = note;
        return `| ${cells.slice(1, -1).join(' | ')} |`;
      }
    }
    return line;
  });
  fs.writeFileSync(statusFile, updated.join('\n'), 'utf8');
}

function buildStarterPitchFromIdea(dramaName: string, idea: string): Record<string, string> {
  const cleanIdea = idea.replace(/\|/g, '｜').replace(/\r?\n/g, ' ').trim();
  const isSuspense = /悬疑|侦探|失踪|凶|案|秘密|反转|惊悚|诡|骗|真相/.test(cleanIdea);
  const isRomance = /甜宠|恋爱|爱情|前任|闪婚|暗恋|虐恋|霸总|青梅/.test(cleanIdea);
  const isComedy = /搞笑|喜剧|沙雕|吐槽|社畜|打工人|逆袭/.test(cleanIdea);
  const isPeriod = /古代|民国|江湖|修仙|穿越|重生|宫廷|武侠/.test(cleanIdea);

  const genre = isSuspense
    ? isPeriod
      ? '悬疑反转 × 时代奇情'
      : '都市悬疑 × 强反转'
    : isRomance
      ? '情感拉扯 × 强冲突'
      : isComedy
        ? '轻喜剧 × 反转日常'
        : isPeriod
          ? '古风奇情 × 成长逆袭'
          : '现实强冲突 × 悬念反转';

  const tone = isSuspense
    ? '紧凑克制、层层反转、结局留钩'
    : isRomance
      ? '情绪浓烈、节奏明快、拉扯感强'
      : isComedy
        ? '轻快明朗、反差笑点密集'
        : '节奏紧凑、冲突直接、代入感强';

  const visual = isPeriod
    ? '电影感自然光影，克制复古色调，服化道质感真实'
    : isSuspense
      ? '冷暖强对比夜景光影，电影级浅景深，真实皮肤与环境质感'
      : '现代都市电影质感，自然柔光，主体突出、画面干净';

  return {
    暂定片名: dramaName,
    题材组合: genre,
    '组合逻辑（一句）': cleanIdea || '待补充一句话核心故事',
    受众: '18–35 岁短视频剧情观众',
    基调: tone,
    '集数 × 单集时长': '1集 × 90秒',
    更新节奏: '先做完第 1 集试水',
    '画幅 / 平台': '9:16 竖屏 / 抖音・红果短剧',
    '画面基座（拟真/半漫/卡通/混合）': '拟真电影基座',
    '混搭容忍度（允许跨基座 / 同基座内变体）': '同基座内变体（严格锁画风）',
    视觉风格: visual,
    '语言 / 旁白 / 字幕': '普通话 / 无旁白 / 成片加字幕',
    制作方式: '全 AI 生成（图生视频为主）',
    '产能（每周集数 / 每镜重生成次数）': '每镜 2–3 次抽卡',
    合规红线: '无真实人物肖像、无真实品牌、无血腥擦边',
    交付终点: '到成片',
    '参考作品 ×3（各参考点）': '待补充 1–3 部参考短剧或电影',
  };
}

function stepHasDeliverableFiles(files: FileEntry[], stepId: string): boolean {
  const nonReadme = files.filter((f) => !/^readme(\.[a-z0-9]+)?$/i.test(f.name));
  if (stepId === 'S1') return nonReadme.some((f) => f.rel.startsWith('00_立项/') && f.name.includes('立项'));
  if (stepId === 'S2') {
    return nonReadme.some(
      (f) => f.rel.startsWith('01_剧本/') && (f.name.includes('骨架') || f.name.includes('大纲') || f.name.includes('梗概')),
    );
  }
  if (stepId === 'S3') {
    return nonReadme.some(
      (f) =>
        f.rel.startsWith('01_剧本/') &&
        (f.ext === '.md' || f.ext === '.txt') &&
        !f.name.includes('骨架') &&
        !f.name.includes('大纲') &&
        !f.name.includes('梗概'),
    );
  }
  if (stepId === 'S4') return nonReadme.some((f) => f.rel.startsWith('02_资产/'));
  if (stepId === 'S5') {
    return nonReadme.some(
      (f) => f.rel.startsWith('03_分镜/') && !f.rel.startsWith('03_分镜/图/') && (f.ext === '.csv' || f.ext === '.md'),
    );
  }
  if (stepId === 'S6') {
    return nonReadme.some((f) => f.rel.startsWith('03_分镜/图/') && ['.png', '.jpg', '.jpeg', '.webp'].includes(f.ext));
  }
  if (stepId === 'S7') {
    return nonReadme.some(
      (f) => f.rel.startsWith('04_视频/') && !f.rel.includes('/抽帧/') && !f.rel.includes('/核对/'),
    );
  }
  if (stepId === 'S8') {
    return nonReadme.some((f) => f.rel.startsWith('05_成片/') && ['.mp4', '.mov', '.webm'].includes(f.ext));
  }
  return false;
}

function syncFlowStatusFromTruth(
  projectDir: string,
  stepStatuses: Record<string, '未开始' | '进行中' | '待修' | '已完成'>,
  stepGates: Record<string, string>,
  lintReports: Record<string, LintReport>,
  files: FileEntry[],
) {
  const statusFile = path.join(projectDir, '00_立项/流程状态.md');
  if (!fs.existsSync(statusFile)) return;
  const orig = fs.readFileSync(statusFile, 'utf8');
  const lines = orig.split(/\r?\n/);
  let changed = false;

  const nextLines = lines.map((line) => {
    for (const step of STEPS) {
      if (line.startsWith(`| ${step.id} `)) {
        const cells = line.split('|').map((c) => c.trim());
        if (cells.length >= 6) {
          const desiredStatus = stepStatuses[step.id] || '未开始';
          const latestUnit = pickLatestLogicalUnitFiles(files, step.id)[0];
          const desiredVer = latestUnit ? path.parse(latestUnit.name).name : cells[3];
          let desiredLock = cells[4];
          if (desiredStatus === '已完成' && !desiredLock) desiredLock = nowStr();
          if (desiredStatus !== '已完成') desiredLock = '';
          const issueCount = lintReports[step.id]?.issues?.length || 0;
          const gate = stepGates[step.id];
          const desiredNote =
            gate === 'WAIVE'
              ? '跳过检查并放行'
              : desiredStatus === '已完成'
                ? '已通过'
                : desiredStatus === '待修'
                  ? issueCount > 0
                    ? `${issueCount} 项待修改`
                    : '退回修改中'
                  : desiredStatus === '进行中'
                    ? '当前步骤'
                    : '';

          if (
            cells[2] !== desiredStatus ||
            cells[3] !== desiredVer ||
            cells[4] !== desiredLock ||
            cells[5] !== desiredNote
          ) {
            changed = true;
            cells[2] = desiredStatus;
            cells[3] = desiredVer;
            cells[4] = desiredLock;
            cells[5] = desiredNote;
            return `| ${cells.slice(1, -1).join(' | ')} |`;
          }
        }
      }
    }
    return line;
  });

  if (changed) {
    fs.writeFileSync(statusFile, nextLines.join('\n'), 'utf8');
  }
}

function updateProgressFile(projectDir: string, dramaName: string, stepId: string, statusLabel: string, versionLabel?: string) {
  const stepMeta = STEPS.find((s) => s.id === stepId) || STEPS[0];
  const progressFile = path.join(projectDir, '00_立项/进度.md');
  const body = `# 进度（只保持一屏）

- **剧名**：${dramaName}
- **当前步**：${stepMeta.id} ${stepMeta.name}｜状态：${statusLabel}
- **这步给什么**：${stepMeta.deliver}
- **下一步**：${stepMeta.nextHint}
- **最近一版**：${versionLabel || '-'}｜${nowStr()}
`;
  fs.writeFileSync(progressFile, body, 'utf8');
}

function appendChangeLog(
  projectDir: string,
  fileLabel: string,
  versionLabel: string,
  what: string,
  why: string,
  impact: string,
) {
  const logFile = path.join(projectDir, '00_立项/变更记录.md');
  if (!fs.existsSync(logFile)) return;
  const safeCell = (s: string) => s.replace(/\|/g, '｜').replace(/\r?\n/g, ' ');
  const row = `| ${nowStr()} | ${safeCell(fileLabel)} | ${safeCell(versionLabel)} | ${safeCell(what)} | ${safeCell(why)} | ${safeCell(impact)} |\n`;
  fs.appendFileSync(logFile, row, 'utf8');
}

interface ImportManifestData {
  importedAt: string;
  sourceFolder: string;
  totalFiles: number;
  matchedCount: number;
  recordedCount: number;
  extractedPitchFields: string[];
  items: ClassifiedItem[];
}

interface AssetLinkageItem {
  entityKey: string;
  entityLabel: string;
  status: 'unlocked' | 'stale' | 'synced';
  starRel: string | null;
  starUpdatedAt: string | null;
  downstreamFiles: { rel: string; step: 'S5' | 'S6' | 'S7'; reason: string }[];
  suggestion: string;
}

interface AssetLinkageSummary {
  totalLinked: number;
  unlockedCount: number;
  staleCount: number;
  syncedCount: number;
  items: AssetLinkageItem[];
}

function detectEpisodes(files: FileEntry[]): string[] {
  const found = new Map<number, string>();
  for (const f of files) {
    const matches = f.rel.matchAll(/(?:^|[\/_-])ep0*(\d{1,3})(?=$|[\/_.-])/gi);
    for (const m of matches) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > 0) {
        found.set(n, `EP${String(n).padStart(2, '0')}`);
      }
    }
  }
  return [...found.entries()].sort((a, b) => a[0] - b[0]).map(([, label]) => label);
}

function parseTimestampMs(ts?: string): number {
  if (!ts) return 0;
  const isoLike = ts.includes('T') ? ts : ts.replace(' ', 'T');
  const t = Date.parse(isoLike);
  return Number.isFinite(t) ? t : 0;
}

function extractEntityTokens(raw: string): { code: string; label: string } | null {
  const m = raw.match(/(CH|SCN|SC|PR|AN)(\d{2,4})(?:[_-]([\u4e00-\u9fa5A-Za-z0-9]{1,12}))?/i);
  if (!m) return null;
  const code = `${m[1].toUpperCase()}${m[2]}`;
  const suffix = m[3] && !/^v\d+$/i.test(m[3]) ? `_${m[3]}` : '';
  return { code, label: `${code}${suffix}` };
}

function computeAssetLinkage(
  projectDir: string,
  files: FileEntry[],
  state: {
    stars?: Record<string, { rel: string; adoptedAt?: string; stepId?: string }>;
    assetMeta?: Record<string, { targetDir: string; entityName: string; roleTag: string; note: string; updatedAt: string }>;
  },
): AssetLinkageSummary {
  const stars = state.stars || {};
  const assetMeta = state.assetMeta || {};
  const imgExts = new Set(['.png', '.jpg', '.jpeg', '.webp']);

  const entityMap = new Map<
    string,
    {
      entityKey: string;
      entityLabel: string;
      aliases: Set<string>;
      starRel: string | null;
      starUpdatedAt: string | null;
      starUpdatedMs: number;
      assetRels: Set<string>;
    }
  >();

  const ensureEntity = (code: string, label: string) => {
    const key = code.toUpperCase();
    let rec = entityMap.get(key);
    if (!rec) {
      rec = {
        entityKey: key,
        entityLabel: label,
        aliases: new Set([key]),
        starRel: null,
        starUpdatedAt: null,
        starUpdatedMs: 0,
        assetRels: new Set(),
      };
      entityMap.set(key, rec);
    }
    if (label.length > rec.entityLabel.length) rec.entityLabel = label;
    const parts = label.split(/[_-\s]+/).filter((p) => p.length >= 2 && !/^v\d+$/i.test(p));
    for (const p of parts) rec.aliases.add(p);
    return rec;
  };

  // 1. 收集 S4 资产文件与人工归属元数据
  const s4Images = files.filter((f) => f.rel.startsWith('02_资产/') && imgExts.has(f.ext));
  for (const f of s4Images) {
    const meta = assetMeta[f.rel];
    const fromMeta = meta?.entityName ? extractEntityTokens(meta.entityName) : null;
    const fromFile = extractEntityTokens(f.name);
    const token = fromMeta || fromFile;
    const key = token?.code || (meta?.entityName ? meta.entityName.trim() : '');
    const label = meta?.entityName?.trim() || token?.label || '';
    if (!key) continue;
    const rec = ensureEntity(key, label || key);
    rec.assetRels.add(f.rel);
    if (meta?.updatedAt) {
      const mMs = parseTimestampMs(meta.updatedAt);
      if (mMs > rec.starUpdatedMs && rec.starRel === f.rel) {
        rec.starUpdatedMs = mMs;
        rec.starUpdatedAt = meta.updatedAt;
      }
    }
  }

  // 2. 绑定 ★采用锁时间戳（含图片 mtime 与 adoptedAt/assetMeta.updatedAt）
  for (const [starKey, adoption] of Object.entries(stars)) {
    if (!adoption?.rel || !adoption.rel.startsWith('02_资产/')) continue;
    const meta = assetMeta[adoption.rel];
    const tok =
      (meta?.entityName ? extractEntityTokens(meta.entityName) : null) ||
      extractEntityTokens(starKey) ||
      extractEntityTokens(path.basename(adoption.rel));
    const key = tok?.code || meta?.entityName?.trim() || starKey;
    const label = meta?.entityName?.trim() || tok?.label || starKey;
    const rec = ensureEntity(key, label);
    rec.starRel = adoption.rel;
    const fileObj = s4Images.find((f) => f.rel === adoption.rel);
    const adoptedMs = parseTimestampMs(adoption.adoptedAt);
    const metaMs = parseTimestampMs(meta?.updatedAt);
    const fileMs = fileObj?.mtime || 0;
    const bestMs = Math.max(adoptedMs, metaMs, fileMs);
    rec.starUpdatedMs = bestMs;
    rec.starUpdatedAt = meta?.updatedAt || adoption.adoptedAt || (fileMs ? nowStr() : null);
  }

  // 3. 扫描下游 S5 分镜（同时支持 .csv 与 .md，按逻辑单元取最新版）与 S7 提示词最新版，找出所有资产引用
  const downstreamDocs: { rel: string; step: 'S5' | 'S7'; mtime: number; content: string }[] = [];
  const latestS5 = pickLatestLogicalUnitFiles(files, 'S5');
  const latestS7 = pickLatestLogicalUnitFiles(files, 'S7');
  for (const f of latestS5) {
    const abs = path.join(projectDir, f.rel);
    if (fs.existsSync(abs)) {
      downstreamDocs.push({ rel: f.rel, step: 'S5', mtime: f.mtime, content: fs.readFileSync(abs, 'utf8') });
    }
  }
  for (const f of latestS7) {
    const abs = path.join(projectDir, f.rel);
    if (fs.existsSync(abs)) {
      downstreamDocs.push({ rel: f.rel, step: 'S7', mtime: f.mtime, content: fs.readFileSync(abs, 'utf8') });
    }
  }

  // 同时把下游提到但 S4 尚未归档的实体编号（CH/SCN/SC/PR/AN）也纳入未锁检查
  for (const doc of downstreamDocs) {
    const codeMatches = doc.content.matchAll(/\b(CH|SCN|SC|PR|AN)(\d{2,4})\b/gi);
    for (const m of codeMatches) {
      const code = `${m[1].toUpperCase()}${m[2]}`;
      ensureEntity(code, code);
    }
  }

  const items: AssetLinkageItem[] = [];
  for (const rec of entityMap.values()) {
    const matchedDownstream: { rel: string; step: 'S5' | 'S6' | 'S7'; reason: string; isStale: boolean }[] = [];

    for (const doc of downstreamDocs) {
      const hitAlias = [...rec.aliases].find((al) => {
        if (/^(CH|SCN|SC|PR|AN)\d+$/i.test(al)) {
          return new RegExp(`\\b${al}\\b`, 'i').test(doc.content);
        }
        return al.length >= 2 && doc.content.includes(al);
      });
      if (!hitAlias) continue;

      if (!rec.starRel) {
        matchedDownstream.push({
          rel: doc.rel,
          step: doc.step,
          reason: `引用了 ${hitAlias}，但 S4 尚未锁定 ★采用参考图`,
          isStale: false,
        });
      } else {
        // 检查是否引用了旧版/非当前 ★ 资产图，或资产锁更新晚于下游文稿超过 2 秒
        const refsOtherAsset = [...rec.assetRels].some(
          (oldRel) => oldRel !== rec.starRel && doc.content.includes(oldRel),
        );
        const updatedAfterDoc = rec.starUpdatedMs > 0 && rec.starUpdatedMs - doc.mtime > 2000;
        if (refsOtherAsset) {
          matchedDownstream.push({
            rel: doc.rel,
            step: doc.step,
            reason: `仍引用旧参考图路径，未对齐最新 ★采用图 ${rec.starRel}`,
            isStale: true,
          });
        } else if (updatedAfterDoc) {
          matchedDownstream.push({
            rel: doc.rel,
            step: doc.step,
            reason: `上游 ★采用资产已更新，建议复核 ${doc.rel}`,
            isStale: true,
          });
        } else {
          matchedDownstream.push({
            rel: doc.rel,
            step: doc.step,
            reason: `已对齐当前 ★采用图`,
            isStale: false,
          });
        }
      }
    }

    if (matchedDownstream.length === 0) continue;

    const status: AssetLinkageItem['status'] = !rec.starRel
      ? 'unlocked'
      : matchedDownstream.some((d) => d.isStale)
        ? 'stale'
        : 'synced';

    items.push({
      entityKey: rec.entityKey,
      entityLabel: rec.entityLabel,
      status,
      starRel: rec.starRel,
      starUpdatedAt: rec.starUpdatedAt,
      downstreamFiles: matchedDownstream.map(({ rel, step, reason }) => ({ rel, step, reason })),
      suggestion:
        status === 'unlocked'
          ? `请先在 S4 资产画布为 ${rec.entityLabel} 标记 ★采用，再进 S6/S7 出图出片`
          : status === 'stale'
            ? `${rec.entityLabel} 已更新 ★采用图（${rec.starRel}），请派发 Agent 同步复核下游分镜与提示词`
            : `已与 S4 ★采用图（${rec.starRel}）保持一致`,
    });
  }

  const order = { unlocked: 0, stale: 1, synced: 2 };
  items.sort((a, b) => order[a.status] - order[b.status] || a.entityKey.localeCompare(b.entityKey));

  return {
    totalLinked: items.length,
    unlockedCount: items.filter((i) => i.status === 'unlocked').length,
    staleCount: items.filter((i) => i.status === 'stale').length,
    syncedCount: items.filter((i) => i.status === 'synced').length,
    items,
  };
}

function buildAndWriteContextBrief(
  projectDir: string,
  dramaName: string,
  state: {
    currentStep?: string;
    s7Protocol?: S7Protocol;
    stars?: Record<string, { rel: string; adoptedAt?: string; stepId?: string }>;
    stepGates?: Record<string, string>;
  },
  inbox: { tasks?: { id: string; step: string; action: string; target?: { file?: string; originalRel?: string }; payload?: Record<string, string>; status: string }[] },
  lintReports: Record<string, LintReport>,
  importManifest?: ImportManifestData | null,
  assetLinkage?: AssetLinkageSummary | null,
): string {
  const curStep = state.currentStep || 'S1';
  const isEarly = ['S1', 'S2', 'S3'].includes(curStep);
  const roleContract = isEarly
    ? '前半程守门员（S1–S3）：严守立项与剧本底本，不代编核心剧情与锁定台词，配音稿 ≤15 字且坚持白描。'
    : '后半程资深执行导演（S4–S7）：在不改剧情、不删台词、不破坏已锁★采用资产的前提下，主动读懂本场戏剧功能，自主补齐人群动态、主从光色、环境声场与运镜；仅在消费额度或重大不可逆改动前停下等导演确认。';
  const s7Proto = state.s7Protocol || 'doubao-five-part';
  const s7ProtoDesc =
    s7Proto === 'doubao-five-part'
      ? '豆包五段式协议（兼容 doubao-creative-video，无 200 字硬限，参考 adapters/doubao-creative-video.md）'
      : '通用精简双轨协议（单镜 ≤200 字 / 多镜 ≤400 字，参考 adapters/generic-compact.md）';

  const starLines = Object.entries(state.stars || {}).map(
    ([k, v]) => `- **${k}**（${v.stepId || '-'}）：\`${v.rel}\``,
  );
  const pendingTasks = (inbox.tasks || []).filter(
    (t) => t.status === 'pending' && t.action !== 'import_recorded',
  );
  const taskLines = pendingTasks.map(
    (t) =>
      `- [${t.id}] **${t.step} · ${t.action}**（目标：\`${t.target?.file || '-'}\`）：${t.payload?.instruction || t.payload?.fix_request || t.payload?.reason || t.payload?.note || ''}`,
  );
  const lintLines: string[] = [];
  for (const [sid, rep] of Object.entries(lintReports)) {
    for (const iss of rep.issues || []) {
      lintLines.push(`- [${sid} · ${iss.code}] ${iss.loc}：${iss.problem} → 改法：${iss.fix}`);
    }
  }
  const linkageAlerts = (assetLinkage?.items || [])
    .filter((it) => it.status !== 'synced')
    .map(
      (it) =>
        `- [${it.status === 'unlocked' ? '未锁★' : '上游已改待复核'}] **${it.entityLabel}** → 波及：${it.downstreamFiles.map((d) => `\`${d.rel}\``).join('、')} — ${it.suggestion}`,
    );
  const recordedItems = (importManifest?.items || []).filter((it) => it.matchStatus === 'recorded');
  const recordedLines = recordedItems.map(
    (it) =>
      `- [${it.step}] \`${it.destRel}\`（分类：${it.categoryLabel}）— 用途：${it.usageHint}`,
  );

  const brief = `# 导演台实时引导简报｜${dramaName}
> 更新时间：${nowStr()}（由导演台自动合成，任何 Agent 每次执行前先读本文件）

## 1. 当前定位与角色契约
- **当前推进步骤**：${curStep}
- **本步角色授权**：${roleContract}
- **S7 视频生成协议**：${s7ProtoDesc}
- **写盘铁律**：任何改动只增不改（递增 \`_v01 → _v02\`，接入 MCP 优先调用 \`director_save_version\` 与 \`director_run_lint\`），落盘后导演台自动机审并热更新，无需你手工同步多份台账。

## 2. 人工在导演台提交的待处理指令（${pendingTasks.length} 条）
${taskLines.length > 0 ? taskLines.join('\n') : '- 当前无待处理指令，可等待导演在工作台下发下一步任务。'}

## 3. 已锁定的 ★采用 参考图清单（唯一视觉真相）
${starLines.length > 0 ? starLines.join('\n') : '- 尚未在 S4/S6 画布标记 ★采用 参考图。'}

## 4. 导演台机审拦截清单（${lintLines.length} 条）
${lintLines.length > 0 ? lintLines.join('\n') : '- 全流程机审 0 拦截。'}

## 5. 资产锁 → 下游分镜/提示词波及提醒（${linkageAlerts.length} 项）
${linkageAlerts.length > 0 ? linkageAlerts.join('\n') : '- 当前下游分镜与提示词均与 S4 资产锁保持同步。'}

## 6. 导入留档与未匹配内容清单（${recordedLines.length} 项）
${recordedLines.length > 0 ? recordedLines.join('\n') : '- 无额外留档文件。'}
`;

  const briefPath = path.join(projectDir, '.pipeline/context_brief.md');
  fs.mkdirSync(path.dirname(briefPath), { recursive: true });
  // 仅内容变化时落盘，避免触发 chokidar 无效循环
  const prev = fs.existsSync(briefPath) ? fs.readFileSync(briefPath, 'utf8') : '';
  const stripTs = (s: string) => s.replace(/^> 更新时间：.*$/m, '');
  if (stripTs(prev) !== stripTs(brief)) {
    fs.writeFileSync(briefPath, brief, 'utf8');
  }
  return brief;
}

// ---------- Express App & SSE 热更新 ----------
const app = express();
app.use(express.json({ limit: '10mb' }));

const sseClients = new Set<Response>();
function broadcast(event: string, data: unknown) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

let watcher: FSWatcher | null = null;
function startWatcher() {
  if (watcher) watcher.close();
  if (!fs.existsSync(activeRoot)) return;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const skillRoot = resolveSkillRoot(__dirname);
  const watchTargets = fs.existsSync(skillRoot) && path.resolve(skillRoot) !== path.resolve(activeRoot)
    ? [activeRoot, skillRoot]
    : activeRoot;
  watcher = chokidar.watch(watchTargets, {
    ignoreInitial: true,
    depth: 5,
    ignored: /(^|[\/\\])(\.DS_Store|node_modules)/,
  });
  watcher.on('all', (evt, changedPath) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      if (fs.existsSync(skillRoot) && path.resolve(changedPath).startsWith(path.resolve(skillRoot))) {
        const sRel = path.relative(skillRoot, changedPath).split(path.sep).join('/');
        broadcast('fs-change', { event: evt, project: '__skill__', rel: sRel, ts: Date.now() });
        return;
      }
      const rel = path.relative(activeRoot, changedPath).split(path.sep).join('/');
      const project = rel.split('/')[0] || '';
      broadcast('fs-change', { event: evt, project, rel, ts: Date.now() });
    }, 200);
  });
}
startWatcher();

app.get('/api/events', (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.write(`event: connected\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);
  sseClients.add(res);
  req.on('close', () => sseClients.delete(res));
});

app.get('/api/system', (_req: Request, res: Response) => {
  res.json({
    root: checkRoot(),
    lanIp: getLanIp(),
    port: PORT,
    steps: STEPS,
    s1Decisions: S1_DECISION_QUESTIONS,
    mcpScriptPath: path.resolve(__dirname, 'server/mcp-server.mjs'),
    aiChannel: toPublicAiChannelView(loadAiChannelConfig(activeRoot)),
  });
});

app.get('/api/ai-channel', (_req: Request, res: Response) => {
  res.json({ ok: true, channel: toPublicAiChannelView(loadAiChannelConfig(activeRoot)) });
});

app.post('/api/ai-channel', (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as Partial<AiChannelConfig>;
    const saved = saveAiChannelConfig(activeRoot, body);
    res.json({ ok: true, channel: toPublicAiChannelView(saved) });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '保存调试通道配置失败' });
  }
});

app.post('/api/ai-channel/test', async (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as Partial<AiChannelConfig>;
    const result = await testAiChannelConnection(activeRoot, body);
    res.json(result);
  } catch (e) {
    res.status(500).json({ ok: false, error: e instanceof Error ? e.message : '测试连接失败' });
  }
});

// 分发当前激活的导演技能包（优先主目录进化版，供任意 Agent 复制或挂载）
app.get('/api/skills/bundle', (_req: Request, res: Response) => {
  const skillRoot = resolveSkillRoot(__dirname);
  const evo = getEvolutionState({ dramaRoot: activeRoot, studioDir: __dirname });
  const roleMap: Record<string, string> = {
    'SKILL.md': '总控入口 · 两段角色契约 · 五条真红线',
    'references/story-craft.md': 'S1–S3 剧本上游、去 AI 味与长剧防吃书账本',
    'references/director-craft.md': 'S4/S5/S7 导演内功与防版权风控底线',
    'references/skill-router.md': '片型与逐镜自动技能路由表',
    'references/sample-absorb.md': '样片与外部技能抽血吸收协议',
    'references/protocol.md': '任意 Agent 通用文件/MCP 读写协议',
    'adapters/doubao-creative-video.md': 'S7 豆包五段式协议适配器',
    'adapters/generic-compact.md': 'S7 通用精简与直聊无图安全适配器',
    'library/action-vfx.md': '打斗调度、运镜焦段与特效物理库',
    'library/emotional-performance.md': '情感微表演、台词拟人化与话轮库',
    'library/literary-aesthetics.md': '文艺光影、空气介质与群像留白库',
    'styles/seedance-craft-core.md': '极化光学器材、去美化与反平庸底座',
    'styles/art-neon-drift.md': '文艺极端 A · 潮湿霓虹暧昧抽离流',
    'styles/art-cold-epic.md': '文艺极端 B · 冷峻诗意大空间吞噬流',
    'styles/thriller-16mm.md': '极化惊悚 · 16mm 漂白窒息潜行流',
    'styles/emotion-manic-burst.md': '极化情绪 · 疯批癫狂与情绪暴走流',
    'styles/scifi-mecha-titan.md': '极化动作 · 科幻巨物重工业机甲流',
  };
  const files = evo.skillFiles.map((f: { rel: string; title: string; content: string }) => ({
    rel: f.rel,
    title: f.rel === 'SKILL.md' ? 'SKILL.md（总纲）' : f.title,
    role: roleMap[f.rel] || '扩展技法/规范文档',
    content: f.content,
  }));
  res.json({ skillRoot, files });
});

// 一键打包导出通用薄壳 Skill 包（ZIP：含 SKILL.md、adapters、references 与即用型 mcp_config.example.json）
app.get('/api/skills/export', (_req: Request, res: Response) => {
  try {
    const skillRoot = resolveSkillRoot(__dirname);
    if (!fs.existsSync(skillRoot)) return res.status(404).json({ error: '内置技能包目录不存在' });

    const mcpConfigExample = JSON.stringify(
      {
        mcpServers: {
          'short-drama-director': {
            command: 'node',
            args: [path.resolve(__dirname, 'server/mcp-server.mjs')],
            env: {
              DRAMA_ROOT: activeRoot,
            },
          },
        },
      },
      null,
      2,
    );

    const archive = createZipArchive({ zlib: { level: 6 } });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="short-drama-director-skill.zip"',
    );
    archive.on('error', (err: Error) => {
      if (!res.headersSent) {
        res.status(500).json({ error: err.message || '技能包打包失败' });
      } else {
        res.end();
      }
    });
    archive.pipe(res);
    archive.directory(skillRoot, 'short-drama-director');
    archive.append(mcpConfigExample, { name: 'short-drama-director/mcp_config.example.json' });
    archive.finalize();
  } catch (e) {
    if (!res.headersSent) {
      res.status(400).json({ error: e instanceof Error ? e.message : '技能包导出失败' });
    }
  }
});

app.get('/api/projects', (_req: Request, res: Response) => {
  const status = checkRoot();
  if (!status.exists) return res.json({ root: status, projects: [] });
  const entries = fs
    .readdirSync(activeRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => {
      const pDir = path.join(activeRoot, d.name);
      const state = readJsonSafe<{ currentStep?: string; stepGates?: Record<string, string> }>(
        path.join(pDir, '.pipeline/state.json'),
        {},
      );
      const finalCuts = listFilesRecursive(path.join(pDir, '05_成片'), pDir).filter((f) =>
        ['.mp4', '.mov', '.webm'].includes(f.ext),
      );
      return {
        name: d.name,
        currentStep: state.currentStep || 'S1',
        gatesPassed: Object.values(state.stepGates || {}).filter((v) => v === 'PASS' || v === 'WAIVE').length,
        finalCount: finalCuts.length,
        updatedAt: fs.statSync(pDir).mtimeMs,
      };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
  res.json({ root: status, projects: entries });
});

app.post('/api/projects', (req: Request, res: Response) => {
  try {
    let name = String(req.body?.name || '').trim();
    const initialScript = String(req.body?.initialScript || '');
    const idea = String(req.body?.idea || '').trim();
    const autoFillDraft = Boolean(req.body?.autoFillDraft);
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    name = name.replace(/[\/\\:*?"<>|]/g, '') || `未命名_${today}`;
    if (!name.startsWith('《')) name = `《${name}》`;

    const pDir = safeProjectPath(name);
    for (const sub of PROJECT_DIRS) {
      fs.mkdirSync(path.join(pDir, sub), { recursive: true });
    }
    // 新建空白项目一律使用洁净空模板，绝不写入任何其他剧的幽灵数据
    const tpl = initBlankProject(name, idea);
    for (const [rel, body] of Object.entries(tpl)) {
      const full = path.join(pDir, rel);
      if (!fs.existsSync(full)) fs.writeFileSync(full, body, 'utf8');
    }

    let exampleFields: string[] = [];
    if (autoFillDraft && idea) {
      const starter = buildStarterPitchFromIdea(name, idea);
      const pitchFile = path.join(pDir, '00_立项/立项卡_v01.md');
      const curMd = fs.readFileSync(pitchFile, 'utf8');
      const merged = mergePitchFieldsIntoCard(curMd, starter);
      fs.writeFileSync(pitchFile, merged.md, 'utf8');
      exampleFields = Object.keys(starter).filter((k) => k !== '暂定片名' && k !== '组合逻辑（一句）');
    }

    let startStep = 'S1';
    if (initialScript.trim()) {
      fs.writeFileSync(path.join(pDir, '01_剧本/ep01_剧本_v01.md'), initialScript, 'utf8');
      updateFlowStatus(pDir, 'S3', '进行中', 'ep01_剧本_v01', '已粘贴剧本');
      updateProgressFile(pDir, name, 'S3', '进行中', 'ep01_剧本_v01');
      appendChangeLog(pDir, 'ep01_剧本', 'v01', '导入已有剧本', '用户初始导入', '可进入剧本审校');
      startStep = 'S3';
    }

    writeJson(path.join(pDir, '.pipeline/state.json'), {
      dramaName: name,
      currentStep: startStep,
      stars: {},
      stepGates: {},
      exampleFields,
    });
    writeJson(path.join(pDir, '.pipeline/inbox.json'), { tasks: [] });
    writeJson(path.join(pDir, '.pipeline/outbox.json'), {
      status: 'idle',
      message: '本地助手未连接',
      updatedAt: nowStr(),
    });

    broadcast('project-created', { name });
    res.json({ ok: true, name, currentStep: startStep, exampleFields });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '创建失败' });
  }
});

// 整剧本地文件夹无损导入：支持一键全量导入、先导剧本后追加资产、以及导入前人工覆盖归属目录
const uploadFolder = multer({
  storage: multer.memoryStorage(),
  limits: { files: 300, fileSize: 500 * 1024 * 1024 },
});

interface FileOverrideInput {
  step?: ClassifiedItem['step'];
  targetDir?: string;
  disposition?: 'matched' | 'recorded';
  entityName?: string;
  note?: string;
}

function inferStepFromDir(dir: string): ClassifiedItem['step'] {
  if (dir.startsWith('00_立项')) return 'S1';
  if (dir === '01_剧本') return 'S3';
  if (dir.startsWith('02_资产')) return 'S4';
  if (dir === '03_分镜') return 'S5';
  if (dir === '03_分镜/图') return 'S6';
  if (dir.startsWith('04_视频')) return 'S7';
  if (dir.startsWith('05_成片')) return 'S8';
  return 'UNASSIGNED';
}

function labelFromTargetDir(dir: string): string {
  const map: Record<string, string> = {
    '00_立项': 'S1 立项文档',
    '00_立项/授权': 'S1 授权资料',
    '01_剧本': 'S2/S3 剧本与大纲',
    '02_资产': 'S4 资产文档',
    '02_资产/角色': 'S4 角色资产',
    '02_资产/场景': 'S4 场景资产',
    '02_资产/道具': 'S4 道具资产',
    '02_资产/动物': 'S4 动物资产',
    '02_资产/音色': 'S4 音色资产',
    '03_分镜': 'S5 分镜表',
    '03_分镜/图': 'S6 分镜关键帧',
    '04_视频': 'S7 视频素材/提示词',
    '05_成片': 'S8 成片',
    '99_导入留档': '遗留资料（已留档）',
  };
  return map[dir] || '人工指定归档';
}

app.post('/api/projects/import-folder', uploadFolder.array('files', 300), (req: Request, res: Response) => {
  try {
    const uploadedFiles = (req.files as Express.Multer.File[]) || [];
    if (uploadedFiles.length === 0) {
      return res.status(400).json({ error: '未收到任何文件，请选择包含短剧资料的本地文件夹' });
    }

    let rawRelPaths: string[] = [];
    if (typeof req.body?.relPaths === 'string' && req.body.relPaths.trim()) {
      try {
        const parsed = JSON.parse(req.body.relPaths);
        if (Array.isArray(parsed)) rawRelPaths = parsed.map((v) => String(v || ''));
      } catch {
        rawRelPaths = [];
      }
    }

    let rawOverrides: (FileOverrideInput | null)[] = [];
    if (typeof req.body?.fileOverrides === 'string' && req.body.fileOverrides.trim()) {
      try {
        const parsed = JSON.parse(req.body.fileOverrides);
        if (Array.isArray(parsed)) rawOverrides = parsed as (FileOverrideInput | null)[];
      } catch {
        rawOverrides = [];
      }
    }

    const autoExtractPitch = String(req.body?.autoExtractPitch ?? 'true') !== 'false';
    const appendToProject = String(req.body?.appendToProject || '').trim();
    const importMode = String(req.body?.importMode || 'all');

    let detectedRoot = '';
    const validEntries: { file: Express.Multer.File; innerRel: string; override: FileOverrideInput | null }[] = [];

    const decodeUploadedName = (rawName: string, explicitUtf8?: string): string => {
      if (explicitUtf8 && explicitUtf8.trim()) return explicitUtf8.trim();
      if (!rawName) return '';
      // 若已包含 >0xFF 的 Unicode 字符（如标准 UTF-8 中文），直接保留，避免 latin1 强转毁成乱码
      if (/[^\x00-\xff]/.test(rawName)) return rawName;
      // 仅当存在 0x80-0xFF 高字节（经典 Multer/busboy latin1 编码 UTF-8 字节流）且可无损解为合法 UTF-8 时转换
      if (/[\x80-\xff]/.test(rawName)) {
        const candidate = Buffer.from(rawName, 'latin1').toString('utf8');
        if (!candidate.includes('\uFFFD') && /[^\x00-\xff]/.test(candidate)) {
          return candidate;
        }
      }
      return rawName;
    };

    for (let i = 0; i < uploadedFiles.length; i += 1) {
      const file = uploadedFiles[i];
      const fallbackName = decodeUploadedName(file.originalname || `file_${i}`);
      const rawRel = rawRelPaths[i] || fallbackName;
      if (shouldIgnoreRel(rawRel)) continue;

      const { rootFolder, innerRel } = stripLeadingFolder(rawRel);
      if (!detectedRoot && rootFolder) detectedRoot = rootFolder;
      if (!innerRel || shouldIgnoreRel(innerRel)) continue;

      validEntries.push({ file, innerRel, override: rawOverrides[i] || null });
    }

    if (validEntries.length === 0) {
      return res.status(400).json({ error: '文件夹内没有可导入的有效内容（已自动跳过系统隐藏文件）' });
    }

    const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    let name = appendToProject || String(req.body?.name || '').trim() || detectedRoot || `导入剧目_${today}`;
    name = name.replace(/[\/\\:*?"<>|]/g, '').trim() || `导入剧目_${today}`;
    if (!appendToProject && !name.startsWith('《')) name = `《${name}》`;

    const pDir = safeProjectPath(name);
    const isExistingAppend = Boolean(appendToProject && fs.existsSync(pDir));
    for (const sub of PROJECT_DIRS) {
      fs.mkdirSync(path.join(pDir, sub), { recursive: true });
    }

    const usedDest = new Set<string>();
    const classifiedItems: ClassifiedItem[] = [];
    const pitchCandidateTexts: string[] = [];
    const newAssetMeta: Record<string, { targetDir: string; entityName: string; roleTag: string; note: string; updatedAt: string }> = {};
    let importedExactPitchCard = false;

    for (const { file, innerRel, override } of validEntries) {
      const item = classifyImportedFile(innerRel, file.buffer);

      // 尊重用户在「智能映射预览」阶段的手动归档或留档决定
      if (override) {
        if (override.disposition === 'recorded' || override.targetDir === '99_导入留档') {
          item.matchStatus = 'recorded';
          item.destRel = `99_导入留档/${item.originalRel}`;
          item.step = override.step || item.step || 'UNASSIGNED';
          item.categoryLabel = '遗留资料（人工确认留档）';
          item.usageHint = override.note?.trim() || item.usageHint || '人工选择作为遗留资料留档，可在协作信箱中指派 Agent 吸收或挂载为资产';
        } else if (override.targetDir && ALLOWED_UPLOAD_DIRS.has(override.targetDir)) {
          const baseName = sanitizeFilename(path.basename(item.originalRel));
          const cleanEntity = override.entityName?.trim().replace(/[\x00-\x1f<>:"/\\|?*]/g, '_') || '';
          const finalFileName =
            cleanEntity && !baseName.startsWith(cleanEntity) ? `${cleanEntity}_${baseName}` : baseName;
          item.destRel = path.posix.join(override.targetDir, finalFileName);
          item.step = override.step || inferStepFromDir(override.targetDir);
          item.matchStatus = 'matched';
          item.categoryLabel = labelFromTargetDir(override.targetDir);
          item.usageHint = `人工手动归档至 ${override.targetDir}/`;
        }
      }

      // 防止覆盖已有或本次导入的同名文件
      let finalDestRel = item.destRel;
      const shouldAvoidExisting = isExistingAppend && fs.existsSync(safeProjectPath(name, finalDestRel));
      if (usedDest.has(finalDestRel) || shouldAvoidExisting) {
        const parsed = path.posix.parse(finalDestRel);
        let seq = 2;
        while (
          usedDest.has(path.posix.join(parsed.dir, `${parsed.name}_${seq}${parsed.ext}`)) ||
          (isExistingAppend && fs.existsSync(safeProjectPath(name, path.posix.join(parsed.dir, `${parsed.name}_${seq}${parsed.ext}`))))
        ) {
          seq += 1;
        }
        finalDestRel = path.posix.join(parsed.dir, `${parsed.name}_${seq}${parsed.ext}`);
      }
      usedDest.add(finalDestRel);
      item.destRel = finalDestRel;

      const fullDest = safeProjectPath(name, finalDestRel);
      fs.mkdirSync(path.dirname(fullDest), { recursive: true });
      fs.writeFileSync(fullDest, file.buffer);
      classifiedItems.push(item);

      if (override?.entityName?.trim() || override?.note?.trim()) {
        newAssetMeta[finalDestRel] = {
          targetDir: path.posix.dirname(finalDestRel),
          entityName: override.entityName?.trim() || '',
          roleTag: item.categoryLabel,
          note: override.note?.trim() || '',
          updatedAt: nowStr(),
        };
      }

      if (finalDestRel.startsWith('00_立项/立项卡_') && item.ext === '.md') {
        importedExactPitchCard = true;
      }
      if (
        autoExtractPitch &&
        (item.ext === '.md' || item.ext === '.txt') &&
        (item.step === 'S1' || item.step === 'S2' || item.step === 'S3')
      ) {
        pitchCandidateTexts.push(file.buffer.toString('utf8'));
      }
    }

    // 仅补齐缺失的洁净基础台账与立项卡，绝不覆盖已有数据，绝不写入示例剧内容
    const cleanLedgers = initCleanImportLedgers(name);
    for (const [rel, body] of Object.entries(cleanLedgers)) {
      const full = safeProjectPath(name, rel);
      if (!fs.existsSync(full)) {
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, body, 'utf8');
      }
    }

    // 自动抽取导入文本中的立项字段并回填至 00_立项/立项卡_v01.md（仅在尚未自带立项卡时）
    let extractedPitchFields: string[] = [];
    if (autoExtractPitch && !importedExactPitchCard && !isExistingAppend && pitchCandidateTexts.length > 0) {
      const mergedFields: Record<string, string> = {};
      for (const txt of pitchCandidateTexts) {
        const fields = extractPitchFieldsFromText(txt);
        for (const [k, v] of Object.entries(fields)) {
          if (!mergedFields[k] && v) mergedFields[k] = v;
        }
      }
      const cardPath = safeProjectPath(name, '00_立项/立项卡_v01.md');
      if (fs.existsSync(cardPath) && Object.keys(mergedFields).length > 0) {
        const currentCard = fs.readFileSync(cardPath, 'utf8');
        const { md, filledKeys } = mergePitchFieldsIntoCard(currentCard, mergedFields);
        if (filledKeys.length > 0) {
          fs.writeFileSync(cardPath, md, 'utf8');
          extractedPitchFields = filledKeys;
        }
      }
    }

    const matchedStepSet = new Set(
      classifiedItems.filter((i) => i.matchStatus === 'matched' && i.step !== 'UNASSIGNED').map((i) => i.step),
    );
    for (const sid of matchedStepSet) {
      const firstHit = classifiedItems.find((i) => i.matchStatus === 'matched' && i.step === sid);
      updateFlowStatus(pDir, sid, '进行中', firstHit ? path.parse(firstHit.destRel).name : undefined);
    }

    const matchedCount = classifiedItems.filter((i) => i.matchStatus === 'matched').length;
    const isActionableRecorded = (i: ClassifiedItem) =>
      i.matchStatus === 'recorded' && !i.silentArchive && !isSilentArchiveFile(i.originalRel || i.destRel);
    const recordedItems = classifiedItems.filter(isActionableRecorded);
    const recordedCount = recordedItems.length;

    const manifestPath = path.join(pDir, '.pipeline/import_manifest.json');
    const prevManifest = isExistingAppend ? readJsonSafe<ImportManifestData | null>(manifestPath, null) : null;
    const mergedItems = prevManifest ? [...classifiedItems, ...(prevManifest.items || [])] : classifiedItems;
    const manifest: ImportManifestData = {
      importedAt: nowStr(),
      sourceFolder: detectedRoot || prevManifest?.sourceFolder || name,
      totalFiles: mergedItems.length,
      matchedCount: mergedItems.filter((i) => i.matchStatus === 'matched').length,
      recordedCount: mergedItems.filter(isActionableRecorded).length,
      extractedPitchFields: extractedPitchFields.length ? extractedPitchFields : prevManifest?.extractedPitchFields || [],
      items: mergedItems,
    };
    writeJson(manifestPath, manifest);

    // 仅将正文型未匹配/人工留档资料写入 .pipeline/inbox.json（README.md 已静默归入 99_导入留档，不污染待办计数）
    const inboxFile = path.join(pDir, '.pipeline/inbox.json');
    const existingInbox = readJsonSafe<{ tasks: Record<string, unknown>[] }>(inboxFile, { tasks: [] });
    const baseTs = Date.now();
    const recordedTasks = recordedItems.map((it, idx) => ({
      id: `imp_${baseTs}_${idx}`,
      created_at: new Date().toISOString(),
      step: it.step,
      action: 'import_recorded',
      category: 'recorded',
      target: { file: it.destRel, originalRel: it.originalRel },
      payload: {
        category: it.categoryLabel,
        legacy_type: '遗留资料',
        usage_hint: it.usageHint,
        status_label: '遗留资料 · 暂未导入主表（已完整留档）',
        note: `${it.categoryLabel}｜${it.usageHint}`,
      },
      status: 'pending',
    }));
    existingInbox.tasks = [...recordedTasks, ...(existingInbox.tasks || [])];
    writeJson(inboxFile, existingInbox);

    const stateFile = path.join(pDir, '.pipeline/state.json');
    const existingState = readJsonSafe<{
      dramaName?: string;
      currentStep?: string;
      s7Protocol?: S7Protocol;
      stars?: Record<string, unknown>;
      stepGates?: Record<string, string>;
      assetMeta?: Record<string, unknown>;
    }>(stateFile, {});
    const stepOrderDesc = ['S8', 'S7', 'S6', 'S5', 'S4', 'S3', 'S2', 'S1'] as const;
    const inferredHighestStep = stepOrderDesc.find((sid) => matchedStepSet.has(sid)) || 'S1';
    const startStep = isExistingAppend
      ? matchedStepSet.has('S4')
        ? 'S4'
        : matchedStepSet.has('S7')
          ? 'S7'
          : inferredHighestStep !== 'S1'
            ? inferredHighestStep
            : existingState.currentStep || 'S1'
      : inferredHighestStep;

    writeJson(stateFile, {
      dramaName: name,
      currentStep: startStep,
      s7Protocol: existingState.s7Protocol || 'doubao-five-part',
      stars: existingState.stars || {},
      stepGates: existingState.stepGates || {},
      assetMeta: { ...(existingState.assetMeta || {}), ...newAssetMeta },
    });

    const modeDesc = isExistingAppend
      ? '追加资产/素材导入'
      : importMode === 'script-only'
        ? '分离导入（先导剧本）'
        : '一键全量导入';

    writeJson(path.join(pDir, '.pipeline/outbox.json'), {
      status: 'idle',
      message: `已完成${modeDesc}：自动匹配 ${matchedCount} 项，遗留资料留档 ${recordedCount} 项`,
      updatedAt: nowStr(),
    });

    appendChangeLog(
      pDir,
      modeDesc,
      'v01',
      `无损导入 ${classifiedItems.length} 个文件（自动匹配 ${matchedCount} 项，遗留资料留档 ${recordedCount} 项${extractedPitchFields.length ? `，立项回填 ${extractedPitchFields.length} 项` : ''}）`,
      `来源目录：${detectedRoot || name}`,
      '右侧协作信箱已列出所有遗留资料，支持指派 Agent 吸收或挂载为独立资产',
    );
    updateProgressFile(pDir, name, startStep, '进行中', `${modeDesc} ${classifiedItems.length} 文件`);

    broadcast(isExistingAppend ? 'fs-change' : 'project-created', { name, project: name, rel: '.pipeline/import_manifest.json', ts: Date.now() });
    res.json({
      ok: true,
      name,
      currentStep: startStep,
      appended: isExistingAppend,
      summary: {
        totalFiles: classifiedItems.length,
        matchedCount,
        recordedCount,
        extractedPitchFields,
        recordedItems: recordedItems.map((it) => ({
          destRel: it.destRel,
          originalRel: it.originalRel,
          step: it.step,
          categoryLabel: it.categoryLabel,
          usageHint: it.usageHint,
        })),
      },
    });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '文件夹导入失败' });
  }
});

// 整个剧目打包为 ZIP 下载（含剧本、立项、资产、分镜、视频与 .pipeline 台账，零遗漏）
app.get('/api/projects/:name/export', (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const pDir = safeProjectPath(name);
    if (!fs.existsSync(pDir)) return res.status(404).json({ error: '剧目不存在' });

    const safeZipName = `${name.replace(/[\/\\:*?"<>|]/g, '_')}.zip`;
    const archive = createZipArchive({ zlib: { level: 6 } });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="drama-export.zip"; filename*=UTF-8''${encodeURIComponent(safeZipName)}`,
    );

    archive.on('error', (err: Error) => {
      if (!res.headersSent) {
        res.status(500).json({ error: err.message || '打包失败' });
      } else {
        res.end();
      }
    });
    archive.pipe(res);
    archive.directory(pDir, name);
    archive.finalize();
  } catch (e) {
    if (!res.headersSent) {
      res.status(400).json({ error: e instanceof Error ? e.message : '打包下载失败' });
    }
  }
});

// 删除并清空指定剧目（严格限定在剧库根目录内，绝不越界）
app.delete('/api/projects/:name', (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const rootAbs = path.resolve(activeRoot);
    const pDir = safeProjectPath(name);
    if (!fs.existsSync(pDir)) return res.status(404).json({ error: '剧目不存在' });
    if (pDir === rootAbs || !pDir.startsWith(rootAbs + path.sep)) {
      return res.status(400).json({ error: '非法删除路径' });
    }
    fs.rmSync(pDir, { recursive: true, force: true });
    broadcast('project-deleted', { name, ts: Date.now() });
    res.json({ ok: true, deleted: name });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '删除失败' });
  }
});

// 人工修改已导入资产/文件的归属目录、归属人物/编号、文件名或备注（也用于信箱遗留资料一键挂载为独立资产）
app.post('/api/projects/:name/files/reclassify', (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const {
      rel,
      targetDir,
      newName,
      entityName,
      roleTag,
      note,
      applyEntityPrefix,
      taskId,
    } = req.body as {
      rel: string;
      targetDir: string;
      newName?: string;
      entityName?: string;
      roleTag?: string;
      note?: string;
      applyEntityPrefix?: boolean;
      taskId?: string;
    };

    if (!rel || typeof rel !== 'string') return res.status(400).json({ error: '缺少源文件路径 rel' });
    if (!targetDir || !ALLOWED_UPLOAD_DIRS.has(targetDir)) {
      return res.status(400).json({ error: '不允许移动到该目标目录' });
    }

    const pDir = safeProjectPath(name);
    const srcFull = safeProjectPath(name, rel);
    if (!fs.existsSync(srcFull)) return res.status(404).json({ error: '源文件不存在' });

    const origExt = path.extname(rel);
    let desiredBase = newName?.trim() ? sanitizeFilename(newName.trim()) : path.basename(rel);
    if (origExt && !path.extname(desiredBase)) {
      desiredBase = `${desiredBase}${origExt}`;
    }

    const cleanEntity = entityName?.trim().replace(/[\x00-\x1f<>:"/\\|?*]/g, '_') || '';
    if (applyEntityPrefix && cleanEntity && !desiredBase.startsWith(cleanEntity)) {
      desiredBase = `${cleanEntity}_${desiredBase}`;
    }

    let finalRel = path.posix.join(targetDir, desiredBase);
    let destFull = safeProjectPath(name, finalRel);

    if (path.resolve(destFull) !== path.resolve(srcFull)) {
      if (fs.existsSync(destFull)) {
        const parsed = path.posix.parse(finalRel);
        let seq = 2;
        while (fs.existsSync(safeProjectPath(name, path.posix.join(parsed.dir, `${parsed.name}_${seq}${parsed.ext}`)))) {
          seq += 1;
        }
        finalRel = path.posix.join(parsed.dir, `${parsed.name}_${seq}${parsed.ext}`);
        destFull = safeProjectPath(name, finalRel);
      }
      fs.mkdirSync(path.dirname(destFull), { recursive: true });
      try {
        fs.renameSync(srcFull, destFull);
      } catch {
        fs.copyFileSync(srcFull, destFull);
        fs.unlinkSync(srcFull);
      }
    }

    const stateFile = path.join(pDir, '.pipeline/state.json');
    const state = readJsonSafe<{
      dramaName: string;
      currentStep: string;
      s7Protocol?: S7Protocol;
      stars: Record<string, { rel: string; adoptedAt: string; stepId: string }>;
      stepGates: Record<string, string>;
      assetMeta?: Record<string, { targetDir: string; entityName: string; roleTag: string; note: string; updatedAt: string }>;
    }>(stateFile, { dramaName: name, currentStep: 'S4', stars: {}, stepGates: {}, assetMeta: {} });

    // 同步更新已采用 ★ 引用路径
    for (const [gKey, adoption] of Object.entries(state.stars || {})) {
      if (adoption.rel === rel) {
        state.stars[gKey] = { ...adoption, rel: finalRel };
      }
    }

    state.assetMeta = state.assetMeta || {};
    if (finalRel !== rel && state.assetMeta[rel]) {
      delete state.assetMeta[rel];
    }
    const metaEntry = {
      targetDir,
      entityName: entityName?.trim() || '',
      roleTag: roleTag?.trim() || labelFromTargetDir(targetDir),
      note: note?.trim() || '',
      updatedAt: nowStr(),
    };
    state.assetMeta[finalRel] = metaEntry;
    writeJson(stateFile, state);

    // 同步更新 import_manifest.json 中的记录状态
    const manifestFile = path.join(pDir, '.pipeline/import_manifest.json');
    if (fs.existsSync(manifestFile)) {
      const mf = readJsonSafe<ImportManifestData | null>(manifestFile, null);
      if (mf && Array.isArray(mf.items)) {
        for (const it of mf.items) {
          if (it.destRel === rel) {
            it.destRel = finalRel;
            it.step = inferStepFromDir(targetDir);
            it.matchStatus = targetDir === '99_导入留档' ? 'recorded' : 'matched';
            it.categoryLabel = labelFromTargetDir(targetDir);
            it.usageHint = `人工调整归属至 ${targetDir}/${entityName?.trim() ? `（归属：${entityName.trim()}）` : ''}`;
          }
        }
        mf.matchedCount = mf.items.filter((i) => i.matchStatus === 'matched').length;
        mf.recordedCount = mf.items.filter((i) => i.matchStatus === 'recorded').length;
        writeJson(manifestFile, mf);
      }
    }

    // 若从信箱遗留资料直接挂载，顺带将该信箱条目置为已完成
    if (taskId) {
      const inboxFile = path.join(pDir, '.pipeline/inbox.json');
      const inbox = readJsonSafe<{ tasks: { id: string; status: string; completed_at?: string; payload?: Record<string, string> }[] }>(
        inboxFile,
        { tasks: [] },
      );
      const found = inbox.tasks.find((t) => t.id === taskId);
      if (found) {
        found.status = 'done';
        found.completed_at = nowStr();
        found.payload = {
          ...(found.payload || {}),
          mounted_to: finalRel,
          status_label: `已作为独立资产挂载至 ${finalRel}`,
        };
        writeJson(inboxFile, inbox);
      }
    }

    appendChangeLog(
      pDir,
      path.basename(finalRel),
      '归属调整',
      `${rel} → ${finalRel}${entityName?.trim() ? `（归属：${entityName.trim()}）` : ''}`,
      note?.trim() || '人工修正资产分类/归属信息',
      '已热更新画布与 Agent 实时简报',
    );

    broadcast('fs-change', { event: 'change', project: name, rel: finalRel, ts: Date.now() });
    res.json({ ok: true, oldRel: rel, newRel: finalRel, assetMeta: metaEntry });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '修改资产归属失败' });
  }
});

app.get('/api/projects/:name/state', (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const pDir = safeProjectPath(name);
    if (!fs.existsSync(pDir)) return res.status(404).json({ error: '剧目不存在' });

    const rootInfo = checkRoot();
    const files = listFilesRecursive(pDir, pDir);
    const state = readJsonSafe<{
      dramaName: string;
      currentStep: string;
      s7Protocol?: S7Protocol;
      stars: Record<string, { rel: string; adoptedAt: string; stepId: string }>;
      stepGates: Record<string, string>;
      assetMeta?: Record<string, { targetDir: string; entityName: string; roleTag: string; note: string; updatedAt: string }>;
    }>(path.join(pDir, '.pipeline/state.json'), {
      dramaName: name,
      currentStep: 'S1',
      s7Protocol: 'doubao-five-part',
      stars: {},
      stepGates: {},
      assetMeta: {},
    });
    const s7Protocol: S7Protocol = state.s7Protocol === 'compact' ? 'compact' : 'doubao-five-part';
    state.s7Protocol = s7Protocol;
    state.assetMeta = state.assetMeta || {};

    const rawInbox = readJsonSafe<{
      tasks: {
        id: string;
        step: string;
        action: string;
        category?: string;
        target?: { file?: string; originalRel?: string };
        payload?: Record<string, string>;
        status: string;
      }[];
    }>(path.join(pDir, '.pipeline/inbox.json'), { tasks: [] });
    // 过滤目录说明类 README.md 的历史留档噪音，只保留正文型待裁决项
    const inbox = {
      tasks: (rawInbox.tasks || []).filter((t) => {
        const isRec = t.category === 'recorded' || t.action === 'import_recorded';
        if (!isRec) return true;
        return !isSilentArchiveFile(t.target?.file || t.target?.originalRel || '');
      }),
    };
    const outbox = readJsonSafe(path.join(pDir, '.pipeline/outbox.json'), {
      status: 'idle',
      message: '就绪',
      updatedAt: '',
    });
    const importManifest = readJsonSafe<ImportManifestData | null>(
      path.join(pDir, '.pipeline/import_manifest.json'),
      null,
    );

    const byDir: Record<string, FileEntry[]> = {};
    for (const f of files) {
      const top = f.rel.split('/')[0];
      byDir[top] = byDir[top] || [];
      byDir[top].push(f);
    }

    const readDoc = (rel: string) => {
      const f = path.join(pDir, rel);
      return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
    };

    const stepGates = state.stepGates || {};
    // 确定全局唯一的「当前」推进步骤（绝不出现 5 个步骤同时「进行中 · 当前」）
    let canonicalCurrentStep = state.currentStep || 'S1';
    if (stepGates[canonicalCurrentStep] === 'PASS' || stepGates[canonicalCurrentStep] === 'WAIVE') {
      const firstUnfinished = STEPS.find((s) => stepGates[s.id] !== 'PASS' && stepGates[s.id] !== 'WAIVE');
      canonicalCurrentStep = firstUnfinished ? firstUnfinished.id : STEPS[STEPS.length - 1].id;
    }
    state.currentStep = canonicalCurrentStep;

    const currentStepIdx = Math.max(
      0,
      STEPS.findIndex((s) => s.id === canonicalCurrentStep),
    );
    const lintReports: Record<string, LintReport> = {};
    const stepStatuses: Record<string, '未开始' | '进行中' | '待修' | '已完成'> = {};

    for (let idx = 0; idx < STEPS.length; idx += 1) {
      const stepId = STEPS[idx].id;
      const gate = stepGates[stepId];
      const hasFiles = stepHasDeliverableFiles(files, stepId);
      const isStarted = idx <= currentStepIdx || Boolean(gate) || hasFiles;

      if (['S1', 'S2', 'S3', 'S4', 'S5', 'S7'].includes(stepId)) {
        if (!isStarted) {
          lintReports[stepId] = {
            step: stepId,
            passed: true,
            started: false,
            issues: [],
            checkedFiles: [],
          };
        } else {
          const unitFiles = pickLatestLogicalUnitFiles(files, stepId);
          const mergedIssues: LintReport['issues'] = [];
          for (const fileObj of unitFiles) {
            const abs = path.join(pDir, fileObj.rel);
            const content = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
            const rep = runStepLint({
              step: stepId,
              filePath: fileObj.rel,
              content,
              rootOk: rootInfo.ok,
              strictPrimary: false,
              s7Protocol,
            });
            mergedIssues.push(...rep.issues);
          }
            lintReports[stepId] = {
              step: stepId,
              passed: mergedIssues.length === 0,
              started: true,
              issues: mergedIssues,
              checkedFiles: unitFiles.map((f) => f.rel),
            };
          }
        } else if (stepId === 'S8') {
          const finalClips = files.filter(
            (f) => f.rel.startsWith('05_成片/') && ['.mp4', '.mov', '.webm'].includes(f.ext),
          );
          const s8Issues: LintReport['issues'] =
            isStarted && finalClips.length === 0
              ? [
                  {
                    code: 'F8',
                    loc: '05_成片/',
                    excerpt: '当前 0 段成片视频',
                    problem: '成片区尚未放入任何成片视频（.mp4 / .mov / .webm）',
                    fix: '先从 S7 汇入片段或上传至少 1 段完整成片，再点击完成本步',
                    impact: '0 成片无法交付成片阶段',
                  },
                ]
              : [];
          lintReports[stepId] = {
            step: stepId,
            passed: s8Issues.length === 0,
            started: isStarted,
            issues: s8Issues,
            checkedFiles: finalClips.map((f) => f.rel),
          };
        }

      const issueCount = lintReports[stepId]?.issues?.length || 0;
      if (gate === 'PASS' || gate === 'WAIVE') {
        stepStatuses[stepId] = '已完成';
      } else if (isStarted && (issueCount > 0 || gate === 'FAIL')) {
        stepStatuses[stepId] = '待修';
      } else if (stepId === canonicalCurrentStep) {
        // 严格保证同一时刻全站最多只有 1 个步骤处于「进行中」
        stepStatuses[stepId] = '进行中';
      } else {
        stepStatuses[stepId] = '未开始';
      }
    }

    // 与 00_立项/流程状态.md 同步唯一真值（统一四词：未开始 / 进行中 / 待修 / 已完成）
    syncFlowStatusFromTruth(pDir, stepStatuses, stepGates, lintReports, files);

    // 从 S1 最新立项卡读取「画幅 / 平台」，供 S6/S4 画布自适应横竖屏比例
    let aspectRatio: '16:9' | '9:16' | 'auto' = 'auto';
    let aspectLabel = '';
    const latestS1 = pickLatestLogicalUnitFiles(files, 'S1')[0];
    if (latestS1) {
      const s1Text = readDoc(latestS1.rel);
      const pitchFields = extractPitchFieldsFromText(s1Text);
      const rawAspect = String(pitchFields['画幅 / 平台'] || '')
        .replace(/[·・]\s*自动保存验证[A-Za-z0-9_-]*/gi, '')
        .replace(/[^\u4e00-\u9fa5A-Za-z0-9\s:：/×\-（）()·.+]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      aspectLabel = rawAspect;
      if (/16\s*[:：]\s*9|横屏|横版|宽屏|16x9/i.test(rawAspect)) {
        aspectRatio = '16:9';
      } else if (/9\s*[:：]\s*16|竖屏|竖版|9x16/i.test(rawAspect)) {
        aspectRatio = '9:16';
      }
    }

    const episodes = detectEpisodes(files);
    const assetLinkage = computeAssetLinkage(pDir, files, state);
    const contextBrief = buildAndWriteContextBrief(
      pDir,
      name,
      state,
      inbox,
      lintReports,
      importManifest,
      assetLinkage,
    );

    res.json({
      name,
      root: rootInfo,
      state,
      stepStatuses,
      files,
      byDir,
      episodes,
      aspectRatio,
      aspectLabel,
      assetLinkage,
      inbox,
      outbox,
      importManifest,
      lintReports,
      contextBrief,
      ledgers: {
        flowStatus: readDoc('00_立项/流程状态.md'),
        progress: readDoc('00_立项/进度.md'),
        changeLog: readDoc('00_立项/变更记录.md'),
        auditLog: readDoc('00_立项/审核记录.md'),
        canvasBoard: readDoc('00_立项/画布板.md'),
      },
    });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '读取状态失败' });
  }
});

// 切换 S7 视频生成协议（豆包五段式 / 通用精简双轨）
app.post('/api/projects/:name/protocol', (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const protocol = req.body?.protocol;
    if (protocol !== 'doubao-five-part' && protocol !== 'compact') {
      return res.status(400).json({ error: '无效的 S7 生成协议' });
    }
    const pDir = safeProjectPath(name);
    const stateFile = path.join(pDir, '.pipeline/state.json');
    const state = readJsonSafe<Record<string, unknown>>(stateFile, { dramaName: name, currentStep: 'S7' });
    state.s7Protocol = protocol;
    writeJson(stateFile, state);
    broadcast('fs-change', { event: 'change', project: name, rel: '.pipeline/state.json', ts: Date.now() });
    res.json({ ok: true, s7Protocol: protocol });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '协议切换失败' });
  }
});

app.get('/api/projects/:name/file', (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const rel = String(req.query.rel || '');
    const full = safeProjectPath(name, rel);
    if (!fs.existsSync(full)) return res.status(404).json({ error: '文件不存在' });
    res.json({ rel, content: fs.readFileSync(full, 'utf8') });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '读取失败' });
  }
});

// 字段失焦 / 编辑即时自动保存（原位更新当前文件草稿，绝不切走丢失）
app.post('/api/projects/:name/file/autosave', (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const { rel, content, confirmedFields } = req.body as {
      rel: string;
      content: string;
      stepId?: string;
      confirmedFields?: string[];
    };
    if (typeof rel !== 'string' || typeof content !== 'string') {
      return res.status(400).json({ error: '缺少文件内容' });
    }
    const base = path.basename(rel).toLowerCase();
    if (base.includes('规范') || base.includes('指南') || /^readme/i.test(base)) {
      return res.status(403).json({ error: '只读规范文档不可直接覆盖' });
    }
    const pDir = safeProjectPath(name);
    const full = safeProjectPath(name, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');

    if (Array.isArray(confirmedFields) && confirmedFields.length > 0) {
      const stateFile = path.join(pDir, '.pipeline/state.json');
      const state = readJsonSafe<Record<string, unknown>>(stateFile, { dramaName: name, currentStep: 'S1' });
      const prevExamples = Array.isArray(state.exampleFields) ? (state.exampleFields as string[]) : [];
      const prevManual = Array.isArray(state.manualFields) ? (state.manualFields as string[]) : [];
      state.exampleFields = prevExamples.filter((f) => !confirmedFields.includes(f));
      state.manualFields = Array.from(new Set([...prevManual, ...confirmedFields]));
      writeJson(stateFile, state);
    }

    const savedAt = nowStr().slice(11); // HH:mm
    broadcast('fs-change', { event: 'change', project: name, rel, autosave: true, ts: Date.now() });
    res.json({ ok: true, rel, savedAt });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '自动保存失败' });
  }
});

// 一键根据已填核心 4 项交 AI 起草其余 13 项立项设定（绝不覆盖人工已改字段）
app.post('/api/projects/:name/auto-fill-pitch', async (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const { idea = '', rel = '00_立项/立项卡_v01.md', overwriteAiDrafts = false } = req.body as {
      idea?: string;
      rel?: string;
      overwriteAiDrafts?: boolean;
    };
    const pDir = safeProjectPath(name);
    const full = safeProjectPath(name, rel);
    if (!fs.existsSync(full)) return res.status(404).json({ error: '未找到立项卡文件' });

    const original = fs.readFileSync(full, 'utf8');
    const existingFields = extractPitchFieldsFromText(original);
    const effectiveIdea = idea.trim() || existingFields['组合逻辑（一句）'] || '';

    const stateFile = path.join(pDir, '.pipeline/state.json');
    const state = readJsonSafe<Record<string, unknown>>(stateFile, { dramaName: name, currentStep: 'S1' });
    const prevExamples = Array.isArray(state.exampleFields) ? (state.exampleFields as string[]) : [];
    const prevManual = Array.isArray(state.manualFields) ? (state.manualFields as string[]) : [];
    const exampleSet = new Set(prevExamples);
    const manualSet = new Set(prevManual);

    // 已有非空值且不在 exampleFields 里的字段一律视作人工填写，绝不覆盖
    const CORE_KEYS = new Set(['暂定片名', '组合逻辑（一句）', '集数 × 单集时长', '画幅 / 平台']);
    for (const [k, rawVal] of Object.entries(existingFields)) {
      const clean = (rawVal || '').replace(/^\*\*|\*\*$/g, '').trim();
      if (clean && !exampleSet.has(k)) {
        manualSet.add(k);
      }
    }

    let suggested: Record<string, string> = buildStarterPitchFromIdea(name, effectiveIdea);

    if (effectiveIdea) {
      try {
        const coreContext = Array.from(CORE_KEYS)
          .map((k) => `${k}：${existingFields[k] || (k === '暂定片名' ? name : '未填')}`)
          .join('\n');
        const prompt = `根据以下短剧核心立项信息，补全其余短剧立项卡字段，以纯 JSON 对象返回（键名必须严格一致，不要 markdown 代码块，值简洁明了且无星号）：\n${coreContext}\n字段键列表：${JSON.stringify(Object.keys(suggested))}`;
        const aiRes = await callStudioTextAI({
          activeRoot,
          systemInstruction: '你是资深短剧制片策划，只输出符合字段键列表的纯 JSON 对象。',
          prompt,
          jsonMode: true,
        });
        const parsed = JSON.parse(aiRes.text) as Record<string, string>;
        if (parsed && typeof parsed === 'object') {
          suggested = { ...suggested, ...parsed, 暂定片名: existingFields['暂定片名'] || name };
        }
      } catch {
        // Fallback smoothly to deterministic starter fill
      }
    }

    // 只起草空字段（或明确允许刷新且未被人工改过的 AI 起草字段），绝不覆盖人工已改项与核心 4 项已有值
    const toMerge: Record<string, string> = {};
    const newlyFilled: string[] = [];
    for (const [k, v] of Object.entries(suggested)) {
      if (manualSet.has(k)) continue;
      const cur = (existingFields[k] || '').replace(/^\*\*|\*\*$/g, '').trim();
      if (CORE_KEYS.has(k) && cur) continue;
      const canFill = !cur || (overwriteAiDrafts && exampleSet.has(k));
      if (canFill && v) {
        toMerge[k] = String(v).replace(/^\*\*|\*\*$/g, '').trim();
        if (!CORE_KEYS.has(k)) newlyFilled.push(k);
      }
    }

    const updated = mergePitchFieldsIntoCard(original, toMerge);
    fs.writeFileSync(full, updated.md, 'utf8');

    const nextExamples = Array.from(new Set([...prevExamples.filter((f) => !manualSet.has(f)), ...newlyFilled]));
    const nextManual = Array.from(manualSet);
    state.exampleFields = nextExamples;
    state.manualFields = nextManual;
    writeJson(stateFile, state);

    broadcast('fs-change', { event: 'change', project: name, rel, autosave: true, ts: Date.now() });
    res.json({
      ok: true,
      rel,
      content: updated.md,
      filledFields: newlyFilled,
      exampleFields: nextExamples,
      manualFields: nextManual,
    });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '自动起草失败' });
  }
});

// 为尚未有交付物的步骤创建干净空白起步文档
app.post('/api/projects/:name/step-starter', (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const stepId = String(req.body?.stepId || '');
    const pDir = safeProjectPath(name);
    const starter = initStepStarterFile(stepId, name);
    if (!starter) return res.status(400).json({ error: '该步骤无需空白模板' });
    const full = safeProjectPath(name, starter.rel);
    if (!fs.existsSync(full)) {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, starter.content, 'utf8');
      updateFlowStatus(pDir, stepId, '进行中', path.parse(starter.rel).name, '已创建空白起步稿');
      broadcast('fs-change', { event: 'add', project: name, rel: starter.rel, ts: Date.now() });
    }
    res.json({ ok: true, rel: starter.rel });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '创建起步文档失败' });
  }
});

app.post('/api/projects/:name/file/save-version', (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const { rel, content, stepId, reason } = req.body as {
      rel: string;
      content: string;
      stepId?: string;
      reason?: string;
    };
    if (typeof rel !== 'string' || typeof content !== 'string') {
      return res.status(400).json({ error: '缺少 rel 或 content' });
    }
    const pDir = safeProjectPath(name);
    // 验证原路径合法
    safeProjectPath(name, rel);
    const newRel = nextVersionPath(rel, pDir);
    const fullNew = safeProjectPath(name, newRel);
    fs.mkdirSync(path.dirname(fullNew), { recursive: true });
    fs.writeFileSync(fullNew, content, 'utf8');

    const baseName = path.parse(newRel).name;
    if (stepId) {
      updateFlowStatus(pDir, stepId, '进行中', baseName, '已存新版本');
      updateProgressFile(pDir, name, stepId, '进行中', baseName);
    }
    appendChangeLog(
      pDir,
      path.basename(rel),
      baseName,
      reason?.trim() || '保存新版本',
      '人工修订',
      `${stepId || ''} 下游待复核`,
    );

    broadcast('fs-change', { event: 'add', project: name, rel: newRel, ts: Date.now() });
    res.json({ ok: true, newRel });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '保存失败' });
  }
});

app.post('/api/projects/:name/star', (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const { groupKey, rel, stepId } = req.body as { groupKey: string; rel: string; stepId: string };
    const pDir = safeProjectPath(name);
    safeProjectPath(name, rel);

    const stateFile = path.join(pDir, '.pipeline/state.json');
    const state = readJsonSafe<{
      dramaName: string;
      currentStep: string;
      stars: Record<string, { rel: string; adoptedAt: string; stepId: string }>;
      stepGates: Record<string, string>;
    }>(stateFile, { dramaName: name, currentStep: stepId || 'S4', stars: {}, stepGates: {} });
    state.stars = state.stars || {};
    state.stars[groupKey] = { rel, adoptedAt: nowStr(), stepId };
    writeJson(stateFile, state);

    const boardFile = path.join(pDir, '00_立项/画布板.md');
    const downstream = stepId === 'S4' ? 'S5/S6 引用镜待复审' : 'S7 对应生成组待复审';
    fs.appendFileSync(boardFile, `| ${nowStr()} | ${groupKey} ★ | ${rel} | 已同步 | ${downstream} |\n`, 'utf8');
    appendChangeLog(pDir, groupKey, path.basename(rel), `画布选定 ★采用：${rel}`, '人工审图定版', downstream);

    broadcast('fs-change', { event: 'change', project: name, rel: '00_立项/画布板.md', ts: Date.now() });
    res.json({ ok: true, stars: state.stars });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '标记采用失败' });
  }
});

app.post('/api/projects/:name/inbox', (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const { step, action, category, target, payload } = req.body as {
      step: string;
      action: string;
      category?: string;
      target?: { file?: string; originalRel?: string };
      payload?: Record<string, string>;
    };
    const pDir = safeProjectPath(name);
    const inboxFile = path.join(pDir, '.pipeline/inbox.json');
    const stateFile = path.join(pDir, '.pipeline/state.json');
    const auditFile = path.join(pDir, '00_立项/审核记录.md');

    const inbox = readJsonSafe<{ tasks: Record<string, unknown>[] }>(inboxFile, { tasks: [] });
    const state = readJsonSafe<{
      dramaName: string;
      currentStep: string;
      s7Protocol?: S7Protocol;
      stars: Record<string, unknown>;
      stepGates: Record<string, string>;
      exampleFields?: string[];
      assetMeta?: Record<string, unknown>;
    }>(stateFile, { dramaName: name, currentStep: step || 'S1', stars: {}, stepGates: {}, assetMeta: {} });

    if (action === 'waive_step' && (!payload?.reason?.trim() || !payload?.risk?.trim())) {
      return res.status(400).json({ error: '跳过检查放行前，请先写明原因与接受的风险' });
    }

    // 后端强制复核闸门：有未过项或 S8 0 成片时拒绝 approve_step 绕过
    if (action === 'approve_step' && ['S1', 'S2', 'S3', 'S4', 'S5', 'S7', 'S8'].includes(step)) {
      const files = listFilesRecursive(pDir, pDir);
      if (step === 'S8') {
        const finalClips = files.filter(
          (f) => f.rel.startsWith('05_成片/') && ['.mp4', '.mov', '.webm'].includes(f.ext),
        );
        if (finalClips.length === 0) {
          return res.status(400).json({
            error: '至少要有 1 段成片视频（05_成片/*.mp4），才能完成本步；或点击「跳过检查并记录原因」',
          });
        }
      }
      const unitFiles = pickLatestLogicalUnitFiles(files, step);
      const s7Protocol: S7Protocol = state.s7Protocol === 'compact' ? 'compact' : 'doubao-five-part';
      const blockingIssues: LintReport['issues'] = [];
      for (const f of unitFiles) {
        const abs = path.join(pDir, f.rel);
        const content = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
        const rep = runStepLint({ step, filePath: f.rel, content, rootOk: true, strictPrimary: false, s7Protocol });
        blockingIssues.push(...rep.issues);
      }
      if (blockingIssues.length > 0) {
        return res.status(400).json({
          error: `还有 ${blockingIssues.length} 项未通过检查，请先修改完成，或点击「跳过检查并记录原因」`,
          issues: blockingIssues,
        });
      }
    }

    const task = {
      id: `task_${Date.now()}`,
      created_at: new Date().toISOString(),
      step,
      action,
      ...(category ? { category } : {}),
      target: target || {},
      payload: payload || {},
      status: ['approve_step', 'waive_step', 'revert_step'].includes(action) ? 'done' : 'pending',
    };
    inbox.tasks.unshift(task);
    writeJson(inboxFile, inbox);

    const safeCell = (s?: string) => (s || '-').replace(/\|/g, '｜').replace(/\r?\n/g, ' ');
    state.stepGates = state.stepGates || {};
    if (action === 'revert_step') {
      delete state.stepGates[step];
      state.currentStep = step;
      updateFlowStatus(pDir, step, '进行中', undefined, '已打回重做');
      updateProgressFile(pDir, name, step, '进行中');
      fs.appendFileSync(
        auditFile,
        `| ${nowStr()} | ${step} | 重做 | 进行中 | ${safeCell(target?.file)} | - | - | - | 导演打回重做 | 进行中 |\n`,
        'utf8',
      );
    } else if (action === 'approve_step' || action === 'waive_step') {
      const isWaive = action === 'waive_step';
      state.stepGates[step] = isWaive ? 'WAIVE' : 'PASS';
      if (step === 'S1') state.exampleFields = [];
      updateFlowStatus(pDir, step, '已完成', undefined, isWaive ? '跳过检查并放行' : '已通过');

      const idx = STEPS.findIndex((s) => s.id === step);
      const nextStep = idx >= 0 && idx < STEPS.length - 1 ? STEPS[idx + 1].id : step;
      state.currentStep = nextStep;

      // 进入下一步时，若下一步尚无任何交付文件，自动创建干净空白起步稿（避免 S2 空白或误显 S1）
      const curFiles = listFilesRecursive(pDir, pDir);
      if (nextStep !== step && !stepHasDeliverableFiles(curFiles, nextStep)) {
        const starter = initStepStarterFile(nextStep, name);
        if (starter) {
          const fullStarter = safeProjectPath(name, starter.rel);
          fs.mkdirSync(path.dirname(fullStarter), { recursive: true });
          fs.writeFileSync(fullStarter, starter.content, 'utf8');
        }
      }
      updateFlowStatus(pDir, nextStep, '进行中');
      updateProgressFile(pDir, name, nextStep, '进行中');

      if (!isWaive) {
        fs.appendFileSync(
          auditFile,
          `| ${nowStr()} | ${step} | 全项 | 通过 | ${safeCell(target?.file)} | - | - | - | 人工确认通过 | 已完成 |\n`,
          'utf8',
        );
      } else {
        fs.appendFileSync(
          auditFile,
          `| ${nowStr()} | ${step} | ${safeCell(payload?.reason)} | 导演确认 | ${safeCell(payload?.reason)} | ${safeCell(payload?.risk)} | ${safeCell(payload?.fixBy || '下版补齐')} |\n`,
          'utf8',
        );
      }
    } else if (action === 'reject_and_revise') {
      state.stepGates[step] = 'FAIL';
      updateFlowStatus(pDir, step, '待修', undefined, '退回修改中');
      fs.appendFileSync(
        auditFile,
        `| ${nowStr()} | ${step} | 人工审校 | 拦截 | ${safeCell(target?.file)} | - | 人工退回 | ${safeCell(payload?.reason)} | ${safeCell(payload?.fix_request)} | 待修改 |\n`,
        'utf8',
      );
    }

    writeJson(stateFile, state);
    broadcast('fs-change', { event: 'change', project: name, rel: '.pipeline/inbox.json', ts: Date.now() });
    res.json({ ok: true, task, state });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '提交指令失败' });
  }
});

app.post('/api/projects/:name/inbox/:taskId/complete', (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const { taskId } = req.params;
    const pDir = safeProjectPath(name);
    const inboxFile = path.join(pDir, '.pipeline/inbox.json');
    const inbox = readJsonSafe<{ tasks: { id: string; status: string; completed_at?: string }[] }>(inboxFile, {
      tasks: [],
    });
    const found = inbox.tasks.find((t) => t.id === taskId);
    if (!found) return res.status(404).json({ error: '任务不存在' });
    found.status = 'done';
    found.completed_at = nowStr();
    writeJson(inboxFile, inbox);
    writeJson(path.join(pDir, '.pipeline/outbox.json'), {
      status: 'done',
      message: `任务 ${taskId} 已标记完成`,
      updatedAt: nowStr(),
    });
    broadcast('fs-change', { event: 'change', project: name, rel: '.pipeline/inbox.json', ts: Date.now() });
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '操作失败' });
  }
});

// AI 辅助试跑（走统一 AI 通道：本地调试网关或 Gemini，直接落盘触发热更新）
app.post('/api/projects/:name/ai-assist', async (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const { stepId, rel, instruction, mode } = req.body as {
      stepId: string;
      rel: string;
      instruction: string;
      mode: 'revise' | 'audit';
    };
    const pDir = safeProjectPath(name);
    const full = safeProjectPath(name, rel);
    if (!fs.existsSync(full)) return res.status(404).json({ error: '目标文件不存在' });
    const original = fs.readFileSync(full, 'utf8');

    writeJson(path.join(pDir, '.pipeline/outbox.json'), {
      status: 'running',
      message: `正在执行 ${stepId} ${mode === 'audit' ? '语义审稿' : '智能改版'}...`,
      updatedAt: nowStr(),
    });

    if (mode === 'audit') {
      const aiRes = await callStudioTextAI({
        activeRoot,
        systemInstruction: '你是资深短剧制片审稿导演，语言克制精准、直指画面与可执行改法，不写客套话。',
        prompt: `请按短剧工业化审稿标准，对以下 ${stepId} 文档（${rel}）做语义级审稿，重点排查故事三门槛、白描动作（不命名情绪）、空间锚点连贯性、潜台词或视觉可执行性。请输出简洁的 Markdown 问题单（位置｜问题｜具体改法），如果没有硬伤则给出 2 条打磨建议：\n\n${original}`,
      });
      const report = aiRes.text || '未返回审稿结果';
      writeJson(path.join(pDir, '.pipeline/outbox.json'), {
        status: 'done',
        message: `${stepId} 语义审稿已完成（${aiRes.engine}）`,
        updatedAt: nowStr(),
      });
      return res.json({ ok: true, mode: 'audit', report });
    }

    const aiRes = await callStudioTextAI({
      activeRoot,
      systemInstruction:
        '你是短剧流程执行编剧与分镜师。只输出可直接落盘的完整文件正文，不要在前后添加任何解释性文字或 markdown 代码围栏。',
      prompt: `当前步骤：${stepId}\n文件路径：${rel}\n导演修改要求：${instruction}\n\n请严格保持原文件结构与格式（如果是 Markdown 表格保持 17 字段或原表格结构；如果是 CSV 严格保持 16 列逗号分隔且不加代码块包裹；严禁使用情绪词、相对方位词、#色号与空词），直接输出修改后的完整新版本全文：\n\n${original}`,
    });

    let revised = (aiRes.text || '').trim();
    revised = revised.replace(/^```[a-z]*\r?\n/i, '').replace(/\r?\n```$/, '');
    if (!revised) throw new Error('模型未返回有效内容');

    const newRel = nextVersionPath(rel, pDir);
    const fullNew = safeProjectPath(name, newRel);
    fs.writeFileSync(fullNew, revised, 'utf8');

    const baseName = path.parse(newRel).name;
    updateFlowStatus(pDir, stepId, '进行中', baseName);
    updateProgressFile(pDir, name, stepId, '进行中', baseName);
    appendChangeLog(pDir, path.basename(rel), baseName, `AI 试跑改版：${instruction.slice(0, 40)}`, 'Web 端试跑', `${stepId} 待人工复审`);
    writeJson(path.join(pDir, '.pipeline/outbox.json'), {
      status: 'done',
      message: `已生成新版本 ${newRel}`,
      updatedAt: nowStr(),
    });
    broadcast('fs-change', { event: 'add', project: name, rel: newRel, ts: Date.now() });
    res.json({ ok: true, mode: 'revise', newRel });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : 'AI 执行失败' });
  }
});

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024 * 500 } });
app.post('/api/projects/:name/upload', upload.single('file'), (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const targetDir = String(req.body?.targetDir || '05_成片');
    if (!ALLOWED_UPLOAD_DIRS.has(targetDir)) {
      return res.status(400).json({ error: '不允许上传到该目录' });
    }
    if (!req.file) return res.status(400).json({ error: '未收到文件' });
    const explicitFileName = typeof req.body?.fileName === 'string' ? req.body.fileName.trim() : '';
    const rawOriginal = req.file.originalname || 'upload.bin';
    let safeRawName = explicitFileName || rawOriginal;
    if (!explicitFileName && !/[^\x00-\xff]/.test(rawOriginal) && /[\x80-\xff]/.test(rawOriginal)) {
      const candidate = Buffer.from(rawOriginal, 'latin1').toString('utf8');
      if (!candidate.includes('\uFFFD') && /[^\x00-\xff]/.test(candidate)) {
        safeRawName = candidate;
      }
    }
    const decodedName = sanitizeFilename(safeRawName);
    const dest = safeProjectPath(name, targetDir, decodedName);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, req.file.buffer);
    appendChangeLog(
      safeProjectPath(name),
      decodedName,
      '上传',
      `文件放入 ${targetDir}/`,
      'Web 端上传同步',
      '已热更新至预览',
    );
    const rel = path.posix.join(targetDir, decodedName);
    broadcast('fs-change', { event: 'add', project: name, rel, ts: Date.now() });
    res.json({ ok: true, rel });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '上传失败' });
  }
});

// ---------- 技能持续进化循环 API（全局生效，不绑定单一剧目） ----------
app.get('/api/evolution/state', (_req: Request, res: Response) => {
  try {
    const state = getEvolutionState({ dramaRoot: activeRoot, studioDir: __dirname });
    res.json({
      ok: true,
      ...state,
      mcpScriptPath: path.resolve(__dirname, 'server/mcp-server.mjs'),
      cliScriptPath: path.resolve(__dirname, 'server/evolution-cli.mjs'),
    });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '读取进化状态失败' });
  }
});

app.post('/api/evolution/enqueue', upload.array('files', 6), (req: Request, res: Response) => {
  try {
    const body = req.body as Record<string, string | undefined>;
    const evoRoot = resolveEvolutionRoot(activeRoot);
    const uploaded = Array.isArray(req.files) ? req.files : [];
    const attachments: string[] = [];
    for (const f of uploaded) {
      const ext = path.extname(f.originalname || '.png') || '.png';
      const safeName = sanitizeFilename(`ref_${Date.now()}_${Math.random().toString(36).slice(2, 6)}${ext}`);
      const dest = path.join(evoRoot, 'uploads', safeName);
      fs.writeFileSync(dest, f.buffer);
      attachments.push(`uploads/${safeName}`);
    }
    const task = enqueueEvolution({
      dramaRoot: activeRoot,
      sourceType: body?.sourceType || 'link',
      category: body?.category || 'auto',
      rawInput: body?.rawInput || '',
      userGoal: body?.userGoal || '',
      attachments,
    });
    broadcast('fs-change', { event: 'add', project: '__evolution__', rel: '.director_evolution/queue.json', ts: Date.now() });
    res.json({ ok: true, task });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '加入进化队列失败' });
  }
});

app.post('/api/evolution/rollback', (req: Request, res: Response) => {
  try {
    const { historyId } = req.body as { historyId?: string };
    if (!historyId) return res.status(400).json({ error: '缺少 historyId' });
    const out = rollbackEvolution({ dramaRoot: activeRoot, studioDir: __dirname, historyId });
    broadcast('fs-change', { event: 'change', project: '__evolution__', rel: out.targetRel, ts: Date.now() });
    res.json(out);
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '回滚失败' });
  }
});

app.get('/api/evolution/media/*', (req: Request, res: Response) => {
  try {
    const wildcard = (req.params as Record<string, string>)['0'] || '';
    const rel = decodeURIComponent(wildcard).replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rel.startsWith('uploads/') || rel.includes('..')) return res.status(403).end();
    const evoRoot = resolveEvolutionRoot(activeRoot);
    const full = path.resolve(evoRoot, rel);
    if (!full.startsWith(path.resolve(evoRoot) + path.sep) || !fs.existsSync(full)) return res.status(404).end();
    res.sendFile(full);
  } catch {
    res.status(400).end();
  }
});

// 全流程 S1-S8 悬浮 AI 专业顾问 + 全局统筹（兼保留 s2-brainstorm 兼容路由）
async function handleStageBrainstorm(req: Request, res: Response, forcedStepId?: string) {
  try {
    const name = decodeURIComponent(req.params.name);
    const body = (req.body || {}) as {
      stepId?: string;
      activeRel?: string;
      currentDoc?: string;
      messages?: { role: 'user' | 'assistant'; text: string }[];
    };
    const stepId = (forcedStepId || body.stepId || 'S2').toUpperCase();
    const spec = STAGE_ADVISOR_SPECS[stepId] || STAGE_ADVISOR_SPECS.S2;
    const pDir = safeProjectPath(name);
    const files = listFilesRecursive(pDir, pDir);
    const state = readJsonSafe<{ s7Protocol?: S7Protocol; activeSkillSlug?: string }>(
      path.join(pDir, '.pipeline/state.json'),
      {},
    );
    const activeSkillDoc = state.activeSkillSlug ? getIndependentSkillContent(state.activeSkillSlug) : '';
    const rootInfo = checkRoot();

    // 快速汇总各阶段 Linter 拦截状况供全局统筹引用
    const lintReports: Record<string, LintReport> = {};
    for (const sid of ['S1', 'S2', 'S3', 'S4', 'S5', 'S7']) {
      const unitFiles = pickLatestLogicalUnitFiles(files, sid);
      if (unitFiles.length === 0) continue;
      const merged: LintReport['issues'] = [];
      for (const u of unitFiles) {
        const abs = path.join(pDir, u.rel);
        const c = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
        merged.push(
          ...runStepLint({
            step: sid,
            filePath: u.rel,
            content: c,
            rootOk: rootInfo.ok,
            strictPrimary: false,
            s7Protocol: state.s7Protocol === 'compact' ? 'compact' : 'doubao-five-part',
          }).issues,
        );
      }
      lintReports[sid] = { step: sid, passed: merged.length === 0, started: true, issues: merged };
    }

    const globalCtx = buildGlobalContextForAdvisor({
      pDir,
      dramaName: name,
      stepId,
      files,
      lintReports,
      s7Protocol: state.s7Protocol,
    });

    // 若前端未传入 currentDoc，后端自动抓当前阶段主文稿片段
    let effectiveDoc = typeof body.currentDoc === 'string' ? body.currentDoc : '';
    let resolvedRel = typeof body.activeRel === 'string' ? body.activeRel : '';
    if (!effectiveDoc.trim()) {
      const firstUnit = pickLatestLogicalUnitFiles(files, stepId)[0];
      if (firstUnit) {
        resolvedRel = resolvedRel || firstUnit.rel;
        const abs = path.join(pDir, firstUnit.rel);
        if (fs.existsSync(abs)) effectiveDoc = fs.readFileSync(abs, 'utf8');
      }
    }

    const historyText = (body.messages || [])
      .slice(-14)
      .map((m) => `${m.role === 'user' ? '导演（用户）' : spec.roleTitle}：${m.text}`)
      .join('\n');

    const prompt = `${globalCtx.summaryText}

【当前正在编辑的目标文件】${resolvedRel || '（当前阶段暂未选中或未生成主文档）'}
【当前阶段文档全文/摘录】
${effectiveDoc.slice(0, 3200) || '（暂无正文内容）'}

【本阶段对话记录】
${historyText || '（用户刚唤醒悬浮 AI 顾问）'}

【专业分工与输出要求】
${spec.roleRules}

请严格返回一个 JSON 对象（不要用 markdown 代码围栏包裹），结构如下：
{
  "reply": "用专业、直观、不空洞的语气回应用户（2-4句），结尾追问1个推进本阶段工作的具体问题",
  "followUps": ["2-3个用户可直接点击回复的短句建议，每条不超过20字"],
  "globalAlerts": [
    {
      "targetStep": "S4",
      "title": "如发现本阶段内容和全局上游/下游存在遗漏或吃书冲突则写1条简短告警，无冲突可返回空数组[]",
      "detail": "具体哪里遗漏或矛盾",
      "actionLabel": "去 S4 补充"
    }
  ],
  "draft": {
    "mode": "${spec.draftMode}",
    "summary": "1句话说明本次整理出的可执行成果",
    ${
      spec.draftMode === 's1_fields'
        ? `"fields": { "暂定片名": "...", "核心卖点": "..." }`
        : spec.draftMode === 's2_skeleton'
          ? `"skeleton": { "oneLine": "...", "gate1": "...", "gate2": "...", "gate3": "...", "act1": "...", "act2": "...", "act3": "..." }`
          : spec.draftMode === 's6_image_prompt'
            ? `"imagePrompt": "可直接用于生图的构图光影提示词"`
            : spec.draftMode === 's8_review_plan'
              ? `"markdown": "# 成片复盘与补拍意见单\\n...", "recommendedStep": "S7"`
              : `"markdown": "可直接写回或存为新版的当前阶段完整正文（若本轮只是纯讨论无需改稿，可设为 null）"`
    }
  }
}`;

    const stepHardRules = buildStepSkillHardRules(stepId);
    const mountedSkillNote = activeSkillDoc
      ? `\n\n=== 本项目显式挂载的独立专项技能【${state.activeSkillSlug}】（优先遵循） ===\n${activeSkillDoc.slice(0, 2600)}`
      : '';
    const aiRes = await callStudioTextAI({
      activeRoot,
      systemInstruction: `你是 AI 短剧导演台的全局悬浮 AI 顾问，当前阶段化身【${spec.roleTitle}】。坚持白描动作与可执行镜头语言，不写空词；严守当前阶段分工不越权乱改其他阶段，但一旦发现全局上下游遗漏/吃书必须通过 globalAlerts 提醒导演统筹处理。\n\n${stepHardRules}${mountedSkillNote}`,
      prompt,
      jsonMode: true,
    });

    const parsed = JSON.parse(aiRes.text || '{}') as {
      reply?: string;
      followUps?: string[];
      globalAlerts?: { targetStep: string; title: string; detail: string; actionLabel: string }[];
      draft?: Record<string, unknown> | null;
    };

    // 服务端对 AI 生成的草稿自动做一次 Linter 硬红线自检，避免把带违禁词的稿子静默放行
    const draftLintAlerts: { targetStep: string; title: string; detail: string; actionLabel: string }[] = [];
    if (parsed.draft && ['S2', 'S3', 'S4', 'S5', 'S7'].includes(stepId)) {
      let draftTextToCheck = '';
      if (typeof parsed.draft.markdown === 'string') {
        draftTextToCheck = parsed.draft.markdown;
      } else if (stepId === 'S2' && parsed.draft.skeleton && typeof parsed.draft.skeleton === 'object') {
        const sk = parsed.draft.skeleton as Record<string, string>;
        draftTextToCheck = [sk.oneLine, sk.gate1, sk.gate2, sk.gate3, sk.act1, sk.act2, sk.act3]
          .filter(Boolean)
          .join('\n');
      }
      if (draftTextToCheck.trim()) {
        const selfLint = runStepLint({
          step: stepId,
          filePath: resolvedRel || `${stepId}_draft.md`,
          content: draftTextToCheck,
          rootOk: rootInfo.ok,
          strictPrimary: false,
          s7Protocol: state.s7Protocol === 'compact' ? 'compact' : 'doubao-five-part',
        });
        if (selfLint.issues.length > 0) {
          draftLintAlerts.push({
            targetStep: stepId,
            title: `本轮 AI 草稿检测到 ${selfLint.issues.length} 项红线提示（写回后可点红框一键自动修）`,
            detail: selfLint.issues
              .slice(0, 2)
              .map((i) => `${i.problem}（${i.fix}）`)
              .join('；'),
            actionLabel: `检查 ${stepId}`,
          });
        }
      }
    }

    const mergedAlerts = [
      ...draftLintAlerts,
      ...globalCtx.autoAlerts,
      ...(Array.isArray(parsed.globalAlerts) ? parsed.globalAlerts : []),
    ].slice(0, 4);

    res.json({
      ok: true,
      stepId,
      roleTitle: spec.roleTitle,
      engine: aiRes.engine,
      pendingLintCount: globalCtx.pendingLintCount,
      reply: parsed.reply || '收到！我们可以围绕本阶段核心目标继续细化。',
      followUps: Array.isArray(parsed.followUps) ? parsed.followUps : spec.initialFollowUps,
      globalAlerts: mergedAlerts,
      draft: parsed.draft || null,
    });
  } catch (e) {
    res.status(500).json({
      error: e instanceof Error ? e.message : 'AI 对话暂时不可用，请检查「更多 › AI 调试通道」配置。',
    });
  }
}

app.post('/api/projects/:name/stage-brainstorm', (req: Request, res: Response) => {
  void handleStageBrainstorm(req, res);
});

app.post('/api/projects/:name/s2-brainstorm', (req: Request, res: Response) => {
  void handleStageBrainstorm(req, res, 'S2');
});

// 全阶段编辑框选中文本局部 AI 润色 / 扩写 / 精简 / 强冲突 / 自定义改写
app.post('/api/projects/:name/inline-rewrite', async (req: Request, res: Response) => {
  try {
    const projectName = String(req.params.name || '').trim();
    const stepId = String(req.body?.stepId || 'S2').toUpperCase();
    const fieldLabel = String(req.body?.fieldLabel || '').trim();
    const selectedText = String(req.body?.selectedText || '').trim();
    const contextText = String(req.body?.contextText || '').trim();
    const action = String(req.body?.action || 'polish').trim();
    const customInstruction = String(req.body?.customInstruction || '').trim();

    if (!selectedText) {
      res.status(400).json({ error: '请先选中需要优化的文字片段' });
      return;
    }

    const actionGuides: Record<string, string> = {
      polish: '润色文字：让表达更凝练、有画面感和专业短剧工业质感，不偏离原意，字数与原片段相近。',
      expand: '扩写丰富：补充具体的视觉细节、动作抓手或情绪张力，让内容更丰满可拍，避免空泛套话。',
      shorten: '精简提炼：砍掉冗余修饰和废话，保留最核心的冲突、钩子或信息点，让节奏更利落。',
      dramatize: '强化冲突与钩子：增强戏剧张力、悬念感、情绪反差或爽点，更契合爆款短剧节奏。',
      custom: customInstruction || '按导演要求优化这段文字，使其更专业且可直接落盘。',
    };
    const taskGuide = actionGuides[action] || actionGuides.polish;

    const systemInstruction = `你是 AI 短剧导演台的「${stepId}」阶段专业文字精修编辑。
你的唯一任务是对用户选中的一小段文本做原地局部优化。
严格输出规则：
1. 只输出替换后的最终文本正文，不要加任何解释、前缀、引号、序号或 Markdown 围栏；
2. 保持与原片段相匹配的语法位置和语境，可直接无缝替换回原编辑框；
3. 严禁虚构与上下文矛盾的新设定。

${buildStepSkillHardRules(stepId)}`;

    const prompt = `【剧目】${projectName || '当前短剧'}
【阶段】${stepId}${fieldLabel ? ` · 字段「${fieldLabel}」` : ''}
【优化目标】${taskGuide}${customInstruction && action !== 'custom' ? `\n【补充要求】${customInstruction}` : ''}
${contextText && contextText !== selectedText ? `\n【所在编辑框上下文（仅作参考，不要输出整段，只改选中片段）】\n${contextText.slice(0, 1200)}\n` : ''}
【需要替换的选中片段】
${selectedText}

请直接输出替换后的纯文本：`;

    const aiRes = await callStudioTextAI({
      activeRoot,
      systemInstruction,
      prompt,
      jsonMode: false,
    });

    const cleaned = aiRes.text
      .trim()
      .replace(/^```[a-z]*\r?\n?/i, '')
      .replace(/\r?\n?```$/, '')
      .replace(/^["「『“]+|["」』”]+$/g, '')
      .trim();

    res.json({
      ok: true,
      rewritten: cleaned || selectedText,
      engine: aiRes.engine,
    });
  } catch (e) {
    res.status(500).json({
      error: e instanceof Error ? e.message : '局部 AI 优化失败，请检查 AI 调试通道配置',
    });
  }
});

// 在线 AI 一键修复当前步骤的 Linter 质检拦截项，修复后自动复跑 Linter 复验并写回
app.post('/api/projects/:name/ai-fix-lint', async (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name || '').trim();
    const stepId = String(req.body?.stepId || 'S3').toUpperCase();
    const pDir = safeProjectPath(name);
    const files = listFilesRecursive(pDir, pDir);
    const state = readJsonSafe<{ s7Protocol?: S7Protocol; activeSkillSlug?: string }>(
      path.join(pDir, '.pipeline/state.json'),
      {},
    );
    const activeSkillDoc = state.activeSkillSlug ? getIndependentSkillContent(state.activeSkillSlug) : '';
    const rootInfo = checkRoot();
    const s7Protocol = state.s7Protocol === 'compact' ? 'compact' : 'doubao-five-part';

    const unitFiles = pickLatestLogicalUnitFiles(files, stepId);
    if (unitFiles.length === 0) {
      res.status(400).json({ error: `${stepId} 当前没有可修复的交付文档` });
      return;
    }

    const targets: { rel: string; abs: string; before: string; issues: LintReport['issues'] }[] = [];
    for (const u of unitFiles) {
      const abs = path.join(pDir, u.rel);
      if (!fs.existsSync(abs)) continue;
      const before = fs.readFileSync(abs, 'utf8');
      const report = runStepLint({
        step: stepId,
        filePath: u.rel,
        content: before,
        rootOk: rootInfo.ok,
        strictPrimary: false,
        s7Protocol,
      });
      if (report.issues.length > 0) {
        targets.push({ rel: u.rel, abs, before, issues: report.issues });
      }
    }

    if (targets.length === 0) {
      res.json({
        ok: true,
        stepId,
        engine: '',
        fixedFiles: [],
        fixedCount: 0,
        remainingCount: 0,
        message: '本步当前已无待修复质检项',
      });
      return;
    }

    const stepHardRules = buildStepSkillHardRules(stepId);
    let lastEngine = '';
    let fixedCount = 0;
    let remainingCount = 0;
    const fixedFiles: {
      rel: string;
      before: string;
      after: string;
      beforeIssueCount: number;
      afterIssueCount: number;
      remainingIssues: LintReport['issues'];
    }[] = [];

    for (const t of targets) {
      const issueBullets = t.issues
        .map(
          (iss, idx) =>
            `${idx + 1}. [${iss.code}] 位置：${iss.loc}\n   问题：${iss.problem}\n   原文摘录：${iss.excerpt || '（无）'}\n   建议改法：${iss.fix}`,
        )
        .join('\n');

      const systemInstruction = `你是 AI 短剧导演台的「${stepId}」质检精修专家。
你的任务是严格修复下方文档中列出的全部机审质检违规项，同时最大限度保留原文其余所有段落、结构、表头、场号与元信息不被破坏。

${stepHardRules}

严格输出要求：
1. 直接输出修复后的完整文档正文（保留原有开头 \`> 状态：...\` 等元信息行与 Markdown/CSV 表格结构）；
2. 严禁输出任何解释、开场白、总结或外层 \`\`\`markdown 代码围栏；
3. 确保所有列出的违规词和缺失项都已彻底改写为合规、可拍摄的白描动作或具体设定。`;

      const prompt = `【剧目】${name}
【阶段】${stepId}
【目标文件】${t.rel}

【本次必须彻底修复的质检拦截项（共 ${t.issues.length} 项）】
${issueBullets}

【原始文档全文】
${t.before}

请直接输出修复后的完整文档正文：`;

      const aiRes = await callStudioTextAI({
        activeRoot,
        systemInstruction,
        prompt,
        jsonMode: false,
      });
      lastEngine = aiRes.engine;

      const after = aiRes.text
        .trim()
        .replace(/^```(?:markdown|md|csv|text)?\r?\n/i, '')
        .replace(/\r?\n```$/, '')
        .trim();

      if (!after || after.length < Math.min(40, t.before.length * 0.3)) {
        throw new Error(`AI 返回的修复正文异常过短，已中止写回 ${t.rel} 以保护原文`);
      }

      const afterContent = after.endsWith('\n') ? after : `${after}\n`;
      fs.writeFileSync(t.abs, afterContent, 'utf8');
      broadcast('fs-change', { event: 'change', project: name, rel: t.rel, autosave: true, ts: Date.now() });

      const verifyReport = runStepLint({
        step: stepId,
        filePath: t.rel,
        content: afterContent,
        rootOk: rootInfo.ok,
        strictPrimary: false,
        s7Protocol,
      });

      const resolvedHere = Math.max(0, t.issues.length - verifyReport.issues.length);
      fixedCount += resolvedHere;
      remainingCount += verifyReport.issues.length;
      fixedFiles.push({
        rel: t.rel,
        before: t.before,
        after: afterContent,
        beforeIssueCount: t.issues.length,
        afterIssueCount: verifyReport.issues.length,
        remainingIssues: verifyReport.issues,
      });
    }

    res.json({
      ok: true,
      stepId,
      engine: lastEngine,
      fixedFiles,
      fixedCount,
      remainingCount,
    });
  } catch (e) {
    res.status(500).json({
      error: e instanceof Error ? e.message : 'AI 一键修复质检项失败',
    });
  }
});

// ================= 爆款反推 & 独立专项技能板块 API =================

app.get('/api/reverse-lab/items', (_req: Request, res: Response) => {
  try {
    const items = listReverseItems(activeRoot);
    const independentSkills = listIndependentSkills();
    res.json({ ok: true, items, independentSkills });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '读取爆款反推库失败' });
  }
});

app.get('/api/reverse-lab/items/:id', (req: Request, res: Response) => {
  try {
    const item = getReverseItem(activeRoot, String(req.params.id || ''));
    if (!item) {
      res.status(404).json({ error: '未找到对应的爆款反推作品' });
      return;
    }
    res.json({ ok: true, item });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '读取作品失败' });
  }
});

app.get('/api/reverse-lab/media/:id/test_gen/:runId/:file', (req: Request, res: Response) => {
  try {
    const safeId = assertSafeReverseId(String(req.params.id || ''));
    const safeRunId = String(req.params.runId || '');
    if (!/^[a-zA-Z0-9_-]{3,64}$/.test(safeRunId)) {
      res.status(400).send('Invalid RunId');
      return;
    }
    const safeFile = path.basename(String(req.params.file || ''));
    if (!safeFile || safeFile === '.' || safeFile === '..' || safeFile.startsWith('.') || safeFile === 'analysis.json') {
      res.status(403).send('Forbidden');
      return;
    }
    const root = reverseLabRoot(activeRoot);
    const rel = path.join(safeId, 'test_gen', safeRunId, safeFile);
    const abs = path.resolve(root, rel);
    if (!abs.startsWith(root + path.sep) || !fs.existsSync(abs)) {
      res.status(404).send('Not Found');
      return;
    }
    res.sendFile(rel, { root });
  } catch {
    res.status(400).send('Invalid Request');
  }
});

app.get('/api/reverse-lab/media/:id/video_gen/:runId/:file', (req: Request, res: Response) => {
  try {
    const safeId = assertSafeReverseId(String(req.params.id || ''));
    const safeRunId = String(req.params.runId || '');
    if (!/^[a-zA-Z0-9_-]{3,64}$/.test(safeRunId)) {
      res.status(400).send('Invalid RunId');
      return;
    }
    const safeFile = path.basename(String(req.params.file || ''));
    if (!safeFile || safeFile === '.' || safeFile === '..' || safeFile.startsWith('.') || safeFile === 'analysis.json') {
      res.status(403).send('Forbidden');
      return;
    }
    const root = reverseLabRoot(activeRoot);
    const rel = path.join(safeId, 'video_gen', safeRunId, safeFile);
    const abs = path.resolve(root, rel);
    if (!abs.startsWith(root + path.sep) || !fs.existsSync(abs)) {
      res.status(404).send('Not Found');
      return;
    }
    const stat = fs.statSync(abs);
    const ext = path.extname(abs).toLowerCase();
    const mime =
      ext === '.mp4'
        ? 'video/mp4'
        : ext === '.jpg' || ext === '.jpeg'
          ? 'image/jpeg'
          : ext === '.png'
            ? 'image/png'
            : ext === '.json'
              ? 'application/json'
              : 'application/octet-stream';
    const range = req.headers.range;
    if (range && mime.startsWith('video/')) {
      const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
      const start = parseInt(startStr, 10);
      const end = endStr ? parseInt(endStr, 10) : stat.size - 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
        'Content-Type': mime,
      });
      fs.createReadStream(abs, { start, end }).pipe(res);
      return;
    }
    res.sendFile(rel, { root });
  } catch {
    res.status(400).send('Invalid Request');
  }
});

app.get('/api/reverse-lab/media/:id/:file', (req: Request, res: Response) => {
  try {
    const safeId = assertSafeReverseId(String(req.params.id || ''));
    const safeFile = path.basename(String(req.params.file || ''));
    if (!safeFile || safeFile === '.' || safeFile === '..' || safeFile.startsWith('.') || safeFile === 'analysis.json') {
      res.status(403).send('Forbidden');
      return;
    }
    const root = reverseLabRoot(activeRoot);
    const rel = path.join(safeId, safeFile);
    const abs = path.resolve(root, rel);
    if (!abs.startsWith(root + path.sep) || !fs.existsSync(abs)) {
      res.status(404).send('Not Found');
      return;
    }
    res.sendFile(rel, { root });
  } catch {
    res.status(400).send('Invalid Request');
  }
});

// ---- L2 剧情段落层（独立查看与重新分析，不接入现有生成流程） ----

app.get('/api/l2/videos', (_req: Request, res: Response) => {
  try {
    const projectRoot = projectRootFromL2Module();
    const l1Dir = path.join(projectRoot, 'tools', 'l1', 'output');
    let ids: string[] = [];
    if (fs.existsSync(l1Dir)) {
      ids = fs.readdirSync(l1Dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort();
    }
    const videos = ids.map((sourceVideoId) => {
      const l1 = loadL1Analysis(projectRoot, sourceVideoId);
      const fingerprint = computeL1Fingerprint(l1);
      const entries = listL2Analyses(activeRoot, sourceVideoId, fingerprint);
      const latest = entries[entries.length - 1] ?? null;
      return {
        sourceVideoId,
        duration: l1.probe.duration,
        shotCount: l1.shots.length,
        latest: latest
          ? {
              analysisId: latest.analysisId,
              version: latest.version,
              createdAt: latest.createdAt,
              segmentCount: latest.segmentCount,
              relationCount: latest.relationCount,
              stale: latest.stale,
              overallStorySummary: latest.overallStorySummary,
            }
          : null,
      };
    });
    res.json({ ok: true, videos });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '读取 L2 视频清单失败' });
  }
});

app.get('/api/l2/l1/:sourceVideoId', (req: Request, res: Response) => {
  try {
    const sourceVideoId = assertSafeReverseId(String(req.params.sourceVideoId || ''));
    const projectRoot = projectRootFromL2Module();
    const l1 = loadL1Analysis(projectRoot, sourceVideoId);
    res.json({
      ok: true,
      l1: {
        sourceVideoId,
        probe: l1.probe,
        shots: l1.shots.map((s) => ({
          shotId: s.shotId,
          startTime: s.startTime,
          endTime: s.endTime,
          duration: s.duration,
          transitionType: s.transitionType,
          detectionConfidence: s.detectionConfidence,
          reviewStatus: s.reviewStatus,
        })),
      },
    });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '读取 L1 失败' });
  }
});

app.get('/api/l2/analyses/:sourceVideoId', (req: Request, res: Response) => {
  try {
    const sourceVideoId = assertSafeReverseId(String(req.params.sourceVideoId || ''));
    const projectRoot = projectRootFromL2Module();
    const fingerprint = computeL1Fingerprint(loadL1Analysis(projectRoot, sourceVideoId));
    const entries = listL2Analyses(activeRoot, sourceVideoId, fingerprint);
    res.json({ ok: true, entries });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '读取 L2 历史版本失败' });
  }
});

app.get('/api/l2/analyses/:sourceVideoId/:analysisId', (req: Request, res: Response) => {
  try {
    const sourceVideoId = assertSafeReverseId(String(req.params.sourceVideoId || ''));
    const analysisId = assertSafeReverseId(String(req.params.analysisId || ''));
    const projectRoot = projectRootFromL2Module();
    const fingerprint = computeL1Fingerprint(loadL1Analysis(projectRoot, sourceVideoId));
    const record = loadL2Analysis(activeRoot, sourceVideoId, analysisId, fingerprint);
    if (!record) {
      res.status(404).json({ error: '未找到对应 L2 分析版本' });
      return;
    }
    res.json({ ok: true, record });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '读取 L2 版本失败' });
  }
});

app.post('/api/l2/analyses/:sourceVideoId', async (req: Request, res: Response) => {
  try {
    const sourceVideoId = assertSafeReverseId(String(req.params.sourceVideoId || ''));
    const { record } = await runL2Analysis(activeRoot, sourceVideoId);
    res.json({ ok: true, record });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : 'L2 剧情分析失败' });
  }
});

app.get('/api/reverse-lab/parser-service/status', async (_req: Request, res: Response) => {
  try {
    const status = await getMediaParserServiceStatus(activeRoot);
    res.json({ ok: true, status });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '读取本地解析服务状态失败' });
  }
});

app.post('/api/reverse-lab/parser-service/parse', async (req: Request, res: Response) => {
  try {
    const url = typeof req.body?.url === 'string' ? req.body.url : typeof req.body?.sourceUrl === 'string' ? req.body.sourceUrl : '';
    const preferredEngine =
      req.body?.preferredEngine === 'yt-dlp' || req.body?.preferredEngine === 'media-parser'
        ? req.body.preferredEngine
        : 'auto';
    const downloadVerify = Boolean(req.body?.downloadVerify);
    const result = await parseMediaLinkUnified(activeRoot, url, { preferredEngine });

    let downloadCheck: {
      ok: boolean;
      failureStage?: 'download';
      errorCode?: string;
      errorMessage?: string;
      refererUsed?: string | null;
      mergedAudio?: boolean;
      probe?: {
        valid: boolean;
        width: number;
        height: number;
        durationSec: number;
        hasAudio: boolean;
        videoCodec: string;
        audioCodec: string;
        sizeBytes: number;
      };
    } | undefined;

    if (downloadVerify && result.parseStatus === 'ok' && result.videoUrl) {
      const tmpPath = path.join(os.tmpdir(), `aistudio_dl_verify_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.mp4`);
      try {
        const dl = await downloadUnifiedMediaVideo(result, tmpPath);
        downloadCheck = {
          ok: dl.ok,
          failureStage: dl.failureStage,
          errorCode: dl.errorCode,
          errorMessage: dl.errorMessage,
          refererUsed: dl.refererUsed,
          mergedAudio: dl.mergedAudio,
          probe: dl.probe,
        };
      } finally {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // ignore
        }
      }
    }

    res.json({ ok: result.parseStatus === 'ok', result, downloadCheck });
  } catch (e) {
    res.status(400).json({ ok: false, failureStage: 'parse', error: e instanceof Error ? e.message : '统一链接解析失败' });
  }
});

app.post('/api/reverse-lab/inspect-link', async (req: Request, res: Response) => {
  try {
    const sourceUrl = typeof req.body?.sourceUrl === 'string' ? req.body.sourceUrl : '';
    const result = await inspectReferenceLink(sourceUrl);
    res.json({ ok: true, result });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '链接检测失败' });
  }
});

app.get('/api/reverse-lab/browser-auth/status', async (_req: Request, res: Response) => {
  try {
    const status = await getBrowserAuthStatus(activeRoot);
    res.json({ ok: true, status });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '读取浏览器授权状态失败' });
  }
});

app.post('/api/reverse-lab/browser-auth/config', async (req: Request, res: Response) => {
  try {
    const cdpEndpoint = typeof req.body?.cdpEndpoint === 'string' ? req.body.cdpEndpoint : '';
    saveBrowserAuthConfig(activeRoot, cdpEndpoint);
    const status = await getBrowserAuthStatus(activeRoot);
    res.json({ ok: true, status });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '保存本机授权浏览器配置失败' });
  }
});

app.post('/api/reverse-lab/jobs/from-link', (req: Request, res: Response) => {
  try {
    const sourceUrl = typeof req.body?.sourceUrl === 'string' ? req.body.sourceUrl : '';
    const userNotes = typeof req.body?.userNotes === 'string' ? req.body.userNotes : '';
    const preferAuthorizedBrowser = Boolean(req.body?.preferAuthorizedBrowser);
    const job = startReverseLinkParseJob(activeRoot, {
      sourceUrl,
      userNotes,
      preferAuthorizedBrowser,
    });
    res.json({ ok: true, job });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '创建链接解析任务失败' });
  }
});

app.get('/api/reverse-lab/jobs/:jobId', (req: Request, res: Response) => {
  const job = getReverseLinkParseJob(String(req.params.jobId || ''));
  if (!job) {
    res.status(404).json({ error: '未找到该解析任务或任务已过期' });
    return;
  }
  res.json({ ok: true, job });
});

app.post('/api/reverse-lab/jobs/:jobId/resume-with-browser', (req: Request, res: Response) => {
  try {
    const job = resumeReverseLinkParseJobWithBrowser(activeRoot, String(req.params.jobId || ''));
    res.json({ ok: true, job });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '继续授权浏览器解析失败' });
  }
});

app.post('/api/reverse-lab/jobs/:jobId/attach-local-video', upload.single('video'), (req: Request, res: Response) => {
  try {
    const uploadedFile = req.file;
    if (!uploadedFile || !uploadedFile.buffer || uploadedFile.buffer.length === 0) {
      res.status(400).json({ error: '请选择有效的本地视频文件（MP4 / MOV / WEBM）' });
      return;
    }
    const ext = path.extname(uploadedFile.originalname || '').toLowerCase();
    const mimeOk = /^video\//i.test(uploadedFile.mimetype || '') || ['.mp4', '.mov', '.webm', '.mkv', '.m4v'].includes(ext);
    if (!mimeOk) {
      res.status(400).json({ error: '仅支持上传 MP4 / MOV / WEBM / MKV 等常见视频文件' });
      return;
    }
    if (uploadedFile.size > 200 * 1024 * 1024) {
      res.status(400).json({ error: '单个视频文件不能超过 200MB' });
      return;
    }
    const job = attachLocalVideoToReverseParseJob(activeRoot, String(req.params.jobId || ''), {
      buffer: uploadedFile.buffer,
      originalName: uploadedFile.originalname,
    });
    res.json({ ok: true, job });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '关联本地视频失败' });
  }
});

app.post('/api/reverse-lab/analyze', upload.single('video'), async (req: Request, res: Response) => {
  try {
    const sourceUrl = typeof req.body?.sourceUrl === 'string' ? req.body.sourceUrl : '';
    const titleHint = typeof req.body?.titleHint === 'string' ? req.body.titleHint : '';
    const authorHint = typeof req.body?.authorHint === 'string' ? req.body.authorHint : '';
    const userNotes = typeof req.body?.userNotes === 'string' ? req.body.userNotes : '';
    const uploadedFile = req.file;
    if (uploadedFile) {
      const ext = path.extname(uploadedFile.originalname || '').toLowerCase();
      const mimeOk = /^video\//i.test(uploadedFile.mimetype || '') || ['.mp4', '.mov', '.webm', '.mkv', '.m4v'].includes(ext);
      if (!mimeOk) {
        res.status(400).json({ error: '仅支持上传 MP4 / MOV / WEBM / MKV 等常见视频文件' });
        return;
      }
      if (uploadedFile.size > 200 * 1024 * 1024) {
        res.status(400).json({ error: '单个视频文件不能超过 200MB' });
        return;
      }
    }
    const out = await analyzeVideoIntoReverseLab(activeRoot, {
      sourceUrl,
      uploadedVideoBuffer: uploadedFile?.buffer,
      uploadedOriginalName: uploadedFile?.originalname,
      uploadedVideoPath: uploadedFile?.path,
      titleHint,
      authorHint,
      userNotes,
    });
    res.json({ ok: true, ...out });
  } catch (e) {
    if (e instanceof ReverseLinkBlockedError) {
      res.status(422).json({
        ok: false,
        code: e.code,
        failureStage: e.failureStage,
        error: e.message,
        parsedMeta: e.parsedMeta,
      });
      return;
    }
    if (e instanceof ReverseAiAnalysisError) {
      res.status(502).json({
        ok: false,
        code: e.code,
        failureStage: 'ai_analysis',
        error: e.message,
      });
      return;
    }
    res.status(500).json({ error: e instanceof Error ? e.message : '爆款反推分析失败' });
  }
});

app.patch('/api/reverse-lab/items/:id', (req: Request, res: Response) => {
  try {
    const item = updateReverseItemDetails(activeRoot, String(req.params.id || ''), {
      title: typeof req.body?.title === 'string' ? req.body.title : undefined,
      userNotes: typeof req.body?.userNotes === 'string' ? req.body.userNotes : undefined,
      creativeBrief: req.body?.creativeBrief && typeof req.body.creativeBrief === 'object' ? req.body.creativeBrief : undefined,
      confirmedShotIds: Array.isArray(req.body?.confirmedShotIds) ? req.body.confirmedShotIds : undefined,
      shots: Array.isArray(req.body?.shots) ? req.body.shots : undefined,
      createSnapshot: Boolean(req.body?.createSnapshot),
      snapshotLabel: typeof req.body?.snapshotLabel === 'string' ? req.body.snapshotLabel : undefined,
      snapshotSummary: typeof req.body?.snapshotSummary === 'string' ? req.body.snapshotSummary : undefined,
    });
    res.json({ ok: true, item });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '保存作品修改失败' });
  }
});

app.post('/api/reverse-lab/items/:id/duplicate', (req: Request, res: Response) => {
  try {
    const item = duplicateReverseItem(
      activeRoot,
      String(req.params.id || ''),
      typeof req.body?.title === 'string' ? req.body.title : undefined,
    );
    res.json({ ok: true, item });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '复制作品失败' });
  }
});

app.post('/api/reverse-lab/items/:id/snapshots', (req: Request, res: Response) => {
  try {
    const item = createReverseItemSnapshot(activeRoot, String(req.params.id || ''), {
      label: typeof req.body?.label === 'string' ? req.body.label : undefined,
      summary: typeof req.body?.summary === 'string' ? req.body.summary : undefined,
    });
    res.json({ ok: true, item });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '保存版本快照失败' });
  }
});

app.post('/api/reverse-lab/items/:id/versions/:versionId/restore', (req: Request, res: Response) => {
  try {
    const item = restoreReverseItemVersion(
      activeRoot,
      String(req.params.id || ''),
      String(req.params.versionId || ''),
    );
    res.json({ ok: true, item });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '恢复历史版本失败' });
  }
});

app.post('/api/reverse-lab/items/:id/chat/clear', (req: Request, res: Response) => {
  try {
    const item = clearReverseItemChat(activeRoot, String(req.params.id || ''));
    res.json({ ok: true, item });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '清空对话历史失败' });
  }
});

app.post('/api/reverse-lab/items/:id/publish-kit/generate', async (req: Request, res: Response) => {
  try {
    const out = await generatePublishKitForReverseItem(activeRoot, String(req.params.id || ''), {
      platform: typeof req.body?.platform === 'string' ? req.body.platform : undefined,
      accountTone: typeof req.body?.accountTone === 'string' ? req.body.accountTone : undefined,
      forceOverwrite: Boolean(req.body?.forceOverwrite),
    });
    res.json({ ok: true, ...out });
  } catch (e) {
    if (e instanceof PublishKitOverwriteBlockedError) {
      res.status(409).json({ ok: false, code: e.code, error: e.message });
      return;
    }
    res.status(500).json({ error: e instanceof Error ? e.message : '生成账号发布素材失败' });
  }
});

app.patch('/api/reverse-lab/items/:id/publish-kit', (req: Request, res: Response) => {
  try {
    const item = updatePublishKitOfReverseItem(activeRoot, String(req.params.id || ''), req.body || {});
    res.json({ ok: true, item });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '保存账号发布素材失败' });
  }
});

app.post('/api/reverse-lab/items/:id/publish-kit/confirm', (req: Request, res: Response) => {
  try {
    const item = confirmPublishKitForCurrentVersion(activeRoot, String(req.params.id || ''));
    res.json({ ok: true, item });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '确认发布素材版本失败' });
  }
});

app.post('/api/reverse-lab/items/:id/consistency-audit', async (req: Request, res: Response) => {
  try {
    const out = await auditReverseShotsConsistency(activeRoot, String(req.params.id || ''));
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '六段式提示词一致性审计失败' });
  }
});

// 全局 AI 导演审片：只读分析，结果独立落盘 review_findings.json，不触碰正式创作数据
app.get('/api/reverse-lab/items/:id/director-review', (req: Request, res: Response) => {
  try {
    const report = getReviewReportWithStaleCheck(activeRoot, String(req.params.id || ''));
    res.json({ ok: true, report });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '读取审片结果失败' });
  }
});

app.post('/api/reverse-lab/items/:id/director-review', async (req: Request, res: Response) => {
  try {
    const { report } = await runDirectorReview(activeRoot, String(req.params.id || ''));
    res.json({ ok: true, report });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '全局审片失败' });
  }
});

app.patch('/api/reverse-lab/items/:id/director-review/findings/:findingId', (req: Request, res: Response) => {
  try {
    const status = String((req.body || {}).status || '');
    if (status !== 'resolved_by_user' && status !== 'ignored') {
      return res.status(400).json({ error: '仅支持 resolved_by_user / ignored 状态处置' });
    }
    const report = updateReviewFindingStatus(activeRoot, String(req.params.id || ''), String(req.params.findingId || ''), status);
    res.json({ ok: true, report });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '更新问题状态失败' });
  }
});


app.get('/api/reverse-lab/media-channels/status', async (_req: Request, res: Response) => {
  try {
    const report = await diagnoseMediaGenerationChannels(activeRoot);
    res.json({ ok: true, report });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '诊断生图/生视频通道失败' });
  }
});

app.get('/api/reverse-lab/storage/status', (_req: Request, res: Response) => {
  try {
    const status = getReverseStorageStatus(activeRoot);
    res.json({ ok: true, status });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '检查持久化存储状态失败' });
  }
});

app.get('/api/reverse-lab/storage/integrity', (_req: Request, res: Response) => {
  try {
    const report = runReverseStorageIntegrityAudit(activeRoot);
    res.json({ ok: true, report });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '只读完整性对账失败' });
  }
});

app.get('/api/reverse-lab/backup/export', (req: Request, res: Response) => {
  try {
    const itemId = typeof req.query?.itemId === 'string' && req.query.itemId.trim() ? req.query.itemId.trim() : undefined;
    const out = exportReverseLabBackupZip(activeRoot, { itemId });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${out.fileName}"`);
    res.setHeader('X-Backup-Sha256', out.zipSha256);
    res.setHeader('X-Backup-Total-Items', String(out.manifest.totalItems));
    res.setHeader('X-Backup-Total-Files', String(out.manifest.totalFiles));
    res.send(out.zipBuffer);
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '导出完整 ZIP 备份失败' });
  }
});

app.post('/api/reverse-lab/backup/restore', upload.single('backup'), (req: Request, res: Response) => {
  try {
    const file = (req as Request & { file?: Express.Multer.File }).file;
    if (!file || !file.buffer || file.buffer.length === 0) {
      return res.status(400).json({ error: '请上传完整的爆款反推备份 ZIP 文件（字段名 backup）' });
    }
    const rawPolicy = String(req.body?.conflictPolicy || req.query?.conflictPolicy || 'reject').trim();
    const conflictPolicy = rawPolicy === 'rename_copy' ? 'rename_copy' : 'reject';
    const result = restoreReverseLabBackupZip(activeRoot, file.buffer, { conflictPolicy });
    res.json({ ok: true, result });
  } catch (e) {
    if (e instanceof ReverseStorageModeBlockedError) {
      return res.status(e.statusCode).json({ error: e.message, code: e.code });
    }
    if (e instanceof ReverseBackupConflictError) {
      return res.status(e.statusCode).json({
        error: e.message,
        code: e.code,
        conflictingItemIds: e.conflictingItemIds,
      });
    }
    if (e instanceof ReverseBackupVerificationError) {
      return res.status(e.statusCode).json({
        error: e.message,
        code: e.code,
        details: e.details,
      });
    }
    res.status(500).json({ error: e instanceof Error ? e.message : '恢复备份包失败' });
  }
});

app.post('/api/reverse-lab/items/:id/test-generate', async (req: Request, res: Response) => {
  try {
    const clipIds = Array.isArray(req.body?.clipIds)
      ? req.body.clipIds.map((x: unknown) => String(x || '').trim()).filter(Boolean)
      : undefined;
    const chainReference = req.body?.chainReference !== false;
    const useSourceKeyframeRef = Boolean(req.body?.useSourceKeyframeRef);
    const out = await testGenerateReverseShots(activeRoot, String(req.params.id || ''), {
      clipIds,
      chainReference,
      useSourceKeyframeRef,
    });
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '真实通道试生成镜头失败' });
  }
});

app.post('/api/reverse-lab/items/:id/test-generate-videos', async (req: Request, res: Response) => {
  try {
    const clipIds = Array.isArray(req.body?.clipIds)
      ? req.body.clipIds.map((x: unknown) => String(x || '').trim()).filter(Boolean)
      : undefined;
    const resolution =
      req.body?.resolution === '360p' || req.body?.resolution === '1080p' ? req.body.resolution : '720p';
    const referenceImageRunId =
      typeof req.body?.referenceImageRunId === 'string' && req.body.referenceImageRunId.trim()
        ? req.body.referenceImageRunId.trim()
        : undefined;
    const out = await testGenerateReverseVideos(activeRoot, String(req.params.id || ''), {
      clipIds,
      resolution,
      referenceImageRunId,
    });
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '真实视频生成流程失败' });
  }
});

app.post('/api/reverse-lab/items/:id/original-adapt', async (req: Request, res: Response) => {
  try {
    const out = await generateOriginalAdaptationForReverseItem(activeRoot, String(req.params.id || ''), {
      newRelationship: typeof req.body?.newRelationship === 'string' ? req.body.newRelationship : '',
      newSetting: typeof req.body?.newSetting === 'string' ? req.body.newSetting : '',
      newConflict: typeof req.body?.newConflict === 'string' ? req.body.newConflict : '',
      newEndingHint: typeof req.body?.newEndingHint === 'string' ? req.body.newEndingHint : undefined,
      visualStyleHint: typeof req.body?.visualStyleHint === 'string' ? req.body.visualStyleHint : undefined,
      respectConfirmed: req.body?.respectConfirmed !== false,
    });
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '深度原创改编失败' });
  }
});

app.delete('/api/reverse-lab/items/:id', (req: Request, res: Response) => {
  try {
    const ok = deleteReverseItem(activeRoot, String(req.params.id || ''));
    res.json({ ok });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '删除反推档案失败' });
  }
});

app.post('/api/reverse-lab/items/:id/save-skill', (req: Request, res: Response) => {
  try {
    const skill = saveReverseItemAsIndependentSkill(activeRoot, String(req.params.id || ''), {
      slug: typeof req.body?.slug === 'string' ? req.body.slug : undefined,
      title: typeof req.body?.title === 'string' ? req.body.title : undefined,
      description: typeof req.body?.description === 'string' ? req.body.description : undefined,
    });
    res.json({ ok: true, skill });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '保存独立技能失败' });
  }
});

app.delete('/api/reverse-lab/skills/:slug', (req: Request, res: Response) => {
  try {
    const ok = deleteIndependentSkill(String(req.params.slug || ''));
    res.json({ ok });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '删除独立技能失败' });
  }
});

app.post('/api/reverse-lab/remix', async (req: Request, res: Response) => {
  try {
    const result = await remixProjectFromReverseItem(activeRoot, {
      itemId: String(req.body?.itemId || ''),
      projectName: String(req.body?.projectName || ''),
      newPremise: String(req.body?.newPremise || ''),
      relationTwist: typeof req.body?.relationTwist === 'string' ? req.body.relationTwist : undefined,
      punchlineHint: typeof req.body?.punchlineHint === 'string' ? req.body.punchlineHint : undefined,
      skillMode: req.body?.skillMode === 'default' ? 'default' : 'independent',
      skillSlug: typeof req.body?.skillSlug === 'string' ? req.body.skillSlug : undefined,
      aspectRatio: req.body?.aspectRatio === '9:16' ? '9:16' : '16:9',
    });
    broadcast('project-created', { name: result.projectName, ts: Date.now() });
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '复用母版建剧失败' });
  }
});

app.post('/api/reverse-lab/ai-assist', async (req: Request, res: Response) => {
  try {
    const out = await aiAssistReverseLab(activeRoot, {
      itemId: String(req.body?.itemId || ''),
      mode: req.body?.mode === 'ideas' ? 'ideas' : 'chat',
      messages: Array.isArray(req.body?.messages) ? req.body.messages : undefined,
      directionHint: typeof req.body?.directionHint === 'string' ? req.body.directionHint : undefined,
    });
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '爆款反推 AI 辅助失败' });
  }
});

app.post('/api/reverse-lab/items/:id/apply-shots', (req: Request, res: Response) => {
  try {
    const out = applyUpdatedShotsToReverseItem(
      activeRoot,
      String(req.params.id || ''),
      Array.isArray(req.body?.updatedShots) ? req.body.updatedShots : [],
      {
        summary: typeof req.body?.summary === 'string' ? req.body.summary : undefined,
        updatedCreativeBrief:
          req.body?.updatedCreativeBrief && typeof req.body.updatedCreativeBrief === 'object'
            ? req.body.updatedCreativeBrief
            : undefined,
        respectConfirmed: req.body?.respectConfirmed !== false,
        allowConfirmedIds: Array.isArray(req.body?.allowConfirmedIds) ? req.body.allowConfirmedIds : undefined,
      },
    );
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '应用修改后的提示词失败' });
  }
});

app.post('/api/reverse-lab/items/:id/restore-shots', (req: Request, res: Response) => {
  try {
    const item = restoreOriginalShotsOfReverseItem(activeRoot, String(req.params.id || ''));
    res.json({ ok: true, item });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '恢复原版提示词失败' });
  }
});

// 局部 AI 导演：单镜头提示词修订方案（不写盘，待人工确认）
app.post('/api/reverse-lab/items/:id/director/local/propose', async (req: Request, res: Response) => {
  try {
    const result = await proposeShotRevision(activeRoot, {
      itemId: String(req.params.id || ''),
      shotKey: typeof req.body?.shotKey === 'string' ? req.body.shotKey : '',
      target: req.body?.target === 'dynamic' ? 'dynamic' : 'static',
      requestText: typeof req.body?.requestText === 'string' ? req.body.requestText : '',
    });
    res.json({ ok: true, ...result });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '生成修订方案失败' });
  }
});

// 局部 AI 导演：只检查提示词一致性（只读，不建提案、不写作品、不打快照）
app.post('/api/reverse-lab/items/:id/director/local/check', async (req: Request, res: Response) => {
  try {
    const result = await checkShotConsistency(activeRoot, {
      itemId: String(req.params.id || ''),
      shotKey: typeof req.body?.shotKey === 'string' ? req.body.shotKey : '',
      requestText: typeof req.body?.requestText === 'string' ? req.body.requestText : '',
      checkTarget: req.body?.checkTarget === 'dynamic' ? 'dynamic' : 'static',
    });
    res.json({ ok: true, ...result });
  } catch (e) {
    const code = e instanceof Error && 'code' in e ? String((e as { code: unknown }).code) : '';
    res.status(400).json({ error: e instanceof Error ? e.message : '检查提示词一致性失败', code });
  }
});

// 局部 AI 导演：确认应用修订（复用既有版本快照机制）
app.post('/api/reverse-lab/items/:id/director/local/apply', (req: Request, res: Response) => {
  try {
    const out = applyShotRevision(activeRoot, {
      itemId: String(req.params.id || ''),
      shotKey: typeof req.body?.shotKey === 'string' ? req.body.shotKey : '',
      target: req.body?.target === 'dynamic' ? 'dynamic' : 'static',
      proposalId: typeof req.body?.proposalId === 'string' ? req.body.proposalId : '',
    });
    res.json({ ok: true, ...out });
  } catch (e) {
    const code = e instanceof Error && 'code' in e ? String((e as { code: unknown }).code) : '';
    // 越权/待复核提案：403（明确拒绝写入，区别于普通参数错误）。
    const status =
      code === 'ALREADY_APPLIED'
        ? 409
        : code === 'BOUNDARY_VIOLATION' || code === 'BOUNDARY_REVIEW_REQUIRED'
          ? 403
          : 400;
    res.status(status).json({ error: e instanceof Error ? e.message : '应用局部导演修订失败', code });
  }
});

// ================= 爆款反推 · AI 改编导演（独立作品上下文 + 原作品理解图谱 + 意图/影响/Diff/确认应用） =================

// P0-C：反推官方内置技能发现（只读）
app.get('/api/reverse-lab/skills/official', (_req: Request, res: Response) => {
  try {
    const registry = buildRegistry(activeRoot);
    const skills = registry
      .list((m) => m.domain === 'reverse-analysis')
      .map((m) => ({
        skillId: m.skillId,
        name: m.name,
        version: m.version,
        status: m.status,
        enabled: m.enabled !== false,
        implemented: Boolean(m.handler) && m.status === 'active',
        capabilities: m.capabilities || [],
        inputs: m.inputs,
        outputs: m.outputs,
        dependsOn: m.dependsOn,
        blockedBy: typeof m.metadata?.blockedBy === 'string' ? m.metadata.blockedBy : undefined,
      }));
    res.json({ ok: true, domain: 'reverse-analysis', count: skills.length, skills });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '读取官方技能目录失败' });
  }
});

// P0-C：读取最近一次反推技能链结果（不触发重跑）
app.get('/api/reverse-lab/items/:id/skills/latest', (req: Request, res: Response) => {
  try {
    const itemId = String(req.params.id || '');
    const latest = readLatestReverseSkillRun(activeRoot, itemId);
    res.json({ ok: true, itemId, latest });
  } catch (e) {
    res.status(404).json({ error: e instanceof Error ? e.message : '读取技能运行结果失败' });
  }
});

// P0-C：显式重跑反推官方技能链（使用条目已保存的原视频，仍落盘到该条目隔离目录）
app.post('/api/reverse-lab/items/:id/skills/run', async (req: Request, res: Response) => {
  try {
    const itemId = String(req.params.id || '');
    const item = getReverseItem(activeRoot, itemId);
    if (!item) {
      res.status(404).json({ error: `反推条目 ${itemId} 不存在` });
      return;
    }
    const adapterDir = path.join(activeRoot, '.director_reverse_lab', itemId);
    const videoRel = item.videoRel || '';
    const videoPath = path.resolve(adapterDir, path.basename(videoRel));
    if (!fs.existsSync(videoPath)) {
      res.status(400).json({ error: `原视频缺失：${videoPath}` });
      return;
    }
    const run = await runReverseSkillPipeline(activeRoot, {
      itemId,
      videoPath,
      videoRel,
      analysisGoal: typeof req.body?.analysisGoal === 'string' ? req.body.analysisGoal : 'full_film_structure',
    });
    res.json({ ok: run.summary.status === 'COMPLETED', ...run });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '运行反推技能链失败' });
  }
});

// PLOT-EVENT-V1：显式运行剧情事件理解官方技能（独立于默认 8 步全链）
app.post('/api/reverse-lab/items/:id/plot-events/run', async (req: Request, res: Response) => {
  try {
    const itemId = String(req.params.id || '');
    const item = getReverseItem(activeRoot, itemId);
    if (!item) {
      res.status(404).json({ error: `反推条目 ${itemId} 不存在` });
      return;
    }
    const adapterDir = path.join(activeRoot, '.director_reverse_lab', itemId);
    const videoRel = item.videoRel || '';
    const videoPath = path.resolve(adapterDir, path.basename(videoRel));
    if (!fs.existsSync(videoPath)) {
      res.status(400).json({ error: `原视频缺失：${videoPath}` });
      return;
    }
    const run = await runReversePlotEventPipeline(activeRoot, {
      itemId,
      videoPath,
      videoRel,
      runId: typeof req.body?.runId === 'string' ? req.body.runId : undefined,
      dialoguePath: typeof req.body?.dialoguePath === 'string' ? req.body.dialoguePath : undefined,
      analysisGoal: 'plot_event_understanding',
    });
    res.json({ ok: Boolean(run.plotDocument), ...run });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '运行剧情事件理解技能失败' });
  }
});

// PLOT-EVENT-V1：按 runId 读取，不依赖 latest
app.get('/api/reverse-lab/items/:id/plot-events/:runId', (req: Request, res: Response) => {
  try {
    const itemId = String(req.params.id || '');
    const runId = String(req.params.runId || '');
    const doc = readPlotEventUnderstanding(activeRoot, itemId, runId);
    if (!doc) {
      res.status(404).json({ error: `剧情事件结果不存在：${itemId}/${runId}` });
      return;
    }
    res.json({ ok: true, itemId, runId, plotUnderstanding: doc });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '读取剧情事件结果失败' });
  }
});

app.get('/api/director/kernel/capabilities', (_req: Request, res: Response) => {
  res.json({ ok: true, kernel: 'server/director/kernel.ts', entries: kernelCapabilities() });
});

app.get('/api/reverse-lab/items/:id/director/workspace', (req: Request, res: Response) => {
  try {
    const itemId = String(req.params.id || '');
    const workspace = getDirectorWorkspaceForReverseItem(activeRoot, itemId);
    // 统一导演核心：反推入口只读地暴露 Kernel 的 WorkModel（未生成时为 null，不触发生成）
    let workModel: unknown = null;
    let workModelStale = false;
    try {
      const ctx = buildWorkContext({ mode: 'reverse', activeRoot, subject: { kind: 'reverseItem', id: itemId } });
      const read = kernelReadWorkModel(ctx);
      workModel = read ? { ...read.workModel, stale: read.stale, staleReason: read.staleReason, path: read.path } : null;
      workModelStale = Boolean(read?.stale);
    } catch (err) {
      if (!(err instanceof KernelError)) throw err;
    }
    res.json({ ok: true, workspace, workModel, workModelStale });
  } catch (e) {
    res.status(404).json({ error: e instanceof Error ? e.message : '读取作品 AI 导演上下文失败' });
  }
});

app.get('/api/reverse-lab/items/:id/director/work-model', (req: Request, res: Response) => {
  try {
    const itemId = String(req.params.id || '');
    const ctx = buildWorkContext({ mode: 'reverse', activeRoot, subject: { kind: 'reverseItem', id: itemId } });
    const read = kernelReadWorkModel(ctx);
    const ledger = kernelReadExtractLedger(ctx);
    if (!read) {
      res.status(404).json({ ok: false, code: 'WORK_MODEL_NOT_FOUND', error: '该作品尚未通过 DirectorKernel 生成 WorkModel' });
      return;
    }
    res.json({
      ok: true,
      kernel: 'server/director/kernel.ts',
      workModel: read.workModel,
      stale: read.stale,
      staleReason: read.staleReason,
      path: read.path,
      ledgerSummary: ledger
        ? {
            runId: ledger.runId,
            chunks: ledger.chunks.length,
            succeeded: ledger.chunks.filter((c) => c.status === 'SUCCEEDED').length,
            wholeFilmL2: ledger.wholeFilmL2,
          }
        : null,
    });
  } catch (e) {
    if (e instanceof KernelError) {
      res.status(kernelErrorStatus(e)).json({ ok: false, code: e.code, error: e.message });
      return;
    }
    res.status(500).json({ ok: false, error: e instanceof Error ? e.message : '读取 WorkModel 失败' });
  }
});

app.post('/api/reverse-lab/items/:id/director/work-model/extract', async (req: Request, res: Response) => {
  try {
    const itemId = String(req.params.id || '');
    const ctx = buildWorkContext({ mode: 'reverse', activeRoot, subject: { kind: 'reverseItem', id: itemId } });
    const out = await kernelExtractWorkModel(ctx, {
      resume: req.body?.resume !== false,
      chunkIds: Array.isArray(req.body?.chunkIds) ? req.body.chunkIds.map((v: unknown) => String(v)) : undefined,
      log: (line) => console.log(`[kernel] ${line}`),
    });
    res.json({
      ok: true,
      kernel: 'server/director/kernel.ts',
      newlyCalled: out.newlyCalled,
      workModelPath: out.workModelPath,
      ledgerPath: out.ledgerPath,
      workModel: out.workModel,
      chunks: out.ledger.chunks.map((c) => ({
        chunkId: c.chunkId,
        status: c.status,
        attempts: c.attempts,
        requestBytes: c.requestBytes,
        modelRef: c.modelRef,
        resumed: c.resumed ?? false,
      })),
    });
  } catch (e) {
    if (e instanceof KernelError) {
      res.status(kernelErrorStatus(e)).json({ ok: false, code: e.code, error: e.message, detail: e.detail });
      return;
    }
    res.status(500).json({ ok: false, error: e instanceof Error ? e.message : 'DirectorKernel 执行 E1-B 失败' });
  }
});

function kernelErrorStatus(e: KernelError): number {
  switch (e.code) {
    case 'SUBJECT_NOT_FOUND':
    case 'WORK_MODEL_NOT_FOUND':
      return 404;
    case 'SOURCE_UNAVAILABLE':
      return 503;
    case 'CROSS_WORK_CONTEXT':
      return 409;
    default:
      return 400;
  }
}

app.post('/api/reverse-lab/items/:id/director/extract-graph', async (req: Request, res: Response) => {
  try {
    const out = await buildOrRefreshDirectorGraphForReverseItem(activeRoot, String(req.params.id || ''), {
      upgradeShotPrompts: req.body?.upgradeShotPrompts !== false,
    });
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '提取原作品理解图谱失败' });
  }
});

app.post('/api/reverse-lab/items/:id/director/propose', async (req: Request, res: Response) => {
  try {
    const userRequest = String(req.body?.userRequest || '').trim();
    const out = await proposeAdaptationForReverseItem(activeRoot, String(req.params.id || ''), userRequest);
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : 'AI 改编导演生成修改提案失败' });
  }
});

app.post('/api/reverse-lab/items/:id/director/proposals/:proposalId/apply', (req: Request, res: Response) => {
  try {
    const out = applyAdaptationProposalForReverseItem(
      activeRoot,
      String(req.params.id || ''),
      String(req.params.proposalId || ''),
      {
        allowConfirmedIds: Array.isArray(req.body?.allowConfirmedIds) ? req.body.allowConfirmedIds : undefined,
      },
    );
    res.json({ ok: true, ...out });
  } catch (e) {
    if (e instanceof CrossWorkContextError) {
      res.status(409).json({ error: e.message, code: e.code });
      return;
    }
    res.status(400).json({ error: e instanceof Error ? e.message : '应用 AI 改编草案失败' });
  }
});

app.post('/api/reverse-lab/items/:id/director/proposals/:proposalId/reject', (req: Request, res: Response) => {
  try {
    const proposal = rejectAdaptationProposalForReverseItem(
      activeRoot,
      String(req.params.id || ''),
      String(req.params.proposalId || ''),
    );
    res.json({ ok: true, proposal });
  } catch (e) {
    if (e instanceof CrossWorkContextError) {
      res.status(409).json({ error: e.message, code: e.code });
      return;
    }
    res.status(400).json({ error: e instanceof Error ? e.message : '放弃改编草案失败' });
  }
});

app.post('/api/reverse-lab/items/:id/director/chat/clear', (req: Request, res: Response) => {
  try {
    const workspaceContext = clearDirectorWorkspaceChat(activeRoot, String(req.params.id || ''));
    res.json({ ok: true, workspaceContext });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '清空当前作品导演对话失败' });
  }
});

// ================= 双层 AI 导演：局部提示词 AI / 全局 AI 只读审片 / 同类作品研究 / 镜头一键生图与生视频 =================

app.get('/api/reverse-lab/items/:id/local-prompts/drafts', (req: Request, res: Response) => {
  try {
    const drafts = listLocalPromptDraftsForReverseItem(activeRoot, String(req.params.id || ''));
    res.json({ ok: true, drafts });
  } catch (e) {
    res.status(404).json({ error: e instanceof Error ? e.message : '读取局部提示词预览草案失败' });
  }
});

app.post('/api/reverse-lab/items/:id/local-prompts/propose', async (req: Request, res: Response) => {
  try {
    const clipId = String(req.body?.clipId || '').trim();
    const target = req.body?.target === 'image' ? 'image' : 'video';
    const instruction = String(req.body?.instruction || '').trim();
    const out = await proposeLocalPromptForReverseItem(activeRoot, String(req.params.id || ''), {
      clipId,
      target,
      instruction,
    });
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '生成局部提示词预览失败' });
  }
});

app.post('/api/reverse-lab/items/:id/local-prompts/drafts/:draftId/apply', (req: Request, res: Response) => {
  try {
    const out = applyLocalPromptDraftForReverseItem(
      activeRoot,
      String(req.params.id || ''),
      String(req.params.draftId || ''),
      { allowLockedOverride: Boolean(req.body?.allowLockedOverride) },
    );
    res.json({ ok: true, ...out });
  } catch (e) {
    if (e instanceof CrossWorkContextError || e instanceof ShotLockedForGenerationError) {
      res.status(409).json({ error: e.message, code: e.code });
      return;
    }
    res.status(400).json({ error: e instanceof Error ? e.message : '保存局部提示词修改失败' });
  }
});

app.post('/api/reverse-lab/items/:id/local-prompts/drafts/:draftId/reject', (req: Request, res: Response) => {
  try {
    const out = rejectLocalPromptDraftForReverseItem(
      activeRoot,
      String(req.params.id || ''),
      String(req.params.draftId || ''),
    );
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '取消局部提示词修改失败' });
  }
});

app.get('/api/reverse-lab/items/:id/global-review', (req: Request, res: Response) => {
  try {
    const review = getGlobalReviewForReverseItem(activeRoot, String(req.params.id || ''));
    res.json({ ok: true, review });
  } catch (e) {
    res.status(404).json({ error: e instanceof Error ? e.message : '读取全局审片结果失败' });
  }
});

app.post('/api/reverse-lab/items/:id/global-review/run', async (req: Request, res: Response) => {
  try {
    const review = await runGlobalReviewForReverseItem(activeRoot, String(req.params.id || ''));
    res.json({ ok: true, review });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '全局 AI 审片失败' });
  }
});

app.patch('/api/reverse-lab/items/:id/global-review/issues/:issueId', (req: Request, res: Response) => {
  try {
    const rawStatus = String(req.body?.status || '').trim();
    const status = rawStatus === 'resolved' || rawStatus === 'ignored' ? rawStatus : 'open';
    const review = updateGlobalReviewIssueForReverseItem(
      activeRoot,
      String(req.params.id || ''),
      String(req.params.issueId || ''),
      status,
    );
    res.json({ ok: true, review });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '更新审片问题状态失败' });
  }
});

app.get('/api/reverse-lab/items/:id/similar-works', (req: Request, res: Response) => {
  try {
    const research = getSimilarWorksForReverseItem(activeRoot, String(req.params.id || ''));
    res.json({ ok: true, research });
  } catch (e) {
    res.status(404).json({ error: e instanceof Error ? e.message : '读取同类作品研究失败' });
  }
});

app.post('/api/reverse-lab/items/:id/similar-works/research', async (req: Request, res: Response) => {
  try {
    const referenceUrls = Array.isArray(req.body?.referenceUrls)
      ? req.body.referenceUrls.map((u: unknown) => String(u || '').trim()).filter(Boolean)
      : undefined;
    const research = await runSimilarWorksForReverseItem(activeRoot, String(req.params.id || ''), {
      referenceUrls,
      skipAutoDiscovery: Boolean(req.body?.skipAutoDiscovery),
    });
    res.json({ ok: true, research });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '抖音同类作品研究失败' });
  }
});

app.get('/api/reverse-lab/items/:id/shot-media-states', (req: Request, res: Response) => {
  try {
    const states = getShotMediaStatesForReverseItem(activeRoot, String(req.params.id || ''));
    res.json({ ok: true, states });
  } catch (e) {
    res.status(404).json({ error: e instanceof Error ? e.message : '读取镜头素材状态失败' });
  }
});

app.post('/api/reverse-lab/items/:id/shots/:clipId/generate-image', async (req: Request, res: Response) => {
  try {
    const out = await generateSingleShotReferenceImage(
      activeRoot,
      String(req.params.id || ''),
      String(req.params.clipId || ''),
    );
    res.json({ ok: true, ...out });
  } catch (e) {
    if (e instanceof ShotGenerationBusyError || e instanceof ShotLockedForGenerationError) {
      res.status(409).json({ error: e.message, code: e.code });
      return;
    }
    res.status(500).json({ error: e instanceof Error ? e.message : '生成镜头参考图失败' });
  }
});

app.post('/api/reverse-lab/items/:id/shots/:clipId/generate-video', async (req: Request, res: Response) => {
  try {
    const resolution =
      req.body?.resolution === '360p' || req.body?.resolution === '1080p' ? req.body.resolution : '720p';
    const out = await generateSingleShotVideo(
      activeRoot,
      String(req.params.id || ''),
      String(req.params.clipId || ''),
      {
        resolution,
        allowStaleReference: Boolean(req.body?.allowStaleReference),
      },
    );
    res.json({ ok: true, ...out });
  } catch (e) {
    if (
      e instanceof ShotGenerationBusyError ||
      e instanceof ShotLockedForGenerationError ||
      e instanceof ReferenceImageStaleError
    ) {
      res.status(409).json({ error: e.message, code: e.code });
      return;
    }
    res.status(500).json({ error: e instanceof Error ? e.message : '生成镜头视频失败' });
  }
});

// ================= 全局 AI 技能学习系统（区域 A 默认只读技能 / 区域 B 独立学习技能） =================

app.get('/api/reverse-lab/skill-learning/overview', (_req: Request, res: Response) => {
  try {
    const overview = getSkillLearningOverview(activeRoot);
    res.json({ ok: true, overview });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '获取全局技能学习状态失败' });
  }
});

app.post('/api/reverse-lab/skill-learning/learn/:itemId', async (req: Request, res: Response) => {
  try {
    const out = await triggerSkillLearningForReverseItem(activeRoot, String(req.params.itemId || ''), {
      trigger: req.body?.trigger === 'auto_after_reverse' ? 'auto_after_reverse' : 'manual',
      force: Boolean(req.body?.force),
      awaitCompletion: Boolean(req.body?.awaitCompletion),
      simulateFailureError:
        typeof req.body?.simulateFailureError === 'string' ? req.body.simulateFailureError : undefined,
    });
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '触发技能学习失败' });
  }
});

app.post('/api/reverse-lab/skill-learning/tasks/:taskId/retry', async (req: Request, res: Response) => {
  try {
    const out = await retrySkillLearningTaskById(activeRoot, String(req.params.taskId || ''), {
      awaitCompletion: Boolean(req.body?.awaitCompletion),
    });
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '重试学习任务失败' });
  }
});

app.patch('/api/reverse-lab/skill-learning/learned/:skillId/status', (req: Request, res: Response) => {
  try {
    const status = req.body?.status === 'disabled' ? 'disabled' : 'active';
    const skill = setLearnedSkillStatus(activeRoot, String(req.params.skillId || ''), status);
    res.json({ ok: true, skill });
  } catch (e) {
    if (e instanceof DefaultSkillImmutableError) {
      res.status(403).json({ error: e.message, code: e.code });
      return;
    }
    res.status(400).json({ error: e instanceof Error ? e.message : '更新学习技能状态失败' });
  }
});

app.post('/api/reverse-lab/skill-learning/learned/:skillId/rollback', (req: Request, res: Response) => {
  try {
    const targetVersion = Number(req.body?.targetVersion || 1);
    const skill = rollbackLearnedSkillVersion(activeRoot, String(req.params.skillId || ''), targetVersion);
    res.json({ ok: true, skill });
  } catch (e) {
    if (e instanceof DefaultSkillImmutableError) {
      res.status(403).json({ error: e.message, code: e.code });
      return;
    }
    res.status(400).json({ error: e instanceof Error ? e.message : '回退学习技能版本失败' });
  }
});

// ================= AI 对话导演模式（阶段 A：聊想法 → 3方案 → 选故事 → 第1集剧本与修订） =================

app.get('/api/guided/state', (req: Request, res: Response) => {
  try {
    const project = String(req.query?.project || '').trim();
    if (!project) {
      res.status(400).json({ error: '缺少 project 参数' });
      return;
    }
    const out = loadGuidedProjectState(activeRoot, project);
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '读取导演模式状态失败' });
  }
});

app.post('/api/guided/idea', async (req: Request, res: Response) => {
  try {
    const out = await runGuidedIdeaStage(activeRoot, {
      idea: String(req.body?.idea || ''),
      projectName: typeof req.body?.projectName === 'string' ? req.body.projectName : undefined,
      requestId: typeof req.body?.requestId === 'string' ? req.body.requestId : undefined,
      aspectRatio: req.body?.aspectRatio === '16:9' ? '16:9' : '9:16',
      messages: Array.isArray(req.body?.messages) ? req.body.messages : undefined,
    });
    if (out.status === 'stories_ready' && out.projectName && !out.idempotentHit) {
      broadcast('project-created', { name: out.projectName, ts: Date.now() });
    }
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '创意理解与建剧失败' });
  }
});

app.post('/api/guided/prefer-story', async (req: Request, res: Response) => {
  try {
    const out = await runGuidedPreferStory(activeRoot, {
      project: String(req.body?.project || ''),
      storyId: typeof req.body?.storyId === 'string' && req.body.storyId.trim() ? req.body.storyId.trim() : null,
    });
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '更新倾向故事方向失败' });
  }
});

app.post('/api/guided/refine-stories', async (req: Request, res: Response) => {
  try {
    const out = await runGuidedRefineStories(activeRoot, {
      project: String(req.body?.project || ''),
      feedback: String(req.body?.feedback || ''),
      preferredStoryId:
        typeof req.body?.preferredStoryId === 'string'
          ? req.body.preferredStoryId
          : req.body?.preferredStoryId === null
            ? null
            : undefined,
    });
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '调整故事方案失败' });
  }
});

app.post('/api/guided/select-story', async (req: Request, res: Response) => {
  try {
    const out = await runGuidedSelectStory(activeRoot, {
      project: String(req.body?.project || ''),
      storyId: String(req.body?.storyId || ''),
      customFeedback: typeof req.body?.customFeedback === 'string' ? req.body.customFeedback : undefined,
      requestId: typeof req.body?.requestId === 'string' ? req.body.requestId : undefined,
    });
    if (!out.idempotentHit) {
      broadcast('fs-change', { event: 'add', project: out.projectName, rel: out.scriptWrite.rel, ts: Date.now() });
    }
    res.json({ ok: true, ...out });
  } catch (e) {
    if (e instanceof GuidedLintBlockedError) {
      res.status(422).json({
        ok: false,
        blockedByLint: true,
        code: e.code,
        step: e.step,
        autoRepaired: e.autoRepaired,
        error: e.message,
        lint: e.lint,
      });
      return;
    }
    res.status(500).json({ error: e instanceof Error ? e.message : '选定故事并生成剧本失败' });
  }
});

app.post('/api/guided/confirm-script', async (req: Request, res: Response) => {
  try {
    const out = await runGuidedConfirmScript(activeRoot, {
      project: String(req.body?.project || ''),
      confirmText: typeof req.body?.confirmText === 'string' ? req.body.confirmText : undefined,
    });
    res.json({ ok: true, ...out });
  } catch (e) {
    if (e instanceof GuidedLintBlockedError) {
      res.status(422).json({
        ok: false,
        blockedByLint: true,
        code: e.code,
        step: e.step,
        autoRepaired: e.autoRepaired,
        error: e.message,
        lint: e.lint,
      });
      return;
    }
    res.status(400).json({ error: e instanceof Error ? e.message : '确认剧本失败' });
  }
});

app.post('/api/guided/extract-assets', async (req: Request, res: Response) => {
  try {
    const out = await runGuidedExtractAssets(activeRoot, {
      project: String(req.body?.project || ''),
    });
    broadcast('fs-change', { event: 'add', project: out.projectName, rel: out.assetDocWrite.rel, ts: Date.now() });
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '从剧本提取角色与场景失败' });
  }
});

app.post('/api/guided/generate-asset-image', async (req: Request, res: Response) => {
  try {
    const rawType = String(req.body?.assetType || 'character');
    const assetType: 'character' | 'scene' | 'prop' =
      rawType === 'scene' ? 'scene' : rawType === 'prop' ? 'prop' : 'character';
    const out = await runGuidedGenerateAssetImage(activeRoot, {
      project: String(req.body?.project || ''),
      assetType,
      assetId: String(req.body?.assetId || ''),
      assetName: String(req.body?.assetName || ''),
      prompt: String(req.body?.prompt || ''),
      aspectRatio:
        req.body?.aspectRatio === '16:9'
          ? '16:9'
          : req.body?.aspectRatio === '9:16'
            ? '9:16'
            : undefined,
    });
    broadcast('fs-change', { event: 'add', project: out.projectName, rel: out.rel, ts: Date.now() });
    res.json({ ok: true, ...out });
  } catch (e) {
    const msg = e instanceof Error ? e.message : '资产图生成失败';
    const status = msg.includes('尚未确认') || msg.includes('缺少生图描述') ? 400 : 500;
    res.status(status).json({ ok: false, error: msg });
  }
});

app.post('/api/guided/revise-script', async (req: Request, res: Response) => {
  try {
    const out = await runGuidedReviseScript(activeRoot, {
      project: String(req.body?.project || ''),
      instruction: String(req.body?.instruction || ''),
    });
    broadcast('fs-change', { event: 'add', project: out.projectName, rel: out.newRel, ts: Date.now() });
    res.json({ ok: true, ...out });
  } catch (e) {
    if (e instanceof GuidedLintBlockedError) {
      res.status(422).json({
        ok: false,
        blockedByLint: true,
        code: e.code,
        step: e.step,
        autoRepaired: e.autoRepaired,
        error: e.message,
        lint: e.lint,
      });
      return;
    }
    res.status(500).json({ error: e instanceof Error ? e.message : '修改剧本失败' });
  }
});

// ================= 统一持久化资产生成任务队列（脱离前端页面生命周期，AI 导演台与专业工作台共享） =================

app.get('/api/projects/:name/asset-tasks', (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const out = listProjectAssetTasks(activeRoot, name);
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : '读取任务列表失败' });
  }
});

app.post('/api/projects/:name/asset-tasks/enqueue', async (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const items = Array.isArray(req.body?.items) ? req.body.items : [];
    const out = await enqueueAssetTasks(activeRoot, name, items);
    broadcast('asset-task-update', { project: out.projectName, summary: out.summary, ts: Date.now() });
    res.json({ ok: true, ...out });
  } catch (e) {
    const msg = e instanceof Error ? e.message : '提交资产生成任务失败';
    const status = msg.includes('尚未确认') || msg.includes('至少选择') ? 400 : 500;
    res.status(status).json({ ok: false, error: msg });
  }
});

app.post('/api/projects/:name/asset-tasks/:taskId/cancel', async (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const taskId = decodeURIComponent(req.params.taskId);
    const out = await cancelAssetTask(activeRoot, name, taskId);
    broadcast('asset-task-update', { project: name, taskId, summary: out.summary, ts: Date.now() });
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : '取消任务失败' });
  }
});

app.post('/api/projects/:name/asset-tasks/retry', async (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const taskId = typeof req.body?.taskId === 'string' && req.body.taskId.trim() ? req.body.taskId.trim() : undefined;
    const rawType = req.body?.assetType;
    const assetType: AssetTaskType | undefined =
      rawType === 'character' || rawType === 'scene' || rawType === 'prop' || rawType === 'storyboard'
        ? rawType
        : undefined;
    const out = await retryAssetTasks(activeRoot, name, { taskId, assetType });
    broadcast('asset-task-update', { project: out.projectName, summary: out.summary, ts: Date.now() });
    res.json({ ok: true, ...out });
  } catch (e) {
    const msg = e instanceof Error ? e.message : '重试任务失败';
    const status = msg.includes('尚未确认') ? 400 : 500;
    res.status(status).json({ ok: false, error: msg });
  }
});

// ================= 第二批核心生产链路（P1-1 镜头元数据 / P1-2 分镜生成 / P1-3 批量分镜图 / P1-4 完整提示词包 / P1-5 成片 MP4） =================

app.get('/api/projects/:name/shot-production', async (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const data = loadShotProductionState(activeRoot, name);
    const ffmpegEnv = await checkFfmpegEnvironment();
    res.json({ ok: true, ...data, ffmpeg: ffmpegEnv });
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : '读取镜头生产元数据失败' });
  }
});

app.post('/api/projects/:name/storyboard/generate', async (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const out = await generateStoryboardFromScript(activeRoot, name, {
      confirmNewVersion: Boolean(req.body?.confirmNewVersion),
      reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined,
    });
    broadcast('fs-change', { event: 'add', project: out.projectName, rel: out.storyboardRel, ts: Date.now() });
    res.json({ ok: true, ...out });
  } catch (e) {
    const msg = e instanceof Error ? e.message : '自动生成文字分镜失败';
    const status = msg.includes('尚未确认') || msg.includes('二次确认') ? 400 : 500;
    res.status(status).json({ ok: false, error: msg });
  }
});

app.post('/api/projects/:name/storyboard/confirm', async (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const out = await confirmStoryboard(activeRoot, name);
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : '确认文字分镜失败' });
  }
});

app.post('/api/projects/:name/shots/:shotId/update', async (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const shotId = decodeURIComponent(req.params.shotId);
    const out = await updateSingleShotText(activeRoot, name, shotId, req.body || {});
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : '更新单镜分镜失败' });
  }
});

app.post('/api/projects/:name/shots/:shotId/bind-video', async (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const shotId = decodeURIComponent(req.params.shotId);
    const videoRel = String(req.body?.videoRel || '').trim();
    const note = typeof req.body?.note === 'string' ? req.body.note : undefined;
    const out = await bindVideoToShot(activeRoot, name, shotId, videoRel, note);
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : '绑定镜头视频失败' });
  }
});

app.post('/api/projects/:name/storyboard/batch-images', async (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const shotIdsFilter: string[] | null = Array.isArray(req.body?.shotIds)
      ? req.body.shotIds.map((x: unknown) => String(x || '').trim()).filter(Boolean)
      : null;
    const forceRegenerate = Boolean(req.body?.forceRegenerate);

    const loaded = loadShotProductionState(activeRoot, name);
    const guidedLoaded = loadGuidedProjectState(activeRoot, name);
    const aspectRatio = guidedLoaded.guided?.aspectRatio || '9:16';

    const targets = loaded.store.shots.filter((s) => {
      if (shotIdsFilter && shotIdsFilter.length > 0) {
        return shotIdsFilter.includes(s.shotId);
      }
      // 批量模式：已有未过期分镜图的镜头不重复生成，仅生成待生成或已过期镜头
      if (!forceRegenerate && s.activeStoryboardImageRel && s.generationStatus.image === 'done') {
        return false;
      }
      return Boolean(s.visual.trim());
    });

    if (targets.length === 0) {
      res.status(400).json({ ok: false, error: '当前没有待生成的分镜图片（已有未过期图片的镜头不会重复生成）' });
      return;
    }

    const items = targets.map((s) => {
      const refDesc =
        s.adoptedReferenceAssets.length > 0
          ? `参考已定稿视觉资产：${s.adoptedReferenceAssets.map((r, i) => `<图${i + 1}>${r.assetName}(${r.assetId})`).join('、')}。`
          : '';
      const prompt = `${aspectRatio}电影级实拍分镜静帧，${s.shotScale}，${s.cameraMove}，场景：${s.sceneName}。${s.visual}。动作：${s.action}。${refDesc}无字幕、无水印、无文字。`;
      return {
        assetType: 'storyboard' as const,
        assetId: s.shotId,
        assetName: `${s.shotId} ${s.sceneName}`,
        episodeId: s.episodeId,
        shotId: s.shotId,
        refImageRels: s.adoptedReferenceAssets.map((r) => r.rel),
        prompt,
        aspectRatio,
      };
    });

    const out = await enqueueAssetTasks(activeRoot, name, items);
    broadcast('asset-task-update', { project: out.projectName, summary: out.summary, ts: Date.now() });
    res.json({ ok: true, ...out });
  } catch (e) {
    const msg = e instanceof Error ? e.message : '提交批量分镜生图失败';
    const status = msg.includes('尚未确认') ? 400 : 500;
    res.status(status).json({ ok: false, error: msg });
  }
});

app.post('/api/projects/:name/prompt-pack/generate', async (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const out = await buildAndSavePromptPack(activeRoot, name);
    broadcast('fs-change', { event: 'add', project: out.projectName, rel: out.exportMdRel, ts: Date.now() });
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : '生成完整提示词包失败' });
  }
});

app.post('/api/projects/:name/prompt-pack/shots/:shotId', async (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const shotId = decodeURIComponent(req.params.shotId);
    const out = await updatePromptPackShot(activeRoot, name, shotId, req.body || {});
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : '更新单镜提示词失败' });
  }
});

app.post('/api/projects/:name/final-cut/order', async (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const out = await saveFinalCutOrder(activeRoot, name, {
      orderedShotIds: Array.isArray(req.body?.orderedShotIds) ? req.body.orderedShotIds : [],
      excludedShotIds: Array.isArray(req.body?.excludedShotIds) ? req.body.excludedShotIds : [],
    });
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(400).json({ ok: false, error: e instanceof Error ? e.message : '保存成片排序失败' });
  }
});

app.post('/api/projects/:name/final-cut/export-mp4', async (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const out = await exportFinalCutMp4(activeRoot, name);
    broadcast('fs-change', { event: 'add', project: out.projectName, rel: out.exportMeta.rel, ts: Date.now() });
    res.json({ ok: true, ...out });
  } catch (e) {
    const msg = e instanceof Error ? e.message : '合成导出 MP4 失败';
    const status = msg.includes('未安装') || msg.includes('没有已绑定') ? 400 : 500;
    res.status(status).json({ ok: false, error: msg });
  }
});

// 直连本地 AI 调试网关一键生图并按版本落盘到 S4 资产或 S6 关键帧目录
app.post('/api/projects/:name/generate-image-debug', async (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const {
      stepId = 'S4',
      targetDir,
      filePrefix = 'AI调试出图',
      prompt,
      aspectRatio = '9:16',
      refRels,
    } = (req.body || {}) as {
      stepId?: 'S4' | 'S6';
      targetDir?: string;
      filePrefix?: string;
      prompt?: string;
      aspectRatio?: '16:9' | '9:16' | 'auto';
      refRels?: string[];
    };

    const cleanPrompt = String(prompt || '').trim();
    if (!cleanPrompt) {
      return res.status(400).json({ error: '缺少生图描述 prompt' });
    }

    const pDir = safeProjectPath(name);
    const resolvedDir =
      targetDir && ALLOWED_UPLOAD_DIRS.has(targetDir)
        ? targetDir
        : stepId === 'S6'
          ? '03_分镜/图'
          : '02_资产/角色';

    // 若未手动指定参考图，则自动选取 S4 已定稿星标图（最多2张）保持人物画风一致
    const state = readJsonSafe<{ stars?: Record<string, { rel: string }> }>(
      path.join(pDir, '.pipeline/state.json'),
      {},
    );
    const chosenRefs: string[] = [];
    if (Array.isArray(refRels) && refRels.length > 0) {
      for (const r of refRels.slice(0, 3)) {
        try {
          chosenRefs.push(safeProjectPath(name, r));
        } catch {
          // ignore invalid rel
        }
      }
    } else if (state.stars) {
      for (const s of Object.values(state.stars)) {
        if (s?.rel && s.rel.startsWith('02_资产/')) {
          try {
            chosenRefs.push(safeProjectPath(name, s.rel));
          } catch {
            // ignore
          }
        }
      }
    }

    const size =
      aspectRatio === '16:9'
        ? '1792x1024'
        : aspectRatio === '9:16'
          ? '1024x1792'
          : '1024x1024';

    const imgRes = await callStudioImageAI({
      activeRoot,
      prompt: cleanPrompt,
      size,
      refImageAbsPaths: chosenRefs.slice(0, 2),
      count: 1,
    });

    const destDirAbs = safeProjectPath(name, resolvedDir);
    fs.mkdirSync(destDirAbs, { recursive: true });
    const safePrefix = sanitizeFilename(filePrefix).replace(/\.[^.]+$/, '') || 'debug_img';
    const existing = fs.readdirSync(destDirAbs).filter((f) => f.startsWith(safePrefix));
    const vNum = String(existing.length + 1).padStart(2, '0');
    const savedRels: string[] = [];

    imgRes.buffers.forEach((buf, idx) => {
      const suffix = imgRes.buffers.length > 1 ? `_${idx + 1}` : '';
      const fileName = `${safePrefix}_v${vNum}${suffix}.png`;
      const destAbs = safeProjectPath(name, resolvedDir, fileName);
      fs.writeFileSync(destAbs, buf);
      savedRels.push(path.posix.join(resolvedDir, fileName));
    });

    appendChangeLog(
      pDir,
      `${stepId} 调试直连生图`,
      savedRels.join('、'),
      cleanPrompt.slice(0, 80),
      `调试通道生成（${imgRes.engine}）`,
      `已写入 ${resolvedDir}/`,
    );
    if (savedRels[0]) {
      broadcast('fs-change', { event: 'add', project: name, rel: savedRels[0], ts: Date.now() });
    }
    res.json({ ok: true, rels: savedRels, engine: imgRes.engine });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : '调试通道生图失败' });
  }
});

// S8 成片自动汇入：将 04_视频/ 下已生成的视频片段一键汇入 05_成片/
app.post('/api/projects/:name/import-s7-clips', (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const pDir = safeProjectPath(name);
    const allFiles = listFilesRecursive(pDir, pDir);
    const s7Clips = allFiles.filter(
      (f) => f.rel.startsWith('04_视频/') && ['.mp4', '.mov', '.webm'].includes(f.ext),
    );
    if (s7Clips.length === 0) {
      return res.json({ ok: true, imported: [], skipped: 0, message: 'S7 暂无可汇入的视频片段' });
    }
    const targetRoot = safeProjectPath(name, '05_成片');
    fs.mkdirSync(targetRoot, { recursive: true });
    const imported: string[] = [];
    let skipped = 0;
    for (const clip of s7Clips) {
      const src = safeProjectPath(name, clip.rel);
      const destName = sanitizeFilename(path.basename(clip.rel));
      const dest = safeProjectPath(name, '05_成片', destName);
      if (fs.existsSync(dest)) {
        skipped += 1;
        continue;
      }
      fs.copyFileSync(src, dest);
      imported.push(path.posix.join('05_成片', destName));
    }
    if (imported.length > 0) {
      appendChangeLog(
        pDir,
        `汇入 ${imported.length} 个 S7 片段`,
        '汇入成片区',
        imported.join('、'),
        'S8 一键汇入 S7 已生成片段',
        '已同步至 05_成片/',
      );
      broadcast('fs-change', { event: 'add', project: name, rel: imported[0], ts: Date.now() });
    }
    const message =
      imported.length > 0
        ? `已从 S7 汇入 ${imported.length} 段视频到成片区${skipped > 0 ? `（跳过 ${skipped} 段已有文件）` : ''}`
        : `S7 的 ${skipped} 段视频均已在成片区中`;
    res.json({ ok: true, imported, skipped, message });
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : '汇入失败' });
  }
});

app.get('/api/media/:name/*', (req: Request, res: Response) => {
  try {
    const name = decodeURIComponent(req.params.name);
    const wildcard = (req.params as Record<string, string>)['0'] || '';
    const rel = decodeURIComponent(wildcard);
    const full = safeProjectPath(name, rel);
    if (!fs.existsSync(full)) return res.status(404).end();
    const stat = fs.statSync(full);
    const ext = path.extname(full).toLowerCase();
    const mimeMap: Record<string, string> = {
      '.mp4': 'video/mp4',
      '.mov': 'video/quicktime',
      '.webm': 'video/webm',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.webp': 'image/webp',
      '.wav': 'audio/wav',
      '.mp3': 'audio/mpeg',
    };
    const mime = mimeMap[ext] || 'application/octet-stream';
    const range = req.headers.range;
    if (range && mime.startsWith('video/')) {
      const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
      const start = parseInt(startStr, 10);
      const end = endStr ? parseInt(endStr, 10) : stat.size - 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
        'Content-Type': mime,
      });
      fs.createReadStream(full, { start, end }).pipe(res);
    } else {
      res.writeHead(200, { 'Content-Length': stat.size, 'Content-Type': mime });
      fs.createReadStream(full).pipe(res);
    }
  } catch {
    res.status(400).end();
  }
});

// 挂载 Vite dev 中间件或生产 dist 静态目录
async function startServer() {
  registerBuiltinExecutableSkills();
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => res.sendFile(path.join(distDir, 'index.html')));
  }

  assetTaskScheduler.setOnUpdate((projectName, task) => {
    broadcast('asset-task-update', {
      project: projectName,
      taskId: task.taskId,
      assetId: task.assetId,
      status: task.status,
      resultPath: task.resultPath || '',
      ts: Date.now(),
    });
    if (task.status === 'succeeded' && task.resultPath) {
      broadcast('fs-change', { event: 'add', project: projectName, rel: task.resultPath, ts: Date.now() });
    }
  });
  void recoverAssetTasksOnStartup(activeRoot).then((rec) => {
    if (rec.recoveredQueued > 0 || rec.markedInterrupted > 0) {
      console.log(
        `[asset-task-queue] 启动恢复：继续调度 ${rec.recoveredQueued} 个排队任务，标记 ${rec.markedInterrupted} 个中断任务待重试`,
      );
    }
  });

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AI 短剧引导式导演台已启动: http://localhost:${PORT} (剧库: ${activeRoot})`);
    // 后台自动预热本地 media-parser 解析引擎（API_ONLY，不阻塞启动，退出时自动回收）
    void warmUpMediaParserService(activeRoot);
  });

  process.once('exit', () => stopMediaParserService());
}

startServer();
