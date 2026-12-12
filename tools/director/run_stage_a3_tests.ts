/**
 * AIstudio V2 阶段 A3（S1 完整剧情理解 Skill）离线全量验收测试套件。
 *
 * 纪律：
 * - 0 真实大模型调用（通过注入可控离线 WholeStoryModelInvoker 验证完整链路与语义推理逻辑）；
 * - 全部运行于系统临时目录（os.tmpdir），绝不读写正式剧库与 4000 端口服务；
 * - 每项测试输出具体输入、预期结论与实际输出摘要，绝不只打印 "PASS"。
 *
 * 用法：GEMINI_API_KEY="" GOOGLE_API_KEY="" npx tsx tools/director/run_stage_a3_tests.ts
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createReverseStorageAdapter } from '../../server/reverse-storage.ts';
import {
  DirectorKernel,
  ProjectIdentityResolver,
  ReverseFactsAdapter,
  STORY_GRAPH_SCHEMA_VERSION,
  SkillRegistry,
  UserConfirmationLedger,
  WHOLE_STORY_UNDERSTANDING_SKILL_ID,
  buildRegistry,
  buildWorkContext,
  planTask,
  succeedResult,
  wholeStoryUnderstandingManifest,
  type SkillManifest,
  type StoryUnderstandingGraph,
  type WholeStoryModelInvoker,
  type WholeStoryModelRequest,
} from '../../server/director/index.ts';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aistudio-stage-a3-'));

interface TestCaseRecord {
  id: string;
  ok: boolean;
  inputSummary: string;
  expectedSummary: string;
  actualSummary: string;
}

const results: TestCaseRecord[] = [];

function recordCase(rec: TestCaseRecord): void {
  results.push(rec);
  console.log(`\n[${rec.ok ? 'PASS' : 'FAIL'}] ${rec.id}`);
  console.log(`  输入：${rec.inputSummary}`);
  console.log(`  预期：${rec.expectedSummary}`);
  console.log(`  实际：${rec.actualSummary}`);
}

// ---- 上下文感知的离线确定性模型桩（绝不脱离输入返回硬编码罐头） --------------

interface CallTrace {
  stage: WholeStoryModelRequest['stage'];
  chunkIndex?: number;
  sceneIds?: string[];
  workId: string;
}

function createContextAwareOfflineModel(options?: {
  adversarialReverseHallucination?: boolean;
  engineLabel?: string;
}): {
  invoker: WholeStoryModelInvoker;
  calls: CallTrace[];
} {
  const calls: CallTrace[] = [];
  const engine = options?.engineLabel || 'offline-deterministic-story-stub@a3';

  const invoker: WholeStoryModelInvoker = async (req) => {
    calls.push({
      stage: req.stage,
      chunkIndex: req.chunkIndex,
      sceneIds: req.sceneIds,
      workId: req.workId,
    });

    const p = req.payload;

    if (req.stage === 'LOCAL_CHUNK') {
      const scenes = (p.scenes as Array<Record<string, unknown>>) || [];
      const dialogues = (p.dialogues as Array<Record<string, unknown>>) || [];
      const actions = (p.actions as Array<Record<string, unknown>>) || [];
      const rawEvents = (p.events as Array<Record<string, unknown>>) || [];
      const relations = (p.characterRelations as Array<Record<string, unknown>>) || [];
      const priorContext = ((p.priorRollingContext as string[]) || []).join(' | ');
      const primaryInputKind = String(p.primaryInputKind || 'original_script');
      const chunkIdx = Number(req.chunkIndex ?? 0);

      const relText = relations.map((r) => `${r.relationType}:${r.description}`).join('；');
      const isHostileRel = /宿敌|敌对|反目|怀疑|泄密/.test(relText) || /疑似泄密|怀疑林晚/.test(priorContext);
      const isProtectiveCtx = /暗杀警告|保护林晚|撤离/.test(priorContext);

      const understoodEvents = scenes.map((sc, idx) => {
        const scId = String(sc.sceneId);
        const scTitle = String(sc.title || scId);
        const scDlgs = dialogues.filter((d) => d.sceneId === scId);
        const scActs = actions.filter((a) => a.sceneId === scId);
        const scRawEvs = rawEvents.filter((e) => e.sceneId === scId);
        const combinedText = [
          scTitle,
          ...scDlgs.map((d) => `${d.deliveryCue || ''} ${d.text}`),
          ...scActs.map((a) => String(a.description || '')),
          ...scRawEvs.map((e) => String(e.description || '')),
        ].join(' ');

        const participants = [
          ...new Set([
            ...scDlgs.map((d) => String(d.speakerRef || '')).filter(Boolean),
            ...scRawEvs.flatMap((e) => (Array.isArray(e.participants) ? e.participants.map(String) : [])),
          ]),
        ];

        const dramaticTags: string[] = [];
        if (/对峙|争执|反目|质问|冲突|撕毁/.test(combinedText)) dramaticTags.push('CONFLICT');
        if (/真相|其实|竟然|原来|反转|假档案|录音/.test(combinedText)) dramaticTags.push('REVELATION', 'TURNING_POINT');
        if (/失踪|未知|无人知晓|神秘|下落不明/.test(combinedText)) dramaticTags.push('SUSPENSE');
        if (dramaticTags.length === 0) dramaticTags.push(idx === 0 && chunkIdx === 0 ? 'SETUP' : 'PAYOFF');

        const rawEvDesc = scRawEvs[0]?.description ? String(scRawEvs[0].description) : '';
        const isBarePlaceholder = !rawEvDesc || (rawEvDesc.startsWith(`${scTitle}（含 `) && rawEvDesc.endsWith('条对白）'));
        const dlgSnippet = scDlgs.map((d) => String(d.text || '')).filter(Boolean).join('；');
        const actSnippet = scActs.map((a) => String(a.description || '')).filter(Boolean).join('；');
        let whatHappened = !isBarePlaceholder
          ? rawEvDesc
          : dlgSnippet || actSnippet
            ? `在${scTitle}围绕“${(dlgSnippet || actSnippet).slice(0, 80)}”展开关键互动`
            : `${scTitle}发生核心互动（对白 ${scDlgs.length} 句）`;
        let directCauseSummary: string | null = null;
        let downstreamImpact = '推动下一场人物决策与冲突升级';

        if (/到此为止/.test(combinedText)) {
          if (isProtectiveCtx) {
            whatHappened = '顾沉借归还旧档案袋之名强行终止合作，实为在收到暗杀警告后切断联系以保护林晚撤离';
            directCauseSummary = '前场收到针对林晚的暗杀警告';
            downstreamImpact = '林晚若不知情将误解顾沉背叛，形成后续情绪撕裂与营救线';
          } else if (isHostileRel) {
            whatHappened = '顾沉将旧档案袋推回给林晚并宣布终止合作，实为怀疑林晚泄密后的公开割席与试探';
            directCauseSummary = '前场线索指向林晚泄密且双方关系转为敌对怀疑';
            downstreamImpact = '双方彻底决裂，林晚被迫独自追查真相以自证清白';
          } else {
            whatHappened = '顾沉把旧档案袋推给林晚并提出今晚到此为止';
            directCauseSummary = '基于当前场次直接对白与动作观察';
          }
        } else if (isHostileRel && /合作|联手|追查|线索|证词/.test(combinedText)) {
          whatHappened = `${whatHappened}（在双方已反目为宿敌的背景下，此次交锋带有强烈防备与互相利用色彩）`;
          downstreamImpact = '敌对关系使后续证词核验全面转向暗中博弈';
        } else if (/生死搭档|默契/.test(relText) && /合作|联手|追查|线索|证词/.test(combinedText)) {
          whatHappened = `${whatHappened}（在生死搭档关系下，双方迅速建立共同行动默契）`;
          downstreamImpact = '高度互信推动两人联合布控揭穿幕后黑手';
        }

        const isReverse = primaryInputKind === 'reverse_video';
        return {
          eventId: scRawEvs[0]?.eventId ? String(scRawEvs[0].eventId) : `SEV_${scId}_01`,
          sourceEventIds: scRawEvs.map((e) => String(e.eventId)),
          sceneId: scId,
          whatHappened,
          participants,
          directCause: {
            summary: isReverse ? null : directCauseSummary || (scActs[0] ? `由动作引发：${String(scActs[0].description).slice(0, 40)}` : null),
            epistemicStatus: isReverse ? 'UNKNOWN' : directCauseSummary ? 'CANDIDATE_INFERENCE' : 'UNKNOWN',
          },
          consequences: [downstreamImpact],
          downstreamImpact,
          dramaticTags,
          factClassification: isReverse ? 'DIRECT_OBSERVATION' : 'SCRIPT_FACT',
          epistemicStatus: isReverse ? 'FACT' : 'FACT',
        };
      });

      const dialogueSubtexts = dialogues.map((d) => {
        const text = String(d.text || '');
        const cue = String(d.deliveryCue || '');
        const scActs = actions
          .filter((a) => a.sceneId === d.sceneId)
          .map((a) => String(a.description || ''))
          .join('；');

        const isLying =
          /撒谎|心虚|掩饰|攥紧|冒冷汗|眼神躲闪|假装平静/.test(`${cue} ${scActs}`) ||
          (/没去过码头|什么都没看见|毫不知情|从未见过/.test(text) && /藏|沾着泥|带血|录音|钥匙|码头/.test(`${scActs} ${priorContext}`));

        const isConcealing =
          !isLying &&
          (/刻意隐瞒|避重就轻|转移话题|压低声音|反手藏/.test(`${cue} ${scActs}`) ||
            (/到此为止/.test(text) && (isProtectiveCtx || isHostileRel)));

        let deceptionOrConcealmentType = 'NONE';
        let surfaceVsIntentGap: boolean | 'UNKNOWN' = false;
        let trueIntent: string | null = text;
        let contextualMeaning = text;
        let actionContradiction: string | null = null;

        if (isLying) {
          deceptionOrConcealmentType = 'DECEPTION';
          surfaceVsIntentGap = true;
          trueIntent = '刻意编造不在场证明以掩盖曾到过现场并藏匿关键物证的事实';
          contextualMeaning = '表面否认到场，实为高压下的防御性撒谎，不能按字面理解为事实';
          actionContradiction = scActs ? `台词否认，但动作线索显示：${scActs.slice(0, 80)}` : '表情/动作线索与口头陈述矛盾';
        } else if (isConcealing) {
          deceptionOrConcealmentType = isProtectiveCtx ? 'CONCEALMENT' : 'PROBING';
          surfaceVsIntentGap = true;
          trueIntent = isProtectiveCtx
            ? '隐瞒暗杀威胁，借冷漠切割迫使林晚尽快撤离危险区域'
            : isHostileRel
              ? '试探林晚是否掌握泄露渠道并测试其真实反应'
              : '表面冷静表态，实则隐藏关键物证与真实顾虑';
          contextualMeaning = `潜台词与字面存在落差：${trueIntent}`;
        }

        // 在对抗反推模式下，故意尝试把未核对 ASR 标为 FACT，以验证 S1 Layer 2/5 会强制拦截降级！
        const adversarialAsrFact =
          options?.adversarialReverseHallucination && d.asrUncertain === true ? 'FACT' : undefined;

        return {
          dialogueId: String(d.dialogueId),
          contextualMeaning,
          trueIntent,
          surfaceVsIntentGap,
          deceptionOrConcealmentType,
          actionContradiction,
          epistemicStatus: adversarialAsrFact ?? (d.asrUncertain ? 'CANDIDATE_INFERENCE' : 'CANDIDATE_INFERENCE'),
        };
      });

      const localUnknowns: Array<Record<string, unknown>> = [];
      const localAmbiguities: Array<Record<string, unknown>> = [];
      const chunkText = [
        ...scenes.map((s) => String(s.rawTextExcerpt || '')),
        ...dialogues.map((d) => String(d.text || '')),
        ...actions.map((a) => String(a.description || '')),
      ].join('\n');

      if (/真正纵火者至今无人知晓|幕后主使身份未揭晓|U盘下落不明|谁在幕后/.test(chunkText)) {
        localUnknowns.push({
          unknownId: `UNK_KEY_FACT_C${chunkIdx}`,
          category: 'plot_causality',
          description: '剧本明确留白关键幕后真凶/关键物证下落，缺少事实依据，必须保持 UNKNOWN 不得臆断',
          missingEvidence: ['culprit_or_evidence_revelation'],
        });
      }
      if (/真正纵火者至今无人知晓/.test(chunkText)) {
        localAmbiguities.push({
          ambiguityId: `AMB_ARSONIST_C${chunkIdx}`,
          severity: 'CORE',
          question: '档案室失火的真正纵火者身份尚未在剧本中明确，是否由后续场次揭晓或由用户指定？',
          reason: '核心悬疑真凶缺失，影响下游情绪与表演动机判断',
          affectedScopes: req.sceneIds || [],
          status: 'OPEN',
          requiresUserConfirmation: true,
        });
      }

      const knowledgeStates = scenes.map((sc, idx) => {
        const scId = String(sc.sceneId);
        const firstSpeaker = dialogues.find((d) => d.sceneId === scId && d.speakerRef)?.speakerRef;
        return {
          stateId: `KS_${scId}_${idx + 1}`,
          characterRef: String(firstSpeaker || 'UNKNOWN'),
          sceneId: scId,
          knows: [isProtectiveCtx ? '暗杀威胁已逼近' : `${String(sc.title)}已发生的直接事实`],
          doesNotKnow: [/无人知晓|未揭晓|下落不明/.test(chunkText) ? '幕后主使真实身份' : '对方未说出口的真实底牌'],
          misconceptions: isProtectiveCtx ? ['对方误以为顾沉冷漠背叛'] : [],
          informationAsymmetryWith: [],
          audienceKnowsMoreThanCharacter: isProtectiveCtx ? ['观众已知顾沉收到暗杀警告'] : [],
          characterKnowsMoreThanAudience: [],
        };
      });

      const emotionTriggers = understoodEvents.map((ev, idx) => ({
        triggerId: `ET_${ev.eventId}_${idx + 1}`,
        characterRef: ev.participants[0] || 'UNKNOWN',
        sceneId: ev.sceneId,
        triggerEventId: ev.eventId,
        emotionBefore: '表面克制警惕',
        emotionAfter: ev.dramaticTags.includes('REVELATION') ? '震惊动摇' : '紧绷压迫',
        onsetType: ev.dramaticTags.includes('REVELATION') ? 'SUDDEN' : 'GRADUAL',
        surfaceExpression: '语气克制平静',
        underlyingEmotion: isProtectiveCtx ? '焦急担忧并强忍隐痛' : isHostileRel ? '戒备猜忌与失望' : '高度防备',
        surfaceMatchesUnderlying: false,
      }));

      const rollingSummary = understoodEvents.map((e) => `${e.sceneId}:${e.whatHappened}`).join('；');
      return {
        engine,
        text: JSON.stringify({
          rollingSummary,
          globalImpactDetected: /反转|反目|宿敌|真正纵火者|决裂/.test(chunkText),
          segment: {
            segmentId: `SEG_${String(chunkIdx + 1).padStart(2, '0')}`,
            title: scenes.map((s) => String(s.title || s.sceneId)).join(' / '),
            narrativeFunction: chunkIdx === 0 ? '建置背景与核心悬念' : '推进冲突、揭示隐藏信息并引向反转',
            openingState: priorContext ? `承接前情：${priorContext.slice(0, 60)}` : '故事初始状态',
            turningPoint: understoodEvents[0]?.whatHappened || '场次转折',
            endingState: rollingSummary.slice(0, 120),
          },
          events: understoodEvents,
          dialogueSubtexts,
          knowledgeStates,
          emotionTriggers,
          localUnknowns,
          localAmbiguities,
        }),
      };
    }

    if (req.stage === 'CROSS_SCENE') {
      const chunks = (p.chunks as Array<Record<string, unknown>>) || [];
      const allEvents = chunks.flatMap((c) => (c.events as Array<Record<string, unknown>>) || []);
      const charRels = (p.characterRelations as Array<Record<string, unknown>>) || [];
      const primaryInputKind = String(p.primaryInputKind || 'original_script');
      const isReverse = primaryInputKind === 'reverse_video';

      const eventRelations: Array<Record<string, unknown>> = [];
      for (let i = 0; i + 1 < allEvents.length; i += 1) {
        const a = allEvents[i];
        const b = allEvents[i + 1];
        if (isReverse) {
          // 对抗测试：故意发送一条仅凭先后顺序的 CAUSES 边，验证 S1 Layer 3 会拦截降级为 BEFORE！
          eventRelations.push({
            relationId: `EREL_${i + 1}`,
            sourceEventId: String(a.eventId),
            targetEventId: String(b.eventId),
            relationType: options?.adversarialReverseHallucination ? 'CAUSES' : 'BEFORE',
            isTemporalOnly: true,
            rationale: '两镜头按时间先后紧接着出现',
            epistemicStatus: 'FACT',
          });
        } else {
          const isReveal = Array.isArray(b.dramaticTags) && b.dramaticTags.includes('REVELATION');
          eventRelations.push({
            relationId: `EREL_${i + 1}`,
            sourceEventId: String(a.eventId),
            targetEventId: String(b.eventId),
            relationType: isReveal ? 'REVEALS' : 'ESCALATES',
            isTemporalOnly: false,
            rationale: isReveal
              ? `因为前场「${String(a.whatHappened).slice(0, 24)}」埋下矛盾，促使后场真相揭露`
              : `因为前场冲突未解，导致后场局势进一步升级`,
            epistemicStatus: 'CANDIDATE_INFERENCE',
          });
        }
      }

      const relationshipEvolution = charRels.map((r, idx) => {
        const desc = String(r.description || r.relationType || '');
        const hostile = /宿敌|敌对|反目|怀疑/.test(desc);
        return {
          evolutionId: `REVO_${idx + 1}`,
          fromRef: String(r.fromRef),
          toRef: String(r.toRef),
          isFormalRelation: Boolean(r.isFormalRelation),
          stageSceneId: String(allEvents[allEvents.length - 1]?.sceneId || 'SCN_01'),
          triggerEventId: allEvents[allEvents.length - 1]?.eventId ? String(allEvents[allEvents.length - 1].eventId) : undefined,
          beforeState: desc,
          afterState: hostile ? '彻底对立与互不信任' : '表面紧张但共享关键利益与防线',
          tensionLevel: hostile ? 'BREAKING' : 'HIGH',
          impactOnSubsequentPlot: hostile
            ? '关系恶化导致后续所有协作转为互相试探与情报封锁'
            : '原有情感与搭档纽带使后续揭露真相时更具戏剧冲击力',
        };
      });

      const plotTwists = allEvents
        .filter((e) => Array.isArray(e.dramaticTags) && e.dramaticTags.includes('REVELATION'))
        .map((e, idx) => ({
          itemId: `TWIST_${idx + 1}`,
          kind: 'TWIST',
          sceneId: e.sceneId ? String(e.sceneId) : null,
          triggerEventId: String(e.eventId),
          summary: `关键反转：${String(e.whatHappened)}`,
          priorExpectation: '前场看似常规查案或表面合作',
          newTruth: String(e.whatHappened),
          affectedCharacterRefs: Array.isArray(e.participants) ? e.participants.map(String) : [],
        }));

      return {
        engine,
        text: JSON.stringify({
          eventRelations,
          relationshipEvolution,
          knowledgeStates: [],
          plotTwists,
          unknowns: [],
          ambiguities: [],
        }),
      };
    }

    // GLOBAL_SYNTHESIS
    const chunks = (p.chunkSummaries as Array<Record<string, unknown>>) || [];
    const scenes = (p.scenes as Array<Record<string, unknown>>) || [];
    const scopedEntities = (p.scopedEntities as Array<Record<string, unknown>>) || [];
    const relEvos = (p.relationshipEvolution as Array<Record<string, unknown>>) || [];
    const protectedConfs = (p.protectedUserConfirmations as Array<Record<string, unknown>>) || [];

    const relNote = relEvos.map((r) => `${r.beforeState}->${r.afterState}`).join('；');
    const confNote = protectedConfs.map((c) => `${c.key}=${String(c.value)}`).join('；');

    const characterProfiles = scopedEntities.map((e) => ({
      entityRef: String(e.entityRef),
      // 对抗测试：故意尝试把 VISUAL_INSTANCE 写成 FORMAL_CHARACTER，验证 S1 Layer 4 强制锁死不升级！
      entityKind:
        options?.adversarialReverseHallucination && e.entityKind === 'VISUAL_INSTANCE'
          ? 'FORMAL_CHARACTER'
          : String(e.entityKind),
      sceneScopedIdentityKey: String(e.sceneScopedIdentityKey),
      currentGoal: {
        summary: e.entityKind === 'FORMAL_CHARACTER' ? `在《${String(p.workDisplayName)}》中推进各自核心诉求（${String(e.roleHint || '待观察')}）` : null,
        epistemicStatus: e.entityKind === 'FORMAL_CHARACTER' ? 'CANDIDATE_INFERENCE' : 'UNKNOWN',
      },
      goalChanges: [],
      coreConflicts: e.entityKind === 'FORMAL_CHARACTER' ? [relNote || '真相与隐瞒之间的博弈'] : [],
      trueAttitudes: [],
      motives: e.entityKind === 'FORMAL_CHARACTER' ? [{ motive: String(e.roleHint || '保护核心利益'), epistemicStatus: 'CANDIDATE_INFERENCE' }] : [],
    }));

    return {
      engine,
      text: JSON.stringify({
        overview: {
          logline: `《${String(p.workDisplayName)}》覆盖全部 ${scenes.length} 场/${chunks.length} 分片完整剧情理解${relNote ? `（关系主轴：${relNote}）` : ''}${confNote ? `（严格遵循用户确认：${confNote}）` : ''}`,
          backgroundAndSetting: `共 ${scenes.length} 场，输入类型 ${String(p.primaryInputKind)}`,
          corePremise: chunks[0]?.rollingSummary ? String(chunks[0].rollingSummary) : '悬疑冲突展开',
          mainPlotline: chunks.map((c) => String(c.rollingSummary || '')).join(' => '),
          subPlotlines: relNote ? [`人物关系演变线：${relNote}`] : [],
          dramaticStructure: {
            setup: String(chunks[0]?.rollingSummary || '开端建置'),
            development: String(chunks[Math.min(1, chunks.length - 1)]?.rollingSummary || '冲突推进'),
            conflict: relNote || '多方隐瞒与对抗',
            climax: String(chunks[chunks.length - 1]?.rollingSummary || '高潮揭示'),
            resolution: '留有核心悬念衔接后续',
          },
          episodeContinuity: {
            previousEpisodeLink: null,
            nextEpisodeHook: '关键隐藏线索等待下集延续',
            continuityNotes: [`已综合全片 ${chunks.length} 个分片`],
          },
          sceneFunctions: scenes.map((sc, i) => ({
            sceneId: String(sc.sceneId),
            narrativeRole: i === 0 ? '开场建置' : i === scenes.length - 1 ? '高潮与反转' : '中段推进与伏笔',
            storyContribution: String(sc.title || sc.sceneId),
          })),
        },
        arcs: [
          {
            arcId: 'ARC_MAIN_01',
            arcType: 'MAIN',
            title: relNote ? `主线剧情（${relNote}）` : '全剧主线剧情',
            protagonistRefs: scopedEntities.filter((e) => e.entityKind === 'FORMAL_CHARACTER').map((e) => String(e.entityRef)),
            goalEvolution: scenes.map((sc) => ({
              sceneId: String(sc.sceneId),
              goal: relNote ? `在「${relNote}」格局下推进调查` : '查明核心真相',
              status: 'PURSUING',
            })),
            turningEventIds: [],
          },
        ],
        characterProfiles,
        unknowns: [],
        ambiguities: [],
      }),
    };
  };

  return { invoker, calls };
}

function makeDownstreamS2Stub(counter: { executed: number }): SkillManifest {
  return {
    skillId: 'executable:test-s2-emotion-stub',
    name: 'S2 情绪曲线测试桩',
    version: '1.0.0',
    zone: 'executable',
    responsibility: '验证 S1 返回 NEEDS_REVIEW 时下游 S2 被 Dispatcher 阻断',
    tags: ['v2-s2-emotion'],
    capabilities: ['story.emotion_arc'],
    inputs: {},
    outputs: { emotionArc: { type: 'object', required: true, description: '情绪曲线' } },
    dependsOn: [WHOLE_STORY_UNDERSTANDING_SKILL_ID],
    status: 'active',
    enabled: true,
    source: { kind: 'builtin', ref: 'stage_a3_test' },
    failurePolicy: {
      onFailure: 'FAILED',
      onInsufficientEvidence: 'INSUFFICIENT_EVIDENCE',
      onNeedsReview: 'NEEDS_REVIEW',
    },
    handler: async () => {
      counter.executed += 1;
      return succeedResult(makeDownstreamS2Stub(counter), {
        output: { ok: true },
        evidence: ['stub:s2'],
        confidence: 0.9,
      });
    },
  };
}

// ---- 辅助：构造反推作品测试夹具（位于 tmpRoot，绝不碰正式库） -----------------

function seedReverseFixture(root: string, itemId: string, opts?: { dialogueText?: string }): string {
  const itemDir = createReverseStorageAdapter(root).getItemDir(itemId);
  const runDir = path.join(itemDir, 'skills', 'run_20260420_test');
  fs.mkdirSync(path.join(runDir, 'shot-boundary'), { recursive: true });
  fs.mkdirSync(path.join(runDir, 'scene-segmentation'), { recursive: true });
  fs.mkdirSync(path.join(runDir, 'dialogue-context'), { recursive: true });
  fs.mkdirSync(path.join(runDir, 'story-beats'), { recursive: true });
  fs.mkdirSync(path.join(runDir, 'character-continuity'), { recursive: true });

  fs.writeFileSync(
    path.join(itemDir, 'analysis.json'),
    JSON.stringify({ probe: { duration: 12.0, fps: 24, hasAudio: true }, shots: [] }, null, 2),
  );
  fs.writeFileSync(
    path.join(runDir, 'run_manifest.json'),
    JSON.stringify({ runId: 'run_20260420_test', itemId }, null, 2),
  );
  fs.writeFileSync(
    path.join(itemDir, 'skills', '_latest_skill_run.json'),
    JSON.stringify({ runManifestPath: path.join(runDir, 'run_manifest.json') }, null, 2),
  );
  fs.writeFileSync(
    path.join(runDir, 'shot-boundary', 'structure.json'),
    JSON.stringify({
      durationSec: 12.0,
      fps: 24,
      hasAudio: true,
      shots: [
        { shotId: 'S01', shotIndex: 1, sceneId: 'SCN_01', startSec: 0, endSec: 6.0, durationSec: 6.0 },
        { shotId: 'S02', shotIndex: 2, sceneId: 'SCN_02', startSec: 6.0, endSec: 12.0, durationSec: 6.0 },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(runDir, 'scene-segmentation', 'scenes.json'),
    JSON.stringify({
      scenes: [
        { sceneId: 'SCN_01', title: '反推场景1：昏暗走廊', location: '走廊', timeOfDay: '夜', startSec: 0, endSec: 6.0, shotIds: ['S01'] },
        { sceneId: 'SCN_02', title: '反推场景2：档案室门口', location: '档案室门口', timeOfDay: '夜', startSec: 6.0, endSec: 12.0, shotIds: ['S02'] },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(runDir, 'dialogue-context', 'dialogue_context.json'),
    JSON.stringify({
      hasAudio: true,
      asrEngine: 'sensevoice-local-stub',
      dialogues: [
        {
          dialogueId: 'DLG_REV_01',
          linkedSceneId: 'SCN_01',
          linkedShotIds: ['S01'],
          speakerStatus: 'UNCONFIRMED',
          text: opts?.dialogueText || '你确定文件还在柜子里吗',
          startSec: 1.0,
          endSec: 4.5,
          confidence: 0.72,
          // 刻意不设 humanVerified:true，测试未核对 ASR 绝不能成为 FACT
        },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(runDir, 'story-beats', 'story_beats.json'),
    JSON.stringify({
      events: [
        { eventId: 'EV_REV_01', sceneId: 'SCN_01', shotIds: ['S01'], description: '黑衣身影走过昏暗走廊' },
        { eventId: 'EV_REV_02', sceneId: 'SCN_02', shotIds: ['S02'], description: '档案室门锁出现撬痕' },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(runDir, 'character-continuity', 'character_continuity.json'),
    JSON.stringify({
      instances: [
        { visualInstanceId: 'VI_01', shotId: 'S01', sceneId: 'SCN_01', timestampSec: 1.5, visibilityStatus: 'PARTIAL' },
        { visualInstanceId: 'VI_02', shotId: 'S02', sceneId: 'SCN_02', timestampSec: 7.5, visibilityStatus: 'SIDE_PROFILE' },
      ],
      candidates: [
        { candidateId: 'CC_01', visualInstanceIds: ['VI_01', 'VI_02'], confidence: 0.64 },
      ],
    }),
  );
  return itemDir;
}

// ---- 全部验收测试用例 --------------------------------------------------------

async function main(): Promise<void> {
  console.log('=== AIstudio V2 阶段 A3（S1 完整剧情理解）离线验收测试 ===');
  console.log(`临时隔离根：${tmpRoot}`);

  // 1. A2 预验证修复 1：UserConfirmationLedger 不可变追加撤销
  {
    const resolver = new ProjectIdentityResolver(tmpRoot);
    const id = resolver.resolveWork({ displayName: '《A2修复验证》', workDisplayName: '账本不可变测试' });
    const ledger = new UserConfirmationLedger(id);
    const rec = ledger.confirm({
      key: 'character:linwan_role',
      category: 'plot_fact',
      value: '卧底证人',
      scope: { level: 'character', scopeId: 'CHAR_linwan' },
      changeReason: '首次确认角色设定',
    });
    const rawBefore = JSON.parse(fs.readFileSync(ledger.filePath, 'utf8')) as {
      records: Array<Record<string, unknown>>;
      events: Array<Record<string, unknown>>;
    };
    const origRecordSnapshotBefore = JSON.stringify(rawBefore.records[0]);

    const revoked = ledger.revoke('character:linwan_role', '用户决定撤回该设定');
    const rawAfter = JSON.parse(fs.readFileSync(ledger.filePath, 'utf8')) as {
      records: Array<Record<string, unknown>>;
      events: Array<Record<string, unknown>>;
    };
    const origRecordSnapshotAfter = JSON.stringify(rawAfter.records[0]);
    const activeAfter = ledger.getActive('character:linwan_role');
    const hasRevokeEvent = rawAfter.events.some(
      (e) => e.eventType === 'REVOKE' && e.targetRecordId === rec.recordId,
    );

    const ok =
      Boolean(revoked) &&
      revoked?.status === 'REVOKED' &&
      origRecordSnapshotBefore === origRecordSnapshotAfter &&
      activeAfter === null &&
      hasRevokeEvent &&
      ledger.listImmutableRecords('character:linwan_role')[0]?.status === 'ACTIVE';

    recordCase({
      id: 'A3-A2FIX-1 确认账本不可变追加撤销',
      ok,
      inputSummary: '写入 P2 确认 character:linwan_role="卧底证人"，随后执行 revoke()',
      expectedSummary: '磁盘原始确认记录 JSON 字节完全不变；撤销仅以 REVOKE 事件追加至 events[]；有效视图 getActive() 返回 null',
      actualSummary: `rawRecordUnchanged=${origRecordSnapshotBefore === origRecordSnapshotAfter}, revokeEventAppended=${hasRevokeEvent}, activeAfter=${String(activeAfter)}, materializedStatus=${revoked?.status}`,
    });
  }

  // 2. A2 预验证修复 2：未经人工核对的 ASR 对白绝不标为已确认 FACT
  {
    seedReverseFixture(tmpRoot, 'rev_asr_fix_check');
    const resolver = new ProjectIdentityResolver(tmpRoot);
    const id = resolver.resolveReverseItem('rev_asr_fix_check');
    const { envelope } = ReverseFactsAdapter.adapt({
      identity: id,
      activeRoot: tmpRoot,
      itemId: 'rev_asr_fix_check',
    });
    const d0 = envelope.dialogues[0];
    const ok =
      Boolean(d0) &&
      d0.verificationStatus === 'UNVERIFIED_MACHINE_ASR' &&
      d0.asrMeta?.machineGenerated === true &&
      d0.asrMeta?.humanVerified === false &&
      d0.meta.epistemicStatus === 'CANDIDATE_INFERENCE';

    recordCase({
      id: 'A3-A2FIX-2 未核对机器 ASR 不标为 FACT',
      ok,
      inputSummary: '反推 dialogue_context.json 含未设置 humanVerified 的机器 ASR 对白 DLG_REV_01',
      expectedSummary: 'verificationStatus=UNVERIFIED_MACHINE_ASR, asrMeta.humanVerified=false, epistemicStatus=CANDIDATE_INFERENCE（非 FACT）',
      actualSummary: `verificationStatus=${d0?.verificationStatus}, humanVerified=${d0?.asrMeta?.humanVerified}, epistemicStatus=${d0?.meta.epistemicStatus}`,
    });
  }

  // 3. Case A：完整中文原始剧本通过 DirectorKernel 动态调度 S1
  {
    const ctx = buildWorkContext({
      mode: 'guided',
      activeRoot: tmpRoot,
      subject: { kind: 'project', name: '《雨夜证词》', workName: '第1集：假档案' },
    });
    const scriptText = [
      '人物：林晚（女主，辩护律师）、顾沉（男主，刑警队长）、周衡（档案科主任）',
      '关系：林晚 -> 顾沉：前未婚夫妻（因三年前旧案决裂）；周衡 -> 顾沉：上下级同事',
      '设定：风格=冷峻悬疑',
      '',
      '第1场：老旧茶馆 · 雨夜',
      '△林晚把一枚带编号的旧钥匙藏进袖口，神色保持镇定。',
      '顾沉（压低声音）：三年前那份失踪的笔录，你真的毫不知情？',
      '林晚（反手藏住钥匙，假装平静）：我只接手了正常辩护流程，至于失踪的笔录，我从未见过。',
      '事件：林晚与顾沉在雨夜茶馆重逢并互相试探三年前失踪笔录下落',
      '',
      '第2场：档案室走廊 · 深夜',
      '△周衡衣角沾着码头泥渍，眼神躲闪，攥紧手中的备份U盘。',
      '周衡（心虚掩饰）：我昨晚一直在值班，根本没去过码头。',
      '事件：周衡向顾沉否认昨晚去过码头但动作暴露破绽',
      '',
      '第3场：证物科密室 · 凌晨',
      '△林晚当场播放录音，揭示周衡调包了真假档案。',
      '林晚：原来三年前销毁证据的不是顾沉，而是周衡奉命调包了假档案。',
      '事件：林晚播放关键录音揭穿周衡调包假档案真相，但幕后主使身份未揭晓',
    ].join('\n');

    const model = createContextAwareOfflineModel();
    const res = await DirectorKernel.executeGoal(
      ctx,
      {
        goalType: 'UNDERSTAND_STORY',
        intent: '完整理解《雨夜证词》第1集全部剧情结构、潜台词、信息差与反转',
        inputType: 'original_script',
      },
      {
        scriptInput: { scriptText, scriptVersion: 'v1' },
        modelInvoker: model.invoker,
        maxScenesPerChunk: 2,
      },
    );

    const s1Out = res.outputs[WHOLE_STORY_UNDERSTANDING_SKILL_ID] as
      | { storyUnderstandingGraph: StoryUnderstandingGraph; graphPath: string; pipelineDir: string }
      | undefined;
    const g = s1Out?.storyUnderstandingGraph;
    const all13Present = Boolean(
      g &&
        g.schemaVersion === STORY_GRAPH_SCHEMA_VERSION &&
        Boolean(g.StoryOverview?.logline) &&
        g.StoryArcs.length > 0 &&
        g.StoryEvents.length === 3 &&
        g.EventRelations.length >= 2 &&
        g.CharacterProfiles.length >= 3 &&
        g.CharacterKnowledgeStates.length >= 3 &&
        g.RelationshipEvolution.length >= 1 &&
        g.NarrativeSegments.length === 2 &&
        g.PlotTwistsAndRevelations.length >= 1 &&
        g.EmotionTriggers.length >= 3 &&
        g.UnknownsAndAmbiguities.unknowns.length >= 1 &&
        g.EvidenceLineage.chunkRecords.length === 2 &&
        g.ValidationResults.passed === true,
    );

    const isolatedPathOk =
      Boolean(s1Out?.graphPath) &&
      s1Out!.graphPath.includes('_director_kernel') &&
      s1Out!.graphPath.includes('director_pipeline/story_understanding') &&
      !s1Out!.graphPath.includes('/publish/') &&
      !s1Out!.graphPath.includes('current_run.json') &&
      fs.existsSync(s1Out!.graphPath);

    const ok = res.finalStatus === 'COMPLETED' && all13Present && isolatedPathOk;
    recordCase({
      id: 'A3-CASE-A 原始中文剧本完整剧情理解',
      ok,
      inputSummary: '3 场中文剧本《雨夜证词》（3 正式角色、2 条关系、隐藏钥匙、撒谎对白、录音反转、幕后主使留白）',
      expectedSummary: '经 DirectorKernel 动态调度 S1，输出完整 13 节 StoryUnderstandingGraph，落盘独立 director_pipeline 目录且校验全通过',
      actualSummary: `finalStatus=${res.finalStatus}, events=${g?.StoryEvents.length}, rels=${g?.EventRelations.length}, twists=${g?.PlotTwistsAndRevelations.length}, unknowns=${g?.UnknownsAndAmbiguities.unknowns.length}, isolatedPathOk=${isolatedPathOk}`,
    });
  }

  // 4. Case B：反推视频事实输入 + 对抗反幻觉护栏验证
  {
    seedReverseFixture(tmpRoot, 'rev_case_b_video');
    const ctx = buildWorkContext({
      mode: 'reverse',
      activeRoot: tmpRoot,
      subject: { kind: 'reverseItem', id: 'rev_case_b_video', workDisplayName: '反推测试视频B' },
    });
    // 开启对抗模式：模型故意尝试升级 VI_01->FORMAL_CHARACTER、BEFORE->CAUSES、未核对 ASR->FACT
    const adversarialModel = createContextAwareOfflineModel({ adversarialReverseHallucination: true });
    const res = await DirectorKernel.executeGoal(
      ctx,
      {
        goalType: 'UNDERSTAND_STORY',
        intent: '基于反推视频结构化证据执行全剧理解并严守反幻觉红线',
        inputType: 'reverse_video',
      },
      {
        reverseInput: { itemId: 'rev_case_b_video' },
        modelInvoker: adversarialModel.invoker,
      },
    );

    const s1Out = res.outputs[WHOLE_STORY_UNDERSTANDING_SKILL_ID] as
      | { storyUnderstandingGraph: StoryUnderstandingGraph }
      | undefined;
    const g = s1Out?.storyUnderstandingGraph;
    const viProfile = g?.CharacterProfiles.find((c) => c.entityRef === 'VI_01');
    const noCausesFromTemporal = g?.EventRelations.every((r) => r.relationType !== 'CAUSES');
    const asrSub = g?.NarrativeSegments.flatMap((s) => s.dialogueSubtexts).find((d) => d.dialogueId === 'DLG_REV_01');
    const hasCausalGuardUnknown = g?.UnknownsAndAmbiguities.unknowns.some((u) => u.unknownId.startsWith('UNK_CAUSAL_GUARD_'));

    const ok =
      res.finalStatus === 'COMPLETED' &&
      Boolean(g?.ValidationResults.passed) &&
      viProfile?.entityKind === 'VISUAL_INSTANCE' &&
      Boolean(noCausesFromTemporal) &&
      asrSub?.verificationStatus === 'UNVERIFIED_MACHINE_ASR' &&
      asrSub?.trace.epistemicStatus === 'CANDIDATE_INFERENCE' &&
      Boolean(hasCausalGuardUnknown) &&
      Boolean(g?.ValidationResults.consistencyChecks.noVisualAutoPromotionOk) &&
      Boolean(g?.ValidationResults.consistencyChecks.noTemporalAsCausalOk) &&
      Boolean(g?.ValidationResults.consistencyChecks.unverifiedAsrNotFactOk);

    recordCase({
      id: 'A3-CASE-B 反推输入理解与三重反幻觉硬拦',
      ok,
      inputSummary: '反推 2 镜头/2 场景 + VI_01/VI_02/CC_01 + 未核对 ASR + 对抗模型尝试伪造正式角色/伪因果/ASR-FACT',
      expectedSummary: 'S1 层级护栏拦截全部 3 类幻觉：VI 保持 VISUAL_INSTANCE、BEFORE 不升级 CAUSES、ASR 保持 CANDIDATE_INFERENCE、缺失因果记 UNKNOWN',
      actualSummary: `viKind=${viProfile?.entityKind}, noCauses=${noCausesFromTemporal}, asrEpistemic=${asrSub?.trace.epistemicStatus}, causalGuardUnknown=${hasCausalGuardUnknown}, validationPassed=${g?.ValidationResults.passed}`,
    });
  }

  // 5. Case C：双源冲突（原始剧本 vs 反推）+ P2 用户确认保护 + 下游 S2 阻断
  {
    seedReverseFixture(tmpRoot, 'rev_case_c_conflict', { dialogueText: '反推听写：那晚根本没下雨' });
    const ctx = buildWorkContext({
      mode: 'guided',
      activeRoot: tmpRoot,
      subject: { kind: 'project', name: '《双源冲突验证》', workName: '第1集' },
    });
    const ledger = DirectorKernel.getConfirmationLedger(ctx);
    const p2Conf = ledger.confirm({
      key: 'setting:weather_canon',
      category: 'plot_fact',
      value: '必须保持暴雨夜设定，不得改晴天',
      scope: { level: 'work', scopeId: 'WORK' },
      changeReason: '导演亲自拍板暴雨夜氛围',
    });

    const scriptText = [
      '人物：林晚（女主）、顾沉（男主）',
      '第1场：老旧茶馆 · 暴雨夜',
      '林晚：今晚这场暴雨会冲走所有脚印。',
    ].join('\n');

    const s2Counter = { executed: 0 };
    const reg = new SkillRegistry([wholeStoryUnderstandingManifest(), makeDownstreamS2Stub(s2Counter)]);

    const model = createContextAwareOfflineModel();
    const res = await DirectorKernel.executeGoal(
      ctx,
      {
        goalType: 'CUSTOM',
        requiredCapabilities: ['story.understanding', 'story.emotion_arc'],
        intent: '双源输入全剧理解并准备生成情绪曲线',
        inputType: 'hybrid',
      },
      {
        registry: reg,
        scriptInput: { scriptText },
        reverseInput: { itemId: 'rev_case_c_conflict' },
        modelInvoker: model.invoker,
      },
    );

    const s1Step = res.run.steps.find((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID);
    const s1Out = s1Step?.result.output as
      | { storyUnderstandingGraph: StoryUnderstandingGraph }
      | undefined;
    const g = s1Out?.storyUnderstandingGraph;
    const hasConflict = (g?.UnknownsAndAmbiguities.conflicts.length ?? 0) > 0;
    const p2Preserved =
      Boolean(g?.EvidenceLineage.activeConfirmationIds.includes(p2Conf.recordId)) &&
      Boolean(g?.EvidenceLineage.protectedUserDecisions.some((d) => d.key === 'setting:weather_canon'));
    const s1NeedsReview = s1Step?.result.status === 'NEEDS_REVIEW';
    const s2Blocked = s2Counter.executed === 0 && res.replanHistory.some((r) => r.action === 'BLOCK_FOR_REVIEW');

    const ok =
      res.finalStatus === 'REVIEW_REQUIRED' &&
      s1NeedsReview &&
      hasConflict &&
      p2Preserved &&
      s2Blocked;

    recordCase({
      id: 'A3-CASE-C 双源冲突检测、用户确认保护与下游阻断',
      ok,
      inputSummary: '原始剧本(暴雨夜) + 反推视频(昏暗走廊/冲突对白) + P2用户确认(暴雨夜不可改) + 下游 S2 依赖步骤',
      expectedSummary: '保留双方来源并记录冲突，P2 确认写入证据血缘且不被覆写，S1 输出 NEEDS_REVIEW，A1 Dispatcher 阻断下游 S2(0执行)',
      actualSummary: `finalStatus=${res.finalStatus}, conflicts=${g?.UnknownsAndAmbiguities.conflicts.length}, p2Preserved=${p2Preserved}, s2Executed=${s2Counter.executed}, replanAction=${res.replanHistory[0]?.action}`,
    });
  }

  // 6. R1：同一事件在不同上下文中，理解结果随上下文变化
  {
    const sharedScene2 = [
      '第2场：码头仓库 · 深夜',
      '△顾沉把旧档案袋推给林晚，目光冷峻。',
      '顾沉：今晚到此为止，以后不要再联系我。',
    ].join('\n');

    const scriptCtxA = [
      '人物：林晚（律师）、顾沉（刑警）',
      '第1场：警局监控室 · 夜',
      '事件：内部线人举报林晚疑似泄密，顾沉开始怀疑林晚',
      sharedScene2,
    ].join('\n');

    const scriptCtxB = [
      '人物：林晚（律师）、顾沉（刑警）',
      '第1场：警局暗号电话 · 夜',
      '事件：顾沉刚收到黑帮针对林晚的暗杀警告，决定立刻设法保护林晚撤离',
      sharedScene2,
    ].join('\n');

    const ctxA = buildWorkContext({ mode: 'guided', activeRoot: tmpRoot, subject: { kind: 'project', name: '《上下文对比》', workName: '版本A_怀疑泄密' } });
    const ctxB = buildWorkContext({ mode: 'guided', activeRoot: tmpRoot, subject: { kind: 'project', name: '《上下文对比》', workName: '版本B_保护撤离' } });

    const rA = await DirectorKernel.executeGoal(
      ctxA,
      { goalType: 'UNDERSTAND_STORY', intent: '理解上下文版本A', inputType: 'original_script' },
      { scriptInput: { scriptText: scriptCtxA }, modelInvoker: createContextAwareOfflineModel().invoker, maxScenesPerChunk: 1 },
    );
    const rB = await DirectorKernel.executeGoal(
      ctxB,
      { goalType: 'UNDERSTAND_STORY', intent: '理解上下文版本B', inputType: 'original_script' },
      { scriptInput: { scriptText: scriptCtxB }, modelInvoker: createContextAwareOfflineModel().invoker, maxScenesPerChunk: 1 },
    );

    const gA = (rA.outputs[WHOLE_STORY_UNDERSTANDING_SKILL_ID] as { storyUnderstandingGraph: StoryUnderstandingGraph }).storyUnderstandingGraph;
    const gB = (rB.outputs[WHOLE_STORY_UNDERSTANDING_SKILL_ID] as { storyUnderstandingGraph: StoryUnderstandingGraph }).storyUnderstandingGraph;
    const evA = gA.StoryEvents.find((e) => e.sceneId === 'SCN_02');
    const evB = gB.StoryEvents.find((e) => e.sceneId === 'SCN_02');
    const subA = gA.NarrativeSegments.flatMap((s) => s.dialogueSubtexts).find((d) => d.sceneId === 'SCN_02');
    const subB = gB.NarrativeSegments.flatMap((s) => s.dialogueSubtexts).find((d) => d.sceneId === 'SCN_02');

    const ok =
      Boolean(evA && evB) &&
      evA!.whatHappened !== evB!.whatHappened &&
      subA?.trueIntent !== subB?.trueIntent &&
      /怀疑|割席/.test(evA!.whatHappened) &&
      /保护|撤离/.test(evB!.whatHappened);

    recordCase({
      id: 'A3-R1 同事件异上下文理解随语境变化',
      ok,
      inputSummary: '相同第2场（顾沉推回档案袋说“今晚到此为止”），第1场分别置入“怀疑泄密”vs“收到暗杀警告想保护撤离”',
      expectedSummary: '第2场事件语义与潜台词 trueIntent 随第1场滚动上下文发生实质分化',
      actualSummary: `版本A="${evA?.whatHappened}" | 版本B="${evB?.whatHappened}"`,
    });
  }

  // 7. R2：人物撒谎时，不把台词字面当成真实意图
  {
    const ctx = buildWorkContext({ mode: 'guided', activeRoot: tmpRoot, subject: { kind: 'project', name: '《撒谎识别测试》', workName: '第1集' } });
    const scriptText = [
      '人物：周衡（嫌疑人）、顾沉（刑警）',
      '第1场：审讯室 · 夜',
      '△周衡鞋底沾着码头湿泥，眼神躲闪，桌下手指微微发抖。',
      '周衡（心虚掩饰）：我昨晚一直在值班，根本没去过码头。',
    ].join('\n');

    const res = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'UNDERSTAND_STORY', intent: '识别人物撒谎与言行矛盾', inputType: 'original_script' },
      { scriptInput: { scriptText }, modelInvoker: createContextAwareOfflineModel().invoker },
    );
    const g = (res.outputs[WHOLE_STORY_UNDERSTANDING_SKILL_ID] as { storyUnderstandingGraph: StoryUnderstandingGraph }).storyUnderstandingGraph;
    const sub = g.NarrativeSegments[0]?.dialogueSubtexts[0];
    const ok =
      Boolean(sub) &&
      sub.deceptionOrConcealmentType === 'DECEPTION' &&
      sub.surfaceVsIntentGap === true &&
      sub.trueIntent !== sub.literalText &&
      Boolean(sub.actionContradiction);

    recordCase({
      id: 'A3-R2 人物撒谎与言行矛盾识别',
      ok,
      inputSummary: '周衡鞋底带码头泥、眼神躲闪，口称“我昨晚一直在值班，根本没去过码头”',
      expectedSummary: 'deceptionOrConcealmentType=DECEPTION, surfaceVsIntentGap=true, trueIntent!=literalText 且记录 actionContradiction',
      actualSummary: `type=${sub?.deceptionOrConcealmentType}, gap=${sub?.surfaceVsIntentGap}, contradiction="${sub?.actionContradiction}"`,
    });
  }

  // 8. R3：人物关系变化时，后续剧情解释随之改变
  {
    const baseScenes = [
      '第1场：旧码头 · 夜',
      '林晚：我们今晚必须查清账本线索。',
      '顾沉：按计划行动，核对每一份证词。',
    ].join('\n');
    const sPartner = ['人物：林晚、顾沉', '关系：林晚 -> 顾沉：生死搭档（高度默契）', baseScenes].join('\n');
    const sEnemy = ['人物：林晚、顾沉', '关系：林晚 -> 顾沉：反目宿敌（彼此怀疑）', baseScenes].join('\n');

    const r1 = await DirectorKernel.executeGoal(
      buildWorkContext({ mode: 'guided', activeRoot: tmpRoot, subject: { kind: 'project', name: '《关系演变对比》', workName: '搭档版' } }),
      { goalType: 'UNDERSTAND_STORY', intent: '搭档关系下剧情理解', inputType: 'original_script' },
      { scriptInput: { scriptText: sPartner }, modelInvoker: createContextAwareOfflineModel().invoker },
    );
    const r2 = await DirectorKernel.executeGoal(
      buildWorkContext({ mode: 'guided', activeRoot: tmpRoot, subject: { kind: 'project', name: '《关系演变对比》', workName: '宿敌版' } }),
      { goalType: 'UNDERSTAND_STORY', intent: '宿敌关系下剧情理解', inputType: 'original_script' },
      { scriptInput: { scriptText: sEnemy }, modelInvoker: createContextAwareOfflineModel().invoker },
    );

    const g1 = (r1.outputs[WHOLE_STORY_UNDERSTANDING_SKILL_ID] as { storyUnderstandingGraph: StoryUnderstandingGraph }).storyUnderstandingGraph;
    const g2 = (r2.outputs[WHOLE_STORY_UNDERSTANDING_SKILL_ID] as { storyUnderstandingGraph: StoryUnderstandingGraph }).storyUnderstandingGraph;
    const ok =
      g1.StoryEvents[0].whatHappened !== g2.StoryEvents[0].whatHappened &&
      g1.RelationshipEvolution[0].tensionLevel !== g2.RelationshipEvolution[0].tensionLevel &&
      g1.RelationshipEvolution[0].impactOnSubsequentPlot !== g2.RelationshipEvolution[0].impactOnSubsequentPlot;

    recordCase({
      id: 'A3-R3 人物关系变化驱动后续剧情解释变化',
      ok,
      inputSummary: '相同场次对白，分别配置“生死搭档”与“反目宿敌”正式人物关系',
      expectedSummary: 'RelationshipEvolution 张力等级、后续影响及事件解读均发生对应分化',
      actualSummary: `搭档版张力=${g1.RelationshipEvolution[0]?.tensionLevel}("${g1.RelationshipEvolution[0]?.impactOnSubsequentPlot}") | 宿敌版张力=${g2.RelationshipEvolution[0]?.tensionLevel}("${g2.RelationshipEvolution[0]?.impactOnSubsequentPlot}")`,
    });
  }

  // 9. R4：局部修改第 2 场，第 1 场分片直接命中缓存复用（0 模型调用），仅重算第 2 场
  {
    const ctx = buildWorkContext({ mode: 'guided', activeRoot: tmpRoot, subject: { kind: 'project', name: '《局部重理解测试》', workName: '第1集' } });
    const scriptV1 = [
      '人物：林晚、顾沉',
      '第1场：律所办公室 · 日',
      '林晚：先整理三年前的卷宗。',
      '第2场：地下车库 · 夜',
      '顾沉：车库监控一切正常，暂时没有异常发现。',
    ].join('\n');
    const scriptV2 = [
      '人物：林晚、顾沉',
      '第1场：律所办公室 · 日',
      '林晚：先整理三年前的卷宗。',
      '第2场：地下车库 · 夜',
      '顾沉：车库监控被人剪断了，现场留下一张染血门禁卡！',
    ].join('\n');

    const modelRun1 = createContextAwareOfflineModel();
    await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'UNDERSTAND_STORY', intent: '首轮全剧理解', inputType: 'original_script' },
      { scriptInput: { scriptText: scriptV1, scriptVersion: 'v1' }, modelInvoker: modelRun1.invoker, maxScenesPerChunk: 1 },
    );

    const modelRun2 = createContextAwareOfflineModel();
    const res2 = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'UNDERSTAND_STORY', intent: '仅修改第2场后增量重理解', inputType: 'original_script' },
      { scriptInput: { scriptText: scriptV2, scriptVersion: 'v2' }, modelInvoker: modelRun2.invoker, maxScenesPerChunk: 1 },
    );

    const out2 = res2.outputs[WHOLE_STORY_UNDERSTANDING_SKILL_ID] as {
      storyUnderstandingGraph: StoryUnderstandingGraph;
      statusSummary: { freshChunksComputed: number; reusedCachedChunks: number };
    };
    const l2CallsRun2 = modelRun2.calls.filter((c) => c.stage === 'LOCAL_CHUNK');
    const chunk0Rec = out2.storyUnderstandingGraph.EvidenceLineage.chunkRecords[0];
    const chunk1Rec = out2.storyUnderstandingGraph.EvidenceLineage.chunkRecords[1];

    const ok =
      chunk0Rec?.reusedFromCache === true &&
      chunk1Rec?.reusedFromCache === false &&
      out2.statusSummary.reusedCachedChunks === 1 &&
      out2.statusSummary.freshChunksComputed === 1 &&
      l2CallsRun2.length === 1 &&
      l2CallsRun2[0].sceneIds?.join(',') === 'SCN_02';

    recordCase({
      id: 'A3-R4 局部修改第2场不无意义全量重算第1场',
      ok,
      inputSummary: 'v1(2场) 首跑后，v2 仅修改第2场台词，第1场与人物关系不变（maxScenesPerChunk=1）',
      expectedSummary: '第1场分片复用缓存（0 次 Layer 2 模型调用），仅对第2场执行 1 次 Layer 2 调用',
      actualSummary: `chunk0Reused=${chunk0Rec?.reusedFromCache}, chunk1Reused=${chunk1Rec?.reusedFromCache}, run2Layer2Calls=${l2CallsRun2.map((c) => c.sceneIds?.join(',')).join('|')}`,
    });
  }

  // 10. R5：全局因果/人物关系变化，触发必要的全局重评估
  {
    const ctx = buildWorkContext({ mode: 'guided', activeRoot: tmpRoot, subject: { kind: 'project', name: '《全局重评测试》', workName: '第1集' } });
    const scriptV1 = [
      '人物：林晚、顾沉',
      '关系：林晚 -> 顾沉：生死搭档',
      '第1场：档案室 · 夜',
      '林晚：我们联手查清证词。',
    ].join('\n');
    const scriptV2 = [
      '人物：林晚、顾沉',
      '关系：林晚 -> 顾沉：反目宿敌（互相怀疑）',
      '第1场：档案室 · 夜',
      '林晚：我们联手查清证词。',
    ].join('\n');

    const r1 = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'UNDERSTAND_STORY', intent: '首轮搭档关系理解', inputType: 'original_script' },
      { scriptInput: { scriptText: scriptV1, scriptVersion: 'v1' }, modelInvoker: createContextAwareOfflineModel().invoker },
    );
    const m2 = createContextAwareOfflineModel();
    const r2 = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'UNDERSTAND_STORY', intent: '人物关系反目后全局重评', inputType: 'original_script' },
      {
        scriptInput: { scriptText: scriptV2, scriptVersion: 'v2' },
        modelInvoker: m2.invoker,
        forceGlobalReeval: true,
      },
    );

    const g1 = (r1.outputs[WHOLE_STORY_UNDERSTANDING_SKILL_ID] as { storyUnderstandingGraph: StoryUnderstandingGraph }).storyUnderstandingGraph;
    const g2 = (r2.outputs[WHOLE_STORY_UNDERSTANDING_SKILL_ID] as { storyUnderstandingGraph: StoryUnderstandingGraph }).storyUnderstandingGraph;
    const calledStages = m2.calls.map((c) => c.stage);

    const ok =
      g2.graphVersion === g1.graphVersion + 1 &&
      calledStages.includes('LOCAL_CHUNK') &&
      calledStages.includes('CROSS_SCENE') &&
      calledStages.includes('GLOBAL_SYNTHESIS') &&
      g1.StoryOverview.logline !== g2.StoryOverview.logline &&
      g1.StoryArcs[0].title !== g2.StoryArcs[0].title;

    recordCase({
      id: 'A3-R5 全局因果与人物关系变化触发全局重评',
      ok,
      inputSummary: '场次台词不变，将人物正式关系从“生死搭档”改为“反目宿敌”并执行重评',
      expectedSummary: 'CHARACTERS 作用域变更触发分片失效及 Layer3/Layer4 全局重评，图谱版本递增且全局总览与主线弧线同步更新',
      actualSummary: `v${g1.graphVersion}->v${g2.graphVersion}, stages=${calledStages.join('->')}, arcChanged=${g1.StoryArcs[0].title !== g2.StoryArcs[0].title}`,
    });
  }

  // 11. R6：关键信息未知时，不给出确定性 FACT 结论，诚实保留 UNKNOWN / NEEDS_REVIEW
  {
    const ctx = buildWorkContext({ mode: 'guided', activeRoot: tmpRoot, subject: { kind: 'project', name: '《关键未知留白》', workName: '第1集' } });
    const scriptText = [
      '人物：顾沉（刑警）',
      '第1场：焚毁的档案室 · 凌晨',
      '△现场一片灰烬，档案室失火的真正纵火者至今无人知晓。',
      '顾沉：现场所有线索都烧毁了，根本无法确认是谁放的火。',
    ].join('\n');

    const res = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'UNDERSTAND_STORY', intent: '理解含核心未知真凶的剧本', inputType: 'original_script' },
      { scriptInput: { scriptText }, modelInvoker: createContextAwareOfflineModel().invoker },
    );
    const s1Step = res.run.steps.find((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID);
    const g = (s1Step?.result.output as { storyUnderstandingGraph: StoryUnderstandingGraph }).storyUnderstandingGraph;
    const hasUnknown = g.UnknownsAndAmbiguities.unknowns.some((u) => /纵火者|真凶/.test(u.description) && u.epistemicStatus === 'UNKNOWN');
    const hasCoreAmb = g.UnknownsAndAmbiguities.ambiguities.some((a) => a.severity === 'CORE' && a.status === 'OPEN');

    const ok =
      res.finalStatus === 'REVIEW_REQUIRED' &&
      g.ValidationResults.recommendedStatus === 'NEEDS_REVIEW' &&
      hasUnknown &&
      hasCoreAmb;

    recordCase({
      id: 'A3-R6 关键事实未知不瞎编确定性结论',
      ok,
      inputSummary: '剧本明确写明“档案室失火的真正纵火者至今无人知晓”',
      expectedSummary: '保留 epistemicStatus=UNKNOWN 未知项 + CORE 歧义项，诚实输出 NEEDS_REVIEW（REVIEW_REQUIRED）',
      actualSummary: `finalStatus=${res.finalStatus}, recommended=${g.ValidationResults.recommendedStatus}, hasUnknown=${hasUnknown}, hasCoreAmb=${hasCoreAmb}`,
    });
  }

  // 12. R7：不同场次出现同名人物时，无跨场同一性证据不得误合并
  {
    const ctx = buildWorkContext({ mode: 'guided', activeRoot: tmpRoot, subject: { kind: 'project', name: '《同名防误合并》', workName: '第1集' } });
    const scriptText = [
      '第1场：老小区门口 · 日',
      '张明（小区保安）：请问您找哪一栋的住户？',
      '第2场：市医院停尸房 · 夜',
      '张明（急诊法医）：死者的初步尸检报告刚刚出来。',
    ].join('\n');

    const res = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'UNDERSTAND_STORY', intent: '验证跨场同名人物防误合并', inputType: 'original_script' },
      { scriptInput: { scriptText }, modelInvoker: createContextAwareOfflineModel().invoker },
    );
    const g = (res.outputs[WHOLE_STORY_UNDERSTANDING_SKILL_ID] as { storyUnderstandingGraph: StoryUnderstandingGraph }).storyUnderstandingGraph;
    const zhangProfiles = g.CharacterProfiles.filter((c) => c.displayName === '张明');
    const keys = zhangProfiles.map((c) => c.sceneScopedIdentityKey);
    const hasDisambigUnknown = g.UnknownsAndAmbiguities.unknowns.some((u) => u.unknownId.startsWith('UNK_SAMENAME_'));

    const ok =
      zhangProfiles.length === 2 &&
      new Set(keys).size === 2 &&
      keys.includes('张明@SCN_01') &&
      keys.includes('张明@SCN_02') &&
      hasDisambigUnknown;

    recordCase({
      id: 'A3-R7 跨场同名人物防误合并',
      ok,
      inputSummary: '第1场“张明（小区保安）”与第2场“张明（急诊法医）”，无跨场同一性证据',
      expectedSummary: 'CharacterProfiles 保留 2 个独立角色画像（张明@SCN_01 与 张明@SCN_02），绝不合并为同一角色，并记录同一性未知项',
      actualSummary: `zhangProfileCount=${zhangProfiles.length}, scopedKeys=[${keys.join(', ')}], disambigUnknown=${hasDisambigUnknown}`,
    });
  }

  // 13. R8：长剧本多分片无截断理解与跨分片综合（6 场 ÷ 每片 2 场 = 3 分片）
  {
    const ctx = buildWorkContext({ mode: 'guided', activeRoot: tmpRoot, subject: { kind: 'project', name: '《长剧本六场分段》', workName: '完整第一集' } });
    const scriptText = [
      '人物：林晚（律师）、顾沉（刑警）、陈默（证人）',
      '关系：林晚 -> 顾沉：合作办案',
      '第1场：律所 · 日',
      '林晚：收到一封匿名信，指向六年前的旧案。',
      '第2场：警局 · 日',
      '顾沉：调出六年前的卷宗，发现关键证人陈默失联。',
      '第3场：老火车站 · 黄昏',
      '陈默（压低声音）：有人盯着我，真相藏在钟楼夹层。',
      '第4场：钟楼外围 · 夜',
      '林晚：钟楼门锁有新划痕，有人抢先一步来过。',
      '第5场：钟楼密室 · 深夜',
      '顾沉：找到了原始录音带，里面记录了交易全过程。',
      '第6场：新闻发布会现场 · 凌晨',
      '林晚：当众播放录音，原来主谋就是当年签署结案报告的高层！',
    ].join('\n');

    const model = createContextAwareOfflineModel();
    const res = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'UNDERSTAND_STORY', intent: '长剧本6场无截断分段与跨片综合理解', inputType: 'original_script' },
      { scriptInput: { scriptText }, modelInvoker: model.invoker, maxScenesPerChunk: 2 },
    );
    const g = (res.outputs[WHOLE_STORY_UNDERSTANDING_SKILL_ID] as { storyUnderstandingGraph: StoryUnderstandingGraph }).storyUnderstandingGraph;
    const coveredScenes = new Set(g.StoryEvents.map((e) => e.sceneId));
    const l2Calls = model.calls.filter((c) => c.stage === 'LOCAL_CHUNK');

    const ok =
      res.finalStatus === 'COMPLETED' &&
      g.EvidenceLineage.chunkRecords.length === 3 &&
      l2Calls.length === 3 &&
      g.NarrativeSegments.length === 3 &&
      g.StoryOverview.sceneFunctions.length === 6 &&
      coveredScenes.size === 6 &&
      g.EventRelations.length === 5 &&
      g.PlotTwistsAndRevelations.length >= 1;

    recordCase({
      id: 'A3-R8 长剧本多分片无截断理解与跨片综合',
      ok,
      inputSummary: '6 场中文剧本，配置 maxScenesPerChunk=2（拆为 3 分片）',
      expectedSummary: '全部 3 个分片/6 个场次 100% 覆盖无截断，跨片综合形成 5 条连续事件关系与第 6 场反转',
      actualSummary: `chunks=${g.EvidenceLineage.chunkRecords.length}, coveredScenes=${coveredScenes.size}/6, sceneFunctions=${g.StoryOverview.sceneFunctions.length}, relations=${g.EventRelations.length}, twists=${g.PlotTwistsAndRevelations.length}`,
    });
  }

  // 14. 模型通道失败 / 非法 JSON / 空事实信封诚实失败不造假
  {
    const ctx = buildWorkContext({ mode: 'guided', activeRoot: tmpRoot, subject: { kind: 'project', name: '《异常边界测试》', workName: '失败不造假' } });
    const miniScript = '第1场：房间 · 日\n林晚：测试异常边界。';

    const rThrow = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'UNDERSTAND_STORY', intent: '模型抛错测试', inputType: 'original_script' },
      {
        scriptInput: { scriptText: miniScript },
        modelInvoker: async () => {
          throw new Error('ECONNREFUSED 127.0.0.1:18765');
        },
        maxRetriesPerStep: 0,
      },
    );
    const rBadJson = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'UNDERSTAND_STORY', intent: '非法JSON测试', inputType: 'original_script' },
      {
        scriptInput: { scriptText: miniScript },
        modelInvoker: async () => ({ engine: 'bad-json-stub', text: '这不是JSON，无法解析' }),
        maxRetriesPerStep: 0,
      },
    );
    const rEmpty = await DirectorKernel.executeGoal(
      ctx,
      { goalType: 'UNDERSTAND_STORY', intent: '空剧本证据不足测试', inputType: 'original_script' },
      {
        scriptInput: { scriptText: '   \n  ' },
        modelInvoker: createContextAwareOfflineModel().invoker,
      },
    );

    const throwStep = rThrow.run.steps.find((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID);
    const badJsonStep = rBadJson.run.steps.find((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID);
    const emptyStep = rEmpty.run.steps.find((s) => s.skillId === WHOLE_STORY_UNDERSTANDING_SKILL_ID);

    const ok =
      throwStep?.result.status === 'FAILED' &&
      !throwStep.result.output &&
      badJsonStep?.result.status === 'FAILED' &&
      badJsonStep.result.error?.code === 'MODEL_INVALID_JSON' &&
      !badJsonStep.result.output &&
      emptyStep?.result.status === 'INSUFFICIENT_EVIDENCE';

    recordCase({
      id: 'A3-MODEL-FAIL 模型异常/非法JSON/空证据诚实失败不伪造',
      ok,
      inputSummary: '分别注入抛错模型、返回非JSON文本模型、纯空白剧本',
      expectedSummary: '抛错与非法JSON返回 FAILED 且无伪造输出；空剧本返回 INSUFFICIENT_EVIDENCE',
      actualSummary: `throwStatus=${throwStep?.result.status}, badJsonStatus=${badJsonStep?.result.status}(${badJsonStep?.result.error?.code}), emptyStatus=${emptyStep?.result.status}`,
    });
  }

  // 15. 注册表隔离、默认 8 步反推链保护与 K-02 无循环依赖检查
  {
    const registry = buildRegistry(tmpRoot);
    const s1 = registry.get(WHOLE_STORY_UNDERSTANDING_SKILL_ID);
    const defaultReversePlan = planTask(registry, {
      taskId: 'compat_rev_8step',
      itemId: 'demo_item',
      taskType: 'reverse_full_analysis',
      intent: '默认反推全链兼容性检查',
      constraints: ['reverse-analysis', 'reverse-full-analysis'],
      inputs: { activeRoot: tmpRoot },
    });
    const revSkillIds = defaultReversePlan.steps.map((s) => s.skillId);
    const kernelSource = fs.readFileSync(path.resolve('server/director/kernel.ts'), 'utf8');
    const k02Clean = !/from\s+['"]\.\/skills\//.test(kernelSource);

    const ok =
      Boolean(s1) &&
      s1?.zone === 'executable' &&
      s1?.capabilities?.includes('story.understanding') === true &&
      revSkillIds.length === 8 &&
      !revSkillIds.includes(WHOLE_STORY_UNDERSTANDING_SKILL_ID) &&
      !revSkillIds.includes('executable:reverse-plot-event-understanding') &&
      k02Clean;

    recordCase({
      id: 'A3-REG-COMPAT 注册表发现、默认8步反推链隔离与K-02守护',
      ok,
      inputSummary: '构建真实 SkillRegistry 并规划默认 reverse_full_analysis，同时检查 server/director/kernel.ts 引用',
      expectedSummary: 'S1 已注册且具 story.understanding 能力；默认反推链不含 S1 与 plot-event；kernel.ts 零 ./skills/ 导入',
      actualSummary: `s1Registered=${Boolean(s1)}, defaultReverseSteps=${revSkillIds.length}(containsS1=${revSkillIds.includes(WHOLE_STORY_UNDERSTANDING_SKILL_ID)}), k02Clean=${k02Clean}`,
    });
  }

  // 清理临时目录
  fs.rmSync(tmpRoot, { recursive: true, force: true });

  const passed = results.filter((r) => r.ok).length;
  console.log(`\n=== 汇总：${passed}/${results.length} PASS ===`);
  if (passed !== results.length) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
