/**
 * L1 原始镜头层在 TS 侧的只读类型镜像。
 *
 * 说明：阶段 1 的 L1 引擎与落盘由 Python 实现（tools/l1/），TS 侧不重新实现 L1，
 * 仅在读取 `tools/l1/output/<id>/l1.json` 时用以下字段做类型约束。
 * 字段口径与 Python 版 ShotRecord / L1 记录保持一致。
 */

export interface L1CutRecord {
  cutId: string;
  sourceVideoId: string;
  timestamp: number;
  cutType: string;
  transitionType: string;
  detectionMethod: string;
  detectionConfidence: number;
  detectionEvidence: Record<string, unknown>;
  reviewStatus: string;
}

export interface ShotRecord {
  shotId: string;
  sourceVideoId: string;
  startTime: number;
  endTime: number;
  duration: number;
  sourceStartFrame: number;
  sourceEndFrame: number;
  startCutId: string | null;
  endCutId: string | null;
  cutType: string;
  transitionType: string;
  detectionMethod: string;
  detectionConfidence: number;
  detectionEvidence: Record<string, unknown>;
  reviewStatus: string;
  linkedClipIds: string[];
}

export interface L1Probe {
  fps: number;
  frameCount: number;
  duration: number;
}

export interface L1AnalysisRecord {
  sourceVideoId: string;
  sourceVideoPath: string;
  probe: L1Probe;
  cuts: L1CutRecord[];
  shots: ShotRecord[];
  validationIssues: string[];
  layer: string;
  schemaVersion: string;
  linkedClipIds: string[];
}
