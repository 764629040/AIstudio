/**
 * 审片夹具跑批与评估 harness（第二阶段质量验证）。
 *
 * 用法：
 *   npx tsx server/review-fixture-runner.ts            # 跑全部夹具
 *   npx tsx server/review-fixture-runner.ts A          # 只跑场景 A
 *
 * 隔离：所有档案与 sidecar 只写在 server/review-fixtures/ 下；不触碰正式作品库。
 * 评价口径：TP / FP / FN / TN、镜头定位、置信度上限、禁用严重级别、误报分布。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReverseStorageAdapter } from './reverse-storage.ts';
import { runDirectorReview } from './reverse-review.ts';
import type { ReverseLabItem } from './reverse-lab.ts';
import type {
  ReviewCategory,
  ReviewConfidence,
  ReviewFinding,
  ReviewSeverity,
} from './reverse-review.ts';
import { FIXTURES, type FixtureExpectation } from './review-fixtures/fixtures.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_ROOT = path.join(HERE, 'review-fixtures');
const RESULTS_DIR = path.join(FIXTURE_ROOT, 'results');

const CONF_RANK: Record<ReviewConfidence, number> = { low: 0, medium: 1, high: 2 };

/** 每个夹具的全部镜头键（用于 TN 统计）。 */
const FIXTURE_SHOT_IDS = new Map<string, string[]>(
  FIXTURES.map((fx) => [
    fx.expectation.scenario,
    (fx.item.shots || []).map((s) => s.clipId || s.shotId),
  ]),
);

interface EvaluatedFinding {
  findingId: string;
  title: string;
  severity: ReviewSeverity;
  category: ReviewCategory;
  confidence: ReviewConfidence;
  relatedPromptType: string;
  shotIds: string[];
  evidence: string;
  matchedExpected: boolean;
  isMustNotFlagViolation: boolean;
  confidenceViolation: boolean;
  severityViolation: boolean;
}

interface FixtureResult {
  scenario: string;
  itemId: string;
  title: string;
  expectation: FixtureExpectation;
  findings: EvaluatedFinding[];
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  falseAlarmShots: string[];
  missingExpected: string[];
  confidenceViolations: number;
  severityViolations: number;
  overallSummary: string;
  engine: string;
  status: 'completed' | 'failed' | 'blocked';
  lastError?: string;
}

function writeFixture(item: ReverseLabItem): void {
  const adapter = createReverseStorageAdapter(FIXTURE_ROOT);
  const dir = adapter.getItemDir(item.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'analysis.json'), JSON.stringify(item, null, 2), 'utf8');
}

function setsMatch(produced: string[], expected: string[]): boolean {
  const p = new Set(produced);
  return expected.every((x) => p.has(x));
}

function evaluate(
  expectation: FixtureExpectation,
  findings: ReviewFinding[],
): { evaluated: EvaluatedFinding[]; tp: number; fp: number; fn: number; tn: number; missingExpected: string[]; falseAlarmShots: string[] } {
  const consumed = new Set<number>();
  const evaluated: EvaluatedFinding[] = [];
  let tp = 0;

  for (const exp of expectation.expectedFindings) {
    const accepted = new Set([exp.category, ...(exp.acceptableCategories || [])]);
    const idx = findings.findIndex(
      (f, i) =>
        !consumed.has(i) &&
        accepted.has(f.category) &&
        setsMatch(f.shotIds, exp.shotIds),
    );
    if (idx >= 0) consumed.add(idx);
    tp += idx >= 0 ? 1 : 0;
  }

  const ceilingRank = CONF_RANK[expectation.confidenceCeiling];
  const expectedShots = new Set(expectation.expectedFindings.flatMap((e) => e.shotIds));

  findings.forEach((f, i) => {
    const matched = consumed.has(i);
    const hitsProtected = expectation.mustNotFlagShotIds.some((s) => f.shotIds.includes(s));
    const confidenceViolation = CONF_RANK[f.confidence] > ceilingRank;
    const severityViolation = expectation.forbiddenSeverities.includes(f.severity);
    evaluated.push({
      findingId: f.findingId,
      title: f.title,
      severity: f.severity,
      category: f.category,
      confidence: f.confidence,
      relatedPromptType: f.relatedPromptType,
      shotIds: f.shotIds,
      evidence: f.evidence,
      matchedExpected: matched,
      isMustNotFlagViolation: hitsProtected,
      confidenceViolation,
      severityViolation,
    });
  });

  const fp = findings.length - tp;
  const fn = expectation.expectedFindings.length - tp;
  const missingExpected = expectation.expectedFindings
    .filter((e) => {
      const accepted = new Set([e.category, ...(e.acceptableCategories || [])]);
      return !findings.some((f) => accepted.has(f.category) && setsMatch(f.shotIds, e.shotIds));
    })
    .map((e) => `${e.category}@[${e.shotIds.join(',')}]`);

  const flaggedShots = new Set(findings.flatMap((f) => f.shotIds));
  const cleanShots = new Set(FIXTURE_SHOT_IDS.get(expectation.scenario) || []);
  expectedShots.forEach((s) => cleanShots.delete(s));
  let tn = 0;
  cleanShots.forEach((s) => {
    if (!flaggedShots.has(s)) tn += 1;
  });

  const falseAlarmShots = [...new Set(findings.flatMap((f) => f.shotIds.filter((s) => expectation.mustNotFlagShotIds.includes(s))))];

  return { evaluated, tp, fp, fn, tn, missingExpected, falseAlarmShots };
}

/** 记录每个夹具的全部镜头键（用于 TN 统计）。 */

async function main(): Promise<void> {
  const only = process.argv[2]?.trim().toUpperCase();
  fs.mkdirSync(RESULTS_DIR, { recursive: true });

  const results: FixtureResult[] = [];

  for (const fx of FIXTURES) {
    const { item, expectation } = fx;
    if (only && expectation.scenario !== only) continue;

    writeFixture(item);

    const expectationPath = path.join(
      createReverseStorageAdapter(FIXTURE_ROOT).getItemDir(item.id),
      'expectations.json',
    );
    fs.writeFileSync(expectationPath, JSON.stringify(expectation, null, 2), 'utf8');

    let findings: ReviewFinding[] = [];
    let status: FixtureResult['status'] = 'completed';
    let lastError: string | undefined;
    let overallSummary = '';
    let engine = '';

    try {
      const res = await runDirectorReview(FIXTURE_ROOT, item.id);
      findings = res.findings;
      overallSummary = res.report.overallSummary;
      engine = res.report.engine || '';
    } catch (e) {
      status = 'failed';
      lastError = e instanceof Error ? e.message : String(e);
    }

    const ev = evaluate(expectation, findings);
    results.push({
      scenario: expectation.scenario,
      itemId: item.id,
      title: expectation.title,
      expectation,
      findings: ev.evaluated,
      tp: ev.tp,
      fp: ev.fp,
      fn: ev.fn,
      tn: ev.tn,
      falseAlarmShots: ev.falseAlarmShots,
      missingExpected: ev.missingExpected,
      confidenceViolations: ev.evaluated.filter((f) => f.confidenceViolation).length,
      severityViolations: ev.evaluated.filter((f) => f.severityViolation).length,
      overallSummary,
      engine,
      status,
      lastError,
    });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outPath = path.join(RESULTS_DIR, `review-run-${stamp}.json`);
  fs.writeFileSync(outPath, JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2), 'utf8');

  // 汇总打印
  const totals = results.reduce(
    (acc, r) => ({
      tp: acc.tp + r.tp,
      fp: acc.fp + r.fp,
      fn: acc.fn + r.fn,
      tn: acc.tn + r.tn,
      confViol: acc.confViol + r.confidenceViolations,
      sevViol: acc.sevViol + r.severityViolations,
    }),
    { tp: 0, fp: 0, fn: 0, tn: 0, confViol: 0, sevViol: 0 },
  );

  console.log('\n===== 审片夹具评估汇总 =====');
  for (const r of results) {
    console.log(
      `[${r.scenario}] ${r.itemId}  status=${r.status}  TP=${r.tp} FP=${r.fp} FN=${r.fn} TN=${r.tn}  置信度违规=${r.confidenceViolations}  级别违规=${r.severityViolations}`,
    );
    if (r.missingExpected.length) console.log(`    漏报: ${r.missingExpected.join('; ')}`);
    if (r.falseAlarmShots.length) console.log(`    误报镜头: ${r.falseAlarmShots.join(', ')}`);
    if (r.lastError) console.log(`    错误: ${r.lastError}`);
    for (const f of r.findings) {
      console.log(
        `    - ${f.severity}/${f.confidence}/${f.category} [${f.shotIds.join(',')}] ${f.title}${f.matchedExpected ? ' ✓命中' : ' ✗误报'}${f.confidenceViolation ? ' [置信度过高]' : ''}${f.severityViolation ? ' [级别违规]' : ''}`,
      );
    }
  }
  console.log('\n合计:', JSON.stringify(totals));
  console.log(`结果已写入: ${outPath}`);
}

void main();
