/**
 * P0-C 自动化测试（真实执行，不用历史缓存）。
 *
 * 覆盖：
 * 1) 官方反推技能注册数量与可执行数量；
 * 2) planTask 能发现总控+子技能且不选中 disabled；
 * 3) 真实视频经 pipeline 完成 shot → scene → synthesis → controller；
 * 4) 产物可回溯：镜头数、场景数、逐镜 sceneId 绑定、审计文件存在。
 *
 * 用法：npx tsx tools/p0c/run_p0c_tests.ts
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildRegistry } from '../../server/director/skill-registry.ts';
import { planTask } from '../../server/director/dispatcher.ts';
import { runReverseSkillPipeline } from '../../server/director/reverse-skill-pipeline.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = path.resolve(HERE, '../..');

interface Check {
  name: string;
  pass: boolean;
  detail: string;
}

const checks: Check[] = [];
function check(name: string, pass: boolean, detail: string) {
  checks.push({ name, pass, detail });
}

async function main() {
  const lab = process.env.P0C_LAB || path.join('/tmp', `AIstudio_p0c_lab_${Date.now()}`);
  fs.mkdirSync(lab, { recursive: true });
  const itemId = 'P0C_S3';
  const itemDir = path.join(lab, '.director_reverse_lab', itemId);
  fs.mkdirSync(itemDir, { recursive: true });
  const source = path.join(PROJECT, '.p0b_lab/s3/source.mp4');
  if (!fs.existsSync(source)) throw new Error(`测试素材缺失：${source}`);
  const videoPath = path.join(itemDir, 'source.mp4');
  fs.copyFileSync(source, videoPath);

  // 1. 注册表发现
  const registry = buildRegistry(lab);
  const official = registry.list((m) => m.domain === 'reverse-analysis');
  const implemented = official.filter((m) => m.handler && m.status === 'active' && m.enabled !== false);
  check('官方反推技能注册数 = 9', official.length === 9, `实际 ${official.length}: ${official.map((m) => m.skillId).join(', ')}`);
  check('可执行官方反推技能 = 4', implemented.length === 4, `实际 ${implemented.length}: ${implemented.map((m) => m.skillId).join(', ')}`);
  check(
    '5 个语义技能明确 disabled 且有 blocker',
    official.filter((m) => m.status === 'disabled' && m.metadata?.blockedBy).length === 5,
    official.filter((m) => m.status === 'disabled').map((m) => m.skillId).join(', '),
  );

  // 2. 调度计划
  const task = {
    taskId: `p0c_test_${Date.now()}`,
    itemId,
    taskType: 'reverse_full_analysis',
    intent: '还原镜头与场景结构',
    constraints: ['reverse-analysis', 'reverse-full-analysis'],
    inputs: { activeRoot: lab, videoPath, outDir: path.join(itemDir, 'skills', 'test_run') },
  };
  const plan = planTask(registry, task);
  const plannedIds = plan.steps.map((s) => s.skillId);
  check('计划包含总控技能', plannedIds.includes('executable:reverse-finished-video-analysis'), plannedIds.join(', '));
  check(
    '计划包含镜头/场景/汇总三个子技能',
    ['executable:reverse-shot-boundary-analysis', 'executable:reverse-scene-segmentation', 'executable:reverse-result-synthesis'].every((id) =>
      plannedIds.includes(id),
    ),
    plannedIds.join(', '),
  );
  check('计划不包含 disabled 技能', plan.steps.every((s) => registry.get(s.skillId)?.status !== 'disabled'), plannedIds.join(', '));

  // 3. 真实执行
  console.log(`[p0c] lab=${lab}`);
  const run = await runReverseSkillPipeline(lab, {
    itemId,
    videoPath,
    videoRel: `${itemId}/source.mp4`,
    analysisGoal: 'full_film_structure',
  });
  const s = run.summary;
  console.log(`[p0c] status=${s.status} run=${s.runManifestPath}`);
  for (const step of s.steps) {
    console.log(`[p0c] ${step.skillId} -> ${step.status} (${step.durationMs}ms) ${step.reason}`);
  }
  check('pipeline 最终状态 COMPLETED', s.status === 'COMPLETED', `${s.status} ${s.error || ''}`);
  check('执行了 4 个技能步骤', s.steps.length === 4, s.steps.map((x) => x.skillId).join(', '));
  check(
    '所有技能步骤 SUCCEEDED',
    s.steps.every((x) => x.status === 'SUCCEEDED'),
    s.steps.map((x) => `${x.skillId}=${x.status}`).join(', '),
  );

  // 4. 结构产物核对
  const structurePath = s.outputs.structurePath || '';
  const scenesPath = s.outputs.scenesPath || '';
  const resultPath = s.outputs.resultPath || '';
  check('structure.json 存在', Boolean(structurePath && fs.existsSync(structurePath)), structurePath);
  check('scenes.json 存在', Boolean(scenesPath && fs.existsSync(scenesPath)), scenesPath);
  check('reverse_result.json 存在', Boolean(resultPath && fs.existsSync(resultPath)), resultPath);
  check('审计目录存在', Boolean(s.auditDir && fs.existsSync(s.auditDir)), s.auditDir);

  if (structurePath && scenesPath && resultPath) {
    const structure = JSON.parse(fs.readFileSync(structurePath, 'utf8')) as {
      shots: Array<{ shotId: string; startSec: number; endSec: number; startFrame: number; endFrame: number }>;
      validation?: { pass?: boolean };
    };
    const scenes = JSON.parse(fs.readFileSync(scenesPath, 'utf8')) as {
      scenes: Array<{ sceneId: string; shotIds: string[] }>;
      validation?: { pass?: boolean };
    };
    const result = JSON.parse(fs.readFileSync(resultPath, 'utf8')) as {
      shots: Array<{ shotId: string; sceneId: string | null; startSec: number; endSec: number }>;
      scenes: Array<{ sceneId: string }>;
      coverage?: { coversFullTimeline: boolean };
      unknowns?: { unknownSceneCount: number; needsReviewSceneCount: number };
      validation?: {
        shotStructure?: { pass?: boolean };
        sceneStructure?: { pass?: boolean };
        sceneMapComplete?: boolean;
        mappedShotCount?: number;
      };
    };
    check('shot 数 > 0', structure.shots.length > 0, String(structure.shots.length));
    check('scene 数 > 0', scenes.scenes.length > 0, String(scenes.scenes.length));
    check(
      '汇总逐镜数量与结构一致',
      result.shots.length === structure.shots.length,
      `result=${result.shots.length} structure=${structure.shots.length}`,
    );
    check(
      '每个 shot 都绑定 sceneId',
      result.shots.every((x) => typeof x.sceneId === 'string' && x.sceneId.length > 0),
      `映射 ${result.validation?.mappedShotCount}/${structure.shots.length}，sceneMapComplete=${result.validation?.sceneMapComplete}`,
    );
    check(
      '汇总时间范围可回溯',
      result.shots.every((x) => x.startSec >= 0 && x.endSec > x.startSec),
      '全部 start>=0 且 end>start',
    );
    check('structure 自校验通过', Boolean(structure.validation?.pass), JSON.stringify(structure.validation));
    check('scenes 自校验通过', Boolean(scenes.validation?.pass), JSON.stringify(scenes.validation));
    check(
      'result 的 shot/scene/映射三层校验通过',
      Boolean(result.validation?.shotStructure?.pass) &&
        Boolean(result.validation?.sceneStructure?.pass) &&
        result.validation?.sceneMapComplete === true,
      JSON.stringify({ shot: result.validation?.shotStructure?.pass, scene: result.validation?.sceneStructure?.pass, map: result.validation?.sceneMapComplete }),
    );
    check('时间轴完整覆盖', Boolean(result.coverage?.coversFullTimeline), JSON.stringify(result.coverage));
    check(
      'UNKNOWN 场景被保留而非隐藏',
      typeof result.unknowns?.unknownSceneCount === 'number' && result.unknowns.unknownSceneCount >= 0,
      JSON.stringify(result.unknowns),
    );
    fs.writeFileSync(path.join(lab, 'p0c_result_peek.json'), JSON.stringify({ coverage: result.coverage, unknowns: result.unknowns, validation: result.validation }, null, 2), 'utf8');
  }

  // 5. 历史证据不被覆盖：验证 latest 指针与原始素材仍在
  // 4b. 失败传播：不存在的视频必须 FAILED，且下游不得冒充成功
  const failItem = 'P0C_FAIL';
  const failDir = path.join(lab, '.director_reverse_lab', failItem);
  fs.mkdirSync(failDir, { recursive: true });
  const failRun = await runReverseSkillPipeline(lab, {
    itemId: failItem,
    videoPath: path.join(failDir, 'missing.mp4'),
    videoRel: `${failItem}/missing.mp4`,
  });
  check('缺失视频 → 整体 FAILED', failRun.summary.status === 'FAILED', `${failRun.summary.status} ${failRun.summary.error || ''}`);
  const failShot = failRun.summary.steps.find((x) => x.skillId === 'executable:reverse-shot-boundary-analysis');
  check('镜头技能真实返回 FAILED', failShot?.status === 'FAILED', failShot?.reason || '未执行');
  check(
    '失败后下游无 SUCCEEDED 步骤',
    failRun.summary.steps.every((x) => x.status !== 'SUCCEEDED'),
    failRun.summary.steps.map((x) => `${x.skillId}=${x.status}`).join(', '),
  );
  check('失败运行仍写审计记录', Boolean(failRun.summary.auditDir && fs.existsSync(failRun.summary.auditDir)), failRun.summary.auditDir);

  const latestPath = path.join(itemDir, 'skills', 'latest.json');
  check('latest 指针存在', fs.existsSync(latestPath), latestPath);
  check('原始视频未被删除', fs.existsSync(videoPath), videoPath);

  const failed = checks.filter((c) => !c.pass);
  const report = {
    generatedAt: new Date().toISOString(),
    lab,
    itemId,
    total: checks.length,
    passed: checks.length - failed.length,
    failed: failed.length,
    checks,
    run: s,
  };
  fs.writeFileSync(path.join(lab, 'p0c_tests.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify({ total: report.total, passed: report.passed, failed: report.failed, lab }, null, 2));
  if (failed.length) {
    console.error(failed.map((f) => `FAIL ${f.name}: ${f.detail}`).join('\n'));
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
