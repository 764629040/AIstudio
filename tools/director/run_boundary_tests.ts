/**
 * 局部 AI 导演 · 修改边界与一致性专项测试（阶段三批 2）。
 *
 * 覆盖：
 * - 用户意图边界解析（改什么 / 保留什么 / 未授权什么 / 结构锁定）；
 * - 后端越权校验（结构合并、时间码减少、对白丢失、受保护要素丢失、末段截断）；
 * - 应用层硬拦截（越权/待复核提案不得落盘，历史提案保持兼容）；
 * - 调度器依赖展开（跨字段复核技能真正执行）与检查模式只读（零提案、零快照）；
 * - 一致性报告解析分级（固定 JSON，不依赖真实模型）。
 *
 * 说明：本套为确定性测试，全部写入落在 mkdtemp 临时库，不触碰正式作品；
 * 临时库没有 AI 通道配置，因此不会产生真实模型调用结果，也不冒充真实 AI 验收。
 *
 * 运行：npx tsx tools/director/run_boundary_tests.ts
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'boundary-tests-'));

import { applyShotRevision, checkShotConsistency } from '../../server/director/local-shot-director.ts';
import { savePendingProposal, loadProposal, LocalProposalError } from '../../server/director/local-proposal-store.ts';
import { getReverseItem, type ReverseLabItem } from '../../server/reverse-lab.ts';
import { createReverseStorageAdapter } from '../../server/reverse-storage.ts';
import { buildShotIntentBoundary, summarizeBoundary } from '../../server/director/shot-intent.ts';
import { validateRevisionBoundary } from '../../server/director/shot-boundary.ts';
import { parseConsistencyReport } from '../../server/director/skills/consistency-core.ts';
import { planTask } from '../../server/director/dispatcher.ts';
import { buildRegistry } from '../../server/director/skill-registry.ts';
import { registerBuiltinExecutableSkills } from '../../server/director/register-builtin.ts';

const checks: Array<[string, boolean, string]> = [];
function check(name: string, ok: boolean, detail = ''): void {
  checks.push([name, ok, detail]);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const THREE_SEG_STATIC = [
  '【静态首帧】第1镜（0-2秒）：黄昏的城市街口，男人右手插兜站在斑马线前，短发被路灯照亮，瞳孔有一点反光，眨眼后视线落在远处。',
  '第2镜（2-3.5秒）：镜头推进半步，男人仍站在原地，风衣衣角被风吹起，表情克制。',
  '第3镜（3.5-5秒）：远处雨云压低，男人微微皱眉，眼神没有离开街口对面。',
].join('\n');

// 只改背景、其余原样保留（合法修订）
const LEGAL_STATIC = THREE_SEG_STATIC.replace(
  '黄昏的城市街口',
  '雨天的城市街口，地面湿滑反光，雨丝斜落',
);

// 越权：三镜合并成一帧 + 删掉眨眼与瞳孔反光（批 2 的 T02 真实故障形态）
const COLLAPSED_STATIC =
  '【静态首帧】0-5秒：雨天的城市街口，地面湿滑反光，男人右手插兜站在斑马线前，短发被路灯照亮，表情克制，远处雨云压低。';

// 越权：删掉服装锚点
const DROP_COSTUME = THREE_SEG_STATIC.replace(/风衣/g, '外套');

function makeShot(clipId: string, over: Partial<Record<string, string>> = {}) {
  return {
    shotId: clipId,
    timeRange: '00:00–05:00',
    dialogue: over.dialogue ?? '',
    cameraAndLight: '',
    videoPrompt: over.videoPrompt ?? '第1镜（0-2秒）：人物用力挣脱对方的手，情绪紧绷。',
    sceneDescription: '画面描述原始',
    characterAndSceneReq: '人物场景要求原始',
    imagePrompt: over.imagePrompt ?? THREE_SEG_STATIC,
    audioAndSfx: '',
    continuityNote: '',
    clipId,
    generationMode: 'multi_shot_merge' as const,
    generateDurationSec: 5,
    copyReadyPrompt:
      over.copyReadyPrompt ??
      '【生成参数】画幅：16:9｜时长：5秒｜规格：1080p 30fps｜模式：单镜直出\n【画面提示词】第1镜（0-2秒）：人物用力挣脱对方的手，情绪紧绷。\n【台词/声音】男：你别拦我。 对方：你冷静点。',
  };
}

function makeItem(id: string): ReverseLabItem {
  return {
    id,
    title: '边界专项测试合成作品',
    author: 'tester',
    sourceUrl: '',
    createdAt: new Date().toISOString(),
    styleTag: 'test',
    probe: { width: 1920, height: 1080, duration: 10, fps: 30, shotCount: 2, avgShotLen: 5, shotDurs: [5, 5] },
    dimensions: [],
    reusableFormula: { name: '测试公式', summary: '', bestFor: [], beats: [], antiDriftRules: [] },
    shots: [
      makeShot('CLIP_01', {
        dialogue: '男：你别拦我。\n对方：你冷静点。',
        imagePrompt: THREE_SEG_STATIC,
      }),
      makeShot('CLIP_02'),
    ],
  };
}

function writeItem(item: ReverseLabItem): void {
  const adapter = createReverseStorageAdapter(tmpRoot);
  const dir = adapter.getItemDir(item.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'analysis.json'), JSON.stringify(item, null, 2), 'utf8');
}

function itemFilePath(id: string): string {
  return path.join(createReverseStorageAdapter(tmpRoot).getItemDir(id), 'analysis.json');
}

function shotOf(itemId: string, shotKey: string) {
  return getReverseItem(tmpRoot, itemId)!.shots.find((s) => (s.clipId || s.shotId) === shotKey)!;
}

function expectCode(code: string, fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch (e) {
    return e instanceof LocalProposalError && e.code === code;
  }
}

writeItem(makeItem('item-alpha'));
writeItem(makeItem('item-beta'));

const REQUEST_ONLY_BG = '只修改静态首帧背景，人物、表情、动作、服装和镜头结构全部保持不变。';

// ---------- B01 意图边界：改什么 / 保留什么 / 结构锁定 ----------
{
  const shot = shotOf('item-alpha', 'CLIP_01');
  const boundary = buildShotIntentBoundary({
    requestText: REQUEST_ONLY_BG,
    target: 'static',
    shot: shot as unknown as Record<string, unknown>,
  });
  const changed: string[] = boundary.mustChange.map((i) => i.category);
  const preserved: string[] = boundary.mustPreserve.map((i) => i.category);
  check('B01 只改背景的意图被拆分为「改背景」', changed.includes('background'), changed.join('/'));
  check(
    'B01b 人物/表情/动作/服装全部进入必须保留',
    ['identity', 'expression', 'action', 'costume'].every((c) => preserved.includes(c)),
    preserved.join('/'),
  );
  check('B01c 「镜头结构保持不变」触发结构锁定', boundary.structureLocked === true, `structureLocked=${boundary.structureLocked}`);
  check('B01d 未授权项不会等于修改目标', boundary.notAuthorized.every((i) => !changed.includes(i.category)), `未授权 ${boundary.notAuthorized.length} 项`);
  check('B01e 边界摘要可读', summarizeBoundary(boundary).length > 10, summarizeBoundary(boundary));
}

// ---------- B02 合法修订：只改背景 → OK ----------
{
  const shot = shotOf('item-alpha', 'CLIP_01');
  const boundary = buildShotIntentBoundary({
    requestText: REQUEST_ONLY_BG,
    target: 'static',
    shot: shot as unknown as Record<string, unknown>,
  });
  const report = validateRevisionBoundary({
    shot: shot as unknown as Record<string, unknown>,
    target: 'static',
    originalText: THREE_SEG_STATIC,
    revisedText: LEGAL_STATIC,
    boundary,
  });
  check('B02 只改背景 → 边界校验 OK', report.status === 'OK', `${report.status}：${report.summary}`);
  check('B02b 分段数保持 3', report.stats.segmentsBefore === 3 && report.stats.segmentsAfter === 3, `${report.stats.segmentsBefore}→${report.stats.segmentsAfter}`);
  check('B02c 原文字段承载的对白全部保留', report.stats.dialogueKept === report.stats.dialogueSentences, `${report.stats.dialogueKept}/${report.stats.dialogueSentences}`);
}

// ---------- B03 越权：合并成单帧 + 删眨眼 → FAIL（复现批 2 T02 故障） ----------
{
  const shot = shotOf('item-alpha', 'CLIP_01');
  const boundary = buildShotIntentBoundary({
    requestText: REQUEST_ONLY_BG,
    target: 'static',
    shot: shot as unknown as Record<string, unknown>,
  });
  const report = validateRevisionBoundary({
    shot: shot as unknown as Record<string, unknown>,
    target: 'static',
    originalText: THREE_SEG_STATIC,
    revisedText: COLLAPSED_STATIC,
    boundary,
  });
  const collapsed = report.violations.some((v) => v.code === 'SHOT_STRUCTURE_COLLAPSED');
  const blinkLost = report.violations.some((v) => v.code === 'PRESERVED_ELEMENT_LOST' || v.code === 'UNAUTHORIZED_FIELD_CHANGE');
  check('B03 三镜被合并成单帧 → FAIL', report.status === 'FAIL' && collapsed, `${report.status}`);
  check('B03b 眨眼/瞳孔反光丢失被识别', blinkLost, report.violations.map((v) => v.code).join(','));
  check('B03c 越权报告给出建议而非自动改写', report.violations.every((v) => v.suggestion.length > 0), `${report.violations.length} 条越权`);
  check('B03d 越权报告不写入作品文件', fs.readFileSync(itemFilePath('item-alpha'), 'utf8').includes('第3镜（3.5-5秒）'), '原文仍在');
}

// ---------- B04 对白丢失 → FAIL ----------
{
  const shot = shotOf('item-alpha', 'CLIP_01');
  const boundary = buildShotIntentBoundary({
    requestText: '把动态描述收紧一点，对白保持原样。',
    target: 'dynamic',
    shot: shot as unknown as Record<string, unknown>,
  });
  const beforeText = String(shot.copyReadyPrompt || '');
  const report = validateRevisionBoundary({
    shot: shot as unknown as Record<string, unknown>,
    target: 'dynamic',
    originalText: beforeText,
    revisedText: beforeText.replace('对方：你冷静点。', ''),
    boundary,
  });
  check('B04 对白被删句 → FAIL(DIALOGUE_LOST)', report.status === 'FAIL' && report.violations.some((v) => v.code === 'DIALOGUE_LOST'), `${report.status}：${report.violations.map((v) => v.code).join(',')}`);
}

// ---------- B05 服装锚点被替换 → 至少 NEEDS_REVIEW ----------
{
  const shot = shotOf('item-alpha', 'CLIP_01');
  const boundary = buildShotIntentBoundary({
    requestText: REQUEST_ONLY_BG,
    target: 'static',
    shot: shot as unknown as Record<string, unknown>,
  });
  const report = validateRevisionBoundary({
    shot: shot as unknown as Record<string, unknown>,
    target: 'static',
    originalText: THREE_SEG_STATIC,
    revisedText: DROP_COSTUME,
    boundary,
  });
  check('B05 服装锚点丢失 → 非 OK', report.status !== 'OK', report.violations.map((v) => v.code).join(','));
}

// ---------- B06 末段截断 → FAIL ----------
{
  const shot = shotOf('item-alpha', 'CLIP_01');
  const boundary = buildShotIntentBoundary({
    requestText: REQUEST_ONLY_BG,
    target: 'static',
    shot: shot as unknown as Record<string, unknown>,
  });
  const report = validateRevisionBoundary({
    shot: shot as unknown as Record<string, unknown>,
    target: 'static',
    originalText: THREE_SEG_STATIC,
    revisedText: '【静态首帧】第1镜（0-2秒）：雨天的城市街口，地面湿滑反光，男人右手插兜站在斑马线前…',
    boundary,
  });
  const truncated = report.violations.some((v) => v.code === 'CONTENT_TRUNCATED');
  check('B06 省略号/丢段 → 截断被识别', report.status === 'FAIL' && truncated, report.violations.map((v) => v.code).join(','));
}

// ---------- B07 一致性报告解析（固定 JSON，不依赖模型） ----------
{
  const text = JSON.stringify({
    overall: 'POTENTIAL_CONFLICT',
    summary: '静态仍在挣脱，动态改成松手',
    checkedFields: ['static', 'dynamic'],
    findings: [
      {
        level: 'POTENTIAL_CONFLICT',
        category: 'action_state',
        fields: ['static', 'dynamic'],
        before: '人物用力挣脱对方的手',
        after: '人物缓慢松开对方的手',
        reason: '起始动作状态不同，可能是同一动作的不同阶段，需结合剧情确认',
        scope: '本镜头内',
        suggestion: '若动态已改为松手，静态宜改为「正被握住手腕、尚未松手」',
        needsHuman: true,
      },
    ],
    suggestedFix: {
      target: 'static',
      suggestedText: '第1镜（0-2秒）：人物正被对方握住手腕，尚未松手，情绪紧绷。',
      reason: '与动态松手衔接，避免静态仍在挣脱',
    },
  });
  const report = parseConsistencyReport(text);
  check('B07 一致性 JSON 可解析', Boolean(report), report ? report.overall : 'null');
  check('B07b 分级与同步修正建议被保留', Boolean(report && report.findings.length === 1 && report.suggestion?.target === 'static'), `${report?.findings.length ?? 0} 条 / ${report?.suggestion?.target ?? 'none'}`);  check('B07c 非 JSON 输入不被伪造成 CONSISTENT', parseConsistencyReport('模型返回了一段散文，没有 JSON') === null);
}

// ---------- B08 调度器：依赖展开让跨字段复核真正执行 ----------
{
  registerBuiltinExecutableSkills();
  const registry = buildRegistry(tmpRoot);
  const plan = planTask(registry, {
    taskId: 'plan-1',
    itemId: 'item-alpha',
    taskType: 'shot_revision',
    intent: REQUEST_ONLY_BG,
    constraints: ['static'],
    inputs: {},
  });
  const ids = plan.steps.map((s) => s.skillId);
  const revIdx = ids.indexOf('executable:shot-prompt-revision');
  const crossIdx = ids.indexOf('executable:shot-crossfield-check');
  check('B08 修改任务命中修订技能', revIdx >= 0, ids.join(' | '));
  check('B08b 跨字段复核作为依赖进入执行序列', crossIdx > revIdx, `revision@${revIdx} crossfield@${crossIdx}`);
  check('B08c 规划理由标注依赖展开', plan.rationale.includes('依赖展开'), plan.rationale);
}

// ---------- B08d 依赖展开：命中技能依赖的「未被命中」技能也必须进入执行序列 ----------
{
  const fake = {
    list: () => [
      { skillId: 'demo:base', tags: ['demo_base'], dependsOn: [], status: 'active' },
      { skillId: 'demo:top', tags: ['demo_top'], dependsOn: ['demo:base'], status: 'active' },
    ],
    get: (id: string) => {
      const all = [
        { skillId: 'demo:base', tags: ['demo_base'], dependsOn: [], status: 'active' },
        { skillId: 'demo:top', tags: ['demo_top'], dependsOn: ['demo:base'], status: 'active' },
      ];
      return all.find((m) => m.skillId === id);
    },
  } as unknown as Parameters<typeof planTask>[0];
  const plan = planTask(fake, {
    taskId: 'plan-3',
    itemId: 'item-alpha',
    taskType: 'demo_task',
    intent: '验证依赖展开',
    constraints: ['demo_top'],
    inputs: {},
  });
  const ids = plan.steps.map((s) => s.skillId);
  check('B08d 仅命中顶层技能时，依赖技能也被排入执行', ids[0] === 'demo:base' && ids[1] === 'demo:top', ids.join(' → '));
  check('B08e 依赖项标注为依赖展开', plan.steps[0]?.reason.startsWith('依赖展开'), plan.steps[0]?.reason ?? '');
}

// ---------- B09 检查任务只选检查技能，不得拉起修订 ----------
{
  const registry = buildRegistry(tmpRoot);
  const plan = planTask(registry, {
    taskId: 'plan-2',
    itemId: 'item-alpha',
    taskType: 'shot_check',
    intent: '检查这个镜头的静态首帧和动态动作是否一致，不要修改任何内容。',
    constraints: ['check_only'],
    inputs: {},
  });
  const ids = plan.steps.map((s) => s.skillId);
  check('B09 检查任务选中独立检查技能', ids.includes('executable:shot-consistency-check'), ids.join(' | '));
  check('B09b 检查任务不含修订技能', !ids.includes('executable:shot-prompt-revision'), ids.join(' | '));
}

// ---------- B10 检查模式只读：零提案、零快照、原文不变（放到最后跑，避免与其他用例的提案计数互相干扰） ----------
async function runB10(): Promise<void> {
  const beforeFile = fs.readFileSync(itemFilePath('item-alpha'), 'utf8');
  const propDir = path.join(tmpRoot, '.director_reverse_lab', '_director_proposals');
  const beforeProps = fs.existsSync(propDir) ? fs.readdirSync(propDir).length : 0;
  const beforeSnaps = createReverseStorageAdapter(tmpRoot).listSnapshotFiles('item-alpha').length;
  try {
    const res = await checkShotConsistency(tmpRoot, {
      itemId: 'item-alpha',
      shotKey: 'CLIP_01',
      requestText: '只检查，不要修改。',
    });
    const afterProps = fs.existsSync(propDir) ? fs.readdirSync(propDir).length : 0;
    check('B10 检查模式如实报告未完成（临时库无 AI 通道）', res.status !== 'COMPLETED' && res.report === null, `${res.status}：${res.blockedReasonText}`);
    check('B10b 检查模式零提案', afterProps === beforeProps, `${beforeProps}→${afterProps}`);
    check('B10c 检查模式零快照', createReverseStorageAdapter(tmpRoot).listSnapshotFiles('item-alpha').length === beforeSnaps);
    check('B10d 检查模式不改作品文件', fs.readFileSync(itemFilePath('item-alpha'), 'utf8') === beforeFile);
    check('B10e 检查结果标记只读', res.readOnly === true);
  } catch (e) {
    check('B10 检查模式异常抛出', false, e instanceof Error ? e.message : String(e));
  }
}

// ---------- B11 越权提案（FAIL）被应用层硬拦截 ----------
{
  const shot = shotOf('item-alpha', 'CLIP_01');
  const boundary = buildShotIntentBoundary({
    requestText: REQUEST_ONLY_BG,
    target: 'static',
    shot: shot as unknown as Record<string, unknown>,
  });
  const report = validateRevisionBoundary({
    shot: shot as unknown as Record<string, unknown>,
    target: 'static',
    originalText: THREE_SEG_STATIC,
    revisedText: COLLAPSED_STATIC,
    boundary,
  });
  const id = savePendingProposal(
    tmpRoot,
    { itemId: 'item-alpha', shotKey: 'CLIP_01', target: 'static', originalPrompt: THREE_SEG_STATIC },
    { revisedPrompt: COLLAPSED_STATIC, preserved: ['人物身份'], changeNotes: '测试越权', risks: [] },
    { origin: 'revision', boundary: report },
  );
  const beforeFile = fs.readFileSync(itemFilePath('item-alpha'), 'utf8');
  check('B11 越权提案状态为 FAIL', loadProposal(tmpRoot, id).boundary?.status === 'FAIL');
  check('B11b 应用被 BOUNDARY_VIOLATION 拒绝', expectCode('BOUNDARY_VIOLATION', () => applyShotRevision(tmpRoot, {
    itemId: 'item-alpha', shotKey: 'CLIP_01', target: 'static', proposalId: id,
  })));
  check('B11c 拦截后作品文件未被写入', fs.readFileSync(itemFilePath('item-alpha'), 'utf8') === beforeFile);
  check('B11d 拦截后提案未变成 applied', loadProposal(tmpRoot, id).status === 'pending', loadProposal(tmpRoot, id).status);
  check('B11e 拦截未新增快照', createReverseStorageAdapter(tmpRoot).listSnapshotFiles('item-alpha').length === 0);
}

// ---------- B12 待复核提案（NEEDS_REVIEW）同样不得直接应用 ----------
{
  const shot = shotOf('item-beta', 'CLIP_01');
  const boundary = buildShotIntentBoundary({
    requestText: '把背景换成雨天街道。',
    target: 'static',
    shot: shot as unknown as Record<string, unknown>,
  });
  const report = validateRevisionBoundary({
    shot: shot as unknown as Record<string, unknown>,
    target: 'static',
    originalText: THREE_SEG_STATIC,
    revisedText: DROP_COSTUME,
    boundary,
  });
  const id = savePendingProposal(
    tmpRoot,
    { itemId: 'item-beta', shotKey: 'CLIP_01', target: 'static', originalPrompt: THREE_SEG_STATIC },
    { revisedPrompt: DROP_COSTUME, preserved: [], changeNotes: '测试待复核', risks: [] },
    { origin: 'revision', boundary: report },
  );
  check('B12 待复核提案状态非 OK', report.status !== 'OK', report.status);
  check('B12b 应用被 BOUNDARY_REVIEW_REQUIRED 拒绝', expectCode('BOUNDARY_REVIEW_REQUIRED', () => applyShotRevision(tmpRoot, {
    itemId: 'item-beta', shotKey: 'CLIP_01', target: 'static', proposalId: id,
  })));
  check('B12c 待复核提案仍待用户决定', loadProposal(tmpRoot, id).status === 'pending');
}

// ---------- B13 历史/种子提案（无 boundary 字段）保持可应用 ----------
{
  const shot = shotOf('item-beta', 'CLIP_02');
  const id = savePendingProposal(
    tmpRoot,
    { itemId: 'item-beta', shotKey: 'CLIP_02', target: 'static', originalPrompt: shot.imagePrompt || '' },
    { revisedPrompt: '兼容性测试的新静态文本', preserved: [], changeNotes: '', risks: [] },
  );
  const result = applyShotRevision(tmpRoot, { itemId: 'item-beta', shotKey: 'CLIP_02', target: 'static', proposalId: id });
  check('B13 无 boundary 的历史提案仍可应用', result.appliedShotIds.length > 0, result.appliedShotIds.join(','));
  check('B13b 应用后状态为 applied', loadProposal(tmpRoot, id).status === 'applied');
}

// 汇总（含异步 B10）
void runB10().then(() => {
  const failed = checks.filter(([, ok]) => !ok);
  console.log(`\n合计 ${checks.length} 项，通过 ${checks.length - failed.length}，失败 ${failed.length}`);
  if (failed.length) {
    for (const [name] of failed) console.log(`FAILED ${name}`);
    process.exitCode = 1;
  }
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});
