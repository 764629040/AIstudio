/**
 * P0-B · 反推结果 → 可执行 ProductionPlan。
 *
 * 铁律：
 * - storyOrder（最终播放顺序）与 generationOrder（实际生产顺序）必须分开，禁止一个序号两用；
 * - 每个生成镜头都能回溯到原始 shotId / sceneId / beatId；
 * - 生产依赖必须是 DAG：发现环就报告，不能静默忽略；
 * - 缺人物/场景资产、缺验收标准时，plan.validation.pass=false 并写入 gaps；
 * - 本文件不调用任何生图/生视频 API，只产出可被 DirectorKernel 读取与校验的结构。
 */

import type {
  AssetRequirement,
  BeatUnderstanding,
  GenerationTask,
  P0bShot,
  PlannedShot,
  ProductionPlan,
  SceneRecord,
  ShotStructure,
  AudioEvidence,
  UnderstandingResult,
} from './types.ts';

export interface PlanInput {
  structure: ShotStructure;
  scenes: SceneRecord[];
  audio: AudioEvidence;
  understanding: UnderstandingResult | null;
  targetDurationSec?: number;
}

export interface BeatSegment {
  beatId: string;
  startSec: number;
  endSec: number;
  source: 'understanding' | 'scene_fallback';
  summary: string;
  characters: string[];
  emotion: string;
  tone: string;
  confidence: number;
  evidenceShotIds: string[];
  evidenceAsrIds: string[];
}

/** 把理解结果（或场景）规整成可切分的叙事段。 */
export function buildBeatSegments(input: PlanInput): BeatSegment[] {
  const { understanding, scenes, structure } = input;
  if (understanding?.status === 'COMPLETED' && understanding.beats.length) {
    return understanding.beats.map((b) => ({
      beatId: b.beatId,
      startSec: b.startSec,
      endSec: b.endSec,
      source: 'understanding' as const,
      summary: b.whatHappens,
      characters: b.characters.map((c) => c.name),
      emotion: b.emotion,
      tone: b.tone,
      confidence: b.confidence,
      evidenceShotIds: b.evidence.shotIds,
      evidenceAsrIds: b.evidence.asrIds,
    }));
  }
  return scenes.map((s) => ({
    beatId: `${s.sceneId}_BEAT`,
    startSec: s.startSec,
    endSec: s.endSec,
    source: 'scene_fallback' as const,
    summary: `${s.sceneId}：${s.shotIds.length} 镜（未获得语义理解，仅结构事实）`,
    characters: [],
    emotion: 'UNKNOWN',
    tone: 'UNKNOWN',
    confidence: 0.3,
    evidenceShotIds: s.shotIds,
    evidenceAsrIds: [],
  }));
}

function splitLongSegment(seg: BeatSegment, maxSec: number): BeatSegment[] {
  const dur = seg.endSec - seg.startSec;
  if (dur <= maxSec) return [seg];
  const n = Math.ceil(dur / maxSec);
  const out: BeatSegment[] = [];
  for (let i = 0; i < n; i++) {
    const start = seg.startSec + (dur * i) / n;
    const end = seg.startSec + (dur * (i + 1)) / n;
    out.push({
      ...seg,
      beatId: `${seg.beatId}_p${i + 1}`,
      startSec: Math.round(start * 1000) / 1000,
      endSec: Math.round(end * 1000) / 1000,
      summary: `${seg.summary}（分段 ${i + 1}/${n}）`,
    });
  }
  return out;
}

/** 选择叙事段：保留开场与结尾，中间按时间均匀取样，总数 5–10。 */
export function selectSegments(segments: BeatSegment[], maxCount = 10): BeatSegment[] {
  if (segments.length <= maxCount) return segments;
  const chosen = new Set<number>([0, segments.length - 1]);
  for (let i = 1; i < maxCount - 1; i++) chosen.add(Math.round((i * (segments.length - 1)) / (maxCount - 1)));
  return [...chosen].sort((a, b) => a - b).map((i) => segments[i]);
}

function asrTextInRange(audio: AudioEvidence, startSec: number, endSec: number): string {
  const lines = audio.asr.segments.filter((s) => s.endSec > startSec && s.startSec < endSec);
  if (!lines.length) return '无台词（纯画面/环境声）';
  return lines.map((l) => `${l.text}（ASR#${l.id} ${l.startSec.toFixed(1)}–${l.endSec.toFixed(1)}s）`).join(' / ');
}

function median(nums: number[]): number {
  if (!nums.length) return 0;
  const s = [...nums].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function shotsInRange(shots: P0bShot[], startSec: number, endSec: number): P0bShot[] {
  return shots.filter((s) => s.endSec > startSec + 0.01 && s.startSec < endSec - 0.01);
}

export function buildProductionPlan(input: PlanInput): ProductionPlan {
  const { structure, scenes, audio, understanding } = input;
  const shots = structure.shots;
  let segments = buildBeatSegments(input).flatMap((s) => splitLongSegment(s, 7));
  segments = selectSegments(segments, 10);

  const targetDuration = Math.round(
    input.targetDurationSec || Math.min(42, Math.max(18, structure.durationSec * 0.6)),
  );
  const rawDur = segments.map((s) => Math.max(2.5, Math.min(8, s.endSec - s.startSec)));
  const scale = targetDuration / rawDur.reduce((a, b) => a + b, 0);

  // 资产
  const characterNames = new Set<string>();
  for (const seg of segments) {
    for (const name of seg.characters) if (name && name !== 'UNKNOWN') characterNames.add(name);
  }
  if (!characterNames.size && understanding?.status === 'COMPLETED') {
    for (const b of understanding.beats) for (const c of b.characters) if (c.name && c.name !== 'UNKNOWN') characterNames.add(c.name);
  }
  const assets: AssetRequirement[] = [];
  const charAssetByName = new Map<string, string>();
  let cIdx = 0;
  for (const name of characterNames) {
    const assetId = `C${String(++cIdx).padStart(2, '0')}`;
    charAssetByName.set(name, assetId);
    assets.push({
      assetId,
      kind: 'character_ref',
      label: name,
      sourceRefs: shots.slice(0, 4).map((s) => s.keyframeRels[0]).filter(Boolean),
      required: true,
      notes: '人物参考资产必须先于任何含该人物的镜头生成',
    });
  }
  if (!assets.length) {
    assets.push({
      assetId: 'C01',
      kind: 'character_ref',
      label: '主角（身份待确认）',
      sourceRefs: shots.slice(0, 4).map((s) => s.keyframeRels[0]).filter(Boolean),
      required: true,
      notes: '未获得人物语义理解，先按原片关键帧锁定外观，需人工确认身份',
    });
  }
  const usedScenes = [...new Set(segments.flatMap((seg) => shotsInRange(shots, seg.startSec, seg.endSec).map((s) => s.sceneId)).filter(Boolean))] as string[];
  for (const sceneId of usedScenes) {
    assets.push({
      assetId: `${sceneId}_REF`,
      kind: 'scene_ref',
      label: `${sceneId} 场景参考`,
      sourceRefs: shots
        .filter((s) => s.sceneId === sceneId)
        .slice(0, 3)
        .map((s) => s.keyframeRels[0])
        .filter(Boolean),
      required: true,
      notes: '同一场景的所有生成镜头共用该场景参考，保证光线与空间连续',
    });
  }
  assets.push({
    assetId: 'STYLE_REF',
    kind: 'style_ref',
    label: '全片风格参考',
    sourceRefs: shots.slice(0, 2).map((s) => s.keyframeRels[0]).filter(Boolean),
    required: true,
    notes: '色调/质感基准，避免每个镜头各自跑偏',
  });

  // 生成镜头
  const storyShots: PlannedShot[] = [];
  const shotCharAssets = new Map<string, string[]>();
  segments.forEach((seg, idx) => {
    const dur = Math.round(rawDur[idx] * scale * 10) / 10;
    const srcShots = shotsInRange(shots, seg.startSec, seg.endSec);
    const srcScenes = [...new Set(srcShots.map((s) => s.sceneId).filter(Boolean))] as string[];
    const asrIds = audio.asr.segments.filter((a) => a.endSec > seg.startSec && a.startSec < seg.endSec).map((a) => a.id);
    const avgSourceShot = srcShots.length ? srcShots.reduce((s, x) => s + x.durationSec, 0) / srcShots.length : 3;
    const frameRels = srcShots.map((s) => s.keyframeRels[0]).filter(Boolean).slice(0, 3);
    const chars = seg.characters.length ? seg.characters.join('、') : '待确认人物';
    const charAssets = seg.characters.map((n) => charAssetByName.get(n)).filter(Boolean) as string[];
    if (!charAssets.length) charAssets.push('C01');
    const prosody = audio.prosody.shots.filter((p) => srcShots.some((s) => s.shotId === p.shotId));
    const rms = median(prosody.map((p) => p.rmsDb));

    const shotSize = avgSourceShot < 1 ? '近景/特写为主（快切）' : avgSourceShot < 2.5 ? '中近景' : '中景';
    const cameraMove = avgSourceShot < 1 ? '快速硬切，机位频繁变换' : avgSourceShot > 4 ? '长镜固定/轻微手持' : '常规切换';
    const continuity =
      idx === 0
        ? '开场第一镜，无前置衔接'
        : srcScenes[0] && srcScenes[0] === (shotsInRange(shots, segments[idx - 1].startSec, segments[idx - 1].endSec).map((s) => s.sceneId)[0] ?? '')
          ? `与上一镜同场景（${srcScenes[0]}）：沿用场景参考、人物造型与光线方向`
          : '场景切换：允许硬切，但人物服化道必须延续';

    storyShots.push({
      generatedShotId: `G${String(idx + 1).padStart(2, '0')}`,
      storyOrder: idx + 1,
      sourceRefs: { shotIds: srcShots.map((s) => s.shotId), sceneIds: srcScenes, beatIds: [seg.beatId] },
      content: seg.summary,
      charactersAndAction: `${chars}；${understanding?.status === 'COMPLETED' ? '按原文动作复现' : '动作以原始镜头为准，语义未确认'}`,
      shotSize,
      cameraMove,
      performance: `情绪/语气：${seg.emotion} / ${seg.tone}${understanding?.status === 'COMPLETED' ? '' : '（UNKNOWN，不得臆造）'}`,
      dialogue: asrTextInRange(audio, seg.startSec, seg.endSec),
      sound: `对白优先；环境声底噪约 ${rms || 'N/A'} dB；无可靠音频证据处不得虚构音效`,
      durationSec: dur,
      continuityWithPrev: continuity,
      acceptanceCriteria: [
        `时长 ${dur}s ±0.5s`,
        `人物外观与 ${charAssets.join('/')} 参考一致（脸型/发型/服装主色）`,
        `景别与机位：${shotSize} · ${cameraMove}`,
        `台词与 ASR 文本语义一致，口型对位（${asrIds.length ? asrIds.join('、') : '本镜无台词'}）`,
        continuity,
      ],
      mappingReason: `由 ${srcShots.length} 个原始镜头（${srcShots.map((s) => s.shotId).join('、')}）合并为一个生成镜头；理由：叙事段「${seg.beatId}」在原片中跨 ${srcShots.length} 镜，按新片 ${dur}s 时长重排`,
      evidence: { shotIds: srcShots.map((s) => s.shotId), frameRels, asrIds },
      confidence: Math.round(Math.min(0.9, seg.confidence) * 100) / 100,
    });
    shotCharAssets.set(`G${String(idx + 1).padStart(2, '0')}`, charAssets);
  });

  // 生产任务：资产 → 分场景轮转 → 合成
  const tasks: GenerationTask[] = [];
  for (const a of assets) {
    tasks.push({
      taskId: `A_${a.assetId}`,
      kind: 'asset',
      generationOrder: 0,
      dependsOn: [],
      inputs: a.sourceRefs.length ? a.sourceRefs : [`${a.assetId}:reference_missing`],
      unlocks: storyShots
        .filter((s) => s.acceptanceCriteria.some((c) => c.includes(a.assetId)))
        .map((s) => `T_${s.generatedShotId}`),
      failureImpact: [],
      reason: `先建立${a.kind === 'character_ref' ? '人物' : a.kind === 'scene_ref' ? '场景' : '风格'}基准，否则下游镜头无法保持一致性`,
      acceptance: ['参考图/描述可被后续镜头直接引用', '人物/场景特征清晰、无遮挡、可复用'],
      parallelGroup: 0,
      estimatedCostHint: '参考资产生成（不计入视频秒数）',
    });
  }

  // 每个镜头依赖的资产
  const shotDeps = new Map<string, string[]>();
  for (const s of storyShots) {
    const deps = [...shotCharAssets.get(s.generatedShotId)!.map((c) => `A_${c}`), 'A_STYLE_REF'];
    for (const sc of s.sourceRefs.sceneIds) deps.push(`A_${sc}_REF`);
    shotDeps.set(s.generatedShotId, deps);
  }

  // 同场景镜头串行（保证前后镜状态一致），不同场景可并行 → 生产顺序 ≠ 叙事顺序
  const sceneRounds = new Map<string, PlannedShot[]>();
  for (const s of storyShots) {
    const key = s.sourceRefs.sceneIds[0] || 'SC_UNKNOWN';
    if (!sceneRounds.has(key)) sceneRounds.set(key, []);
    sceneRounds.get(key)!.push(s);
  }
  const shotTasks: GenerationTask[] = [];
  let round = 0;
  const maxRound = Math.max(...[...sceneRounds.values()].map((v) => v.length));
  while (round < maxRound) {
    round++;
    for (const [sceneKey, list] of sceneRounds) {
      const shot = list[round - 1];
      if (!shot) continue;
      const prev = list[round - 2];
      const deps = [...(shotDeps.get(shot.generatedShotId) || [])];
      if (prev) deps.push(`T_${prev.generatedShotId}`);
      shotTasks.push({
        taskId: `T_${shot.generatedShotId}`,
        kind: 'shot',
        generationOrder: 0,
        dependsOn: deps,
        inputs: [
          `plan:${shot.generatedShotId}`,
          ...(shot.sourceRefs.sceneIds[0] ? [`asset:${shot.sourceRefs.sceneIds[0]}_REF`] : []),
        ],
        unlocks: [],
        failureImpact: [],
        reason: prev
          ? `与 ${prev.generatedShotId} 同属 ${sceneKey}，串行生成以保证人物/道具/站位连续`
          : `属于 ${sceneKey} 的首镜，资产就绪后可与其它场景首镜并行`,
        acceptance: shot.acceptanceCriteria,
        parallelGroup: round,
        estimatedCostHint: `${shot.durationSec}s 视频`,
      });
    }
  }

  const assembly: GenerationTask = {
    taskId: 'T_ASSEMBLY',
    kind: 'assembly',
    generationOrder: 0,
    dependsOn: shotTasks.map((t) => t.taskId),
    inputs: ['timeline:storyOrder', 'audio:asr', 'style:STYLE_REF'],
    unlocks: [],
    failureImpact: [],
    reason: '按 storyOrder 拼接、配音、对齐字幕后导出新片',
    acceptance: ['成片时长与计划一致 ±1s', 'storyOrder 顺序正确', '无穿帮镜头进入成片'],
    parallelGroup: maxRound + 1,
    estimatedCostHint: '剪辑合成',
  };
  tasks.push(...shotTasks, assembly);

  // 生产顺序：资产（并行组 0）→ 各轮（并行组 1..maxRound）→ 合成
  const order = [...assets.map((a) => `A_${a.assetId}`)];
  for (let r = 1; r <= maxRound; r++) {
    for (const t of shotTasks.filter((x) => x.parallelGroup === r)) order.push(t.taskId);
  }
  order.push('T_ASSEMBLY');
  let gen = 1;
  const byId = new Map(tasks.map((t) => [t.taskId, t]));
  for (const id of order) {
    const t = byId.get(id);
    if (t) t.generationOrder = gen++;
  }

  // unlocks / failureImpact 由 DAG 反推，避免手写漏项
  for (const t of tasks) {
    t.unlocks = tasks.filter((x) => x.dependsOn.includes(t.taskId)).map((x) => x.taskId);
  }
  for (const t of tasks) {
    const impacted = new Set<string>();
    const queue = [t.taskId];
    while (queue.length) {
      const id = queue.shift()!;
      for (const x of tasks) {
        if (x.dependsOn.includes(id) && !impacted.has(x.taskId)) {
          impacted.add(x.taskId);
          queue.push(x.taskId);
        }
      }
    }
    t.failureImpact = [...impacted];
  }

  const plan: ProductionPlan = {
    planId: `PLAN_${structure.sampleId}_${Date.now()}`,
    sampleId: structure.sampleId,
    generatedAt: new Date().toISOString(),
    objective: `把 ${structure.sampleId}（${structure.durationSec.toFixed(1)}s）重构为约 ${targetDuration}s 的新片，先叙事重排，再按资产依赖生产`,
    assets,
    storyShots,
    generationTasks: tasks,
    generationOrder: order.filter((id) => byId.has(id)),
    storyOrder: storyShots.map((s) => s.generatedShotId),
    validation: {
      pass: false,
      cycles: [],
      missingInputs: [],
      missingAssets: [],
      hasAcceptance: false,
      failureImpactComplete: false,
      checks: [],
    },
    metrics: {
      storyShotCount: storyShots.length,
      generationTaskCount: tasks.length,
      assetCount: assets.length,
      maxParallelWidth: 0,
      estimatedShotSeconds: storyShots.reduce((s, x) => s + x.durationSec, 0),
    },
    gaps: [],
  };

  plan.validation = validateProductionPlan(plan);
  plan.metrics.maxParallelWidth = maxParallelism(plan);
  if (understanding?.status !== 'COMPLETED') {
    plan.gaps.push('语义理解 BLOCKED：人物身份/关系/语气/情绪未获证据，生成镜头的表演与对白要求只能按结构复述');
  }
  if (scenes.every((s) => s.location.value === 'UNKNOWN')) {
    plan.gaps.push('场景地点全部 UNKNOWN：无法给出具体地点与时间，需要人工/AI 补标');
  }
  return plan;
}

export function detectCycles(tasks: GenerationTask[]): string[][] {
  const byId = new Map(tasks.map((t) => [t.taskId, t]));
  const cycles: string[][] = [];
  const state = new Map<string, number>(); // 0 unvisited, 1 visiting, 2 done
  const stack: string[] = [];
  const visit = (id: string) => {
    const st = state.get(id) || 0;
    if (st === 2) return;
    if (st === 1) {
      const start = stack.indexOf(id);
      cycles.push([...stack.slice(start), id]);
      return;
    }
    state.set(id, 1);
    stack.push(id);
    for (const dep of byId.get(id)?.dependsOn || []) if (byId.has(dep)) visit(dep);
    stack.pop();
    state.set(id, 2);
  };
  for (const t of tasks) visit(t.taskId);
  return cycles;
}

export function validateProductionPlan(plan: ProductionPlan): ProductionPlan['validation'] {
  const cycles = detectCycles(plan.generationTasks);
  const taskIds = new Set(plan.generationTasks.map((t) => t.taskId));
  const assetIds = new Set(plan.assets.map((a) => `A_${a.assetId}`));
  const allIds = new Set([...taskIds, ...assetIds]);

  const missingInputs: string[] = [];
  for (const t of plan.generationTasks) {
    for (const dep of t.dependsOn) if (!allIds.has(dep)) missingInputs.push(`${t.taskId} → ${dep}`);
  }
  // 每个生成镜头必须至少有一个可用人物资产与一个场景/风格资产
  const missingAssets: string[] = [];
  for (const s of plan.storyShots) {
    const deps = plan.generationTasks.find((t) => t.taskId === `T_${s.generatedShotId}`)?.dependsOn || [];
    if (!deps.some((d) => d.startsWith('A_C'))) missingAssets.push(`${s.generatedShotId} 缺人物参考资产`);
    if (!deps.some((d) => d.includes('_REF'))) missingAssets.push(`${s.generatedShotId} 缺场景/风格参考资产`);
    if (!s.sourceRefs.shotIds.length) missingAssets.push(`${s.generatedShotId} 无原始镜头映射`);
    if (!s.evidence.frameRels.length) missingAssets.push(`${s.generatedShotId} 无关键帧证据`);
  }

  const storyOrderOk =
    plan.storyShots.every((s, i) => s.storyOrder === i + 1) &&
    new Set(plan.storyOrder).size === plan.storyShots.length &&
    plan.storyOrder.length === plan.storyShots.length;

  const genOrderOk =
    plan.generationTasks.every((t) => t.generationOrder >= 1) &&
    new Set(plan.generationOrder).size === plan.generationTasks.length &&
    plan.generationTasks.every((t) => plan.generationOrder.includes(t.taskId));

  // 生产顺序与叙事顺序必须真的不同（同场景串行 + 多场景轮转/资产前置）
  const differ = plan.storyOrder.join(',') !== plan.generationOrder.filter((id) => id.startsWith('T_G')).join(',');

  const hasAcceptance = plan.generationTasks.every((t) => t.acceptance.length >= 1) && plan.storyShots.every((s) => s.acceptanceCriteria.length >= 3);
  const failureImpactComplete = plan.generationTasks.every((t) => t.failureImpact.length > 0 || t.unlocks.length === 0);

  const checks = [
    { id: 'story_order_unique', pass: storyOrderOk, detail: `storyOrder 1..${plan.storyShots.length} 连续唯一` },
    { id: 'generation_order_unique', pass: genOrderOk, detail: `generationOrder 覆盖 ${plan.generationTasks.length} 个任务` },
    { id: 'orders_separated', pass: differ, detail: differ ? '生产顺序与叙事顺序不同（资产前置 + 多场景轮转）' : '两个顺序相同，未体现生产依赖' },
    { id: 'dag_acyclic', pass: cycles.length === 0, detail: cycles.length ? `发现环：${cycles.map((c) => c.join('→')).join('；')}` : '依赖图无环' },
    { id: 'inputs_resolvable', pass: missingInputs.length === 0, detail: missingInputs.length ? missingInputs.join('；') : '所有依赖都能解析到任务或资产' },
    { id: 'assets_complete', pass: missingAssets.length === 0, detail: missingAssets.length ? missingAssets.join('；') : '每个镜头都有可用人物与场景/风格资产' },
    { id: 'acceptance_defined', pass: hasAcceptance, detail: '每个镜头 ≥3 条验收标准，每个任务 ≥1 条' },
    { id: 'failure_impact', pass: failureImpactComplete, detail: '上游失败可识别受影响下游任务' },
  ];
  return {
    pass: checks.every((c) => c.pass),
    cycles,
    missingInputs,
    missingAssets,
    hasAcceptance,
    failureImpactComplete,
    checks,
  };
}

export function maxParallelism(plan: ProductionPlan): number {
  const maxGroup = Math.max(...plan.generationTasks.map((t) => t.parallelGroup), 0);
  let width = 0;
  for (let g = 0; g <= maxGroup; g++) {
    width = Math.max(width, plan.generationTasks.filter((t) => t.parallelGroup === g).length);
  }
  return width;
}
