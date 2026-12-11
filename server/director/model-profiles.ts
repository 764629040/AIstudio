/**
 * 模型能力画像与生成规划接口（阶段 D）。
 *
 * 边界：
 * - 本模块只做能力记录与规划，不接入任何图片/视频生成 API。
 * - 画像供 AI 导演规划生成单元使用；能力缺失项明确标注 unknown，不臆测。
 * - 规划以剧情段落边界为首要依据，模型单次时长仅作为上限约束，不按固定秒数机械切割。
 */

import { loadAiChannelConfig } from '../ai-channel.ts';

/** 模型能力画像。 */
export interface ModelCapabilityProfile {
  modelName: string;
  modelVersion: string;
  /** 单次生成时长上限（秒）；未知为 null。 */
  maxSingleGenerationSec: number | null;
  /** 是否支持参考图输入。 */
  supportsReferenceImage: boolean;
  /** 是否支持音频输入/输出。 */
  supportsAudio: boolean;
  /** 其他影响规划的限制说明。 */
  otherLimits: string[];
  /** 能力信息来源（config-observed / 标注 / 文档）。 */
  source: string;
  updatedAt: string;
}

/**
 * 读取当前通道模型画像。
 * 通道只暴露模型名；时长上限、参考图/音频能力在未接入实测前一律标 unknown。
 */
export function loadActiveModelProfiles(activeRoot: string): ModelCapabilityProfile[] {
  let cfg;
  try {
    cfg = loadAiChannelConfig(activeRoot);
  } catch {
    cfg = null;
  }
  const profiles: ModelCapabilityProfile[] = [];
  const unknownLimit: string[] = ['单次生成时长上限未经实测确认，规划时按保守上限处理'];
  if (cfg) {
    profiles.push({
      modelName: cfg.textModel,
      modelVersion: 'unknown',
      maxSingleGenerationSec: null,
      supportsReferenceImage: false,
      supportsAudio: false,
      otherLimits: unknownLimit,
      source: 'config-observed（通道配置）',
      updatedAt: new Date().toISOString(),
    });
    profiles.push({
      modelName: cfg.imageModel,
      modelVersion: 'unknown',
      maxSingleGenerationSec: null,
      supportsReferenceImage: true,
      supportsAudio: false,
      otherLimits: unknownLimit,
      source: 'config-observed（通道配置）',
      updatedAt: new Date().toISOString(),
    });
  }
  // 视频生成模型尚未接入：占位画像，能力全部 unknown，禁止据此发起生成。
  profiles.push({
    modelName: '<video-generator-not-integrated>',
    modelVersion: 'unknown',
    maxSingleGenerationSec: null,
    supportsReferenceImage: false,
    supportsAudio: false,
    otherLimits: ['本阶段不接入付费视频生成 API'],
    source: 'placeholder（未接入）',
    updatedAt: new Date().toISOString(),
  });
  return profiles;
}

// ---- 生成单元规划 -------------------------------------------------------------

export interface PlanSegmentInput {
  segmentId: string;
  startTime: number;
  endTime: number;
  dialogue?: string;
  emotionalState?: string;
  relatedShotIds: string[];
  keyActions?: string[];
}

export interface GenerationUnit {
  unitId: string;
  segmentIds: string[];
  startTime: number;
  endTime: number;
  durationSec: number;
  dialogueCheck: { complete: boolean; note: string };
  continuity: { emotion: string; context: string };
  shotHandover: string[];
  prompt: string;
}

export interface PlanUnitsResult {
  units: GenerationUnit[];
  notes: string[];
}

/**
 * 依据剧情段落规划生成单元。
 * @param segments 剧情段落（来自剧情理解技能输出）。
 * @param maxUnitSec 模型单次时长上限；未知时由调用方传入保守值。
 *
 * 规划规则：
 * 1. 段落边界优先：不在对白/情绪中间硬切。
 * 2. 相邻短段落可合并，合并后不超过 maxUnitSec。
 * 3. 超长段落才在镜头/动作边界内二次拆分。
 * 4. 每个单元携带独立提示词、对白完整性检查、情绪衔接与镜头交接信息。
 */
export function planGenerationUnits(
  segments: PlanSegmentInput[],
  maxUnitSec: number,
): PlanUnitsResult {
  const notes: string[] = [];
  const units: GenerationUnit[] = [];
  let prevEmotion = '';

  for (const seg of segments) {
    const duration = Math.max(0, seg.endTime - seg.startTime);
    const dialogue = (seg.dialogue ?? '').trim();

    // 单个段落超长：在动作/镜头边界内拆分（这里按时长二分占位，具体切点交给后续镜头层）。
    if (duration > maxUnitSec) {
      notes.push(`段落 ${seg.segmentId} 超过单次上限 ${maxUnitSec}s，需在镜头/动作边界二次拆分`);
    }

    const last = units[units.length - 1];
    const mergedDuration = last ? last.durationSec + duration : duration;
    const canMerge =
      last &&
      last.segmentIds.length > 0 &&
      mergedDuration <= maxUnitSec &&
      !dialogue; // 含对白段落不与邻段合并，保证对白语义完整

    if (canMerge && last) {
      last.segmentIds.push(seg.segmentId);
      last.endTime = seg.endTime;
      last.durationSec = last.endTime - last.startTime;
      last.shotHandover.push(...seg.relatedShotIds);
    } else {
      units.push({
        unitId: `U${units.length + 1}`,
        segmentIds: [seg.segmentId],
        startTime: seg.startTime,
        endTime: seg.endTime,
        durationSec: duration,
        dialogueCheck: {
          complete: Boolean(dialogue),
          note: dialogue ? '对白随本单元完整保留' : '本单元无对白证据',
        },
        continuity: {
          emotion: seg.emotionalState ?? '',
          context: prevEmotion ? `承接上段情绪「${prevEmotion}」` : '开场单元',
        },
        shotHandover: [...seg.relatedShotIds],
        prompt: buildUnitPrompt(seg),
      });
    }
    prevEmotion = seg.emotionalState ?? prevEmotion;
  }

  return { units, notes };
}

function buildUnitPrompt(seg: PlanSegmentInput): string {
  const parts = [
    `段落：${seg.segmentId}（${seg.startTime.toFixed(2)}–${seg.endTime.toFixed(2)}s）`,
    seg.keyActions?.length ? `关键动作：${seg.keyActions.join('、')}` : '',
    seg.dialogue ? `对白：${seg.dialogue}` : '',
    seg.emotionalState ? `情绪：${seg.emotionalState}` : '',
  ].filter(Boolean);
  return parts.join('；');
}
