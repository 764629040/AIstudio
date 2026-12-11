import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { callStudioTextAI } from './ai-channel.ts';
import { loadPlaywrightCore } from './douyin-resolver.ts';
import { parseMediaLinkUnified, type UnifiedMediaParseResult } from './media-parser-service.ts';
import {
  assertSafeReverseStorageId,
  createReverseStorageAdapter,
} from './reverse-storage.ts';
import type { ReverseLabItem, ReverseShotItem } from './reverse-lab.ts';
import { loadDirectorWorkspaceContext } from './reverse-director.ts';

// ==================== 哈希工具（用于静态参考图过期 & 全局审片过期判定） ====================

export function computeStaticImagePromptHash(shot: Pick<ReverseShotItem, 'imagePrompt'>): string {
  const normalized = String(shot.imagePrompt || '').replace(/\s+/g, ' ').trim();
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16);
}

export function computeDynamicVideoPromptHash(
  shot: Pick<ReverseShotItem, 'videoPrompt' | 'copyReadyPrompt'>,
): string {
  const normalized = String(shot.copyReadyPrompt || shot.videoPrompt || '').replace(/\s+/g, ' ').trim();
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16);
}

export function computeShotCombinedPromptHash(
  shot: Pick<ReverseShotItem, 'imagePrompt' | 'videoPrompt' | 'copyReadyPrompt' | 'sceneDescription' | 'dialogue' | 'audioAndSfx' | 'continuityNote' | 'characterAndSceneReq'>,
): string {
  const payload = JSON.stringify({
    image: String(shot.imagePrompt || '').trim(),
    video: String(shot.copyReadyPrompt || shot.videoPrompt || '').trim(),
    scene: String(shot.sceneDescription || '').trim(),
    dialogue: String(shot.dialogue || '').trim(),
    audio: String(shot.audioAndSfx || '').trim(),
    cont: String(shot.continuityNote || '').trim(),
    req: String(shot.characterAndSceneReq || '').trim(),
  });
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex').slice(0, 16);
}

export function computeWorkPromptHashes(shots: ReverseShotItem[]): {
  byClipId: Record<string, { staticHash: string; dynamicHash: string; combinedHash: string }>;
  overallHash: string;
} {
  const byClipId: Record<string, { staticHash: string; dynamicHash: string; combinedHash: string }> = {};
  const ordered: string[] = [];
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    const clipId = s.clipId || s.shotId || `CLIP_${String(i + 1).padStart(2, '0')}`;
    const staticHash = computeStaticImagePromptHash(s);
    const dynamicHash = computeDynamicVideoPromptHash(s);
    const combinedHash = computeShotCombinedPromptHash(s);
    byClipId[clipId] = { staticHash, dynamicHash, combinedHash };
    ordered.push(`${clipId}:${combinedHash}`);
  }
  const overallHash = crypto.createHash('sha256').update(ordered.join('|'), 'utf8').digest('hex').slice(0, 16);
  return { byClipId, overallHash };
}

function directorWorkspaceDir(activeRoot: string, itemId: string): string {
  const safeId = assertSafeReverseStorageId(itemId);
  const root = createReverseStorageAdapter(activeRoot).getRootDir();
  return path.join(root, safeId, 'director_workspace');
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function readJsonSafe<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

// ==================== 第一部分：局部提示词 AI（严格单镜单字段预览隔离） ====================

export type LocalPromptTarget = 'video' | 'image';

export interface LocalPromptEditDraft {
  draftId: string;
  itemId: string;
  clipId: string;
  target: LocalPromptTarget;
  instruction: string;
  beforePrompt: string;
  afterPrompt: string;
  changeSummary: string;
  preservedSummary: string;
  baseHash: string;
  engine: string;
  status: 'pending' | 'applied' | 'rejected';
  createdAt: string;
  updatedAt: string;
}

function localDraftsFilePath(activeRoot: string, itemId: string): string {
  return path.join(directorWorkspaceDir(activeRoot, itemId), 'local_prompt_drafts.json');
}

export function listLocalPromptDrafts(activeRoot: string, itemId: string): LocalPromptEditDraft[] {
  const raw = readJsonSafe<LocalPromptEditDraft[]>(localDraftsFilePath(activeRoot, itemId));
  return Array.isArray(raw) ? raw : [];
}

function saveLocalPromptDrafts(activeRoot: string, itemId: string, drafts: LocalPromptEditDraft[]): void {
  writeJsonAtomic(localDraftsFilePath(activeRoot, itemId), drafts.slice(0, 40));
}

export async function generateLocalPromptEditDraft(
  activeRoot: string,
  item: ReverseLabItem,
  params: {
    clipId: string;
    target: LocalPromptTarget;
    instruction: string;
  },
): Promise<LocalPromptEditDraft> {
  const instruction = String(params.instruction || '').trim();
  if (!instruction) {
    throw new Error('请输入你想如何修改这条提示词（例如：放慢推镜并强化她眼眶泛红的停顿）');
  }

  const targetClipKey = String(params.clipId || '').trim();
  const shotIndex = (item.shots || []).findIndex(
    (s, i) => (s.clipId || s.shotId || `SHOT_${i + 1}`) === targetClipKey || s.shotId === targetClipKey,
  );
  if (shotIndex < 0) {
    throw new Error(`未找到镜头 ${targetClipKey}`);
  }
  const shot = item.shots[shotIndex];
  const clipId = shot.clipId || shot.shotId || `SHOT_${shotIndex + 1}`;
  const isVideo = params.target === 'video';
  const beforePrompt = isVideo
    ? String(shot.copyReadyPrompt || shot.videoPrompt || '').trim()
    : String(shot.imagePrompt || '').trim();

  if (!beforePrompt) {
    throw new Error(
      isVideo
        ? `镜头 ${clipId} 当前没有动态视频提示词原文，无法执行局部修改`
        : `镜头 ${clipId} 当前没有静态首帧图片提示词原文，无法执行局部修改`,
    );
  }

  const baseHash = isVideo ? computeDynamicVideoPromptHash(shot) : computeStaticImagePromptHash(shot);

  const scopeGuidance = isVideo
    ? `你正在执行【局部动态视频提示词修改】。
【职责范围】只负责调整：人物动作、表情变化、镜头运动、对白、音效、环境变化、视频时序与动作衔接。
【严格禁止】
1. 只能修改这一条动态视频提示词原文，严禁改动静态首帧图片提示词、严禁修改其他镜头、严禁擅自改动用户未提及的人物或服装设定。
2. 必须逐字保留原文中用户没有要求改动的部分（包括规格参数头、未提及的机位/服装/道具/台词）。
3. 返回完整可直接替换原文的 afterPrompt。`
    : `你正在执行【局部静态首帧图片提示词修改】。
【职责范围】只负责调整：人物外貌、年龄感、发型、服装、场景、构图、光线、静态画面细节。
【严格禁止】
1. 只能修改这一条静态首帧图片提示词原文，严禁写入视频运镜/时序/对白/音效，严禁改动动态视频提示词、严禁修改其他镜头、严禁擅自改动用户未提及的人物或场景元素。
2. 必须尽量原样保留原文中用户没有要求改动的视觉锚点。
3. 返回完整可直接替换原文的 afterPrompt。`;

  const prompt = `${scopeGuidance}

【当前作品名称】${item.title}
【目标镜头】${clipId}（第 ${shotIndex + 1} 段 / 共 ${item.shots.length} 段，时间：${shot.timeRange || '未知'}）
【当前镜头只读背景参考】
- 画面描述：${shot.sceneDescription || '无'}
- 人物与场景要求：${shot.characterAndSceneReq || '无'}
- 对白：${shot.dialogue || '无'}
- 连续性备注：${shot.continuityNote || '无'}

【待修改的当前提示词原文（必须基于此原文局部修改，非必要不改字）】
${beforePrompt}

【用户修改要求】
${instruction}

请严格返回 JSON 对象（不要 markdown 代码块）：
{
  "afterPrompt": "修改后的完整提示词文本",
  "changeSummary": "1 句话清晰说明改了什么",
  "preservedSummary": "1 句话说明保留了哪些原有要素未动"
}`;

  const aiRes = await callStudioTextAI({
    activeRoot,
    systemInstruction:
      '你是严谨的短剧局部提示词精修师。你只修改用户明确点名的单个提示词片段，绝不越权改写其他镜头、其他角色或另一类提示词。只返回合法 JSON。',
    prompt,
    jsonMode: true,
  });

  const parsed = JSON.parse(aiRes.text || '{}') as {
    afterPrompt?: string;
    changeSummary?: string;
    preservedSummary?: string;
  };
  const afterPrompt = String(parsed.afterPrompt || '').trim();
  if (!afterPrompt) {
    throw new Error('局部 AI 未返回有效的修改后提示词，请重试');
  }

  const now = new Date().toISOString();
  const draft: LocalPromptEditDraft = {
    draftId: `lpd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    itemId: item.id,
    clipId,
    target: params.target,
    instruction,
    beforePrompt,
    afterPrompt,
    changeSummary: String(parsed.changeSummary || `已按要求局部调整 ${clipId} 的${isVideo ? '动态视频' : '静态首帧图片'}提示词`).trim(),
    preservedSummary: String(parsed.preservedSummary || '其余镜头、另一类提示词及未提及的人物与场景要素均保持原样').trim(),
    baseHash,
    engine: aiRes.engine,
    status: 'pending',
    createdAt: now,
    updatedAt: now,
  };

  const existing = listLocalPromptDrafts(activeRoot, item.id).filter(
    (d) => !(d.status === 'pending' && d.clipId === clipId && d.target === params.target),
  );
  saveLocalPromptDrafts(activeRoot, item.id, [draft, ...existing]);
  return draft;
}

export function getLocalPromptDraftById(
  activeRoot: string,
  itemId: string,
  draftId: string,
): LocalPromptEditDraft | null {
  return listLocalPromptDrafts(activeRoot, itemId).find((d) => d.draftId === draftId) || null;
}

export function markLocalPromptDraftStatus(
  activeRoot: string,
  itemId: string,
  draftId: string,
  status: 'applied' | 'rejected',
): LocalPromptEditDraft | null {
  const drafts = listLocalPromptDrafts(activeRoot, itemId);
  const idx = drafts.findIndex((d) => d.draftId === draftId);
  if (idx < 0) return null;
  drafts[idx] = {
    ...drafts[idx],
    status,
    updatedAt: new Date().toISOString(),
  };
  saveLocalPromptDrafts(activeRoot, itemId, drafts);
  return drafts[idx];
}

// ==================== 第二 + 三 + 四部分：全局 AI 审片与镜头问题标记（严格只读分离） ====================

export type ReviewIssueSeverity = 'yellow' | 'orange' | 'red';
export type ReviewIssueStatus = 'open' | 'resolved' | 'ignored';
export type ReviewIssueConfidence = 'high' | 'medium' | 'low';

export interface GlobalReviewIssue {
  issueId: string;
  clipId: string;
  promptTarget: 'video' | 'image' | 'both';
  severity: ReviewIssueSeverity;
  dimension: string;
  locationLabel: string;
  description: string;
  evidence: string;
  impact: string;
  suggestion: string;
  confidence: ReviewIssueConfidence;
  confidenceScore: number;
  status: ReviewIssueStatus;
  shotPromptHashAtReview: string;
  isStale?: boolean;
  updatedAt: string;
}

export interface GlobalDirectorReviewReport {
  reviewId: string;
  itemId: string;
  reviewedVersionNumber: number;
  reviewedAt: string;
  engine: string;
  overallAssessment: string;
  topSuggestions: string[];
  focusClipIds: string[];
  intentAwareness: {
    explicitUserChanges: string[];
    explicitUserPreservations: string[];
    unspecifiedContextNotes: string[];
  };
  workPromptHashAtReview: string;
  shotPromptHashesAtReview: Record<string, { staticHash: string; dynamicHash: string; combinedHash: string }>;
  issues: GlobalReviewIssue[];
  // 动态计算字段（每次读取时实时比对最新提示词版本）
  isStale?: boolean;
  staleClipIds?: string[];
  staleReason?: string;
}

function globalReviewFilePath(activeRoot: string, itemId: string): string {
  return path.join(directorWorkspaceDir(activeRoot, itemId), 'global_review.json');
}

function attachReviewStaleness(
  report: GlobalDirectorReviewReport,
  item: ReverseLabItem,
): GlobalDirectorReviewReport {
  const current = computeWorkPromptHashes(item.shots || []);
  const staleClipSet = new Set<string>();

  for (const [clipId, hashes] of Object.entries(current.byClipId)) {
    const prev = report.shotPromptHashesAtReview?.[clipId];
    if (!prev || prev.combinedHash !== hashes.combinedHash) {
      staleClipSet.add(clipId);
    }
  }
  for (const oldClipId of Object.keys(report.shotPromptHashesAtReview || {})) {
    if (!current.byClipId[oldClipId]) {
      staleClipSet.add(oldClipId);
    }
  }

  const versionChanged = (item.currentVersionNumber || 1) !== report.reviewedVersionNumber;
  const overallChanged = current.overallHash !== report.workPromptHashAtReview || versionChanged;
  const staleClipIds = Array.from(staleClipSet);

  const issuesWithStale = (report.issues || []).map((iss) => {
    const curHash = current.byClipId[iss.clipId]?.combinedHash;
    const isStale = Boolean(
      staleClipSet.has(iss.clipId) || (curHash && iss.shotPromptHashAtReview && curHash !== iss.shotPromptHashAtReview),
    );
    return { ...iss, isStale };
  });

  return {
    ...report,
    issues: issuesWithStale,
    isStale: overallChanged || staleClipIds.length > 0,
    staleClipIds,
    staleReason:
      overallChanged || staleClipIds.length > 0
        ? staleClipIds.length > 0
          ? `镜头 ${staleClipIds.join('、')} 的提示词在审片后已更新（当前 v${item.currentVersionNumber || 1} vs 审片基线 v${report.reviewedVersionNumber}），建议重新检查。`
          : `作品已更新至 v${item.currentVersionNumber || 1}（审片基线 v${report.reviewedVersionNumber}），建议重新检查。`
        : undefined,
  };
}

export function getGlobalDirectorReview(
  activeRoot: string,
  item: ReverseLabItem,
): GlobalDirectorReviewReport | null {
  const raw = readJsonSafe<GlobalDirectorReviewReport>(globalReviewFilePath(activeRoot, item.id));
  if (!raw || raw.itemId !== item.id) return null;
  return attachReviewStaleness(raw, item);
}

export function updateGlobalReviewIssueStatus(
  activeRoot: string,
  item: ReverseLabItem,
  issueId: string,
  status: ReviewIssueStatus,
): GlobalDirectorReviewReport {
  const filePath = globalReviewFilePath(activeRoot, item.id);
  const raw = readJsonSafe<GlobalDirectorReviewReport>(filePath);
  if (!raw || raw.itemId !== item.id) {
    throw new Error('当前作品尚无全局审片记录，请先运行全局审片');
  }
  const idx = raw.issues.findIndex((i) => i.issueId === issueId);
  if (idx < 0) {
    throw new Error(`未找到问题标记：${issueId}`);
  }
  raw.issues[idx] = {
    ...raw.issues[idx],
    status,
    updatedAt: new Date().toISOString(),
  };
  // 严格只写入独立审片文件，绝不触碰 analysis.json
  writeJsonAtomic(filePath, raw);
  return attachReviewStaleness(raw, item);
}

/**
 * 全局 AI 审片（严格只读正式提示词与 analysis.json，分析结果独立落盘至 director_workspace/global_review.json）。
 */
export async function runGlobalDirectorReview(
  activeRoot: string,
  item: ReverseLabItem,
): Promise<GlobalDirectorReviewReport> {
  const wsCtx = loadDirectorWorkspaceContext(activeRoot, item.id);
  const hashes = computeWorkPromptHashes(item.shots || []);

  // 收集用户所有显式改编意图与保留要求（来自 userNotes、creativeBrief、历史应用版本说明、导演对话用户消息）
  const userChatRequests = (wsCtx.chatHistory || [])
    .filter((m) => m.role === 'user')
    .slice(-10)
    .map((m) => m.text.trim())
    .filter(Boolean);
  const versionHistoryNotes = (item.versions || [])
    .filter((v) => v.versionNumber > 1)
    .slice(-8)
    .map((v) => `v${v.versionNumber}（${v.label}）：${v.summary}`);

  const confirmedSet = new Set(item.confirmedShotIds || []);
  const validClipIds = (item.shots || []).map((s, i) => s.clipId || s.shotId || `CLIP_${String(i + 1).padStart(2, '0')}`);

  const fullContextPayload = {
    workMeta: {
      itemId: item.id,
      title: item.title,
      author: item.author,
      currentVersionNumber: item.currentVersionNumber || 1,
      confirmedLockedClipIds: item.confirmedShotIds || [],
      probe: {
        width: item.probe.width,
        height: item.probe.height,
        duration: item.probe.duration,
        fps: item.probe.fps,
      },
    },
    originalVideoAnalysis: {
      storyStructure: item.directorGraph?.story || null,
      reusableFormula: item.reusableFormula || null,
      dramaUnderstanding: (item.deepAnalysis?.dramaUnderstanding || []).map((d) => ({
        pillar: d.pillar,
        timestamps: d.timestamps,
        observedFact: d.observedFact,
        inference: d.inference,
      })),
      breakdown: item.deepAnalysis?.breakdown || null,
      audioTranscriptSummary: item.deepAnalysis?.audioTranscript?.rawTranscript?.slice(0, 600) || null,
    },
    charactersAndScenes: {
      characters: (item.directorGraph?.characters || []).map((c) => ({
        id: c.characterId,
        name: c.name,
        role: c.role,
        appearance: c.appearance,
        ageFeel: c.ageFeel,
        hairstyle: c.hairstyle,
        costume: c.costume,
        personality: c.personality,
        relationships: c.relationships,
      })),
      scenes: (item.directorGraph?.scenes || []).map((sc) => ({
        id: sc.sceneId,
        name: sc.name,
        timeAndEnvironment: sc.timeAndEnvironment,
        spatialLayout: sc.spatialLayout,
        spatialContinuity: sc.spatialContinuity,
        keyProps: sc.keyProps,
      })),
    },
    userAdaptationIntent: {
      userNotes: item.userNotes || null,
      creativeBrief: item.creativeBrief || null,
      recentUserRequestsInDirectorChat: userChatRequests,
      appliedVersionNotes: versionHistoryNotes,
    },
    currentShots: (item.shots || []).map((s, idx) => {
      const cid = validClipIds[idx];
      return {
        clipId: cid,
        index: idx + 1,
        timeRange: s.timeRange,
        lockedByUser: confirmedSet.has(cid),
        generationMode: s.generationMode || 'ai_video',
        sceneDescription: s.sceneDescription,
        characterAndSceneReq: s.characterAndSceneReq,
        dialogue: s.dialogue,
        audioAndSfx: s.audioAndSfx,
        continuityNote: s.continuityNote,
        staticImagePrompt: s.imagePrompt || '',
        dynamicVideoPrompt: s.copyReadyPrompt || s.videoPrompt || '',
      };
    }),
  };

  const systemInstruction = `你是【全局 AI 审片导演】，负责审视整部短剧作品当前版本的改编效果并标记值得留意的问题。
你拥有严格只读审片权限：只分析、只检查、只标记、只提建议，绝不直接改写任何正式提示词。

【核心规则：必须先区分四类内容，尊重用户改编意图】
在判定任何问题之前，你必须先结合 userAdaptationIntent 明确区分：
A. 用户明确要求的变化（例如用户要求把年轻男主改成四十岁中年男人、改职业/服装/结尾等）—— 绝不能把用户明确要求的变化误判为连续性错误！
B. 用户明确要求保留的内容（例如“女主、对白、场景保持不变”或已锁定镜头）—— 若发现这些内容被意外改掉，应重点标记！
C. 用户没有明确说明的内容 —— 默认应延续原视频和整片设定保持前后一致。
D. 经完整上下文判断后，AI 怀疑存在的问题。

【必须覆盖的 11 项审片维度】
1. 剧情因果是否合理
2. 高潮和反转是否仍然成立
3. 人物行为是否符合人物设定
4. 人物情绪变化是否自然
5. 相邻镜头之间是否存在跳跃
6. 人物外貌和服装是否连续
7. 场景和道具是否连续
8. 静态首帧图片提示词与动态视频提示词是否匹配
9. 视频动作是否能够按照提示词实际完成（避免单镜塞入过多动作或 AI 难以执行的复杂运动）
10. 改编是否破坏原视频最重要的吸引点/钩子
11. 用户要求保留的内容是否被意外改变

【问题分级标准（颜色只是提醒，不代表绝对错误）】
- "yellow"：值得留意（可优化细节、微弱歧义）
- "orange"：可能影响剧情或画面连续性（跨镜细节脱节、静动提示词偏差、情绪衔接偏快等）
- "red"：可能存在明显冲突（直接矛盾的服装/场景/空间位置、丢失核心反转、意外改坏用户要求保留的内容等）

【输出精简原则】
- overallAssessment 控制在 1-2 句直白易懂的话，不要长篇大论。
- topSuggestions 最多 3 条最重要的行动建议。
- 每个问题必须精准绑定到有效 clipId（只能从 currentShots 里的 clipId 选择）以及 promptTarget（"video" | "image" | "both"）。
- 严格返回合法 JSON，不要输出 markdown 代码块。`;

  const prompt = `请基于以下整部作品的完整上下文，执行全局 AI 审片：
${JSON.stringify(fullContextPayload, null, 2)}

严格返回如下 JSON 结构：
{
  "overallAssessment": "1-2句整体评价（简洁通俗，小白也能一眼看懂）",
  "topSuggestions": ["最重要的建议1", "最重要的建议2", "最重要的建议3"],
  "intentAwareness": {
    "explicitUserChanges": ["识别到的用户明确要求的变化（若无则写无显式改编要求，按原片标准审片）"],
    "explicitUserPreservations": ["识别到的用户要求保留或已锁定的内容"],
    "unspecifiedContextNotes": ["未特别说明、需延续原设定的要素"]
  },
  "issues": [
    {
      "clipId": "必须精确匹配 currentShots 中的某个 clipId",
      "promptTarget": "video | image | both",
      "severity": "yellow | orange | red",
      "dimension": "所属审片维度名称（如：静动提示词匹配 / 人物服装连续性 / 剧情因果与反转）",
      "locationLabel": "具体位置（例如：CLIP_03 · 静态首帧图片提示词）",
      "description": "简洁清楚的问题描述（1-2句）",
      "evidence": "AI 判断依据（直接引用当前镜头或相邻镜头/原片的实际内容）",
      "impact": "如果不修改可能产生什么观看或生成影响",
      "suggestion": "具体、可直接操作的建议修改方向（不要替用户直接覆盖原文）",
      "confidence": "high | medium | low",
      "confidenceScore": 78
    }
  ]
}`;

  const aiRes = await callStudioTextAI({
    activeRoot,
    systemInstruction,
    prompt,
    jsonMode: true,
  });

  const parsed = JSON.parse(aiRes.text || '{}') as {
    overallAssessment?: string;
    topSuggestions?: string[];
    intentAwareness?: {
      explicitUserChanges?: string[];
      explicitUserPreservations?: string[];
      unspecifiedContextNotes?: string[];
    };
    issues?: Array<Partial<GlobalReviewIssue>>;
  };

  const now = new Date().toISOString();
  const validClipSet = new Set(validClipIds);
  const rawIssues = Array.isArray(parsed.issues) ? parsed.issues : [];

  const normalizedIssues: GlobalReviewIssue[] = rawIssues
    .map((iss, idx): GlobalReviewIssue | null => {
      const rawClip = String(iss?.clipId || '').trim();
      const matchedClip = validClipSet.has(rawClip)
        ? rawClip
        : validClipIds.find((c) => c.toUpperCase() === rawClip.toUpperCase()) || validClipIds[0];
      if (!matchedClip) return null;
      const severity: ReviewIssueSeverity =
        iss?.severity === 'red' || iss?.severity === 'orange' || iss?.severity === 'yellow'
          ? iss.severity
          : 'yellow';
      const promptTarget: 'video' | 'image' | 'both' =
        iss?.promptTarget === 'image' || iss?.promptTarget === 'video' || iss?.promptTarget === 'both'
          ? iss.promptTarget
          : 'video';
      const confidence: ReviewIssueConfidence =
        iss?.confidence === 'high' || iss?.confidence === 'medium' || iss?.confidence === 'low'
          ? iss.confidence
          : 'medium';
      const rawScore = Number(iss?.confidenceScore);
      const confidenceScore =
        Number.isFinite(rawScore) && rawScore >= 1 && rawScore <= 100
          ? Math.round(rawScore)
          : confidence === 'high'
            ? 85
            : confidence === 'medium'
              ? 68
              : 52;

      return {
        issueId: `iss_${Date.now().toString(36)}_${idx + 1}_${Math.random().toString(36).slice(2, 5)}`,
        clipId: matchedClip,
        promptTarget,
        severity,
        dimension: String(iss?.dimension || '综合连续性检查').trim(),
        locationLabel:
          String(iss?.locationLabel || '').trim() ||
          `${matchedClip} · ${promptTarget === 'image' ? '静态首帧图片提示词' : promptTarget === 'video' ? '动态视频提示词' : '静/动态提示词'}`,
        description: String(iss?.description || '发现需复核的镜头细节').trim(),
        evidence: String(iss?.evidence || '基于整片上下文与当前提示词比对得出').trim(),
        impact: String(iss?.impact || '可能影响画面衔接或观众代入感').trim(),
        suggestion: String(iss?.suggestion || '建议结合局部提示词 AI 对本段进行定向微调').trim(),
        confidence,
        confidenceScore,
        status: 'open',
        shotPromptHashAtReview: hashes.byClipId[matchedClip]?.combinedHash || '',
        updatedAt: now,
      };
    })
    .filter((x): x is GlobalReviewIssue => Boolean(x));

  // 重点留意镜头（优先 red > orange > yellow 排序去重）
  const sevWeight = { red: 3, orange: 2, yellow: 1 };
  const clipMaxWeight = new Map<string, number>();
  for (const iss of normalizedIssues) {
    const prev = clipMaxWeight.get(iss.clipId) || 0;
    clipMaxWeight.set(iss.clipId, Math.max(prev, sevWeight[iss.severity]));
  }
  const focusClipIds = Array.from(clipMaxWeight.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([cid]) => cid);

  const report: GlobalDirectorReviewReport = {
    reviewId: `grev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
    itemId: item.id,
    reviewedVersionNumber: item.currentVersionNumber || 1,
    reviewedAt: now,
    engine: aiRes.engine,
    overallAssessment:
      String(parsed.overallAssessment || '').trim() ||
      (normalizedIssues.length === 0
        ? '当前版本整体剧情连贯、人物与场景衔接清晰，未发现明显冲突。'
        : `整片主线成立，发现 ${normalizedIssues.length} 处值得复核的细节，已标记到对应镜头。`),
    topSuggestions: Array.isArray(parsed.topSuggestions)
      ? parsed.topSuggestions.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 3)
      : [],
    focusClipIds,
    intentAwareness: {
      explicitUserChanges: Array.isArray(parsed.intentAwareness?.explicitUserChanges)
        ? parsed.intentAwareness!.explicitUserChanges.map((x) => String(x || '').trim()).filter(Boolean)
        : [],
      explicitUserPreservations: Array.isArray(parsed.intentAwareness?.explicitUserPreservations)
        ? parsed.intentAwareness!.explicitUserPreservations.map((x) => String(x || '').trim()).filter(Boolean)
        : [],
      unspecifiedContextNotes: Array.isArray(parsed.intentAwareness?.unspecifiedContextNotes)
        ? parsed.intentAwareness!.unspecifiedContextNotes.map((x) => String(x || '').trim()).filter(Boolean)
        : [],
    },
    workPromptHashAtReview: hashes.overallHash,
    shotPromptHashesAtReview: hashes.byClipId,
    issues: normalizedIssues,
  };

  // 严格只写入独立的 global_review.json，绝不改动 analysis.json
  writeJsonAtomic(globalReviewFilePath(activeRoot, item.id), report);
  return attachReviewStaleness(report, item);
}

// ==================== 第五部分：抖音同类作品研究（严禁虚构、独立隔离、真实核验） ====================

export interface SimilarWorkProfile {
  genre: string;
  storyType: string;
  coreConflict: string;
  targetAudience: string;
  emotionalHooks: string[];
  searchKeywords: string[];
}

export interface SimilarWorkReferenceEntry {
  sourceUrl: string;
  platform: string;
  platformLabel: string;
  title: string | null;
  author: string | null;
  description: string | null;
  coverUrl: string | null;
  videoUrlAvailable: boolean;
  parseStatus: string;
  parserEngine: string;
  analysisBasis: 'real_parsed_media' | 'metadata_only' | 'unavailable';
  missingDataNotes: string[];
  structuralBreakdown?: {
    openingHook: string;
    climaxAndTwist: string;
    characterRelations: string;
    endingDesign: string;
  };
  contrastWithCurrentWork?: string;
  referenceTakeaways?: string[];
}

export interface SimilarWorksResearchReport {
  researchId: string;
  itemId: string;
  createdAt: string;
  engine: string;
  profile: SimilarWorkProfile;
  autoDiscovery: {
    attempted: boolean;
    method: string;
    status: 'succeeded' | 'partial' | 'blocked';
    discoveredCount: number;
    blockedReason?: string;
    note: string;
  };
  references: SimilarWorkReferenceEntry[];
  overallComparisonSummary: string;
  actionableSuggestionsForCurrentWork: string[];
  isolationNotice: string;
}

function similarWorksFilePath(activeRoot: string, itemId: string): string {
  return path.join(directorWorkspaceDir(activeRoot, itemId), 'similar_works_research.json');
}

export function getSimilarWorksResearch(
  activeRoot: string,
  itemId: string,
): SimilarWorksResearchReport | null {
  const raw = readJsonSafe<SimilarWorksResearchReport>(similarWorksFilePath(activeRoot, itemId));
  if (!raw || raw.itemId !== itemId) return null;
  return raw;
}

/**
 * 尝试通过本机公开浏览器访问抖音公开搜索页发现真实公开作品链接。
 * 绝不伪造任何链接；若遇到抖音登录墙/反爬空壳，明确返回 blocked 状态与真实原因。
 */
async function attemptFreeDouyinPublicDiscovery(keywords: string[]): Promise<{
  status: 'succeeded' | 'partial' | 'blocked';
  urls: string[];
  method: string;
  blockedReason?: string;
  note: string;
}> {
  const query = keywords.slice(0, 2).join(' ').trim();
  if (!query) {
    return {
      status: 'blocked',
      urls: [],
      method: 'public_browser_douyin_search',
      blockedReason: '未生成有效的检索关键词',
      note: '无法发起公开检索。',
    };
  }

  const pw = loadPlaywrightCore();
  if (!pw) {
    return {
      status: 'blocked',
      urls: [],
      method: 'public_browser_douyin_search',
      blockedReason: '当前运行环境缺少 Playwright 浏览器引擎，无法执行免费公开页发现',
      note: '可手动粘贴 1–3 条真实抖音同类作品链接，由本地 media-parser 真实解析并对照分析。',
    };
  }

  const browsersRoot = process.env.PLAYWRIGHT_BROWSERS_PATH || '/ms-playwright';
  const exeCandidates = [
    path.join(browsersRoot, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
    '/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-linux64/chrome-headless-shell',
  ];
  const executablePath = exeCandidates.find((p) => fs.existsSync(p));

  let browser: any = null;
  try {
    browser = await pw.chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
      args: ['--no-sandbox'],
    });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'zh-CN' });
    const page = await ctx.newPage();
    const foundIds = new Set<string>();

    page.on('response', async (res: any) => {
      try {
        const u = String(res.url() || '');
        if (u.includes('/aweme/v1/web/general/search') || u.includes('/aweme/v1/web/search/item')) {
          const j = (await res.json().catch(() => null)) as Record<string, any> | null;
          const list = Array.isArray(j?.data) ? j.data : Array.isArray(j?.aweme_list) ? j.aweme_list : [];
          for (const entry of list) {
            const aw = entry?.aweme_info || entry;
            if (aw?.aweme_id && /^\d{15,22}$/.test(String(aw.aweme_id))) {
              foundIds.add(String(aw.aweme_id));
            }
          }
        }
      } catch {
        // ignore
      }
    });

    const searchUrl = `https://www.douyin.com/search/${encodeURIComponent(query)}?type=video`;
    await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 12_000 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 3500));

    const domLinks = (await page
      .evaluate(() =>
        Array.from(document.querySelectorAll('a[href*="/video/"]'))
          .map((a) => (a as HTMLAnchorElement).href)
          .slice(0, 10),
      )
      .catch(() => [])) as string[];

    for (const link of domLinks) {
      const m = link.match(/\/video\/(\d{15,22})/);
      if (m?.[1]) foundIds.add(m[1]);
    }

    const bodySnippet = String(
      await page.evaluate(() => (document.body?.innerText || '').slice(0, 300)).catch(() => ''),
    ).trim();
    await ctx.close().catch(() => {});

    const urls = Array.from(foundIds)
      .slice(0, 3)
      .map((id) => `https://www.douyin.com/video/${id}`);

    if (urls.length > 0) {
      return {
        status: urls.length >= 2 ? 'succeeded' : 'partial',
        urls,
        method: 'public_browser_douyin_search',
        note: `通过抖音公开搜索页真实发现 ${urls.length} 条公开作品链接（关键词：${query}），接下来交由本地 media-parser 核验真实元数据与媒体可访问性。`,
      };
    }

    const hasVerify = /验证|登录|captcha/i.test(bodySnippet);
    return {
      status: 'blocked',
      urls: [],
      method: 'public_browser_douyin_search',
      blockedReason: hasVerify
        ? '抖音公开搜索页触发登录/人机安全校验（匿名浏览器无法绕过，未返回公开搜索列表）'
        : '抖音网页版搜索接口对匿名无登录会话返回空白壳页（0 条真实搜索结果），受平台风控限制无法免费自动拉取搜索列表',
      note: '已如实标记自动搜索 BLOCKED，绝不虚构任何作品；你可在下方直接粘贴 1–3 条真实抖音同类作品公开链接，系统将通过本地 media-parser 真实核验并完成对照研究。',
    };
  } catch (e) {
    return {
      status: 'blocked',
      urls: [],
      method: 'public_browser_douyin_search',
      blockedReason: `尝试访问抖音公开搜索页失败：${e instanceof Error ? e.message : String(e)}`,
      note: '可粘贴真实抖音公开作品链接由本地 media-parser 核验后进行对照研究。',
    };
  } finally {
    await browser?.close?.().catch(() => {});
  }
}

export async function runSimilarWorksResearch(
  activeRoot: string,
  item: ReverseLabItem,
  opts?: {
    referenceUrls?: string[];
    skipAutoDiscovery?: boolean;
  },
): Promise<SimilarWorksResearchReport> {
  // 1. 基于当前原视频的真实多模态分析结果，识别题材、故事类型、核心冲突、受众与情绪卖点
  const profilePrompt = `请仅基于以下当前原视频的真实多模态分析数据，提炼它的题材定位与同类作品检索关键词（不要编造任何外部视频）。

【当前原视频真实分析数据】
- 标题：${item.title}
- 作者：${item.author}
- 时长：${item.probe.duration}s（${item.probe.width}×${item.probe.height}）
- 故事结构：${JSON.stringify(item.directorGraph?.story || null)}
- 复用公式：${JSON.stringify(item.reusableFormula || null)}
- 十项深度理解：${JSON.stringify(
    (item.deepAnalysis?.dramaUnderstanding || []).map((d) => ({
      pillar: d.pillar,
      observedFact: d.observedFact,
      inference: d.inference,
    })),
  )}
- 音轨转写摘要：${item.deepAnalysis?.audioTranscript?.rawTranscript?.slice(0, 500) || '无'}

严格返回合法 JSON（无 markdown）：
{
  "genre": "题材分类（如：都市情感反转微短剧）",
  "storyType": "故事类型（如：分手离别+现实反差金句收尾）",
  "coreConflict": "核心戏剧冲突（1-2句话）",
  "targetAudience": "核心受众画像与情绪共鸣点",
  "emotionalHooks": ["情绪卖点1", "情绪卖点2", "情绪卖点3"],
  "searchKeywords": ["抖音同类检索关键词1", "关键词2", "关键词3"]
}`;

  const profileRes = await callStudioTextAI({
    activeRoot,
    systemInstruction: '你是短剧题材定位分析师，严格基于当前原视频真实分析结果输出题材画像与检索词，只返回 JSON。',
    prompt: profilePrompt,
    jsonMode: true,
  });

  const parsedProfile = JSON.parse(profileRes.text || '{}') as Partial<SimilarWorkProfile>;
  const profile: SimilarWorkProfile = {
    genre: String(parsedProfile.genre || '情感反转短视频').trim(),
    storyType: String(parsedProfile.storyType || '日常关系反转').trim(),
    coreConflict: String(parsedProfile.coreConflict || item.reusableFormula?.summary || '人物关系中的情绪反差与反转').trim(),
    targetAudience: String(parsedProfile.targetAudience || '关注情感共鸣与强反转节奏的短视频观众').trim(),
    emotionalHooks: Array.isArray(parsedProfile.emotionalHooks)
      ? parsedProfile.emotionalHooks.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 5)
      : ['开场情绪悬念', '结尾反差金句'],
    searchKeywords: Array.isArray(parsedProfile.searchKeywords)
      ? parsedProfile.searchKeywords.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 4)
      : ['情感反转短剧', '分手反转'],
  };

  // 2. 尝试免费公开自动发现 + 合并用户提供的真实参考链接（严格去重且排除当前作品自身链接）
  const userUrls = Array.isArray(opts?.referenceUrls)
    ? opts!.referenceUrls
        .map((u) => {
          const m = String(u || '').trim().match(/https?:\/\/[^\s"'<>]+/i);
          return m ? m[0].replace(/[，。；！？、）】》]+$/, '') : '';
        })
        .filter(Boolean)
    : [];

  const discovery = opts?.skipAutoDiscovery
    ? {
        status: 'blocked' as const,
        urls: [] as string[],
        method: 'user_supplied_real_urls',
        blockedReason: '本次跳过自动搜索，直接核验用户提供的真实公开链接',
        note: '已直接对用户提供的公开链接执行本地 media-parser 真实核验。',
      }
    : await attemptFreeDouyinPublicDiscovery(profile.searchKeywords);

  const candidateUrls = Array.from(new Set([...userUrls, ...discovery.urls])).slice(0, 4);

  // 3. 使用本地 media-parser 真实解析每一条候选链接；若容器冷启动导致本地 Python Flask 依赖缺失，降级执行真实公开 HTTP 跳转元数据核验（绝不伪造）
  const parsedRefs: Array<{
    url: string;
    unified: UnifiedMediaParseResult;
    parserEngineLabel: string;
    fallbackNote?: string;
  }> = [];
  for (const url of candidateUrls) {
    let unified = await parseMediaLinkUnified(activeRoot, url);
    let parserEngineLabel: string = unified.parserEngine;
    let fallbackNote: string | undefined;
    if (!unified.title && unified.parseStatus === 'service_unavailable') {
      try {
        const resp = await fetch(url, {
          redirect: 'follow',
          headers: {
            'User-Agent':
              'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
            'Accept-Language': 'zh-CN,zh;q=0.9',
          },
          signal: AbortSignal.timeout(8000),
        });
        const html = await resp.text();
        const titleMatch = html.match(/<title[^>]*>([^<]{2,200})<\/title>/i);
        const rawTitle = titleMatch?.[1]?.replace(/\s+/g, ' ').trim() || '';
        const cleanedTitle = rawTitle && !/^抖音|^Douyin$/i.test(rawTitle) ? rawTitle : null;
        if (cleanedTitle) {
          unified = {
            ...unified,
            title: cleanedTitle,
            parseStatus: 'metadata_only' as UnifiedMediaParseResult['parseStatus'],
            errorMessage: null,
          };
          parserEngineLabel = 'http_public_metadata_fallback';
          fallbackNote = `本地 Python media-parser 服务当前不可用（容器缺少 Flask 依赖），已通过真实公开 HTTP 跳转（${resp.url.slice(0, 90)}）获取页面标题元数据`;
        }
      } catch {
        // keep honest service_unavailable result
      }
    }
    parsedRefs.push({ url, unified, parserEngineLabel, fallbackNote });
  }

  const references: SimilarWorkReferenceEntry[] = [];
  let comparisonSummary = '';
  let suggestions: string[] = [];

  if (parsedRefs.length > 0) {
    // 仅基于真实解析拿到的标题、作者、描述、视频可访问状态做诚实对照，显式标注缺失字段
    const verifiableSummary = parsedRefs.map(({ url, unified, parserEngineLabel, fallbackNote }) => {
      const missing: string[] = [];
      if (fallbackNote) missing.push(fallbackNote);
      if (!unified.videoUrl) missing.push('未获取到可下载视频流（仅基于公开元数据或已拦截）');
      if (!unified.description) missing.push('平台未返回独立文案描述');
      if (unified.duration === null) missing.push('解析接口未返回时长');
      missing.push('尚未对该外部参考视频执行逐帧视频抽帧，仅依据已核验的真实标题/描述与平台解析结果作结构对照（绝不编造未观看的画面细节）');
      return {
        sourceUrl: url,
        platform: unified.platform,
        platformLabel: unified.platformLabel,
        title: unified.title,
        author: unified.author,
        description: unified.description,
        coverUrl: unified.coverUrl,
        videoUrlAvailable: Boolean(unified.videoUrl),
        parseStatus: unified.parseStatus,
        parserEngine: parserEngineLabel,
        errorCode: unified.errorCode,
        errorMessage: unified.errorMessage,
        missingDataNotes: missing,
      };
    });

    const comparePrompt = `你是短剧拉片研究助手。请将以下【真实通过本地 media-parser 核验的外部同类作品数据】与【当前作品】进行诚实对照。

【铁律】
1. 只能引用 verifiableSummary 中真实存在的 title/author/description/parseStatus，绝对禁止虚构任何没有观看过的画面、台词或具体分镜。
2. 如果外部作品尚未做逐帧观看或解析失败，必须明确注明“数据受限于已获取元数据，无法确认具体画面细节”。
3. 严禁把外部作品的人物或剧情直接混入当前作品事实资料，只提供创作结构参考建议。

【当前作品画像】
${JSON.stringify({ title: item.title, profile, currentFormula: item.reusableFormula }, null, 2)}

【已真实核验的外部作品列表】
${JSON.stringify(verifiableSummary, null, 2)}

严格返回 JSON：
{
  "perReference": [
    {
      "sourceUrl": "对应链接",
      "openingHook": "基于真实标题/描述可见的开场钩子特征（若信息不足须明确写明信息不足）",
      "climaxAndTwist": "基于真实信息可见的高潮/反转结构特征（若未观看视频须如实说明）",
      "characterRelations": "可见的人物关系特征",
      "endingDesign": "可见的结尾/记忆点设计",
      "contrastWithCurrentWork": "与当前作品的核心差异对照",
      "referenceTakeaways": ["可借鉴但不照搬的参考点1", "参考点2"]
    }
  ],
  "overallComparisonSummary": "1-2句整体研究结论（如实反映已核验样本数与数据边界）",
  "actionableSuggestionsForCurrentWork": ["适合当前作品的创作建议1", "建议2", "建议3"]
}`;

    const cmpRes = await callStudioTextAI({
      activeRoot,
      systemInstruction: '你是严谨的同类作品对照研究员。绝不虚构未观察的外部视频内容，只基于真实返回字段输出结构化对照 JSON。',
      prompt: comparePrompt,
      jsonMode: true,
    });

    const parsedCmp = JSON.parse(cmpRes.text || '{}') as {
      perReference?: Array<{
        sourceUrl?: string;
        openingHook?: string;
        climaxAndTwist?: string;
        characterRelations?: string;
        endingDesign?: string;
        contrastWithCurrentWork?: string;
        referenceTakeaways?: string[];
      }>;
      overallComparisonSummary?: string;
      actionableSuggestionsForCurrentWork?: string[];
    };

    for (const itemRef of verifiableSummary) {
      const matched = (parsedCmp.perReference || []).find((x) => x.sourceUrl === itemRef.sourceUrl);
      references.push({
        sourceUrl: itemRef.sourceUrl,
        platform: itemRef.platform,
        platformLabel: itemRef.platformLabel,
        title: itemRef.title,
        author: itemRef.author,
        description: itemRef.description,
        coverUrl: itemRef.coverUrl,
        videoUrlAvailable: itemRef.videoUrlAvailable,
        parseStatus: itemRef.parseStatus,
        parserEngine: itemRef.parserEngine,
        analysisBasis:
          itemRef.parseStatus === 'ok' && itemRef.videoUrlAvailable
            ? 'real_parsed_media'
            : itemRef.title
              ? 'metadata_only'
              : 'unavailable',
        missingDataNotes: itemRef.missingDataNotes,
        structuralBreakdown: matched
          ? {
              openingHook: String(matched.openingHook || '未获取完整画面信息').trim(),
              climaxAndTwist: String(matched.climaxAndTwist || '需进一步导入完整视频后确认').trim(),
              characterRelations: String(matched.characterRelations || '基于标题/文案初步识别').trim(),
              endingDesign: String(matched.endingDesign || '需结合完整视频结尾复核').trim(),
            }
          : undefined,
        contrastWithCurrentWork: matched?.contrastWithCurrentWork,
        referenceTakeaways: Array.isArray(matched?.referenceTakeaways)
          ? matched!.referenceTakeaways.map((x) => String(x || '').trim()).filter(Boolean)
          : [],
      });
    }

    comparisonSummary =
      String(parsedCmp.overallComparisonSummary || '').trim() ||
      `已通过本地解析引擎真实核验 ${references.length} 条外部参考链接，并生成与当前作品的结构对照（严格隔离，未改写任何提示词）。`;
    suggestions = Array.isArray(parsedCmp.actionableSuggestionsForCurrentWork)
      ? parsedCmp.actionableSuggestionsForCurrentWork.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 3)
      : [];
  } else {
    comparisonSummary = `已完成当前作品的真实题材画像识别（${profile.genre} · ${profile.storyType}）。抖音公开自动搜索因平台匿名风控处于 BLOCKED 状态，未获取外部样本，绝不虚构任何同行作品；你可粘贴 1–3 条真实抖音公开链接立即执行核验与对照。`;
    suggestions = [
      `可直接在抖音 App 搜索「${profile.searchKeywords[0] || profile.genre}」，复制 1–3 条高赞同题材公开链接粘贴到下方，系统将自动用本地 media-parser 真实解析并生成对照报告。`,
      `当前作品的核心竞争力在于「${profile.coreConflict.slice(0, 40)}」，后续对照同类作品时建议重点比较前 3 秒钩子与结尾反转力度。`,
    ];
  }

  const report: SimilarWorksResearchReport = {
    researchId: `sim_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
    itemId: item.id,
    createdAt: new Date().toISOString(),
    engine: profileRes.engine,
    profile,
    autoDiscovery: {
      attempted: !opts?.skipAutoDiscovery,
      method: discovery.method,
      status: discovery.status,
      discoveredCount: discovery.urls.length,
      blockedReason: discovery.blockedReason,
      note: discovery.note,
    },
    references,
    overallComparisonSummary: comparisonSummary,
    actionableSuggestionsForCurrentWork: suggestions,
    isolationNotice:
      '同类作品研究结果保存在独立研究文件（director_workspace/similar_works_research.json），绝不混入当前作品事实资料，也绝不自动修改当前提示词。',
  };

  writeJsonAtomic(similarWorksFilePath(activeRoot, item.id), report);
  return report;
}
