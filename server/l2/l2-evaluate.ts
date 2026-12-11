/**
 * L2 剧情段落层 · 评估统计（阶段 2）。
 *
 * 对比 AI 分析结果与人工标注，统计：
 * - 段落边界 Precision / Recall / F1、平均/最大时间偏差；
 * - 段落–镜头关联准确率（召回/精确/F1）；
 * - 段落关系判断准确率；
 * - 无证据/虚构条目计数（引用不存在镜头、无法对应 GT 的预测段落）。
 *
 * 争议边界在标注侧已单列，不进入 GT 边界集合。
 */

import type { L2AnalysisRecord } from './l2-schema';

export interface GtSegment {
  segmentId: string;
  startTime: number;
  endTime: number;
  relatedShotIds: string[];
}

export interface GtRelation {
  sourceSegmentId: string;
  targetSegmentId: string;
  relationType: string;
}

export interface GtVideo {
  sourceVideoId: string;
  segments: GtSegment[];
  relations: GtRelation[];
}

export interface L2EvaluationInput {
  toleranceSec: number;
  videos: GtVideo[];
}

export interface BoundaryResult {
  tp: number;
  fn: number;
  fp: number;
  precision: number;
  recall: number;
  f1: number;
  meanBiasSec: number | null;
  maxBiasSec: number | null;
  sampleCount: number;
  biases: number[];
}

export interface VideoEvaluation {
  sourceVideoId: string;
  boundary: BoundaryResult;
  association: { segmentCount: number; meanShotRecall: number | null; meanShotPrecision: number | null; meanShotF1: number | null };
  relation: { gtCount: number; matched: number; typeMatch: number; accuracy: number | null };
  hallucinatedSegments: number;
  invalidShotRefs: number;
}

function f1(tp: number, fp: number, fn: number) {
  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return { precision: Number(precision.toFixed(4)), recall: Number(recall.toFixed(4)), f1: Number(f1.toFixed(4)) };
}

/** 收集段落在视频内部的边界时间（排除 0 / 总长端点；端点容差 0.05s，规避时长精度差）。 */
function internalBoundaries(segments: { startTime: number; endTime: number }[], duration: number): number[] {
  const bounds = new Set<number>();
  const EPS = 0.05;
  for (const seg of segments) {
    if (seg.startTime > EPS) bounds.add(Number(seg.startTime.toFixed(4)));
    if (duration - seg.endTime > EPS) bounds.add(Number(seg.endTime.toFixed(4)));
  }
  return [...bounds].sort((a, b) => a - b);
}

function matchBoundaries(gt: number[], pred: number[], tolerance: number) {
  const usedPred = new Set<number>();
  const biases: number[] = [];
  let tp = 0;
  for (const g of gt) {
    let best = -1;
    let bestDt = tolerance;
    for (let i = 0; i < pred.length; i++) {
      if (usedPred.has(i)) continue;
      const dt = Math.abs(pred[i] - g);
      if (dt <= bestDt) {
        bestDt = dt;
        best = i;
      }
    }
    if (best >= 0) {
      usedPred.add(best);
      tp += 1;
      biases.push(Math.abs(pred[best] - g));
    }
  }
  const fn = gt.length - tp;
  const fp = pred.length - usedPred.size;
  const scores = f1(tp, fp, fn);
  return {
    tp,
    fn,
    fp,
    precision: scores.precision,
    recall: scores.recall,
    f1: scores.f1,
    meanBiasSec: biases.length ? Number((biases.reduce((a, b) => a + b, 0) / biases.length).toFixed(4)) : null,
    maxBiasSec: biases.length ? Number(Math.max(...biases).toFixed(4)) : null,
    sampleCount: biases.length,
    biases,
  } as BoundaryResult;
}

function overlap(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  return Math.min(aEnd, bEnd) - Math.max(aStart, bStart);
}

function evaluateAssociation(gt: GtSegment[], pred: L2AnalysisRecord['segments']) {
  const recalls: number[] = [];
  const precisions: number[] = [];
  const f1s: number[] = [];
  for (const g of gt) {
    // 选时间重叠最大的预测段落
    let best: L2AnalysisRecord['segments'][number] | null = null;
    let bestOverlap = 1e-6;
    for (const p of pred) {
      const ov = overlap(g.startTime, g.endTime, p.startTime, p.endTime);
      if (ov > bestOverlap) {
        bestOverlap = ov;
        best = p;
      }
    }
    const gtShots = new Set(g.relatedShotIds);
    if (!best) {
      recalls.push(0);
      precisions.push(0);
      f1s.push(0);
      continue;
    }
    const predShots = new Set(best.relatedShotIds);
    const inter = [...gtShots].filter((s) => predShots.has(s)).length;
    const recall = gtShots.size ? inter / gtShots.size : 0;
    const precision = predShots.size ? inter / predShots.size : 0;
    const segF1 = recall + precision > 0 ? (2 * recall * precision) / (recall + precision) : 0;
    recalls.push(recall);
    precisions.push(precision);
    f1s.push(segF1);
  }
  const avg = (arr: number[]) => (arr.length ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(4)) : null);
  return {
    segmentCount: gt.length,
    meanShotRecall: avg(recalls),
    meanShotPrecision: avg(precisions),
    meanShotF1: avg(f1s),
  };
}

function evaluateRelations(gt: GtRelation[], pred: L2AnalysisRecord['relations'], gtSegs: GtSegment[], predSegs: L2AnalysisRecord['segments']) {
  if (gt.length === 0) {
    return { gtCount: 0, matched: 0, typeMatch: 0, accuracy: null as number | null };
  }
  const predSegById = new Map(predSegs.map((s) => [s.segmentId, s]));
  const gtSegById = new Map(gtSegs.map((s) => [s.segmentId, s]));
  // 先把预测段落对齐到 GT 段落（按时间重叠）
  const predToGt = new Map<string, string>();
  for (const p of predSegs) {
    let best: GtSegment | null = null;
    let bestOverlap = 1e-6;
    for (const g of gtSegs) {
      const ov = overlap(g.startTime, g.endTime, p.startTime, p.endTime);
      if (ov > bestOverlap) {
        bestOverlap = ov;
        best = g;
      }
    }
    if (best) predToGt.set(p.segmentId, best.segmentId);
  }
  const predRelKey = new Set(pred.map((r) => {
    const gs = predToGt.get(r.sourceSegmentId) ?? r.sourceSegmentId;
    const gt = predToGt.get(r.targetSegmentId) ?? r.targetSegmentId;
    return `${gs}->${gt}:${r.relationType}`;
  }));
  let matched = 0;
  let typeMatch = 0;
  for (const rel of gt) {
    const keyAny = `${rel.sourceSegmentId}->${rel.targetSegmentId}`;
    const exact = `${keyAny}:${rel.relationType}`;
    if (predRelKey.has(exact)) {
      matched += 1;
      typeMatch += 1;
    } else if ([...predRelKey].some((k) => k.startsWith(`${keyAny}:`))) {
      matched += 1;
    }
  }
  return {
    gtCount: gt.length,
    matched,
    typeMatch,
    accuracy: Number((typeMatch / gt.length).toFixed(4)),
  };
}

export function evaluateL2(
  annotations: L2EvaluationInput,
  predictions: Record<string, L2AnalysisRecord>,
  l1ShotPools: Record<string, string[]> = {},
): { overall: Record<string, number | null>; byVideo: VideoEvaluation[] } {
  const byVideo: VideoEvaluation[] = [];
  let allGtBoundaries = 0;
  let allTp = 0;
  let allFn = 0;
  let allFp = 0;
  let allBiases: number[] = [];
  let assocF1: number[] = [];
  let relGt = 0;
  let relTypeMatch = 0;
  let hallucinated = 0;
  let invalidRefs = 0;

  for (const gt of annotations.videos) {
    const pred = predictions[gt.sourceVideoId];
    const duration = Math.max(...gt.segments.map((s) => s.endTime), 0);
    const gtBounds = internalBoundaries(gt.segments, duration);

    if (!pred) {
      byVideo.push({
        sourceVideoId: gt.sourceVideoId,
        boundary: { tp: 0, fn: gtBounds.length, fp: 0, precision: 0, recall: 0, f1: 0, meanBiasSec: null, maxBiasSec: null, sampleCount: 0, biases: [] },
        association: { segmentCount: gt.segments.length, meanShotRecall: null, meanShotPrecision: null, meanShotF1: null },
        relation: { gtCount: gt.relations.length, matched: 0, typeMatch: 0, accuracy: null },
        hallucinatedSegments: 0,
        invalidShotRefs: 0,
      });
      allGtBoundaries += gtBounds.length;
      allFn += gtBounds.length;
      continue;
    }

    const predBounds = internalBoundaries(pred.segments, duration);
    const boundary = matchBoundaries(gtBounds, predBounds, annotations.toleranceSec);
    const association = evaluateAssociation(gt.segments, pred.segments);
    const relation = evaluateRelations(gt.relations, pred.relations, gt.segments, pred.segments);

    // 虚构段落：预测段落与所有 GT 段落都没有合理时间交集
    let halluc = 0;
    for (const p of pred.segments) {
      const hasOverlap = gt.segments.some((g) => overlap(g.startTime, g.endTime, p.startTime, p.endTime) > 1e-6);
      if (!hasOverlap) halluc += 1;
    }
    // 非法镜头引用：预测引用了该视频真实 L1 中不存在的 shotId（由后端校验兜底，这里复核）
    const l1Pool = new Set(l1ShotPools[gt.sourceVideoId] ?? []);
    const gtShotPool = new Set(gt.segments.flatMap((s) => s.relatedShotIds));
    const refPool = l1Pool.size > 0 ? l1Pool : gtShotPool;
    let invalid = 0;
    for (const p of pred.segments) {
      for (const sid of p.relatedShotIds) {
        if (!refPool.has(sid)) invalid += 1;
      }
    }

    byVideo.push({ sourceVideoId: gt.sourceVideoId, boundary, association, relation, hallucinatedSegments: halluc, invalidShotRefs: invalid });

    allGtBoundaries += gtBounds.length;
    allTp += boundary.tp;
    allFn += boundary.fn;
    allFp += boundary.fp;
    if (boundary.biases.length > 0) allBiases.push(...boundary.biases);
    if (association.meanShotF1 !== null) assocF1.push(association.meanShotF1);
    relGt += relation.gtCount;
    relTypeMatch += relation.typeMatch;
    hallucinated += halluc;
    invalidRefs += invalid;
  }

  const boundaryScore = f1(allTp, allFp, allFn);
  return {
    overall: {
      labeledBoundaries: allGtBoundaries,
      boundaryTp: allTp,
      boundaryFn: allFn,
      boundaryFp: allFp,
      boundaryPrecision: boundaryScore.precision,
      boundaryRecall: boundaryScore.recall,
      boundaryF1: boundaryScore.f1,
      meanBiasSec: allBiases.length ? Number((allBiases.reduce((a, b) => a + b, 0) / allBiases.length).toFixed(4)) : null,
      maxBiasSec: allBiases.length ? Number(Math.max(...allBiases).toFixed(4)) : null,
      meanAssociationF1: assocF1.length ? Number((assocF1.reduce((a, b) => a + b, 0) / assocF1.length).toFixed(4)) : null,
      relationAccuracy: relGt > 0 ? Number((relTypeMatch / relGt).toFixed(4)) : null,
      hallucinatedSegments: hallucinated,
      invalidShotRefs: invalidRefs,
    },
    byVideo,
  };
}
