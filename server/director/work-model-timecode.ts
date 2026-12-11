/**
 * 整体导演 · E1-A 时间码解析（Final-r1 D1 条款）。
 *
 * 本项目专用规则 `SS:CC`：
 * - 分隔符左侧是「整秒」，右侧是「百分秒」（必须 2 位），例如 "06:93" = 6.93 秒。
 * - 严禁使用 MM:SS 解析器；严禁把 "06:93" 理解成 6 分 93 秒或 6.93 分。
 * - 解析失败抛出可识别失败码，禁止静默修正源数据。
 *
 * 全部计算以「厘秒（centi-second，整数）」为基，避免浮点累加误差。
 */

export type TimeCodeFailureCode =
  | 'TIME_CODE_UNPARSEABLE'
  | 'TIME_CODE_ORDER';

export interface ParsedTimeRange {
  raw: string;
  startSec: number;
  endSec: number;
  startCenti: number;
  endCenti: number;
}

export type TimeRangeParseResult =
  | { ok: true; range: ParsedTimeRange }
  | { ok: false; code: TimeCodeFailureCode; detail: string };

const SINGLE_CODE_RE = /^(\d{1,3}):(\d{2})$/;
const SEPARATOR_RE = /[\u2013\u2014-]/;

/** 解析单个 `SS:CC` 时间码，返回厘秒整数。 */
export function parseTimeCodeSSCC(raw: string):
  | { ok: true; centi: number }
  | { ok: false; code: TimeCodeFailureCode; detail: string } {
  const text = String(raw ?? '').trim();
  const m = SINGLE_CODE_RE.exec(text);
  if (!m) {
    return { ok: false, code: 'TIME_CODE_UNPARSEABLE', detail: `无法按 SS:CC 解析："${text}"` };
  }
  const whole = Number(m[1]);
  const centiPart = Number(m[2]);
  if (!Number.isFinite(whole) || !Number.isFinite(centiPart) || centiPart > 99) {
    return { ok: false, code: 'TIME_CODE_UNPARSEABLE', detail: `百分秒越界："${text}"` };
  }
  return { ok: true, centi: whole * 100 + centiPart };
}

/** 解析区间时间码（如 "00:00–06:93"）。 */
export function parseTimeRangeSSCC(raw: string): TimeRangeParseResult {
  const text = String(raw ?? '').trim();
  if (!text) return { ok: false, code: 'TIME_CODE_UNPARSEABLE', detail: '空时间码' };
  const parts = text.split(SEPARATOR_RE);
  if (parts.length !== 2) {
    return { ok: false, code: 'TIME_CODE_UNPARSEABLE', detail: `区间格式不合法："${text}"` };
  }
  const a = parseTimeCodeSSCC(parts[0]);
  const b = parseTimeCodeSSCC(parts[1]);
  if (!a.ok) return a;
  if (!b.ok) return b;
  if (b.centi <= a.centi) {
    return { ok: false, code: 'TIME_CODE_ORDER', detail: `结束不晚于开始："${text}"` };
  }
  return {
    ok: true,
    range: {
      raw: text,
      startCenti: a.centi,
      endCenti: b.centi,
      startSec: a.centi / 100,
      endSec: b.centi / 100,
    },
  };
}

/** 秒 → `SS:CC`（用于回显与测试，不参与解析）。 */
export function formatSSCC(sec: number): string {
  const centi = Math.round(Number(sec) * 100);
  const whole = Math.floor(centi / 100);
  const rest = centi % 100;
  return `${String(whole).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}

export interface TimelineIssue {
  code: 'TIMELINE_BOUNDARY_MISMATCH' | 'TIMELINE_END_MISMATCH' | 'TIMELINE_COVERAGE_GAP';
  detail: string;
}

export interface TimelineCheck {
  ok: boolean;
  shotBoundariesCenti: number[];
  boundaryMaxDeltaSec: number;
  endDeltaSec: number;
  issues: TimelineIssue[];
}

/**
 * 交叉校验：`probe.shotDurs` 累计边界 vs CLIP `timeRange` 边界 vs `probe.duration`。
 * @param toleranceSec 内部边界容差，默认 0.01（1 厘秒）
 * @param endToleranceSec 末镜终点容差，默认 0.02
 */
export function validateShotTimeline(
  shotDurs: number[],
  durationSec: number,
  clipRanges: { clipId: string; startSec: number; endSec: number }[],
  toleranceSec = 0.01,
  endToleranceSec = 0.02,
): TimelineCheck {
  const issues: TimelineIssue[] = [];
  const tolCenti = Math.round(toleranceSec * 100);
  const endTolCenti = Math.round(endToleranceSec * 100);

  const boundaries: number[] = [0];
  let acc = 0;
  for (const d of shotDurs) {
    const centi = Math.round(Number(d) * 100);
    if (!Number.isFinite(centi) || centi <= 0) {
      issues.push({ code: 'TIMELINE_BOUNDARY_MISMATCH', detail: `非法镜头时长：${String(d)}` });
      continue;
    }
    acc += centi;
    boundaries.push(acc);
  }

  let boundaryMaxDelta = 0;
  for (const clip of clipRanges) {
    const startCenti = Math.round(clip.startSec * 100);
    const endCenti = Math.round(clip.endSec * 100);
    const nearest = boundaries.reduce(
      (best, cur) => (Math.abs(cur - startCenti) < Math.abs(best - startCenti) ? cur : best),
      boundaries[0],
    );
    const delta = Math.abs(nearest - startCenti);
    boundaryMaxDelta = Math.max(boundaryMaxDelta, delta / 100);
    if (delta > tolCenti) {
      issues.push({
        code: 'TIMELINE_BOUNDARY_MISMATCH',
        detail: `${clip.clipId} 起点 ${formatSSCC(clip.startSec)} 与镜头累计边界 ${formatSSCC(nearest / 100)} 相差 ${(delta / 100).toFixed(2)}s`,
      });
    }
    const nearestEnd = boundaries.reduce(
      (best, cur) => (Math.abs(cur - endCenti) < Math.abs(best - endCenti) ? cur : best),
      boundaries[0],
    );
    const endDeltaInternal = Math.abs(nearestEnd - endCenti);
    boundaryMaxDelta = Math.max(boundaryMaxDelta, endDeltaInternal / 100);
    if (endDeltaInternal > tolCenti && Math.abs(nearestEnd - boundaries[boundaries.length - 1]) > 0) {
      issues.push({
        code: 'TIMELINE_BOUNDARY_MISMATCH',
        detail: `${clip.clipId} 终点 ${formatSSCC(clip.endSec)} 与镜头累计边界 ${formatSSCC(nearestEnd / 100)} 相差 ${(endDeltaInternal / 100).toFixed(2)}s`,
      });
    }
  }

  for (let i = 1; i < clipRanges.length; i += 1) {
    const prevEnd = Math.round(clipRanges[i - 1].endSec * 100);
    const curStart = Math.round(clipRanges[i].startSec * 100);
    if (Math.abs(prevEnd - curStart) > tolCenti) {
      issues.push({
        code: 'TIMELINE_COVERAGE_GAP',
        detail: `${clipRanges[i - 1].clipId} 终点 ${formatSSCC(prevEnd / 100)} 与 ${clipRanges[i].clipId} 起点 ${formatSSCC(curStart / 100)} 不连续`,
      });
    }
  }

  const endDeltaCenti = Math.abs(acc - Math.round(Number(durationSec) * 100));
  if (endDeltaCenti > endTolCenti) {
    issues.push({
      code: 'TIMELINE_END_MISMATCH',
      detail: `镜头累计终点 ${formatSSCC(acc / 100)} 与 probe.duration ${Number(durationSec).toFixed(2)}s 相差 ${(endDeltaCenti / 100).toFixed(2)}s`,
    });
  }

  return {
    ok: issues.length === 0,
    shotBoundariesCenti: boundaries,
    boundaryMaxDeltaSec: Number(boundaryMaxDelta.toFixed(3)),
    endDeltaSec: Number((endDeltaCenti / 100).toFixed(3)),
    issues,
  };
}
