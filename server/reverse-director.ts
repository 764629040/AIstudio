import fs from 'node:fs';
import path from 'node:path';
import { callStudioTextAI } from './ai-channel.ts';
import { createReverseStorageAdapter } from './reverse-storage.ts';
import { selectSkillsForDirectorTask, type SelectedSkillRef } from './skill-learning.ts';
import type {
  ReverseCreativeBrief,
  ReverseLabItem,
  ReverseShotItem,
} from './reverse-lab.ts';

// ==================== 一、原作品结构化理解图谱（故事 / 人物 / 场景 / 镜头关联） ====================

export interface ReverseStoryUnderstanding {
  premise: string;
  background: string;
  cause: string;
  development: string;
  conflict: string;
  result: string;
  characterRelationsSummary: string;
  characterMotivations: { characterId?: string; characterName: string; motivation: string }[];
  suspenseAndTwists: string;
  emotionArc: string;
  openingHookReason: string;
  endingRetentionReason: string;
  unverifiedItems: string[];
}

export interface ReverseCharacterProfile {
  characterId: string;
  name: string;
  role: string;
  appearance: string;
  ageFeel: string;
  hairstyle: string;
  costume: string;
  bodyFeatures: string;
  personality: string;
  motivation: string;
  relationships: string;
  consistencyNotes: string;
  visualProfile: string;
  referenceImagePrompt: string;
  appearingClipIds: string[];
  unverifiedFields: string[];
}

export interface ReverseSceneProfile {
  sceneId: string;
  name: string;
  sceneType: string;
  timeAndEnvironment: string;
  spatialLayout: string;
  characterPositions: string;
  spatialRelations: string;
  keyProps: string[];
  spatialContinuity: string;
  scenePrompt: string;
  appearingClipIds: string[];
}

export interface ReverseShotUnderstanding {
  clipId: string;
  shotId: string;
  characterIds: string[];
  sceneId: string;
  props: string[];
  shotSize: string;
  cameraAngle: string;
  cameraMovement: string;
  characterActions: string;
  expressions: string;
  eyeline: string;
  dialogue: string;
  narration: string;
  subtitles: string;
  ambientSound: string;
  musicAndEmotion: string;
  relationToPrevNext: string;
  needsReferenceImage: boolean;
  referenceImageReason: string;
}

export interface ReverseDirectorGraph {
  schemaVersion: 1;
  extractedAt: string;
  engine: string;
  groundedFromVersion: number;
  story: ReverseStoryUnderstanding;
  characters: ReverseCharacterProfile[];
  scenes: ReverseSceneProfile[];
  shotLinks: ReverseShotUnderstanding[];
}

// ==================== 二、AI 改编导演：意图识别 → 影响范围 → 确定性 Diff → 确认应用 ====================

export interface DirectorFieldDiff {
  field: string;
  label: string;
  before: string;
  after: string;
}

export interface DirectorEntityDiff {
  entityType: 'character' | 'scene' | 'brief' | 'shot';
  entityId: string;
  entityLabel: string;
  fields: DirectorFieldDiff[];
}

export interface DirectorConstraintCheck {
  constraint: string;
  passed: boolean;
  detail: string;
}

export interface DirectorShotPatch {
  clipId: string;
  shotId?: string;
  sceneDescription?: string;
  characterAndSceneReq?: string;
  imagePrompt?: string;
  videoPrompt?: string;
  dialogue?: string;
  audioAndSfx?: string;
  continuityNote?: string;
  cameraAndLight?: string;
  copyReadyPrompt?: string;
  needsReferenceImage?: boolean;
  referenceImageReason?: string;
}

export interface DirectorCharacterPatch {
  characterId: string;
  name?: string;
  appearance?: string;
  ageFeel?: string;
  hairstyle?: string;
  costume?: string;
  bodyFeatures?: string;
  personality?: string;
  motivation?: string;
  relationships?: string;
  consistencyNotes?: string;
  visualProfile?: string;
  referenceImagePrompt?: string;
}

export interface DirectorScenePatch {
  sceneId: string;
  name?: string;
  sceneType?: string;
  timeAndEnvironment?: string;
  spatialLayout?: string;
  characterPositions?: string;
  spatialRelations?: string;
  keyProps?: string[];
  spatialContinuity?: string;
  scenePrompt?: string;
}

export interface DirectorContextAudit {
  itemId: string;
  itemTitle: string;
  baseVersionNumber: number;
  includedStoryUnderstanding: boolean;
  includedCharacterIds: string[];
  includedSceneIds: string[];
  includedClipIds: string[];
  includedObservedFactsCount: number;
  includedChatTurns: number;
  otherItemIdsIncluded: string[];
  skillsUsed: SelectedSkillRef[];
}

export interface ReverseAdaptationProposal {
  proposalId: string;
  itemId: string;
  itemTitle: string;
  baseVersionNumber: number;
  status: 'pending' | 'applied' | 'rejected';
  createdAt: string;
  appliedAt?: string;
  appliedVersionId?: string;
  appliedVersionNumber?: number;
  rejectedAt?: string;
  userRequest: string;
  reply: string;
  engine: string;
  intentAnalysis: {
    summary: string;
    editScope: string;
    targetEntities: string[];
    requestedChanges: string[];
    preservedConstraints: string[];
    unverifiedQuestions: string[];
  };
  impactPlan: {
    affectedCharacterIds: string[];
    affectedSceneIds: string[];
    affectedClipIds: string[];
    unaffectedEntities: string[];
    impactChain: string[];
    interactionChecks: string[];
    sideEffectExplanations: string[];
  };
  characterUpdates: DirectorCharacterPatch[];
  sceneUpdates: DirectorScenePatch[];
  creativeBriefPatch: Partial<ReverseCreativeBrief> | null;
  shotUpdates: DirectorShotPatch[];
  diffs: DirectorEntityDiff[];
  constraintAudit: DirectorConstraintCheck[];
  contextAudit: DirectorContextAudit;
  skillsUsed: SelectedSkillRef[];
  followUps: string[];
}

export interface DirectorOperationLogEntry {
  operationId: string;
  itemId: string;
  type: 'extract_graph' | 'propose_adaptation' | 'apply_proposal' | 'reject_proposal';
  summary: string;
  proposalId?: string;
  engine?: string;
  skillsUsed?: SelectedSkillRef[];
  createdAt: string;
}

export interface DirectorWorkspaceContextFile {
  itemId: string;
  updatedAt: string;
  chatHistory: {
    id: string;
    role: 'user' | 'assistant';
    text: string;
    createdAt: string;
    proposalId?: string;
    affectedShotIds?: string[];
    followUps?: string[];
  }[];
  operations: DirectorOperationLogEntry[];
}

export class CrossWorkContextError extends Error {
  code = 'CROSS_WORK_CONTEXT_MISMATCH' as const;
  constructor(message: string) {
    super(message);
    this.name = 'CrossWorkContextError';
  }
}

// ==================== 持久化辅助（严格隔离于单作品目录内，未确认绝不改 analysis.json） ====================

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

function proposalsDirForItem(activeRoot: string, itemId: string): string {
  const adapter = createReverseStorageAdapter(activeRoot);
  return path.join(adapter.getItemDir(itemId), 'proposals');
}

function directorContextFileForItem(activeRoot: string, itemId: string): string {
  const adapter = createReverseStorageAdapter(activeRoot);
  return path.join(adapter.getItemDir(itemId), 'director_context.json');
}

export function loadDirectorWorkspaceContext(activeRoot: string, itemId: string): DirectorWorkspaceContextFile {
  const file = directorContextFileForItem(activeRoot, itemId);
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as DirectorWorkspaceContextFile;
      if (parsed && parsed.itemId === itemId) return parsed;
    }
  } catch {
    // ignore malformed sidecar
  }
  return {
    itemId,
    updatedAt: new Date().toISOString(),
    chatHistory: [],
    operations: [],
  };
}

function saveDirectorWorkspaceContext(activeRoot: string, ctx: DirectorWorkspaceContextFile): void {
  const file = directorContextFileForItem(activeRoot, ctx.itemId);
  ctx.updatedAt = new Date().toISOString();
  atomicWriteJson(file, ctx);
}

export function saveProposalToItemDir(activeRoot: string, proposal: ReverseAdaptationProposal): void {
  const dir = proposalsDirForItem(activeRoot, proposal.itemId);
  fs.mkdirSync(dir, { recursive: true });
  atomicWriteJson(path.join(dir, `${proposal.proposalId}.json`), proposal);
}

export function loadProposalFromItemDir(
  activeRoot: string,
  itemId: string,
  proposalId: string,
): ReverseAdaptationProposal | null {
  if (!/^[a-zA-Z0-9_-]{4,80}$/.test(proposalId)) return null;
  const file = path.join(proposalsDirForItem(activeRoot, itemId), `${proposalId}.json`);
  if (!fs.existsSync(file)) return null;
  try {
    const p = JSON.parse(fs.readFileSync(file, 'utf8')) as ReverseAdaptationProposal;
    return p;
  } catch {
    return null;
  }
}

export function listDirectorProposalsForItem(activeRoot: string, itemId: string): ReverseAdaptationProposal[] {
  const dir = proposalsDirForItem(activeRoot, itemId);
  if (!fs.existsSync(dir)) return [];
  const out: ReverseAdaptationProposal[] = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as ReverseAdaptationProposal;
      if (parsed && parsed.itemId === itemId) {
        out.push(parsed);
      }
    } catch {
      // skip corrupt proposal file
    }
  }
  return out.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

export function clearDirectorWorkspaceChat(activeRoot: string, itemId: string): DirectorWorkspaceContextFile {
  const ctx = loadDirectorWorkspaceContext(activeRoot, itemId);
  ctx.chatHistory = [];
  saveDirectorWorkspaceContext(activeRoot, ctx);
  return ctx;
}

// ==================== 三、原作品完整理解图谱提取（真实 AI 模型调用） ====================

function buildOriginalWorkContextDigest(item: ReverseLabItem): string {
  const lines: string[] = [];
  lines.push(`【作品唯一标识 reverseItemId】${item.id}`);
  lines.push(`【作品标题】${item.title}`);
  lines.push(`【风格定位】${item.styleTag}`);
  lines.push(
    `【视频技术参数】${item.probe.width}×${item.probe.height}，时长 ${item.probe.duration}s，${item.probe.fps}fps，镜头数 ${item.probe.shotCount}`,
  );
  if (item.creativeBrief) {
    lines.push(`【当前创作简报】`);
    lines.push(`- 故事核心：${item.creativeBrief.corePremise}`);
    lines.push(`- 人物设定：${item.creativeBrief.protagonistAndCast}`);
    lines.push(`- 场景背景：${item.creativeBrief.settingBackground}`);
    lines.push(`- 核心冲突：${item.creativeBrief.coreConflict}`);
    lines.push(`- 反转与结局：${item.creativeBrief.twistAndEnding}`);
    lines.push(`- 视觉风格：${item.creativeBrief.visualStyle}`);
  }
  if (item.deepAnalysis?.observedFacts?.length) {
    lines.push(
      `【原视频实际观察事实（${item.deepAnalysis.observedFacts.length} 条）】\n${item.deepAnalysis.observedFacts
        .slice(0, 20)
        .map((f) => `- [${f.timestamp || '全片'}] (${f.category}) ${f.content}`)
        .join('\n')}`,
    );
  }
  if (item.deepAnalysis?.audioTranscript?.segments?.length) {
    lines.push(
      `【独立音轨转写分段】\n${item.deepAnalysis.audioTranscript.segments
        .slice(0, 20)
        .map((s) => `- [${s.timeRange}] (${s.type}${s.speaker ? `·${s.speaker}` : ''}) ${s.text}`)
        .join('\n')}`,
    );
  }
  if (item.deepAnalysis?.dramaUnderstanding?.length) {
    lines.push(
      `【十维短剧理解】\n${item.deepAnalysis.dramaUnderstanding
        .map((u) => `- ${u.pillar}｜观察事实：${u.observedFact}｜推断：${u.inference}`)
        .join('\n')}`,
    );
  }
  if (item.dimensions?.length) {
    lines.push(
      `【拉片九维分析】\n${item.dimensions
        .map((d) => `- ${d.dimension}：${d.extracted}（导演意图：${d.directorIntent}）`)
        .join('\n')}`,
    );
  }
  lines.push(`【逐镜头原始数据（共 ${item.shots.length} 段）】`);
  for (const s of item.shots) {
    const key = s.clipId || s.shotId;
    lines.push(
      `--- [${key}] ${s.shotId} (${s.timeRange}, ${s.generateDurationSec || 5}s, 模式=${s.generationMode || 'single_shot'}) ---
景别与光影：${s.cameraAndLight || ''}
画面描述：${s.sceneDescription || ''}
人物场景要求：${s.characterAndSceneReq || ''}
对白/字幕：${s.dialogue || '无'}
声音/音效：${s.audioAndSfx || ''}
前后衔接：${s.continuityNote || ''}
现有图片提示词：${s.imagePrompt || ''}
现有视频提示词：${s.videoPrompt || ''}`,
    );
  }
  return lines.join('\n');
}

/**
 * 调用真实 AI 模型将原作品分析结果整理为结构化「故事 + 人物 + 场景 + 镜头关联图谱」，
 * 建立 人物→视觉资料→参考图→相关镜头 与 场景→相关镜头 的显式映射，严禁编造未观察事实。
 */
export async function extractDirectorUnderstandingGraph(
  activeRoot: string,
  item: ReverseLabItem,
): Promise<{
  graph: ReverseDirectorGraph;
  upgradedShotPrompts: {
    clipId: string;
    imagePrompt?: string;
    videoPrompt?: string;
    needsReferenceImage?: boolean;
    referenceImageReason?: string;
  }[];
  engine: string;
}> {
  const workDigest = buildOriginalWorkContextDigest(item);
  const clipIds = item.shots.map((s, idx) => s.clipId || `CLIP_${String(idx + 1).padStart(2, '0')}`);

  const systemInstruction = `你是 AIstudio 的【资深短剧拉片导演与实体图谱架构师】。
你的任务是基于当前这部作品（reverseItemId=${item.id}）的真实反推材料，完整建立「故事理解 + 人物理解 + 场景理解 + 逐镜头关联理解」图谱，为后续的精准定向改编提供可靠事实底座。

【绝对红线】
1. **严格基于当前作品的实际材料，绝不编造视频中未观察到的信息！** 凡是原视频/分析材料中未明确呈现的属性（例如角色具体姓名、未拍到的全身鞋履、未明说的具体城市名），必须明确写「待确认（原视频未呈现）」，并汇总到 unverifiedItems / unverifiedFields 中。
2. **准确建立实体与镜头的显式关联**：
   - 每个人物必须有稳定 characterId（如 CHAR_MALE_LEAD、CHAR_FEMALE_LEAD）以及准确的 appearingClipIds（必须从 [${clipIds.join(', ')}] 中精确选取该角色实际出现的全部镜头，漏选或错选均不合格！）。
   - 每个场景必须有稳定 sceneId（如 SCENE_TAXI_SNOW、SCENE_KITCHEN_WARM）以及准确的 appearingClipIds。
   - 每个镜头 shotLinks 必须标明出现的 characterIds、所在 sceneId、props、景别、角度、运镜、人物动作、表情、视线、对白、旁白、字幕、背景声、音乐情绪、与前后镜头关系，以及是否需要参考图（needsReferenceImage：关键人物与连续剧情镜头为 true；简单环境空镜或后期黑屏字幕卡为 false）。
3. **严格区分静态「图片提示词」与动态「视频提示词」**：
   - imagePrompt：只写首帧静态画面（人物长相年龄、发型、服装、静态姿态、场景、构图、光线、画面风格），绝不写「0-3秒切镜头/先做A再做B」式时间轴动作！
   - videoPrompt：写动态视频（人物动作、表情变化、人物互动、镜头运动、画面变化、对白、声音和情绪）。
4. 严格输出纯 JSON 对象，不要包含 markdown 代码围栏。`;

  const prompt = `${workDigest}

请输出严格符合以下结构的纯 JSON：
{
  "story": {
    "premise": "原视频讲述了什么故事（2-3句客观概括）",
    "background": "故事发生的时代/地点/环境背景",
    "cause": "故事起因",
    "development": "故事发展过程",
    "conflict": "核心冲突",
    "result": "故事结果",
    "characterRelationsSummary": "主要人物之间的关系总结",
    "characterMotivations": [
      { "characterId": "CHAR_MALE_LEAD", "characterName": "男主", "motivation": "人物核心动机" }
    ],
    "suspenseAndTwists": "主要悬念、反转和情绪转折点",
    "emotionArc": "情绪变化曲线",
    "openingHookReason": "开头吸引观众继续看的具体原因",
    "endingRetentionReason": "结尾让观众共鸣/评论/继续观看的具体原因",
    "unverifiedItems": ["原视频未明确呈现、需待确认的信息1"]
  },
  "characters": [
    {
      "characterId": "CHAR_MALE_LEAD",
      "name": "男主（若原视频未给名字请标注称谓，切勿编造姓名）",
      "role": "男主 / 女主 / 配角",
      "appearance": "外貌五官特征",
      "ageFeel": "年龄感（如 25-28岁青年 / 40岁中年等）",
      "hairstyle": "发型特征",
      "costume": "服装细节（不同场景服装请分别写明）",
      "bodyFeatures": "身材体型或显著身体特征（未观察到写待确认）",
      "personality": "呈现出的性格特点",
      "motivation": "该角色在这段剧情中的动机",
      "relationships": "与其他人物的关系",
      "consistencyNotes": "该人物跨镜头需要锁定的视觉一致性锚点",
      "visualProfile": "完整角色视觉设定摘要（外貌+年龄+发型+服装+气质，供跨镜头同步复用）",
      "referenceImagePrompt": "可直接用于豆包/即梦生成该角色定妆参考图的静态中文提示词（白描外貌、年龄、发型、服装、光线、风格，不含剧情动作）",
      "appearingClipIds": ["精确列出该角色出现的所有 clipId"],
      "unverifiedFields": ["未明确呈现的字段说明"]
    }
  ],
  "scenes": [
    {
      "sceneId": "SCENE_01",
      "name": "场景名称",
      "sceneType": "室内/车内/室外/回忆空间等",
      "timeAndEnvironment": "时间、天气与环境氛围",
      "spatialLayout": "空间布局与机位纵深",
      "characterPositions": "人物在空间中的位置（如左侧副驾、右侧主驾）",
      "spatialRelations": "人物之间的空间距离与朝向关系",
      "keyProps": ["重要道具1", "重要道具2"],
      "spatialContinuity": "不同镜头之间的空间连续性锚点",
      "scenePrompt": "可直接用于生成该场景空镜/参考图的静态场景提示词",
      "appearingClipIds": ["精确列出使用该场景的所有 clipId"]
    }
  ],
  "shotLinks": [
    {
      "clipId": "必须严格匹配 [${clipIds.join(', ')}]",
      "shotId": "对应 shotId",
      "characterIds": ["本镜出现的 characterId"],
      "sceneId": "本镜所属 sceneId（黑屏卡可写 SCENE_NONE）",
      "props": ["本镜关键道具"],
      "shotSize": "景别",
      "cameraAngle": "摄影机角度",
      "cameraMovement": "运镜方式",
      "characterActions": "人物动作",
      "expressions": "人物表情",
      "eyeline": "人物视线方向",
      "dialogue": "对白原话（无则写无）",
      "narration": "旁白（无则写无）",
      "subtitles": "屏幕字幕/歌词（无则写无）",
      "ambientSound": "背景声音/环境音效",
      "musicAndEmotion": "音乐进出点与情绪氛围",
      "relationToPrevNext": "与前后镜头的因果/空间/情绪衔接关系",
      "needsReferenceImage": true,
      "referenceImageReason": "为何需要/不需要参考图（例如：含核心男女主连续出镜，需锁定人物与首帧一致；或：纯黑屏字幕卡/简单空镜无需参考图）",
      "separatedImagePrompt": "该镜头严格静态首帧图片提示词（只含人物长相服装静态姿态、场景、构图、光线、画风；黑屏卡写无需生图）",
      "separatedVideoPrompt": "该镜头动态视频提示词（人物动作、表情变化、互动、运镜、画面变化、对白、声音情绪）"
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
    story?: Partial<ReverseStoryUnderstanding>;
    characters?: Partial<ReverseCharacterProfile>[];
    scenes?: Partial<ReverseSceneProfile>[];
    shotLinks?: (Partial<ReverseShotUnderstanding> & {
      separatedImagePrompt?: string;
      separatedVideoPrompt?: string;
    })[];
  };

  const validClipSet = new Set(clipIds);

  const characters: ReverseCharacterProfile[] = (Array.isArray(parsed.characters) ? parsed.characters : [])
    .filter((c) => c && (c.name || c.role))
    .map((c, idx) => ({
      characterId: String(c.characterId || `CHAR_${idx + 1}`).trim(),
      name: String(c.name || c.role || `角色${idx + 1}`).trim(),
      role: String(c.role || '主要角色').trim(),
      appearance: String(c.appearance || '待确认（原视频未清晰呈现）').trim(),
      ageFeel: String(c.ageFeel || '待确认').trim(),
      hairstyle: String(c.hairstyle || '待确认').trim(),
      costume: String(c.costume || '待确认').trim(),
      bodyFeatures: String(c.bodyFeatures || '待确认（原视频未呈现全身细节）').trim(),
      personality: String(c.personality || '待确认').trim(),
      motivation: String(c.motivation || '待确认').trim(),
      relationships: String(c.relationships || '待确认').trim(),
      consistencyNotes: String(c.consistencyNotes || '').trim(),
      visualProfile: String(c.visualProfile || `${c.ageFeel || ''} ${c.appearance || ''} ${c.costume || ''}`).trim(),
      referenceImagePrompt: String(c.referenceImagePrompt || '').trim(),
      appearingClipIds: (Array.isArray(c.appearingClipIds) ? c.appearingClipIds : [])
        .map((id) => String(id).trim())
        .filter((id) => validClipSet.has(id)),
      unverifiedFields: (Array.isArray(c.unverifiedFields) ? c.unverifiedFields : [])
        .map((x) => String(x || '').trim())
        .filter(Boolean),
    }));

  const scenes: ReverseSceneProfile[] = (Array.isArray(parsed.scenes) ? parsed.scenes : [])
    .filter((s) => s && s.name)
    .map((s, idx) => ({
      sceneId: String(s.sceneId || `SCENE_${idx + 1}`).trim(),
      name: String(s.name || `场景${idx + 1}`).trim(),
      sceneType: String(s.sceneType || '主要场景').trim(),
      timeAndEnvironment: String(s.timeAndEnvironment || '').trim(),
      spatialLayout: String(s.spatialLayout || '').trim(),
      characterPositions: String(s.characterPositions || '').trim(),
      spatialRelations: String(s.spatialRelations || '').trim(),
      keyProps: (Array.isArray(s.keyProps) ? s.keyProps : []).map((x) => String(x || '').trim()).filter(Boolean),
      spatialContinuity: String(s.spatialContinuity || '').trim(),
      scenePrompt: String(s.scenePrompt || '').trim(),
      appearingClipIds: (Array.isArray(s.appearingClipIds) ? s.appearingClipIds : [])
        .map((id) => String(id).trim())
        .filter((id) => validClipSet.has(id)),
    }));

  const rawLinks = Array.isArray(parsed.shotLinks) ? parsed.shotLinks : [];
  const upgradedShotPrompts: {
    clipId: string;
    imagePrompt?: string;
    videoPrompt?: string;
    needsReferenceImage?: boolean;
    referenceImageReason?: string;
  }[] = [];

  const shotLinks: ReverseShotUnderstanding[] = item.shots.map((shot, idx) => {
    const clipId = shot.clipId || `CLIP_${String(idx + 1).padStart(2, '0')}`;
    const matched = rawLinks.find((l) => l.clipId === clipId) || rawLinks[idx] || {};
    const isTitleCard = shot.generationMode === 'editor_title_card' || clipId === 'EDITOR_BLACK';
    const charIds = (Array.isArray(matched.characterIds) ? matched.characterIds : [])
      .map((x) => String(x).trim())
      .filter(Boolean);

    // 双向补齐 character.appearingClipIds（防止模型漏标）
    for (const cid of charIds) {
      const ch = characters.find((c) => c.characterId === cid);
      if (ch && !ch.appearingClipIds.includes(clipId)) {
        ch.appearingClipIds.push(clipId);
      }
    }

    const needsRef =
      typeof matched.needsReferenceImage === 'boolean'
        ? matched.needsReferenceImage
        : !isTitleCard && charIds.length > 0;
    const refReason =
      String(matched.referenceImageReason || '').trim() ||
      (isTitleCard
        ? '后期剪辑字幕卡，无需参考图'
        : needsRef
          ? '包含重要角色或连续剧情，需绑定角色/首帧参考图锁一致性'
          : '环境空镜或过渡镜头，无需强制绑定人物参考图');

    if (matched.separatedImagePrompt || matched.separatedVideoPrompt) {
      upgradedShotPrompts.push({
        clipId,
        imagePrompt: matched.separatedImagePrompt ? String(matched.separatedImagePrompt).trim() : undefined,
        videoPrompt: matched.separatedVideoPrompt ? String(matched.separatedVideoPrompt).trim() : undefined,
        needsReferenceImage: needsRef,
        referenceImageReason: refReason,
      });
    }

    return {
      clipId,
      shotId: shot.shotId,
      characterIds: charIds,
      sceneId: String(matched.sceneId || (isTitleCard ? 'SCENE_NONE' : scenes[0]?.sceneId || 'SCENE_01')).trim(),
      props: (Array.isArray(matched.props) ? matched.props : []).map((x) => String(x || '').trim()).filter(Boolean),
      shotSize: String(matched.shotSize || shot.cameraAndLight || '').trim(),
      cameraAngle: String(matched.cameraAngle || '平视').trim(),
      cameraMovement: String(matched.cameraMovement || '固定/微推').trim(),
      characterActions: String(matched.characterActions || '').trim(),
      expressions: String(matched.expressions || '').trim(),
      eyeline: String(matched.eyeline || '').trim(),
      dialogue: String(matched.dialogue ?? shot.dialogue ?? '无').trim(),
      narration: String(matched.narration || '无').trim(),
      subtitles: String(matched.subtitles || '').trim(),
      ambientSound: String(matched.ambientSound || shot.audioAndSfx || '').trim(),
      musicAndEmotion: String(matched.musicAndEmotion || '').trim(),
      relationToPrevNext: String(matched.relationToPrevNext || shot.continuityNote || '').trim(),
      needsReferenceImage: needsRef,
      referenceImageReason: refReason,
    };
  });

  // 也反向补齐 shotLinks.characterIds（如果 character.appearingClipIds 列出了某镜头）
  for (const ch of characters) {
    for (const cid of ch.appearingClipIds) {
      const link = shotLinks.find((l) => l.clipId === cid);
      if (link && !link.characterIds.includes(ch.characterId)) {
        link.characterIds.push(ch.characterId);
      }
    }
  }

  const story: ReverseStoryUnderstanding = {
    premise: String(parsed.story?.premise || item.creativeBrief?.corePremise || item.title).trim(),
    background: String(parsed.story?.background || item.creativeBrief?.settingBackground || '').trim(),
    cause: String(parsed.story?.cause || '').trim(),
    development: String(parsed.story?.development || '').trim(),
    conflict: String(parsed.story?.conflict || item.creativeBrief?.coreConflict || '').trim(),
    result: String(parsed.story?.result || item.creativeBrief?.twistAndEnding || '').trim(),
    characterRelationsSummary: String(parsed.story?.characterRelationsSummary || '').trim(),
    characterMotivations: Array.isArray(parsed.story?.characterMotivations)
      ? parsed.story!.characterMotivations.map((m) => ({
          characterId: m.characterId ? String(m.characterId).trim() : undefined,
          characterName: String(m.characterName || '').trim(),
          motivation: String(m.motivation || '').trim(),
        }))
      : characters.map((c) => ({ characterId: c.characterId, characterName: c.name, motivation: c.motivation })),
    suspenseAndTwists: String(parsed.story?.suspenseAndTwists || '').trim(),
    emotionArc: String(parsed.story?.emotionArc || '').trim(),
    openingHookReason: String(parsed.story?.openingHookReason || '').trim(),
    endingRetentionReason: String(parsed.story?.endingRetentionReason || '').trim(),
    unverifiedItems: (Array.isArray(parsed.story?.unverifiedItems) ? parsed.story!.unverifiedItems : [])
      .map((x) => String(x || '').trim())
      .filter(Boolean),
  };

  return {
    graph: {
      schemaVersion: 1,
      extractedAt: new Date().toISOString(),
      engine: aiRes.engine,
      groundedFromVersion: item.currentVersionNumber || 1,
      story,
      characters,
      scenes,
      shotLinks,
    },
    upgradedShotPrompts,
    engine: aiRes.engine,
  };
}

// ==================== 四、AI 改编导演：意图识别 + 影响链路 + 最小化同步 + 确定性 Diff ====================

function computeFieldDiffs(
  beforeObj: Record<string, unknown>,
  afterPatch: Record<string, unknown>,
  fieldLabels: [string, string][],
): DirectorFieldDiff[] {
  const diffs: DirectorFieldDiff[] = [];
  for (const [key, label] of fieldLabels) {
    if (afterPatch[key] === undefined) continue;
    const beforeVal = Array.isArray(beforeObj[key])
      ? (beforeObj[key] as unknown[]).join('、')
      : String(beforeObj[key] ?? '').trim();
    const afterVal = Array.isArray(afterPatch[key])
      ? (afterPatch[key] as unknown[]).join('、')
      : String(afterPatch[key] ?? '').trim();
    if (beforeVal !== afterVal && afterVal.length > 0) {
      diffs.push({ field: key, label, before: beforeVal || '（空）', after: afterVal });
    }
  }
  return diffs;
}

function buildCopyReadyPromptFromShot(
  shot: ReverseShotItem,
  patch: DirectorShotPatch,
  needsReferenceImage: boolean,
  referenceImageReason: string,
): string {
  const aspect = shot.aspectRatio || '16:9';
  const dur = shot.generateDurationSec || 5;
  const spec = shot.formatSpec || (aspect === '9:16' ? 'MP4 · 1080×1920 · 30fps' : 'MP4 · 1920×1080 · 30fps');
  const mode = shot.generationModeLabel || '单镜直出';
  const imgPrompt = (patch.imagePrompt || shot.imagePrompt || '').trim();
  const vidPrompt = (patch.videoPrompt || shot.videoPrompt || '').trim();
  const dialogue = (patch.dialogue !== undefined ? patch.dialogue : shot.dialogue || '').trim();
  const audio = (patch.audioAndSfx || shot.audioAndSfx || '').trim();
  const refLine = needsReferenceImage
    ? `参考图策略：需绑定角色/首帧参考图（${referenceImageReason}）`
    : `参考图策略：无需强制参考图（${referenceImageReason}）`;

  return [
    `【豆包/即梦生产参数】画幅：${aspect}｜时长：${dur}秒｜规格：${spec}｜模式：${mode}｜${refLine}`,
    `【首帧静态图片提示词】${imgPrompt}`,
    `【动态视频提示词】${vidPrompt}`,
    dialogue && dialogue !== '无' ? `【对白/字幕】${dialogue}` : '',
    audio ? `【声音与情绪】${audio}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function runConstraintPreservationAudit(params: {
  userRequest: string;
  item: ReverseLabItem;
  graph: ReverseDirectorGraph;
  characterUpdates: DirectorCharacterPatch[];
  sceneUpdates: DirectorScenePatch[];
  shotUpdates: DirectorShotPatch[];
  confirmedShotIds: Set<string>;
  strippedConfirmedClipIds: string[];
}): DirectorConstraintCheck[] {
  const checks: DirectorConstraintCheck[] = [];
  const req = params.userRequest;

  // 1) 女主保护校验
  if (/女主.{0,8}(不变|不要改|不修改|保持不变|不要动)|保留.{0,6}女主/.test(req)) {
    const femaleChars = params.graph.characters.filter(
      (c) => /女主|女性|女孩|女子/.test(`${c.role} ${c.name}`) || /FEMALE/i.test(c.characterId),
    );
    const touchedFemale = params.characterUpdates.filter((u) =>
      femaleChars.some((fc) => fc.characterId === u.characterId),
    );
    checks.push({
      constraint: '女主保持不变',
      passed: touchedFemale.length === 0,
      detail:
        touchedFemale.length === 0
          ? `已验证：女主档案（${femaleChars.map((c) => c.characterId).join('、') || '女主'}）未被修改`
          : `警告：女主档案 ${touchedFemale.map((c) => c.characterId).join('、')} 出现了改动`,
    });
  }

  // 2) 对白保护校验
  if (/对白.{0,8}(不变|不要改|保持不变|不要动)|台词.{0,8}(不变|不要改|保持不变|不要动)/.test(req)) {
    const changedDialogueClips: string[] = [];
    for (const su of params.shotUpdates) {
      const orig = params.item.shots.find((s) => (s.clipId || s.shotId) === su.clipId);
      if (orig && su.dialogue !== undefined && su.dialogue.trim() !== (orig.dialogue || '').trim()) {
        changedDialogueClips.push(su.clipId);
      }
    }
    checks.push({
      constraint: '原对白保持不变',
      passed: changedDialogueClips.length === 0,
      detail:
        changedDialogueClips.length === 0
          ? '已验证：所有受影响镜头对白与原作品逐字一致'
          : `警告：检测到对白变动（${changedDialogueClips.join('、')}）`,
    });
  }

  // 3) 场景保护校验
  if (/场景.{0,8}(不变|不要改|保持不变|不要动|不要改变)/.test(req)) {
    checks.push({
      constraint: '原场景保持不变',
      passed: params.sceneUpdates.length === 0,
      detail:
        params.sceneUpdates.length === 0
          ? '已验证：所有场景设定未被修改'
          : `警告：检测到 ${params.sceneUpdates.length} 个场景被修改`,
    });
  }

  // 4) 仅影响目标角色出现镜头校验（最小化修改）
  if (/男主/.test(req) && /其他.{0,8}(不变|不要动|保持不变)|只改男主|女主.{0,6}(不变|不要改)/.test(req)) {
    const maleChars = params.graph.characters.filter(
      (c) => /男主|男性|男孩|男子/.test(`${c.role} ${c.name}`) || /MALE/i.test(c.characterId),
    );
    const maleClips = new Set(maleChars.flatMap((c) => c.appearingClipIds));
    if (maleClips.size > 0) {
      const touchedSet = new Set(params.shotUpdates.map((s) => s.clipId));
      const missingClips = [...maleClips].filter(
        (cid) => !touchedSet.has(cid) && !params.confirmedShotIds.has(cid),
      );
      const extraClips = [...touchedSet].filter((cid) => !maleClips.has(cid));
      checks.push({
        constraint: '精准定位男主关联镜头且不误改无关镜头',
        passed: missingClips.length === 0 && extraClips.length === 0,
        detail:
          missingClips.length === 0 && extraClips.length === 0
            ? `已验证：精准命中男主全部出场镜头（${[...maleClips].join('、')}），未触碰任何无关镜头`
            : `命中情况：期望=${[...maleClips].join('、')}｜实际=${[...touchedSet].join('、')}${
                missingClips.length ? `｜遗漏=${missingClips.join('、')}` : ''
              }${extraClips.length ? `｜多余=${extraClips.join('、')}` : ''}`,
      });
    }
  }

  // 5) 已确认锁定镜头保护校验
  if (params.confirmedShotIds.size > 0) {
    checks.push({
      constraint: '已确认锁定镜头保护',
      passed: true,
      detail:
        params.strippedConfirmedClipIds.length > 0
          ? `系统已自动拦截对锁定镜头的改动：${params.strippedConfirmedClipIds.join('、')}`
          : `已保护 ${params.confirmedShotIds.size} 个锁定镜头不被改动`,
    });
  }

  return checks;
}

/**
 * 核心能力：原作品理解 → 修改意图识别 → 修改范围分析 → 关联内容同步 → Diff 预览（落盘待确认草案，绝不提前改正式作品）
 */
export async function proposeDirectorAdaptation(
  activeRoot: string,
  params: {
    item: ReverseLabItem;
    userRequest: string;
    ensureGraph?: () => Promise<ReverseDirectorGraph>;
  },
): Promise<{
  proposal: ReverseAdaptationProposal;
  workspaceContext: DirectorWorkspaceContextFile;
}> {
  const { item } = params;
  const userRequest = String(params.userRequest || '').trim();
  if (!userRequest) {
    throw new Error('请输入你想修改的具体要求（例如：把男主改成四十岁的中年男人，穿现代工装，其他保持不变）');
  }

  // 1) 确保原作品理解图谱已就绪（基于当前作品真实资料，绝不凭空发挥）
  const graph: ReverseDirectorGraph =
    item.directorGraph ||
    (params.ensureGraph
      ? await params.ensureGraph()
      : (await extractDirectorUnderstandingGraph(activeRoot, item)).graph);

  // 2) 严格隔离的本作品工作空间对话记忆（只读本作品自己的 chatHistory）
  const workspaceCtx = loadDirectorWorkspaceContext(activeRoot, item.id);
  const recentChat = workspaceCtx.chatHistory.slice(-10);

  // 3) 匹配全局通用技能（区域 A 默认只读技能 + 区域 B 已启用学习技能），与本作品事实严格分区
  const { selectedSkills, methodologyPromptBlock } = selectSkillsForDirectorTask(activeRoot, {
    currentItemId: item.id,
    userRequest,
    styleTag: item.styleTag,
    incrementUsage: true,
  });

  const confirmedSet = new Set<string>(item.confirmedShotIds || []);

  // 4) 组织完整、隔离的当前作品事实上下文
  const graphContextBlock = [
    `【当前作品唯一事实依据（reverseItemId=${item.id} · 标题：《${item.title}》 · 当前版本 v${item.currentVersionNumber || 1}）】`,
    `⚠️ 严禁混入任何其他作品的人物、场景、剧情或对白！无法从下方材料确认的内容不得编造，须放入 unverifiedQuestions。`,
    ``,
    `## 1. 原作品故事理解`,
    `故事概括：${graph.story.premise}`,
    `背景：${graph.story.background}`,
    `起因→发展→冲突→结果：${graph.story.cause} → ${graph.story.development} → ${graph.story.conflict} → ${graph.story.result}`,
    `人物关系：${graph.story.characterRelationsSummary}`,
    `悬念反转：${graph.story.suspenseAndTwists}`,
    `情绪曲线：${graph.story.emotionArc}`,
    `开头钩子原因：${graph.story.openingHookReason}`,
    `结尾留存原因：${graph.story.endingRetentionReason}`,
    ``,
    `## 2. 人物档案与镜头映射（人物 → 视觉资料 → 参考图 → 相关镜头）`,
    ...graph.characters.map(
      (c) =>
        `- [${c.characterId}] ${c.name}（${c.role}）｜出场镜头：[${c.appearingClipIds.join(', ')}]
  外貌：${c.appearance}｜年龄感：${c.ageFeel}｜发型：${c.hairstyle}｜服装：${c.costume}｜体型：${c.bodyFeatures}
  性格：${c.personality}｜动机：${c.motivation}｜关系：${c.relationships}
  视觉资料：${c.visualProfile}
  角色参考图提示词：${c.referenceImagePrompt}`,
    ),
    ``,
    `## 3. 场景档案与镜头映射（场景 → 空间道具 → 相关镜头）`,
    ...graph.scenes.map(
      (s) =>
        `- [${s.sceneId}] ${s.name}（${s.sceneType}）｜出现镜头：[${s.appearingClipIds.join(', ')}]
  时间环境：${s.timeAndEnvironment}｜布局：${s.spatialLayout}｜人物位置：${s.characterPositions}｜道具：${s.keyProps.join('、')}
  场景提示词：${s.scenePrompt}`,
    ),
    ``,
    `## 4. 逐镜头完整生产内容（共 ${item.shots.length} 段）`,
    ...item.shots.map((shot, idx) => {
      const clipId = shot.clipId || `CLIP_${String(idx + 1).padStart(2, '0')}`;
      const link = graph.shotLinks.find((l) => l.clipId === clipId);
      const locked = confirmedSet.has(clipId) ? '【已确认锁定·严禁修改】' : '【可按需修改】';
      return `--- [${clipId}] ${shot.shotId} ${locked} | 时长=${shot.generateDurationSec || 5}s | 画幅=${shot.aspectRatio || '16:9'} | 模式=${shot.generationMode || 'single_shot'} ---
关联人物：[${link?.characterIds.join(', ') || '无'}]｜关联场景：${link?.sceneId || '无'}｜参考图：${link?.needsReferenceImage ? '需要' : '无需'}
景别/运镜/光影：${shot.cameraAndLight || ''}
画面描述：${shot.sceneDescription || ''}
人物与场景要求：${shot.characterAndSceneReq || ''}
对白/字幕：${shot.dialogue || '无'}
声音/音效：${shot.audioAndSfx || ''}
前后衔接：${shot.continuityNote || ''}
当前图片提示词（静态）：${shot.imagePrompt || ''}
当前视频提示词（动态）：${shot.videoPrompt || ''}`;
    }),
    ``,
    recentChat.length > 0
      ? `## 5. 本作品近期对话记录（仅属于 ${item.id}）\n${recentChat
          .map((m) => `${m.role === 'user' ? '用户' : 'AI 导演'}：${m.text}`)
          .join('\n')}`
      : `## 5. 本作品近期对话记录\n（首轮对话）`,
  ].join('\n');

  const systemInstruction = `你是 AIstudio 爆款反推工作台的【AI 改编导演】。
你不是聊天机器人，也不是每次都重写整个故事的生成器。你是一个精准、克制、懂因果与视听连续性的专业影视改编导演。

【核心工作铁律（必须 100% 遵守）】
1. **最小化精准修改，严禁擅自重创整个故事！**
   - 仔细拆解用户的「修改对象与具体要求」以及「明确保留约束」（例如：女主不变、剧情不变、场景不变、对白不变）。
   - 未受影响的人物绝对不要放入 characterUpdates！
   - 未受影响的场景绝对不要放入 sceneUpdates！
   - 未受影响的镜头绝对不要放入 shotUpdates！（例如：用户只改男主外貌和服装，那么只有男主实际出现的镜头才放进 shotUpdates；仅女主出现的镜头、纯黑屏字幕卡绝不允许放入 shotUpdates！）
2. **沿着影响链路做全链路同步**：
   - 人物变更 → 同步更新该人物的 appearance/ageFeel/costume/visualProfile/referenceImagePrompt → 找出该人物 appearingClipIds 中的全部未锁定镜头 → 逐一同步这些镜头的 sceneDescription、characterAndSceneReq、静态 imagePrompt、动态 videoPrompt、copyReadyPrompt；同时检查人物互动描述是否需要微调（若无需调整请在 interactionChecks 中明确说明）。
   - 场景变更 → 同步更新场景资料与 scenePrompt → 同步该场景 appearingClipIds 中所有相关镜头。
   - 若用户要求「对白保持不变」，所有 shotUpdates 中的 dialogue 必须与原镜头逐字 100% 一致，连标点都不许擅改！
   - 若用户要求「女主不变」，任何涉及女主的描述、服装、外貌、台词、动作在跨镜同步时都必须原封不动保留！
3. **严格区分「图片提示词」与「视频提示词」，并可直接复制到豆包/即梦使用**：
   - imagePrompt（静态首帧图）：只写人物长相年龄、服装、姿态、场景、构图、光线、画面风格（绝不写“0-3秒切镜”等视频时间轴指令）。
   - videoPrompt（动态视频）：写人物动作、表情变化、人物互动、镜头运动、画面变化、对白、声音和情绪。
   - needsReferenceImage：重要人物与连续剧情镜头设为 true；简单环境空镜/黑屏卡设为 false，并在 referenceImageReason 中说明原因。
4. **严禁越界修改已锁定镜头**：标有【已确认锁定·严禁修改】的镜头绝不放入 shotUpdates。
5. **诚实标注不确定项**：上下文未说明的细节放入 unverifiedQuestions，不得编造。
6. **事实与方法严格分离**：全局技能库仅提供导演方法论，严禁将任何其他作品的人物、场景或剧情混入当前作品（reverseItemId=${item.id}）！
7. 严格输出纯 JSON 对象，不要包含 markdown 代码围栏。`;

  const prompt = `${graphContextBlock}

${methodologyPromptBlock}

=== 用户最新修改要求（仅针对作品 ${item.id}） ===
${userRequest}

请输出严格符合以下结构的纯 JSON 修改提案：
{
  "reply": "用清晰简洁的导演语言总结：你识别到了什么修改意图、会影响哪些人物/镜头、保留了哪些内容未动，请用户审阅下方 Diff 后确认应用。",
  "intentAnalysis": {
    "summary": "1句话总结用户的精准修改意图",
    "editScope": "character_visual_sync | scene_sync | single_shot | multi_shot | ending_only | hook_only | dialogue_only | story_adapt | chat_only",
    "targetEntities": ["被修改的对象（如：男主 CHAR_MALE_LEAD）"],
    "requestedChanges": ["具体变更点1", "具体变更点2"],
    "preservedConstraints": ["必须保持不变的约束1", "约束2"],
    "unverifiedQuestions": ["若有无法确认的细节写在这里，无则空数组"]
  },
  "impactPlan": {
    "affectedCharacterIds": ["真正受影响的 characterId，如 CHAR_MALE_LEAD"],
    "affectedSceneIds": ["真正受影响的 sceneId，无则空数组"],
    "affectedClipIds": ["真正受影响的 clipId，如 CLIP_01, CLIP_03, CLIP_04"],
    "unaffectedEntities": ["明确列出保持原样未动的实体与镜头（如：女主 CHAR_FEMALE_LEAD、雪夜出租车与暖光厨房场景、CLIP_02、EDITOR_BLACK、CLIP_05）"],
    "impactChain": ["人物(CHAR_MALE_LEAD) → 视觉资料 → 角色参考图提示词 → 关联镜头(CLIP_01/CLIP_03/CLIP_04) → 静态图片提示词 → 动态视频提示词"],
    "interactionChecks": ["逐条说明男女主互动描述是否需要调整及原因"],
    "sideEffectExplanations": ["若某项修改确实连带影响其他内容，在此解释原因；无则写无连带剧情改动"]
  },
  "characterUpdates": [
    {
      "characterId": "必须是上方已有的 characterId",
      "appearance": "更新后的外貌描述",
      "ageFeel": "更新后的年龄感",
      "hairstyle": "更新后的发型（无变化可沿用原值）",
      "costume": "更新后的服装",
      "bodyFeatures": "更新后的体型气质",
      "consistencyNotes": "更新后的跨镜头一致性锚点",
      "visualProfile": "更新后的完整角色视觉资料",
      "referenceImagePrompt": "更新后可直接生图的角色定妆参考图静态提示词"
    }
  ],
  "sceneUpdates": [],
  "creativeBriefPatch": null 或 {
    "protagonistAndCast": "仅同步变更的人物设定描述，未改字段不要放进来"
  },
  "shotUpdates": [
    {
      "clipId": "必须严格填原 clipId（仅放真正受影响的未锁定镜头！）",
      "sceneDescription": "同步更新后的画面描述（保留未改人物、场景与剧情动作）",
      "characterAndSceneReq": "同步更新后的人物服化道与场景锚点",
      "imagePrompt": "严格静态首帧图片提示词（含更新后的人物长相年龄、服装、姿态、场景、构图、光线、画风）",
      "videoPrompt": "严格动态视频提示词（含人物动作、表情变化、互动、运镜、画面变化、对白、声音情绪）",
      "dialogue": "若用户要求对白不变，必须原字照抄原镜头 dialogue！",
      "audioAndSfx": "仅在声音需要修改时填写完整内容；若无需修改请直接省略该字段，严禁填写「与原镜头一致」「保持不变」等占位语",
      "continuityNote": "仅在连续性需要修改时填写完整内容；若无需修改请直接省略该字段",
      "needsReferenceImage": true,
      "referenceImageReason": "需绑定更新后的角色与首帧参考图以保持跨镜头一致"
    }
  ],
  "followUps": ["2-3个下一步可继续微调的建议"]
}`;

  const aiRes = await callStudioTextAI({
    activeRoot,
    systemInstruction,
    prompt,
    jsonMode: true,
  });

  const parsed = JSON.parse(aiRes.text || '{}') as {
    reply?: string;
    intentAnalysis?: Partial<ReverseAdaptationProposal['intentAnalysis']>;
    impactPlan?: Partial<ReverseAdaptationProposal['impactPlan']>;
    characterUpdates?: DirectorCharacterPatch[];
    sceneUpdates?: DirectorScenePatch[];
    creativeBriefPatch?: Partial<ReverseCreativeBrief> | null;
    shotUpdates?: DirectorShotPatch[];
    followUps?: string[];
  };

  // 严格过滤有效实体更新（绝不允许捏造不存在的 characterId/sceneId/clipId）
  const validCharIds = new Set(graph.characters.map((c) => c.characterId));
  const validSceneIds = new Set(graph.scenes.map((s) => s.sceneId));
  const validShotMap = new Map<string, ReverseShotItem>();
  item.shots.forEach((s, idx) => {
    const cid = s.clipId || `CLIP_${String(idx + 1).padStart(2, '0')}`;
    validShotMap.set(cid, s);
  });

  const stripUnchangedPlaceholder = (val?: string): string | undefined => {
    const trimmed = String(val || '').trim();
    if (!trimmed) return undefined;
    if (/^(与原镜头一致|同原镜头|保持不变|维持原样|同上|无变化|不变|未改动|与原版一致)[。！!.]?$/.test(trimmed)) {
      return undefined;
    }
    return trimmed;
  };

  const characterUpdates: DirectorCharacterPatch[] = (Array.isArray(parsed.characterUpdates) ? parsed.characterUpdates : [])
    .filter((u) => u && typeof u.characterId === 'string' && validCharIds.has(u.characterId));

  const sceneUpdates: DirectorScenePatch[] = (Array.isArray(parsed.sceneUpdates) ? parsed.sceneUpdates : [])
    .filter((u) => u && typeof u.sceneId === 'string' && validSceneIds.has(u.sceneId));

  const preserveDialogueRequested = /对白.{0,8}(不变|不要改|保持不变|不要动)|台词.{0,8}(不变|不要改|保持不变|不要动)/.test(userRequest);
  const strippedConfirmedClipIds: string[] = [];
  const shotUpdates: DirectorShotPatch[] = [];

  for (const rawShot of Array.isArray(parsed.shotUpdates) ? parsed.shotUpdates : []) {
    if (!rawShot || typeof rawShot.clipId !== 'string') continue;
    const origShot = validShotMap.get(rawShot.clipId);
    if (!origShot) continue;
    if (confirmedSet.has(rawShot.clipId)) {
      strippedConfirmedClipIds.push(rawShot.clipId);
      continue;
    }
    const origLink = graph.shotLinks.find((l) => l.clipId === rawShot.clipId);
    const needsRef =
      typeof rawShot.needsReferenceImage === 'boolean'
        ? rawShot.needsReferenceImage
        : origLink?.needsReferenceImage ?? origShot.generationMode !== 'editor_title_card';
    const refReason =
      String(rawShot.referenceImageReason || '').trim() ||
      origLink?.referenceImageReason ||
      (needsRef ? '连续人物剧情镜头，建议绑定角色/首帧参考图' : '空镜或字幕卡，无需参考图');

    // 若用户要求对白不变，强制与原对白对齐检查（仍保留真实检测结果；若模型微调标点则以原对白锁定）
    const normalizedPatch: DirectorShotPatch = {
      clipId: rawShot.clipId,
      shotId: origShot.shotId,
      sceneDescription: stripUnchangedPlaceholder(rawShot.sceneDescription),
      characterAndSceneReq: stripUnchangedPlaceholder(rawShot.characterAndSceneReq),
      imagePrompt: stripUnchangedPlaceholder(rawShot.imagePrompt),
      videoPrompt: stripUnchangedPlaceholder(rawShot.videoPrompt),
      dialogue:
        preserveDialogueRequested
          ? origShot.dialogue
          : rawShot.dialogue !== undefined
            ? stripUnchangedPlaceholder(String(rawShot.dialogue)) ?? origShot.dialogue
            : origShot.dialogue,
      audioAndSfx: stripUnchangedPlaceholder(rawShot.audioAndSfx),
      continuityNote: stripUnchangedPlaceholder(rawShot.continuityNote),
      cameraAndLight: stripUnchangedPlaceholder(rawShot.cameraAndLight),
      needsReferenceImage: needsRef,
      referenceImageReason: refReason,
    };
    normalizedPatch.copyReadyPrompt = buildCopyReadyPromptFromShot(origShot, normalizedPatch, needsRef, refReason);
    shotUpdates.push(normalizedPatch);
  }

  // 5) 后端确定性计算全部字段级 Before / After Diff
  const diffs: DirectorEntityDiff[] = [];

  for (const cu of characterUpdates) {
    const orig = graph.characters.find((c) => c.characterId === cu.characterId);
    if (!orig) continue;
    const fDiffs = computeFieldDiffs(orig as unknown as Record<string, unknown>, cu as unknown as Record<string, unknown>, [
      ['ageFeel', '年龄感'],
      ['appearance', '外貌特征'],
      ['hairstyle', '发型'],
      ['costume', '服装'],
      ['bodyFeatures', '体型气质'],
      ['personality', '性格'],
      ['visualProfile', '角色视觉资料'],
      ['referenceImagePrompt', '角色参考图提示词'],
      ['consistencyNotes', '一致性锚点'],
    ]);
    if (fDiffs.length > 0) {
      diffs.push({
        entityType: 'character',
        entityId: orig.characterId,
        entityLabel: `人物 · ${orig.name}（${orig.role}）`,
        fields: fDiffs,
      });
    }
  }

  for (const su of sceneUpdates) {
    const orig = graph.scenes.find((s) => s.sceneId === su.sceneId);
    if (!orig) continue;
    const fDiffs = computeFieldDiffs(orig as unknown as Record<string, unknown>, su as unknown as Record<string, unknown>, [
      ['timeAndEnvironment', '时间与环境'],
      ['spatialLayout', '空间布局'],
      ['characterPositions', '人物位置'],
      ['keyProps', '关键道具'],
      ['scenePrompt', '场景提示词'],
    ]);
    if (fDiffs.length > 0) {
      diffs.push({
        entityType: 'scene',
        entityId: orig.sceneId,
        entityLabel: `场景 · ${orig.name}`,
        fields: fDiffs,
      });
    }
  }

  const creativeBriefPatch =
    parsed.creativeBriefPatch && typeof parsed.creativeBriefPatch === 'object' ? parsed.creativeBriefPatch : null;
  if (creativeBriefPatch && item.creativeBrief) {
    const fDiffs = computeFieldDiffs(
      item.creativeBrief as unknown as Record<string, unknown>,
      creativeBriefPatch as unknown as Record<string, unknown>,
      [
        ['adaptedTitle', '作品标题'],
        ['corePremise', '故事核心'],
        ['protagonistAndCast', '主要人物设定'],
        ['settingBackground', '场景背景'],
        ['coreConflict', '核心冲突'],
        ['twistAndEnding', '反转与结尾'],
        ['visualStyle', '视觉风格'],
      ],
    );
    if (fDiffs.length > 0) {
      diffs.push({
        entityType: 'brief',
        entityId: 'CREATIVE_BRIEF',
        entityLabel: '作品创作简报',
        fields: fDiffs,
      });
    }
  }

  for (const sp of shotUpdates) {
    const orig = validShotMap.get(sp.clipId);
    if (!orig) continue;
    const fDiffs = computeFieldDiffs(orig as unknown as Record<string, unknown>, sp as unknown as Record<string, unknown>, [
      ['sceneDescription', '画面描述'],
      ['characterAndSceneReq', '人物与场景锚点'],
      ['imagePrompt', '静态图片提示词（生首帧）'],
      ['videoPrompt', '动态视频提示词（生视频）'],
      ['dialogue', '对白/字幕'],
      ['audioAndSfx', '声音设计'],
      ['continuityNote', '前后连续性'],
      ['copyReadyPrompt', '豆包/即梦直出提示词'],
    ]);
    if (fDiffs.length > 0) {
      diffs.push({
        entityType: 'shot',
        entityId: sp.clipId,
        entityLabel: `镜头 · ${sp.clipId}（${orig.shotId}）`,
        fields: fDiffs,
      });
    }
  }

  // 6) 运行机械保留约束审计
  const constraintAudit = runConstraintPreservationAudit({
    userRequest,
    item,
    graph,
    characterUpdates,
    sceneUpdates,
    shotUpdates,
    confirmedShotIds: confirmedSet,
    strippedConfirmedClipIds,
  });

  const now = new Date().toISOString();
  const proposalId = `prop_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

  const proposal: ReverseAdaptationProposal = {
    proposalId,
    itemId: item.id,
    itemTitle: item.title,
    baseVersionNumber: item.currentVersionNumber || 1,
    status: 'pending',
    createdAt: now,
    userRequest,
    reply:
      String(parsed.reply || '').trim() ||
      `已分析你的修改要求并生成待确认草案（涉及 ${characterUpdates.length} 个人物、${sceneUpdates.length} 个场景、${shotUpdates.length} 个镜头）。请核对修改前后 Diff，确认后再应用到正式作品。`,
    engine: aiRes.engine,
    intentAnalysis: {
      summary: String(parsed.intentAnalysis?.summary || userRequest).trim(),
      editScope: String(parsed.intentAnalysis?.editScope || (shotUpdates.length > 0 ? 'multi_shot' : 'chat_only')).trim(),
      targetEntities: Array.isArray(parsed.intentAnalysis?.targetEntities) ? parsed.intentAnalysis!.targetEntities : [],
      requestedChanges: Array.isArray(parsed.intentAnalysis?.requestedChanges)
        ? parsed.intentAnalysis!.requestedChanges
        : [userRequest],
      preservedConstraints: Array.isArray(parsed.intentAnalysis?.preservedConstraints)
        ? parsed.intentAnalysis!.preservedConstraints
        : [],
      unverifiedQuestions: Array.isArray(parsed.intentAnalysis?.unverifiedQuestions)
        ? parsed.intentAnalysis!.unverifiedQuestions
        : [],
    },
    impactPlan: {
      affectedCharacterIds: characterUpdates.map((c) => c.characterId),
      affectedSceneIds: sceneUpdates.map((s) => s.sceneId),
      affectedClipIds: shotUpdates.map((s) => s.clipId),
      unaffectedEntities: Array.isArray(parsed.impactPlan?.unaffectedEntities) ? parsed.impactPlan!.unaffectedEntities : [],
      impactChain: Array.isArray(parsed.impactPlan?.impactChain) ? parsed.impactPlan!.impactChain : [],
      interactionChecks: Array.isArray(parsed.impactPlan?.interactionChecks) ? parsed.impactPlan!.interactionChecks : [],
      sideEffectExplanations: Array.isArray(parsed.impactPlan?.sideEffectExplanations)
        ? parsed.impactPlan!.sideEffectExplanations
        : [],
    },
    characterUpdates,
    sceneUpdates,
    creativeBriefPatch,
    shotUpdates,
    diffs,
    constraintAudit,
    contextAudit: {
      itemId: item.id,
      itemTitle: item.title,
      baseVersionNumber: item.currentVersionNumber || 1,
      includedStoryUnderstanding: true,
      includedCharacterIds: graph.characters.map((c) => c.characterId),
      includedSceneIds: graph.scenes.map((s) => s.sceneId),
      includedClipIds: item.shots.map((s, idx) => s.clipId || `CLIP_${String(idx + 1).padStart(2, '0')}`),
      includedObservedFactsCount: item.deepAnalysis?.observedFacts?.length || 0,
      includedChatTurns: recentChat.length,
      otherItemIdsIncluded: [],
      skillsUsed: selectedSkills,
    },
    skillsUsed: selectedSkills,
    followUps: Array.isArray(parsed.followUps)
      ? parsed.followUps.slice(0, 3)
      : ['把结尾改得更有悬念', '仅微调第一个镜头的运镜与光影', '查看修改前后 Diff 并确认应用'],
  };

  // 7) 仅落盘到 proposals/ 与 director_context.json，绝对不触碰 analysis.json！
  saveProposalToItemDir(activeRoot, proposal);

  workspaceCtx.chatHistory.push({
    id: `dmsg_u_${Date.now().toString(36)}`,
    role: 'user',
    text: userRequest,
    createdAt: now,
  });
  workspaceCtx.chatHistory.push({
    id: `dmsg_a_${(Date.now() + 1).toString(36)}`,
    role: 'assistant',
    text: proposal.reply,
    createdAt: now,
    proposalId: proposal.proposalId,
    affectedShotIds: proposal.impactPlan.affectedClipIds,
    followUps: proposal.followUps,
  });
  workspaceCtx.chatHistory = workspaceCtx.chatHistory.slice(-60);
  workspaceCtx.operations.unshift({
    operationId: `op_${Date.now().toString(36)}`,
    itemId: item.id,
    type: 'propose_adaptation',
    summary: `生成改编草案 ${proposal.proposalId}：${proposal.intentAnalysis.summary}`,
    proposalId: proposal.proposalId,
    engine: aiRes.engine,
    skillsUsed: selectedSkills,
    createdAt: now,
  });
  workspaceCtx.operations = workspaceCtx.operations.slice(0, 100);
  saveDirectorWorkspaceContext(activeRoot, workspaceCtx);

  return { proposal, workspaceContext: workspaceCtx };
}

export function recordDirectorOperation(
  activeRoot: string,
  entry: Omit<DirectorOperationLogEntry, 'operationId' | 'createdAt'>,
): DirectorWorkspaceContextFile {
  const ctx = loadDirectorWorkspaceContext(activeRoot, entry.itemId);
  ctx.operations.unshift({
    ...entry,
    operationId: `op_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
    createdAt: new Date().toISOString(),
  });
  ctx.operations = ctx.operations.slice(0, 100);
  saveDirectorWorkspaceContext(activeRoot, ctx);
  return ctx;
}
