/**
 * 整体导演 · E1-A 确定性抽取专项测试（Final-r1 D1/D2 条款）。
 *
 * 全部基于真实作品 `rev_mxc6w832_tche` 的**只读读取**，不调用 AI、不写入作品目录；
 * 产物写入 `docs/evidence/stage4-e1/`。
 *
 * 运行：npm run test:e1a
 */

import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';

import {
  classifyDialogueKindByRule,
  extractE1ADeterministicBase,
  fingerprintAnalysisJson,
  fingerprintItemTree,
  sha256Text,
  writeDeterministicBase,
} from '../../server/director/work-model-deterministic.ts';
import {
  formatSSCC,
  parseTimeCodeSSCC,
  parseTimeRangeSSCC,
  validateShotTimeline,
} from '../../server/director/work-model-timecode.ts';

const ROOT = '/Volumes/SD/VSCode/豆包/AI 短剧';
const ITEM_ID = 'rev_mxhfdaal_r091';
const FORMAL_ID = 'rev_mxc6w832_tche';
const FORMAL_SHA_RECORDED = '153b627858f8cae5e2331aaddbc942e685fbc269956cfe96ce19360fa367f9c6';
const OUT_DIR = path.resolve('docs/evidence/stage4-e1');

const checks: Array<[string, boolean, string]> = [];
function check(name: string, ok: boolean, detail = ''): void {
  checks.push([name, ok, detail]);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

// 正式作品是否仍在（只读核对，不写入、不删除）
const formalDir = path.join(ROOT, '.director_reverse_lab', FORMAL_ID);
const formalPresent = fs.existsSync(formalDir);
const formalRawSha = formalPresent
  ? crypto.createHash('sha256').update(fs.readFileSync(path.join(formalDir, 'analysis.json'))).digest('hex')
  : null;
check(
  'A-00 验收对象登记（正式作品缺失，改用同源副本）',
  !formalPresent && fs.existsSync(formalDir) === false,
  `验收对象 = ${ITEM_ID}；正式 ${FORMAL_ID} 不在剧库（历史指纹 ${FORMAL_SHA_RECORDED.slice(0, 16)}… 无法复核，按产品负责人决定切换）`,
);

const treeBefore = fingerprintItemTree(ROOT, ITEM_ID);
const shaBefore = fingerprintAnalysisJson(ROOT, ITEM_ID);
const base = extractE1ADeterministicBase(ROOT, ITEM_ID);
const analysisRaw = JSON.parse(
  fs.readFileSync(path.join(ROOT, '.director_reverse_lab', ITEM_ID, 'analysis.json'), 'utf8'),
) as { shots: { clipId?: string; dialogue?: string }[] };

// ---------- A-01 正常时间码 ----------
{
  const raw = base.clips[0].rawTimeRange;
  const parsed = parseTimeRangeSSCC(raw);
  check(
    'A-01 正常时间码解析',
    parsed.ok && parsed.range.startSec === 0 && parsed.range.endSec === 6.93,
    parsed.ok ? `${raw} → ${parsed.range.startSec}–${parsed.range.endSec}` : `解析失败 ${parsed.code}`,
  );
  check(
    'A-01b 与镜头累计边界一致',
    base.checks.timeline.boundaryMaxDeltaSec <= 0.01,
    `最大边界偏差 ${base.checks.timeline.boundaryMaxDeltaSec}s`,
  );
}

// ---------- A-02 特殊时间码 06:93 ----------
{
  const single = parseTimeCodeSSCC('06:93');
  const notMinutes = single.ok && single.centi !== 6 * 60 + 93 && single.centi !== Math.round(6.93 * 60 * 100);
  check('A-02 06:93 = 6.93 秒', single.ok && single.centi === 693, single.ok ? `${single.centi} 厘秒` : '解析失败');
  check('A-02b 不得读成 6 分 93 秒或 6.93 分', notMinutes, 'SS:CC 语义');
  check('A-02c 回显格式', formatSSCC(6.93) === '06:93', formatSSCC(6.93));
}

// ---------- A-03 非法时间码 ----------
{
  const bads = ['0:0–6:9x', '06–15', '', '06:9', 'ab:cd', '06:93–06:00'];
  const results = bads.map((b) => parseTimeRangeSSCC(b));
  const allRejected = results.every((r) => !r.ok);
  const codes = results.filter((r) => !r.ok).map((r) => (r.ok ? '' : r.code));
  check('A-03 非法时间码必须明确报错', allRejected, codes.join(','));
  check(
    'A-03b 起点晚于终点报 ORDER',
    results[5] && !results[5].ok && results[5].code === 'TIME_CODE_ORDER',
    '06:93–06:00',
  );
}

// ---------- A-04 累计时长不一致 ----------
{
  const mutated = base.source.probe.shotDurs.map((d, i) => (i === 2 ? d + 0.3 : d));
  const timeline = validateShotTimeline(
    mutated,
    base.source.probe.duration,
    base.clips.map((c) => ({ clipId: c.clipId, startSec: c.startSec, endSec: c.endSec })),
  );
  check(
    'A-04 累计不一致必须被检出',
    !timeline.ok && timeline.issues.some((i) => i.code === 'TIMELINE_BOUNDARY_MISMATCH'),
    timeline.issues[0]?.detail ?? '无问题（不应发生）',
  );
}

// ---------- A-05 末镜终点容差 ----------
{
  const sum = base.source.probe.shotDurs.reduce((a, b) => a + b, 0);
  check(
    'A-05 末镜终点容差 ≤0.02s',
    Math.abs(sum - base.source.probe.duration) <= 0.021 && base.checks.timeline.endDeltaSec <= 0.02,
    `ΣshotDurs=${sum.toFixed(2)} probe.duration=${base.source.probe.duration} 差=${base.checks.timeline.endDeltaSec}s`,
  );
}

// ---------- A-06 对白逐字 ----------
{
  const byClip = new Map<string, string>();
  for (const l of base.dialogueLines) byClip.set(l.clipId, l.text);
  for (const a of base.dialogueAnnotations) byClip.set(a.clipId, a.text);
  const srcTexts = analysisRaw.shots.map((s) => String(s.dialogue ?? '')).filter((t) => t.trim().length > 0);
  const verbatim = analysisRaw.shots.every((s) => {
    const cid = String(s.clipId ?? '');
    const t = String(s.dialogue ?? '');
    if (!t.trim()) return !byClip.has(cid);
    return byClip.get(cid) === t;
  });
  check(
    'A-06 对白原文逐字保留（含缺席说明）',
    verbatim && base.dialogueLines.length + base.dialogueAnnotations.length === srcTexts.length,
    `${srcTexts.length} 条 = 对白 ${base.dialogueLines.length} + 无台词说明 ${base.dialogueAnnotations.length}`,
  );
  check(
    'A-06b 每条文本带源指纹',
    [...base.dialogueLines, ...base.dialogueAnnotations].every((l) => l.textSourceFingerprint === sha256Text(l.text)),
    'sha256 一致',
  );
}

// ---------- A-07 无逐句精确时间 ----------
{
  const allApprox = base.dialogueLines.every((l) => l.timingPrecision === 'approximate' || l.timingPrecision === 'unknown');
  const noMsKeys = [...base.dialogueLines, ...base.dialogueAnnotations].every(
    (l) => !Object.keys(l).some((k) => /ms|exactStart|exactEnd/i.test(k)),
  );
  check('A-07 逐句时间只能是 approximate/unknown', allApprox, base.dialogueLines.map((l) => l.timingPrecision).join(','));
  check('A-07b 不制造逐句毫秒时间码', noMsKeys, '无 ms/exact 字段');
  check(
    'A-07c 无台词说明不携带任何时间码',
    base.dialogueAnnotations.every((a) => !('startSec' in a) && !('endSec' in a)),
    `${base.dialogueAnnotations.length} 条`,
  );
}

// ---------- A-08 素材只读 ----------
{
  writeDeterministicBase(OUT_DIR, base);
  const shaAfter = fingerprintAnalysisJson(ROOT, ITEM_ID);
  const treeAfter = fingerprintItemTree(ROOT, ITEM_ID);
  check('A-08 作品 analysis.json 未变', shaBefore === shaAfter, `${shaBefore.slice(0, 16)}…`);
  check(
    'A-08b 整棵作品目录树未变',
    treeBefore.fingerprint === treeAfter.fingerprint && treeBefore.fileCount === treeAfter.fileCount,
    `${treeAfter.fileCount} 个文件，树指纹 ${treeAfter.fingerprint}`,
  );
  check('A-08c 记录的开源指纹正确', base.source.analysisJsonSha256 === shaBefore, base.source.analysisJsonSha256.slice(0, 16) + '…');
  check(
    'A-08d 正式作品仍未被触碰',
    !formalPresent || crypto.createHash('sha256').update(fs.readFileSync(path.join(formalDir, 'analysis.json'))).digest('hex') === formalRawSha,
    formalPresent ? 'sha256 一致' : '对象缺失，无从修改',
  );
}

// ---------- A-09 CLIP ↔ 原片镜映射 ----------
{
  const mapping = base.clips.map((c) => `${c.clipId}:${c.shotIndexes.join('-')}`).join(' | ');
  const expected = 'CLIP_01:1-2-3 | CLIP_02:4-5-6-7 | CLIP_03:8-9-10 | CLIP_04:11 | CLIP_05:12-13';
  check('A-09 CLIP 与原片镜映射正确', mapping === expected, mapping);
  check(
    'A-09b 13 镜全部有归属',
    base.checks.coverageComplete && base.shots.every((s) => s.clipId !== null),
    `${base.shots.length} 镜`,
  );
}

// ---------- A-10 对白类型规则 ----------
{
  const kinds = base.dialogueLines.map((l) => (l.kind?.source === 'rule' ? `${l.clipId}:${l.kind.value}/${l.kind.ruleId}` : `${l.clipId}:null`));
  const subtitleCount = base.dialogueLines.filter((l) => l.kind?.source === 'rule' && l.kind.value === 'subtitle').length;
  check(
    'A-10 「含字幕」判定为 subtitle（规则路径，非 Sourced）',
    subtitleCount >= 1 && base.dialogueLines.every((l) => l.kind === null || l.kind.source === 'rule'),
    kinds.join(' , '),
  );
  check(
    'A-10b 规则无法判定时 kind=null 并登记待判定',
    base.ruleUndetermined.length === base.dialogueLines.filter((l) => l.kind === null).length &&
      base.ruleUndetermined.every((r) => r.reason === 'kind_rule_no_match'),
    base.ruleUndetermined.map((r) => `${r.clipId}/${r.lineId}`).join(', ') || '无',
  );
  check(
    'A-10c 声明「无台词」的镜头不生成对白行',
    base.dialogueAnnotations.length === 2 &&
      base.dialogueAnnotations.every((a) => a.reason === 'no_speech_by_rule') &&
      !base.dialogueLines.some((l) => /无台词|无对白/.test(l.text)),
    base.dialogueAnnotations.map((a) => a.clipId).join(', '),
  );
  const unknown = classifyDialogueKindByRule('他站在街口，没有说话。');
  check('A-10d 无标记文本不强行归类', unknown === null, String(unknown));
}

// ---------- 汇总 ----------
const failed = checks.filter(([, ok]) => !ok);
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(
  path.join(OUT_DIR, 'e1a_tests.json'),
  JSON.stringify(
    {
      stage: 'E1-A',
      itemId: ITEM_ID,
      acceptanceObject: {
        itemId: ITEM_ID,
        role: '同源副本（正式作品缺失后经确认的验收对象）',
        formalItemId: FORMAL_ID,
        formalPresent,
        formalShaRecorded: FORMAL_SHA_RECORDED,
        treeFingerprint: treeBefore.fingerprint,
        fileCount: treeBefore.fileCount,
      },
      finishedAt: new Date().toISOString(),
      total: checks.length,
      passed: checks.length - failed.length,
      failed: failed.length,
      analysisJsonSha256: shaBefore,
      timeline: base.checks.timeline,
      cases: checks.map(([name, ok, detail]) => ({ name, ok, detail })),
    },
    null,
    2,
  ),
  'utf8',
);

console.log(`\n合计 ${checks.length} 项，通过 ${checks.length - failed.length}，失败 ${failed.length}`);
if (failed.length) process.exit(1);
