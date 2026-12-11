/**
 * P0-B · 导演理解（剧情 / 语境 / 语调），严格区分「看到的」「听到的」「推断的」。
 *
 * 真实约束（写死在 prompt 与校验里）：
 * - 必须读取给定关键帧文件；每条结论必须引用 frame 相对路径 + 原始 shotId + ASR id；
 * - ASR 只能证明文字，不能证明词级时间戳；语调只能引用我们给出的响度/基频信号；
 * - 没有证据的一律 UNKNOWN / NEEDS_REVIEW，禁止把推测写成事实。
 */

import fs from 'node:fs';
import path from 'node:path';

import type {
  AudioEvidence,
  BeatUnderstanding,
  P0bShot,
  SceneRecord,
  ShotStructure,
  UnderstandingResult,
} from './types.ts';

export type TextGenerator = (prompt: string) => Promise<{ text: string; engine: string }>;

export interface UnderstandingBlock {
  blockId: string;
  startSec: number;
  endSec: number;
  shotIds: string[];
  frames: string[];
}

/** 按真实镜头边界把全片切成 4–8 个语义区块，保证理解结果能落回原片时间轴。 */
export function buildBlocks(structure: ShotStructure, count: number, maxFramesPerBlock = 4): UnderstandingBlock[] {
  const shots = structure.shots;
  const n = Math.max(4, Math.min(8, count));
  const total = structure.durationSec;
  const blocks: UnderstandingBlock[] = [];
  for (let i = 0; i < n; i++) {
    const targetStart = (total * i) / n;
    const targetEnd = (total * (i + 1)) / n;
    const startSec = i === 0 ? 0 : shots.reduce((best, s) => (Math.abs(s.startSec - targetStart) < Math.abs(best - targetStart) ? s.startSec : best), shots[0].startSec);
    const endSec = i === n - 1 ? total : shots.reduce((best, s) => (Math.abs(s.endSec - targetEnd) < Math.abs(best - targetEnd) ? s.endSec : best), shots[shots.length - 1].endSec);
    const inBlock = shots.filter((s) => s.endSec > startSec + 0.01 && s.startSec < endSec - 0.01);
    const frames = inBlock
      .flatMap((s) => s.keyframeRels)
      .slice(0, maxFramesPerBlock);
    blocks.push({
      blockId: `B${String(i + 1).padStart(2, '0')}`,
      startSec: Math.round(startSec * 1000) / 1000,
      endSec: Math.round(endSec * 1000) / 1000,
      shotIds: inBlock.map((s) => s.shotId),
      frames,
    });
  }
  return blocks;
}

function shotLine(s: P0bShot): string {
  const frames = s.keyframeRels.length ? s.keyframeRels[0] : '';
  return `${s.shotId} ${s.startSec.toFixed(2)}-${s.endSec.toFixed(2)}s (${s.durationSec.toFixed(2)}s)${frames ? ` frame=${frames}` : ''}`;
}

function prosodyLine(shotId: string, audio: AudioEvidence): string {
  const p = audio.prosody.shots.find((x) => x.shotId === shotId);
  if (!p) return '';
  return `${shotId}: RMS ${p.rmsDb}dB / 静音比 ${p.silenceRatio} / F0 ${p.f0MedianHz ?? 'NA'}Hz(σ${p.f0StdHz ?? 'NA'}) / 语速 ${p.speechRate ?? 'NA'} 字/秒`;
}

export function buildUnderstandingPrompt(params: {
  structure: ShotStructure;
  scenes: SceneRecord[];
  audio: AudioEvidence;
  blocks: UnderstandingBlock[];
  sampleId: string;
}): string {
  const { structure, scenes, audio, blocks, sampleId } = params;
  const shotTable = structure.shots
    .filter((s) => !blocks.length || blocks.some((b) => b.shotIds.includes(s.shotId)))
    .slice(0, 60)
    .map(shotLine)
    .join('\n');
  const asrTable = audio.asr.segments.map((s) => `${s.id} ${s.startSec.toFixed(2)}-${s.endSec.toFixed(2)}s: ${s.text}`).join('\n');
  const prosodyTable = audio.prosody.shots
    .filter((p) => blocks.some((b) => b.shotIds.includes(p.shotId)))
    .slice(0, 60)
    .map((p) => prosodyLine(p.shotId, audio))
    .filter(Boolean)
    .join('\n');
  const sceneTable = scenes.map((s) => `${s.sceneId} ${s.startSec}-${s.endSec}s shots=${s.shotIds.join(',')} location=${s.location.value}`).join('\n');
  const blockTable = blocks
    .map((b) => `${b.blockId} ${b.startSec}-${b.endSec}s shots=${b.shotIds.join(',')}\n  frames: ${b.frames.join(' | ')}`)
    .join('\n');

  return `你是短片导演部的拉片分析员。下面是一部真实视频（${sampleId}，${structure.durationSec.toFixed(2)}s，${structure.width}×${structure.height}，${structure.fps}fps）。

【强制取证规则】
1. 你必须先用文件读取工具打开下面列出的关键帧图片，再回答。禁止只看文字描述臆测。
2. 每条结论都要能落到证据：frames 只能引用下面列出的 frame 路径（相对测试目录），shotIds 只能用真实镜头号，asrIds 只能用 ASR 编号。
3. 「台词字面含义」只能依据 ASR 文本；「语境实际含义」必须结合画面动作/关系，并说明推断依据。
4. 「语气/情绪」只能引用给出的响度 RMS、静音比、基频 F0（这是信号级证据）。若某区块没有 F0（如纯画面/纯音乐），toneEvidence 必须写 VISUAL_ONLY 或 NONE，不得声称听出了语气。
5. 识别反问/试探/威胁/讽刺/隐瞒时，必须写出判定线索（用词、动作、停顿、F0 变化）；不确定就写 unknown。
6. 看不清、听不清、关系不确定，一律写入 uncertainties；不要编人名（用「戴眼罩的白发男子」这类可复核外观描述，确有名牌/字幕再写名字）。

【真实镜头表】（时间/时长/关键帧）
${shotTable}

【场景初判（仅视觉指纹，不是语义结论）】
${sceneTable}

【真实 ASR（SenseVoice，时间戳来自音频切片边界，不是词级）】
${asrTable || '（无可用对白）'}

【真实信号级语调证据（RMS / 静音比 / F0）】
${prosodyTable || '（无可用信号）'}

【分析区块（必须逐块输出，时间必须与区块一致）】
${blockTable}

【输出】只输出纯 JSON，结构如下（不要 markdown 围栏）：
{
  "beats": [
    {
      "beatId": "B01",
      "startSec": 0,
      "endSec": 8.5,
      "whatHappens": "只写画面可见/ASR 可证的事件",
      "characters": [{"name":"外观代号或字幕名字","appearance":"发型/服装/年龄等可见特征","relation":"与谁是什么关系","relationEvidence":"哪一帧/哪句台词支撑","relationConfidence":0.0}],
      "goals": "人物当前想达成什么（有证据才写，否则 UNKNOWN",
      "conflict": "人物之间/人物与环境的具体冲突（没有写 NONE",
      "dialogueLiteral": "ASR 字面（引用 asrIds）",
      "dialogueInContext": "结合画面后的实际含义（说明依据）",
      "expressionType": "literal|rhetorical|probe|threat|sarcasm|concealment|unknown",
      "tone": "语气描述（必须能对上信号证据）",
      "emotion": "情绪描述",
      "toneTimeline": [{"startSec":0,"endSec":8.5,"tone":"...","emotion":"..."}],
      "evidence": {"shotIds":["S01"],"frameRels":["${sampleId}/shots/S01_mid.jpg"],"asrIds":["A01"]},
      "toneEvidence": "PROSODY_REAL|ASR_TEXT_ONLY|VISUAL_ONLY|NONE",
      "uncertainties": ["..."],
      "confidence": 0.0
    }
  ],
  "characterGraph": [{"from":"A","to":"B","relation":"父子/对手/陌生人","evidence":"frame 或 ASR 引用","confidence":0.0}],
  "globalNotes": ["整体叙事结构/转折/结尾的一句话判断，以及仍不能确认的点"]
}`;
}

export function extractJson(text: string): unknown | null {
  const cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
}

/** 校验模型引用是否真实存在；不合法引用一律剔除并降置信度。 */
export function validateBeats(
  raw: unknown,
  params: { structure: ShotStructure; audio: AudioEvidence; blocks: UnderstandingBlock[]; labDir: string },
): { beats: BeatUnderstanding[]; graph: UnderstandingResult['characterGraph']; notes: string[] } {
  const notes: string[] = [];
  const obj = raw as { beats?: unknown[]; characterGraph?: unknown[]; globalNotes?: unknown[] } | null;
  const shotIds = new Set(params.structure.shots.map((s) => s.shotId));
  const asrIds = new Set(params.audio.asr.segments.map((s) => s.id));
  const frameSet = new Set(params.structure.shots.flatMap((s) => s.keyframeRels));
  // 模型常把 `s1/shots/x.jpg` 省略成 `shots/x.jpg`：按唯一 basename 归一，仍只接受真实存在的帧
  const frameByBasename = new Map<string, string>();
  for (const rel of frameSet) {
    const base = rel.split('/').pop() as string;
    if (!frameByBasename.has(base)) frameByBasename.set(base, rel);
  }
  const normalizeFrame = (raw: string): string | null => {
    const f = raw.trim().replace(/^\.\//, '');
    if (frameSet.has(f)) return f;
    if (frameSet.has(`${params.structure.sampleId}/${f}`)) return `${params.structure.sampleId}/${f}`;
    const base = f.split('/').pop() || '';
    return frameByBasename.get(base) || null;
  };
  const beats: BeatUnderstanding[] = [];

  for (const item of Array.isArray(obj?.beats) ? obj!.beats! : []) {
    const b = item as Record<string, unknown>;
    const ev = (b.evidence || {}) as Record<string, unknown>;
    const citedShots = (Array.isArray(ev.shotIds) ? ev.shotIds : []).map(String).filter((id) => shotIds.has(id));
    const citedFrames = (Array.isArray(ev.frameRels) ? ev.frameRels : [])
      .map((f) => normalizeFrame(String(f)))
      .filter((f): f is string => Boolean(f));
    const citedAsr = (Array.isArray(ev.asrIds) ? ev.asrIds : []).map(String).filter((id) => asrIds.has(id));
    const block = params.blocks.find((x) => x.blockId === String(b.beatId));
    const startSec = Number(b.startSec);
    const endSec = Number(b.endSec);
    const validTime = Number.isFinite(startSec) && Number.isFinite(endSec) && endSec > startSec;
    if (!block) notes.push(`丢弃无法对应区块的 beat：${String(b.beatId)}`);
    if (!validTime) notes.push(`beat ${String(b.beatId)} 时间非法，已改用区块时间`);
    if (citedFrames.length === 0) notes.push(`beat ${String(b.beatId)} 未引用任何真实关键帧`);
    const charsRaw = Array.isArray(b.characters) ? b.characters : [];
    const characters = charsRaw.map((c) => {
      const x = c as Record<string, unknown>;
      return {
        name: String(x.name || 'UNKNOWN'),
        appearance: String(x.appearance || 'UNKNOWN'),
        relation: String(x.relation || 'UNKNOWN'),
        relationConfidence: Number.isFinite(Number(x.relationConfidence)) ? Number(x.relationConfidence) : 0.2,
        relationEvidence: String(x.relationEvidence || ''),
      };
    });
    const toneTimelineRaw = Array.isArray(b.toneTimeline) ? b.toneTimeline : [];
    const prosodyShots = params.audio.prosody.shots.filter((p) => (block?.shotIds || []).includes(p.shotId) && p.f0MedianHz !== null);
    const toneEvidence: BeatUnderstanding['toneEvidence'] =
      prosodyShots.length && citedAsr.length
        ? 'PROSODY_REAL'
        : citedAsr.length
          ? 'ASR_TEXT_ONLY'
          : citedFrames.length
            ? 'VISUAL_ONLY'
            : 'NONE';
    beats.push({
      beatId: block?.blockId || String(b.beatId),
      startSec: validTime ? startSec : block?.startSec || 0,
      endSec: validTime ? endSec : block?.endSec || 0,
      whatHappens: String(b.whatHappens || 'UNKNOWN'),
      characters,
      goals: String(b.goals || 'UNKNOWN'),
      conflict: String(b.conflict || 'NONE'),
      dialogueLiteral: String(b.dialogueLiteral || '无'),
      dialogueInContext: String(b.dialogueInContext || 'UNKNOWN'),
      expressionType: ['literal', 'rhetorical', 'probe', 'threat', 'sarcasm', 'concealment', 'unknown'].includes(String(b.expressionType))
        ? (b.expressionType as BeatUnderstanding['expressionType'])
        : 'unknown',
      tone: String(b.tone || 'UNKNOWN'),
      emotion: String(b.emotion || 'UNKNOWN'),
      toneTimeline: toneTimelineRaw.map((t) => {
        const x = t as Record<string, unknown>;
        return {
          startSec: Number(x.startSec) || 0,
          endSec: Number(x.endSec) || 0,
          tone: String(x.tone || 'UNKNOWN'),
          emotion: String(x.emotion || 'UNKNOWN'),
        };
      }),
      evidence: { shotIds: citedShots, frameRels: citedFrames, asrIds: citedAsr },
      uncertainties: Array.isArray(b.uncertainties) ? b.uncertainties.map(String) : [],
      toneEvidence,
      confidence: Math.max(0, Math.min(1, Number(b.confidence) || (citedFrames.length ? 0.5 : 0.2))),
    });
  }

  const graphRaw = Array.isArray(obj?.characterGraph) ? obj!.characterGraph! : [];
  const graph = graphRaw.map((g) => {
    const x = g as Record<string, unknown>;
    return {
      from: String(x.from || 'UNKNOWN'),
      to: String(x.to || 'UNKNOWN'),
      relation: String(x.relation || 'UNKNOWN'),
      evidence: String(x.evidence || ''),
      confidence: Number(x.confidence) || 0.2,
    };
  });
  if (Array.isArray(obj?.globalNotes)) notes.push(...obj!.globalNotes!.map(String));
  return { beats, graph, notes };
}

export async function runUnderstanding(params: {
  structure: ShotStructure;
  scenes: SceneRecord[];
  audio: AudioEvidence;
  labDir: string;
  generate: TextGenerator;
}): Promise<UnderstandingResult> {
  const blockCount = Math.min(8, Math.max(4, Math.round(params.structure.durationSec / 9)));
  const blocks = buildBlocks(params.structure, blockCount);
  const prompt = buildUnderstandingPrompt({ ...params, blocks, sampleId: params.structure.sampleId });
  fs.writeFileSync(path.join(params.labDir, 'understanding_prompt.txt'), prompt, 'utf8');
  fs.writeFileSync(path.join(params.labDir, 'understanding_blocks.json'), JSON.stringify(blocks, null, 2), 'utf8');

  let text = '';
  let engine = '';
  try {
    const res = await params.generate(prompt);
    text = res.text;
    engine = res.engine;
  } catch (err) {
    const result: UnderstandingResult = {
      sampleId: params.structure.sampleId,
      engine: 'BLOCKED',
      modality: 'text_only',
      status: 'BLOCKED',
      failureReason: err instanceof Error ? err.message : String(err),
      beats: [],
      characterGraph: [],
      globalNotes: [],
      createdAt: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(params.labDir, 'understanding.json'), JSON.stringify(result, null, 2), 'utf8');
    return result;
  }

  fs.writeFileSync(path.join(params.labDir, 'understanding_raw.txt'), text, 'utf8');
  const parsed = extractJson(text);
  if (!parsed) {
    const result: UnderstandingResult = {
      sampleId: params.structure.sampleId,
      engine,
      modality: 'text_only',
      status: 'BLOCKED',
      failureReason: '模型未返回可解析 JSON',
      beats: [],
      characterGraph: [],
      globalNotes: [],
      createdAt: new Date().toISOString(),
    };
    fs.writeFileSync(path.join(params.labDir, 'understanding.json'), JSON.stringify(result, null, 2), 'utf8');
    return result;
  }

  const { beats, graph, notes } = validateBeats(parsed, { ...params, blocks });
  const cited = beats.filter((b) => b.evidence.frameRels.length > 0).length;
  const status: UnderstandingResult['status'] =
    beats.length === 0 ? 'BLOCKED' : cited === beats.length ? 'COMPLETED' : cited > 0 ? 'PARTIAL' : 'BLOCKED';
  const result: UnderstandingResult = {
    sampleId: params.structure.sampleId,
    engine,
    modality: params.audio.asr.available && cited > 0 ? 'vision+asr' : cited > 0 ? 'vision_only' : 'text_only',
    status,
    failureReason: status === 'COMPLETED' ? undefined : `只有 ${cited}/${beats.length} 个 beat 引用了真实关键帧`,
    beats,
    characterGraph: graph,
    globalNotes: notes,
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(params.labDir, 'understanding.json'), JSON.stringify(result, null, 2), 'utf8');
  return result;
}
