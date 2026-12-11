/**
 * 整体导演 · DirectorKernel 离线验收（不发起真实 AI 调用）。
 *
 * 覆盖：
 * - K-01 三个业务入口不再自行装配 E1-A/E1-B
 * - K-02 Kernel 与 work-model-extract 技能无循环依赖
 * - K-03 上下文模式与作品类型错配被拒绝
 * - K-04 跨作品 auditKey 被拒绝
 * - K-05 E1-A 经 Kernel 可复现（13 镜 / 5 CLIP / 指纹一致）
 * - K-06 项目类入口事实源缺失 → SOURCE_UNAVAILABLE（不伪造）
 * - K-07 未生成时 WorkModel 为空
 * - K-08 项目类入口执行 E1-B → SOURCE_UNAVAILABLE 且零调用
 * - K-09 反推类入口经 Kernel 完成分片理解 → 生成 WorkModel（离线 mock 调用）
 * - K-10 runTask 拒绝跨作品任务
 *
 * 运行：npm run test:kernel
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  KernelError,
  buildWorkContext,
  capabilities,
  ensureFacts,
  extractWorkModel,
  readWorkModel,
  runTask,
  type WorkContext,
} from '../../server/director/kernel.ts';
import { resolveReverseLabRootDir } from '../../server/reverse-storage.ts';
import { fingerprintAnalysisJson } from '../../server/director/work-model-deterministic.ts';

const REAL_ACTIVE_ROOT = '/Volumes/SD/VSCode/豆包/AI 短剧';
const ITEM_ID = 'rev_mxhfdaal_r091';

const checks: Array<[string, boolean, string]> = [];
function check(name: string, ok: boolean, detail = ''): void {
  checks.push([name, ok, detail]);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
function read(rel: string): string {
  return fs.readFileSync(path.join(repoRoot, rel), 'utf8');
}

function mockInvoke() {
  return async (prepared: { body: string | null }) => {
    const body = JSON.parse(prepared.body as string) as { messages: { role: string; content: string }[] };
    const prompt = body.messages[1].content;
    const m = prompt.match(/分片事实 JSON：\n([\s\S]*?)\n请只针对上述分片输出理解 JSON。/);
    const payload = m ? (JSON.parse(m[1]) as { clipId: string; shots: { shotId: string }[] }) : { clipId: 'X', shots: [] };
    const shots = payload.shots.map((s) => ({
      shotId: s.shotId,
      observedFacts: [{ claim: '画面中人物站立不动', evidence: [`镜头 ${s.shotId}：画面中心人物姿态`] }],
      characters: [{ name: '男性主角', appearance: '短发、深色外套', confidence: 0.7, evidence: [`镜头 ${s.shotId}：人物外形`] }],
      scene: { location: '户外街口', timeOfDay: '黄昏', keyProps: [{ prop: '旧背包', confidence: 0.6, evidence: [`镜头 ${s.shotId}：肩部轮廓`] }] },
      actions: ['站立', '回头'],
      emotionalBeat: '压抑',
      confidence: 0.7,
    }));
    return { text: JSON.stringify({ shots, continuity: [], openQuestions: [], warnings: [] }), engine: 'mock-channel' };
  };
}

function mkTempLab(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kernel-lab-'));
  const { rootDir } = resolveReverseLabRootDir(REAL_ACTIVE_ROOT);
  fs.cpSync(path.join(rootDir, ITEM_ID), path.join(root, '.director_reverse_lab', ITEM_ID), { recursive: true });
  return root;
}

async function main(): Promise<void> {
  // ---------- K-01 业务入口不再自行装配 E1-A/E1-B ----------
  {
    const files = ['server/guided-director.ts', 'server/shot-production.ts', 'server/reverse-lab.ts'];
    const offenders = files.filter((f) => /work-model-(extract|deterministic)/.test(read(f)));
    check('K-01 业务入口不直接引用 E1-A/E1-B 实现', offenders.length === 0, offenders.join(', ') || '3/3 文件无直接引用');
  }

  // ---------- K-02 无循环调用 ----------
  {
    const kernelSrc = read('server/director/kernel.ts');
    const skillSrc = read('server/director/skills/work-model-extract.skill.ts');
    const skillImportsKernel = /from\s+'[^']*kernel(\.ts)?'/.test(skillSrc);
    const kernelImportsSkills = /from\s+'\.\/skills\//.test(kernelSrc);
    check(
      'K-02 work-model-extract 技能与 Kernel 无循环依赖',
      !skillImportsKernel && !kernelImportsSkills,
      `技能引用 Kernel=${skillImportsKernel}；Kernel 引用技能=${kernelImportsSkills}`,
    );
  }

  // ---------- K-03 上下文错配 ----------
  {
    const cases: Array<[string, boolean]> = [];
    try {
      buildWorkContext({ mode: 'reverse', activeRoot: REAL_ACTIVE_ROOT, subject: { kind: 'project', name: 'demo' } });
      cases.push(['reverse+project 应拒绝', false]);
    } catch (e) {
      cases.push(['reverse+project 应拒绝', e instanceof KernelError && e.code === 'INVALID_CONTEXT']);
    }
    try {
      buildWorkContext({ mode: 'guided', activeRoot: REAL_ACTIVE_ROOT, subject: { kind: 'reverseItem', id: ITEM_ID } });
      cases.push(['guided+reverseItem 应拒绝', false]);
    } catch (e) {
      cases.push(['guided+reverseItem 应拒绝', e instanceof KernelError && e.code === 'INVALID_CONTEXT']);
    }
    try {
      buildWorkContext({ mode: 'workbench', activeRoot: REAL_ACTIVE_ROOT, subject: { kind: 'reverseItem', id: '../x' } });
      cases.push(['非法 id 应拒绝', false]);
    } catch (e) {
      cases.push(['非法 id 应拒绝', e instanceof KernelError && e.code === 'INVALID_CONTEXT']);
    }
    check('K-03 入口工作模式与作品类型错配被拒绝', cases.every(([, ok]) => ok), cases.map(([n, ok]) => `${n}:${ok}`).join(' '));
  }

  // ---------- K-04 跨作品 auditKey ----------
  {
    const ctx = buildWorkContext({ mode: 'reverse', activeRoot: REAL_ACTIVE_ROOT, subject: { kind: 'reverseItem', id: ITEM_ID } });
    let rejected = false;
    try {
      readWorkModel({ ...ctx, auditKey: 'rev_other' });
    } catch (e) {
      rejected = e instanceof KernelError && e.code === 'CROSS_WORK_CONTEXT';
    }
    check('K-04 篡改 auditKey 的跨作品调用被拒绝', rejected, 'CODE=CROSS_WORK_CONTEXT');
  }

  // ---------- K-05 E1-A 经 Kernel 复现 ----------
  {
    const ctx = buildWorkContext({ mode: 'reverse', activeRoot: REAL_ACTIVE_ROOT, subject: { kind: 'reverseItem', id: ITEM_ID } });
    const facts = ensureFacts(ctx);
    const expectedSha = fingerprintAnalysisJson(REAL_ACTIVE_ROOT, ITEM_ID);
    check(
      'K-05 Kernel 产出 E1-A 底座与作品原始数据一致',
      facts.base.shots.length === 13 &&
        facts.base.clips.length === 5 &&
        facts.analysisSha256 === expectedSha &&
        facts.base.checks.coverageComplete === true &&
        fs.existsSync(facts.basePath),
      `${facts.base.shots.length} 镜 / ${facts.base.clips.length} CLIP / sha ${facts.analysisSha256.slice(0, 12)}…`,
    );
    check(
      'K-05b E1-A 底座落盘在内核私有目录（不在作品目录）',
      !facts.basePath.includes(path.join(resolveReverseLabRootDir(REAL_ACTIVE_ROOT).rootDir, ITEM_ID)),
      facts.basePath.replace(REAL_ACTIVE_ROOT, '<activeRoot>'),
    );
  }

  // ---------- K-06 项目类事实源缺口 ----------
  {
    const ctx = buildWorkContext({ mode: 'guided', activeRoot: REAL_ACTIVE_ROOT, subject: { kind: 'project', name: 'demo-project' } });
    let code = '';
    let gap = '';
    try {
      ensureFacts(ctx);
    } catch (e) {
      if (e instanceof KernelError) {
        code = e.code;
        gap = String(e.detail?.registeredGap ?? '');
      }
    }
    check('K-06 AI 导演入口事实源缺失被显式登记', code === 'SOURCE_UNAVAILABLE' && gap === 'PROJECT_FACTS_ADAPTER', `${code} / ${gap}`);
    check(
      'K-06b 能力矩阵未把 AI 导演标记为已接通',
      capabilities('guided')[0].chunkedUnderstanding !== 'READY' && capabilities('workbench')[0].chunkedUnderstanding !== 'READY',
      `guided=${capabilities('guided')[0].chunkedUnderstanding} workbench=${capabilities('workbench')[0].chunkedUnderstanding}`,
    );
  }

  // ---------- K-07 未生成时 WorkModel 为空 ----------
  {
    const root = mkTempLab();
    const ctx = buildWorkContext({ mode: 'reverse', activeRoot: root, subject: { kind: 'reverseItem', id: ITEM_ID } });
    check('K-07 未生成时读取 WorkModel 返回空（不伪造）', readWorkModel(ctx) === null, 'null');
  }

  // ---------- K-08 项目类执行 E1-B 被拒且零调用 ----------
  {
    const ctx: WorkContext = buildWorkContext({
      mode: 'workbench',
      activeRoot: REAL_ACTIVE_ROOT,
      subject: { kind: 'project', name: 'demo-project' },
    });
    let code = '';
    let calls = 0;
    try {
      await extractWorkModel(ctx, {
        invoke: async () => {
          calls += 1;
          return { text: '{}', engine: 'should-not-run' };
        },
      });
    } catch (e) {
      if (e instanceof KernelError) code = e.code;
    }
    check('K-08 专业工作台执行 E1-B 被拒且未发起任何调用', code === 'SOURCE_UNAVAILABLE' && calls === 0, `${code} / calls=${calls}`);
  }

  // ---------- K-09 反推入口经 Kernel 完成分片理解 ----------
  {
    const root = mkTempLab();
    const ctx = buildWorkContext({ mode: 'reverse', activeRoot: root, subject: { kind: 'reverseItem', id: ITEM_ID } });
    const out = await extractWorkModel(ctx, { invoke: mockInvoke() });
    const wm = out.workModel;
    check(
      'K-09 反推入口经 Kernel 生成 WorkModel',
      wm.formatVersion === 'work-model.kernel@1' &&
        wm.stage === 'E1-B' &&
        wm.coverage.complete &&
        wm.coverage.shotCount === 13 &&
        wm.source.e1b.chunkCount === 5 &&
        wm.source.e1b.succeededChunks === 5 &&
        fs.existsSync(out.workModelPath),
      `${wm.coverage.shotCount}/${wm.coverage.expectedShots} 镜，${wm.source.e1b.succeededChunks}/${wm.source.e1b.chunkCount} 片，模型 ${wm.source.e1b.modelRefs.join(',')}`,
    );
    check(
      'K-09b 未实现跨片归并时如实标注',
      wm.mergeStatus === 'NOT_MERGED_E1C_PENDING' && wm.kernel.mergeImplemented === false,
      wm.mergeStatus,
    );
    const read = readWorkModel(ctx);
    check('K-09c 生成后可经 Kernel 读回且未误判过期', !!read && !read.stale, read?.path ? path.basename(read.path) : 'null');
    check('K-09d WorkModel 只落在内核私有目录', !out.workModelPath.includes(path.join('.director_reverse_lab', ITEM_ID, '')), out.workModelPath.replace(root, '<lab>'));
    fs.rmSync(root, { recursive: true, force: true });
  }

  // ---------- K-10 跨作品任务被拒 ----------
  {
    const ctx = buildWorkContext({ mode: 'reverse', activeRoot: REAL_ACTIVE_ROOT, subject: { kind: 'reverseItem', id: ITEM_ID } });
    let code = '';
    try {
      await runTask(ctx, {
        taskId: 'kernel-test',
        itemId: 'rev_someone_else',
        taskType: 'shot_revision',
        intent: 'x',
        constraints: [],
        inputs: {},
      });
    } catch (e) {
      if (e instanceof KernelError) code = e.code;
    }
    check('K-10 runTask 拒绝跨作品任务', code === 'CROSS_WORK_CONTEXT', code);
  }

  const failed = checks.filter(([, ok]) => !ok);
  const outDir = path.resolve('docs/evidence/stage4-e1/kernel');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, 'kernel_tests.json'),
    JSON.stringify(
      {
        stage: 'E1-KERNEL',
        kernel: 'server/director/kernel.ts',
        finishedAt: new Date().toISOString(),
        total: checks.length,
        passed: checks.length - failed.length,
        failed: failed.length,
        cases: checks.map(([name, ok, detail]) => ({ name, ok, detail })),
      },
      null,
      2,
    ),
    'utf8',
  );
  console.log(`\n合计 ${checks.length} 项，通过 ${checks.length - failed.length}，失败 ${failed.length}`);
  if (failed.length) process.exit(1);
}

void main();
