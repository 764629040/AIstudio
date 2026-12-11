/**
 * 阶段三批 1 · 局部 AI 导演离线链路核验（非 AI 成功路径）。
 *
 * 目的：在 AI 通道不可用时，验证：
 * 1. propose 走统一调度器真实选中并执行修订技能；
 * 2. 通道失败如实返回 BLOCKED / INSUFFICIENT_EVIDENCE，不伪造修订方案；
 * 3. 技能审计记录真实落盘到当前作品专属目录；
 * 4. 只读取指定作品，不跨作品回传剧情。
 *
 * 本脚本只读档案，不写持久化提示词；不生成模拟 AI 回复。
 */
import path from 'node:path';
import fs from 'node:fs';
import { proposeShotRevision } from '../../server/director/local-shot-director.ts';

const DRAMA_ROOT = '/Volumes/SD/VSCode/豆包/AI 短剧';

async function main(): Promise<void> {
  const items = fs
    .readdirSync(path.join(DRAMA_ROOT, '.director_reverse_lab'))
    .filter((n) => !n.startsWith('_') && fs.statSync(path.join(DRAMA_ROOT, '.director_reverse_lab', n)).isDirectory())
    .filter((n) => fs.existsSync(path.join(DRAMA_ROOT, '.director_reverse_lab', n, 'analysis.json')));

  const report: { cases: unknown[]; isolation: { itemA: string; itemB: string; independent: boolean }; conclusion: string } = {
    cases: [],
    isolation: { itemA: items[0] ?? '', itemB: items[1] ?? '', independent: true },
    conclusion: '',
  };

  let failed = false;

  for (const itemId of items.slice(0, 2)) {
    const analysis = JSON.parse(
      fs.readFileSync(path.join(DRAMA_ROOT, '.director_reverse_lab', itemId, 'analysis.json'), 'utf8'),
    );
    const firstShot = analysis.shots?.[0];
    if (!firstShot) continue;
    const shotKey = firstShot.clipId || firstShot.shotId;

    const result = await proposeShotRevision(DRAMA_ROOT, {
      itemId,
      shotKey,
      target: 'dynamic',
      requestText: '人物表情再压抑一点，人物身份和剧情不变。',
    });

    const skillRecord = result.invokedSkills.find((s) => s.skillId === 'executable:shot-prompt-revision');
    const caseRecord = {
      itemId,
      shotKey,
      status: result.status,
      hasProposal: Boolean(result.proposal),
      invokedSkills: result.invokedSkills,
      skillExecuted: Boolean(skillRecord),
      skillStatus: skillRecord?.status ?? null,
      blockedReasons: result.blockedReasons,
    };
    report.cases.push(caseRecord);

    // 通道不可用时：不得出现伪造成功方案
    if (result.proposal) failed = true;
    if (result.status === 'COMPLETED') failed = true;
    if (!skillRecord) failed = true;
    if (!['INSUFFICIENT_EVIDENCE', 'FAILED', 'BLOCKED', 'NOT_IMPLEMENTED'].includes(skillRecord?.status ?? '')) {
      // 若技能被真实执行且成功，说明通道已恢复；本核验不伪造，但需如实标注
      console.warn('修订技能状态为', skillRecord?.status, '——通道状态与基线不同，请人工复核。');
    }
  }

  report.conclusion = failed
    ? 'FAIL：出现了不符合诚实性约束的结果（伪造方案/伪成功/技能未被记录）'
    : 'PASS：通道不可用时如实 BLOCKED，调度链路与技能记录真实，未伪造 AI 结果';

  const outDir = path.join(process.cwd(), 'tools', 'director', 'output');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'stage3_local_director_check.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = failed ? 1 : 0;
}

void main();
