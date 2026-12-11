/**
 * P0-B · 场景层（Shot → Scene 层级）。
 *
 * 只用可复核的视觉指纹做「同址 / 换景」初判：
 * - 指纹来自 2fps、32×18 RGB 的 3×3 网格均值 + 亮度（shot-structure.ts）；
 * - 距离 = 27 个色块均值差 + 亮度差，阈值 split=0.10 / review=0.22；
 * - 视觉无法命名「这是哪里」，location/timeOfDay/characters 在无 AI 证据时一律 UNKNOWN，
 *   不允许用「看起来像客厅」这种猜测冒充事实。
 * - 太短的场景（<2 镜且 <1.2s）尝试并入相邻场景，但若两侧距离都很大则保留并标 NEEDS_REVIEW。
 */

import type { P0bShot, SceneRecord, SceneStructure } from './types.ts';

const SAME_SCENE_DISTANCE = 0.1;
const REVIEW_DISTANCE = 0.22;

export function signatureDistance(a: number[] | null, b: number[] | null): number {
  if (!a || !b || a.length !== b.length || a.length < 27) return 1;
  let sum = 0;
  for (let i = 0; i < 27; i++) sum += Math.abs(a[i] - b[i]);
  const color = sum / 27;
  const luma = Math.abs(a[27] - b[27]);
  return Math.round((color * 0.85 + luma * 0.15) * 1000) / 1000;
}

export function buildScenes(structure: { sampleId: string; shots: P0bShot[]; durationSec: number }): SceneStructure {
  const shots = structure.shots;
  const groups: P0bShot[][] = [];
  let cur: P0bShot[] = [];
  for (const shot of shots) {
    if (!cur.length) {
      cur = [shot];
      continue;
    }
    const d = signatureDistance(cur[cur.length - 1].visualSignature, shot.visualSignature);
    if (d > SAME_SCENE_DISTANCE) {
      groups.push(cur);
      cur = [shot];
    } else {
      cur.push(shot);
    }
  }
  if (cur.length) groups.push(cur);

  // 过短场景尝试并入相邻更近的一侧（不强行归并：两侧都远则保留）
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const dur = g[g.length - 1].endSec - g[0].startSec;
    if (g.length >= 2 && dur >= 1.2) continue;
    if (groups.length === 1) break;
    const prev = groups[i - 1];
    const next = groups[i + 1];
    const dPrev = prev ? signatureDistance(prev[prev.length - 1].visualSignature, g[0].visualSignature) : 9;
    const dNext = next ? signatureDistance(g[g.length - 1].visualSignature, next[0].visualSignature) : 9;
    if (Math.min(dPrev, dNext) <= REVIEW_DISTANCE) {
      if (dPrev <= dNext) {
        prev.push(...g);
        groups.splice(i, 1);
      } else {
        groups[i + 1] = [...g, ...next];
        groups.splice(i, 1);
      }
      i = Math.max(-1, i - 2);
    }
  }

  // 内部异址分裂：场景首尾指纹差 > 0.30 说明中间换过画面体系，按最大跳变处拆开
  for (let pass = 0; pass < 20; pass++) {
    let didSplit = false;
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      if (g.length < 3) continue;
      if (signatureDistance(g[0].visualSignature, g[g.length - 1].visualSignature) <= 0.30) continue;
      let bestIdx = 1;
      let bestD = -1;
      for (let j = 1; j < g.length; j++) {
        const d = signatureDistance(g[j - 1].visualSignature, g[j].visualSignature);
        if (d > bestD) {
          bestD = d;
          bestIdx = j;
        }
      }
      groups.splice(i, 1, g.slice(0, bestIdx), g.slice(bestIdx));
      didSplit = true;
      break;
    }
    if (!didSplit) break;
  }

  const scenes: SceneRecord[] = groups.map((g, idx) => {
    const sceneId = `SC${String(idx + 1).padStart(2, '0')}`;
    for (const s of g) s.sceneId = sceneId;
    const startSec = g[0].startSec;
    const endSec = g[g.length - 1].endSec;
    const prev = idx > 0 ? groups[idx - 1] : null;
    const boundaryScore = prev ? signatureDistance(prev[prev.length - 1].visualSignature, g[0].visualSignature) : 0;

    // 场景内部是否存在「明显不同址」的镜头（防止不同地点被错误合并）
    let maxInternal = 0;
    for (let i = 1; i < g.length; i++) {
      maxInternal = Math.max(maxInternal, signatureDistance(g[0].visualSignature, g[i].visualSignature));
    }
    const status: SceneRecord['status'] =
      idx === 0
        ? g.length >= 2 && maxInternal <= REVIEW_DISTANCE
          ? 'CONFIRMED'
          : 'NEEDS_REVIEW'
        : boundaryScore >= 0.12 && maxInternal <= REVIEW_DISTANCE
          ? 'CONFIRMED'
          : 'NEEDS_REVIEW';

    const questions: string[] = [];
    if (status !== 'CONFIRMED') questions.push('视觉指纹不足以确认同址，需要关键帧人工/AI 复核');
    if (maxInternal > REVIEW_DISTANCE) questions.push(`场景内部最大指纹差 ${maxInternal}，可能混入不同地点镜头`);

    return {
      sceneId,
      startSec: Math.round(startSec * 1000) / 1000,
      endSec: Math.round(endSec * 1000) / 1000,
      shotIds: g.map((s) => s.shotId),
      location: { value: 'UNKNOWN', source: 'unknown', confidence: 0 },
      timeOfDay: { value: 'UNKNOWN', source: 'unknown', confidence: 0 },
      characters: { value: [], source: 'unknown', confidence: 0 },
      content: `${g[0].shotId}–${g[g.length - 1].shotId} 共 ${g.length} 镜（未做语义标注）`,
      transitionIn:
        idx === 0
          ? { basis: 'film_start', score: 0 }
          : { basis: 'visual_similarity', score: boundaryScore },
      confidence: idx === 0 ? 0.6 : Math.min(0.9, 0.4 + boundaryScore),
      status,
      questions,
    };
  });

  // 校验
  const overSplit = scenes.filter((s, i) => {
    if (i === 0) return false;
    const prevShot = shots.find((x) => x.shotId === scenes[i - 1].shotIds.at(-1));
    const curShot = shots.find((x) => x.shotId === s.shotIds[0]);
    return signatureDistance(prevShot?.visualSignature ?? null, curShot?.visualSignature ?? null) < 0.08;
  }).length;

  const crossMerged = scenes.filter((s) => {
    const list = s.shotIds.map((id) => shots.find((x) => x.shotId === id)).filter(Boolean) as P0bShot[];
    if (list.length < 3) return false;
    return signatureDistance(list[0].visualSignature, list[list.length - 1].visualSignature) > REVIEW_DISTANCE + 0.08;
  }).length;

  const unknownCount = scenes.filter((s) => s.location.value === 'UNKNOWN').length;
  const checks = [
    {
      id: 'scene_shot_hierarchy',
      pass: shots.every((s) => s.sceneId && scenes.some((sc) => sc.sceneId === s.sceneId)),
      detail: '每个镜头都归属唯一 sceneId',
    },
    {
      id: 'timeline_contiguous',
      pass: scenes.every((s, i) => (i === 0 ? s.startSec === 0 : Math.abs(s.startSec - scenes[i - 1].endSec) < 0.01)),
      detail: '场景时间轴首尾相接',
    },
    {
      id: 'unknown_not_forced',
      pass: unknownCount === scenes.length,
      detail: `${unknownCount}/${scenes.length} 个场景的地点是 UNKNOWN（无 AI 证据时不猜地点）`,
    },
    {
      id: 'no_identical_adjacent_split',
      pass: overSplit === 0,
      detail: `相邻场景指纹差 <0.08 的误拆：${overSplit}`,
    },
    {
      id: 'no_cross_location_merge',
      pass: crossMerged === 0,
      detail: `场景内部首尾指纹差 >0.30 的疑似误并：${crossMerged}`,
    },
  ];

  const sceneStructure: SceneStructure = {
    sampleId: structure.sampleId,
    scenes,
    method: '2fps 32×18 RGB 3×3 网格指纹 + 相邻镜头距离聚类（split 0.10 / review 0.22）',
    thresholds: { sameSceneDistance: SAME_SCENE_DISTANCE, reviewDistance: REVIEW_DISTANCE },
    validation: {
      pass: checks.every((c) => c.pass),
      singleLocationOverSplit: overSplit,
      crossLocationMerged: crossMerged,
      unknownSceneCount: unknownCount,
      checks,
    },
  };
  return sceneStructure;
}
