/**
 * AI 导演 · 统一事实适配层（ProjectFactsAdapter & ReverseFactsAdapter · V2 阶段 A2）。
 *
 * 职责：
 * 1. ProjectFactsAdapter：把原始剧本（文件或文本/结构化输入）转换为 UnifiedStoryFactsEnvelope；
 * 2. ReverseFactsAdapter：把反推工作台产物（analysis.json + P0-B/P0-C/plot_understanding 证据）
 *    以严格只读方式转换为 UnifiedStoryFactsEnvelope，并留存全部原始文件 SHA256；
 * 3. mergeScriptAndReverseEnvelopes：当同一作品同时具备原始剧本与反推证据时，
 *    按 P3 > P4/P5 原则保留双方来源，绝不让反推覆盖原始剧本，冲突显式记录在 conflicts[]。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createReverseStorageAdapter } from '../reverse-storage.ts';
import {
  FACTS_ENVELOPE_SCHEMA_VERSION,
  computeEnvelopeScopeDigests,
  evaluateEnvelopeIntegrity,
  loadLatestFactsEnvelope,
  persistFactsEnvelope,
  sha256File,
  sha256String,
  type AuthorityLevel,
  type EpistemicStatus,
  type EvidenceRef,
  type FactRecordMeta,
  type SourceArtifactFingerprint,
  type UnifiedActionFact,
  type UnifiedAmbiguityItem,
  type UnifiedCharacterFact,
  type UnifiedDialogueFact,
  type UnifiedEventFact,
  type UnifiedFactConflict,
  type UnifiedIdentityCandidateFact,
  type UnifiedRelationFact,
  type UnifiedSceneFact,
  type UnifiedShotFact,
  type UnifiedStoryFactsEnvelope,
  type UnifiedUnknownItem,
  type UnifiedUserSettingFact,
  type UnifiedVisualInstanceFact,
} from './facts-envelope.ts';
import { assertWithinRoot, type ResolvedWorkIdentity } from './project-identity.ts';

// ---- ProjectFactsAdapter（原始剧本输入适配） --------------------------------

export interface ProjectScriptInput {
  identity: ResolvedWorkIdentity;
  /** 原始剧本文本（与 scriptFilePath 二选一或同时提供）。 */
  scriptText?: string;
  /** 原始剧本文件路径（必须在项目目录或 activeRoot 范围内）。 */
  scriptFilePath?: string;
  /** 剧本版本号（如 'v1' / '1.0'）。 */
  scriptVersion?: string;
  /** 可选结构化人物补充（来自用户立项卡/角色表）。 */
  characters?: Array<{ name: string; aliases?: string[]; roleDescription?: string; traits?: string[] }>;
  /** 可选结构化人物关系补充。 */
  relations?: Array<{ from: string; to: string; relationType: string; description?: string }>;
  /** 用户明确设定（如风格、禁忌、时代背景等）。 */
  explicitSettings?: Array<{ key: string; value: unknown; description?: string }>;
  /** 显式识别的歧义项（可选补充）。 */
  ambiguities?: Array<Omit<UnifiedAmbiguityItem, 'status' | 'evidenceRefs'> & { evidenceRefs?: EvidenceRef[] }>;
  /** 是否持久化到作品隔离存储目录（默认 true）。 */
  persist?: boolean;
}

interface ParsedSceneBlock {
  sceneId: string;
  sceneIndex: number;
  title: string;
  location: string | null;
  timeOfDay: string | null;
  startLine: number;
  endLine: number;
  lines: Array<{ lineNo: number; text: string }>;
}

function makeEvidence(
  sourceType: EvidenceRef['sourceType'],
  sourceId: string,
  locator: string,
  extra?: Partial<EvidenceRef>,
): EvidenceRef {
  return {
    evidenceId: `ev_${crypto.createHash('sha1').update(`${sourceType}:${sourceId}:${locator}`).digest('hex').slice(0, 10)}`,
    sourceType,
    sourceId,
    locator,
    ...extra,
  };
}

function makeScriptMeta(
  sourceId: string,
  version: number,
  scope: FactRecordMeta['scope'],
  evidenceRefs: EvidenceRef[],
  now: string,
  overrides?: Partial<FactRecordMeta>,
): FactRecordMeta {
  return {
    epistemicStatus: 'FACT',
    authorityLevel: 'P3_ORIGINAL_SCRIPT_OR_OFFICIAL_ASSET',
    sourceType: 'original_script',
    sourceId,
    evidenceRefs,
    version,
    scope,
    updatedAt: now,
    ...overrides,
  };
}

function normalizeCharacterId(name: string): string {
  const hash = crypto.createHash('sha1').update(name.trim()).digest('hex').slice(0, 8);
  return `CHAR_${hash}`;
}

function parseScriptHeaderSections(
  lines: string[],
  sourceId: string,
  filePath: string | undefined,
  sha256: string,
  versionNum: number,
  now: string,
): {
  characters: UnifiedCharacterFact[];
  relations: UnifiedRelationFact[];
  settings: UnifiedUserSettingFact[];
  firstSceneLineIndex: number;
} {
  const characters: UnifiedCharacterFact[] = [];
  const charByName = new Map<string, UnifiedCharacterFact>();
  const relations: UnifiedRelationFact[] = [];
  const settings: UnifiedUserSettingFact[] = [];
  let firstSceneLineIndex = lines.length;

  const ensureChar = (name: string, lineNo: number, roleDescription?: string): UnifiedCharacterFact => {
    const clean = name.trim();
    const existing = charByName.get(clean);
    if (existing) {
      if (roleDescription && !existing.roleDescription) existing.roleDescription = roleDescription;
      return existing;
    }
    const charId = normalizeCharacterId(clean);
    const ev = makeEvidence('original_script', sourceId, `${filePath || sourceId}:L${lineNo}`, {
      filePath,
      sha256,
      excerpt: lines[lineNo - 1]?.trim().slice(0, 80),
    });
    const c: UnifiedCharacterFact = {
      characterId: charId,
      name: clean,
      aliases: [],
      ...(roleDescription ? { roleDescription } : {}),
      traits: [],
      meta: makeScriptMeta(sourceId, versionNum, { level: 'character', scopeId: charId }, [ev], now),
    };
    charByName.set(clean, c);
    characters.push(c);
    return c;
  };

  const sceneHeaderRe = /^(?:#{1,3}\s*)?(?:第\s*(\d+)\s*场|场景\s*(\d+)|SCN[_-]?(\d+)|INT\.|EXT\.)\s*[：:.\-—]?\s*(.*)$/i;

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const raw = lines[i].trim();
    if (!raw) continue;
    if (sceneHeaderRe.test(raw)) {
      firstSceneLineIndex = i;
      break;
    }

    // 人物：林晚（女主，律师）、顾沉（男主，刑警）
    const charMatch = raw.match(/^(?:人物|角色|主要人物)\s*[：:]\s*(.+)$/);
    if (charMatch) {
      const segments: string[] = [];
      let buf = '';
      let depth = 0;
      for (const ch of charMatch[1]) {
        if (ch === '（' || ch === '(') depth += 1;
        else if ((ch === '）' || ch === ')') && depth > 0) depth -= 1;
        if (depth === 0 && /[、,，;；]/.test(ch)) {
          if (buf.trim()) segments.push(buf.trim());
          buf = '';
        } else {
          buf += ch;
        }
      }
      if (buf.trim()) segments.push(buf.trim());
      for (const seg of segments) {
        const paren = seg.match(/^([^（(]+)[（(]([^）)]+)[）)]$/);
        if (paren) ensureChar(paren[1], lineNo, paren[2].trim());
        else ensureChar(seg, lineNo);
      }
      continue;
    }

    // 关系：林晚 -> 顾沉：前未婚夫妻（因三年前旧案决裂）
    const relMatch = raw.match(/^(?:人物关系|角色关系|关系)\s*[：:]\s*(.+)$/);
    if (relMatch) {
      const items = relMatch[1].split(/[;；]+/).map((s) => s.trim()).filter(Boolean);
      for (const item of items) {
        const m = item.match(/^(.+?)\s*(?:->|→|与|和)\s*(.+?)\s*[：:]\s*(.+)$/);
        if (m) {
          const fromChar = ensureChar(m[1], lineNo);
          const toChar = ensureChar(m[2], lineNo);
          const relDesc = m[3].trim();
          const relId = `REL_${crypto.createHash('sha1').update(`${fromChar.characterId}:${toChar.characterId}:${relDesc}`).digest('hex').slice(0, 8)}`;
          const ev = makeEvidence('original_script', sourceId, `${filePath || sourceId}:L${lineNo}`, {
            filePath,
            sha256,
            excerpt: item.slice(0, 100),
          });
          relations.push({
            relationId: relId,
            fromRef: fromChar.characterId,
            toRef: toChar.characterId,
            relationType: relDesc.split(/[（(]/)[0].trim() || relDesc,
            description: relDesc,
            isFormalRelation: true,
            meta: makeScriptMeta(sourceId, versionNum, { level: 'character', scopeId: relId }, [ev], now),
          });
        }
      }
      continue;
    }

    // 设定：风格=冷峻悬疑 / 禁忌=不得改写女主身份
    const settingMatch = raw.match(/^(?:设定|用户设定|创作要求|风格设定)\s*[：:]\s*(.+)$/);
    if (settingMatch) {
      const body = settingMatch[1].trim();
      const kv = body.match(/^([^=＝：:]+)\s*[=＝：:]\s*(.+)$/);
      const key = kv ? kv[1].trim() : `setting_L${lineNo}`;
      const val = kv ? kv[2].trim() : body;
      const settingId = `SET_${crypto.createHash('sha1').update(`${key}:${lineNo}`).digest('hex').slice(0, 8)}`;
      const ev = makeEvidence('original_script', sourceId, `${filePath || sourceId}:L${lineNo}`, {
        filePath,
        sha256,
        excerpt: raw.slice(0, 100),
      });
      settings.push({
        settingId,
        key,
        value: val,
        description: raw,
        meta: makeScriptMeta(sourceId, versionNum, { level: 'setting', scopeId: settingId }, [ev], now),
      });
    }
  }

  return { characters, relations, settings, firstSceneLineIndex };
}

function parseSceneBlocks(lines: string[], startIndex: number): ParsedSceneBlock[] {
  const sceneHeaderRe = /^(?:#{1,3}\s*)?(?:第\s*(\d+)\s*场|场景\s*(\d+)|SCN[_-]?(\d+)|INT\.|EXT\.)\s*[：:.\-—]?\s*(.*)$/i;
  const blocks: ParsedSceneBlock[] = [];
  let current: ParsedSceneBlock | null = null;

  for (let i = startIndex; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const raw = lines[i].trim();
    const headerMatch = raw.match(sceneHeaderRe);
    if (headerMatch) {
      if (current) {
        current.endLine = lineNo - 1;
        blocks.push(current);
      }
      const explicitIdx = Number(headerMatch[1] || headerMatch[2] || headerMatch[3] || blocks.length + 1);
      const sceneId = `SCN_${String(explicitIdx).padStart(2, '0')}`;
      const rest = (headerMatch[4] || '').trim();
      // 解析地点与时间（如 "老旧茶馆 · 雨夜" 或 "办公室 - 日" 或 "医院走廊（夜）"）
      let location: string | null = null;
      let timeOfDay: string | null = null;
      if (rest) {
        const parts = rest.split(/[·•|/—\-]+/).map((p) => p.trim()).filter(Boolean);
        if (parts.length >= 2) {
          location = parts[0];
          timeOfDay = parts[parts.length - 1];
        } else {
          const paren = rest.match(/^(.+?)[（(]([^）)]+)[）)]$/);
          if (paren) {
            location = paren[1].trim();
            timeOfDay = paren[2].trim();
          } else {
            location = rest;
          }
        }
      }
      current = {
        sceneId,
        sceneIndex: explicitIdx,
        title: raw.replace(/^#{1,3}\s*/, ''),
        location,
        timeOfDay,
        startLine: lineNo,
        endLine: lineNo,
        lines: [],
      };
      continue;
    }

    if (current && raw) {
      current.lines.push({ lineNo, text: raw });
      current.endLine = lineNo;
    }
  }

  if (current) {
    blocks.push(current);
  } else if (lines.some((l) => l.trim())) {
    // 若整段剧本未写分场标题，作为单场 SCN_01（不捏造地点/时间）
    blocks.push({
      sceneId: 'SCN_01',
      sceneIndex: 1,
      title: '第1场（未标场次）',
      location: null,
      timeOfDay: null,
      startLine: 1,
      endLine: lines.length,
      lines: lines.map((text, idx) => ({ lineNo: idx + 1, text: text.trim() })).filter((x) => Boolean(x.text)),
    });
  }

  return blocks;
}

export class ProjectFactsAdapter {
  /**
   * 把原始剧本输入转换为统一事实信封（UnifiedStoryFactsEnvelope）。
   */
  static adapt(input: ProjectScriptInput): {
    envelope: UnifiedStoryFactsEnvelope;
    persisted?: { versionedPath: string; latestPath: string };
  } {
    const now = new Date().toISOString();
    const { identity } = input;
    let rawText = input.scriptText ?? '';
    let resolvedFilePath: string | undefined;
    let fileSha256: string;
    let byteLength: number;

    if (input.scriptFilePath) {
      // 安全边界：若文件路径存在则验证未越出合法根目录（允许在项目目录或 activeRoot 内）
      const absPath = path.resolve(input.scriptFilePath);
      const allowedRoot = fs.existsSync(identity.projectDirPath)
        ? path.dirname(identity.projectDirPath)
        : path.dirname(absPath);
      assertWithinRoot(allowedRoot, absPath, '原始剧本文件');
      const stat = sha256File(absPath);
      rawText = fs.readFileSync(absPath, 'utf8');
      resolvedFilePath = path.relative(allowedRoot, absPath).split(path.sep).join('/');
      fileSha256 = stat.sha256;
      byteLength = stat.byteLength;
    } else {
      fileSha256 = sha256String(rawText);
      byteLength = Buffer.byteLength(rawText, 'utf8');
    }

    const prevEnvelope = loadLatestFactsEnvelope(identity);
    const envelopeVersion = (prevEnvelope?.envelopeVersion ?? 0) + 1;
    const sourceId = `script:${identity.workId}:${input.scriptVersion || `v${envelopeVersion}`}`;
    const lines = rawText.split(/\r?\n/);

    const sources: SourceArtifactFingerprint[] = [
      {
        sourceId,
        sourceType: 'original_script',
        label: resolvedFilePath || `${identity.workDisplayName}.script`,
        ...(resolvedFilePath ? { filePath: resolvedFilePath } : {}),
        sha256: fileSha256,
        byteLength,
        version: input.scriptVersion || `v${envelopeVersion}`,
        capturedAt: now,
      },
    ];

    const header = parseScriptHeaderSections(lines, sourceId, resolvedFilePath, fileSha256, envelopeVersion, now);
    const charByName = new Map<string, UnifiedCharacterFact>(header.characters.map((c) => [c.name, c]));
    const characters: UnifiedCharacterFact[] = [...header.characters];
    const relations: UnifiedRelationFact[] = [...header.relations];
    const explicitUserSettings: UnifiedUserSettingFact[] = [...header.settings];

    const ensureChar = (name: string, ev: EvidenceRef, roleDescription?: string, traits?: string[]): UnifiedCharacterFact => {
      const clean = name.trim();
      const existing = charByName.get(clean);
      if (existing) {
        if (roleDescription && !existing.roleDescription) existing.roleDescription = roleDescription;
        return existing;
      }
      const charId = normalizeCharacterId(clean);
      const created: UnifiedCharacterFact = {
        characterId: charId,
        name: clean,
        aliases: [],
        ...(roleDescription ? { roleDescription } : {}),
        traits: traits ? [...traits] : [],
        meta: makeScriptMeta(sourceId, envelopeVersion, { level: 'character', scopeId: charId }, [ev], now),
      };
      charByName.set(clean, created);
      characters.push(created);
      return created;
    };

    // 合并调用方显式传入的人物、关系与用户设定
    for (const c of input.characters ?? []) {
      const ev = makeEvidence('original_script', sourceId, `structured:character:${c.name}`, { sha256: fileSha256 });
      const entry = ensureChar(c.name, ev, c.roleDescription, c.traits);
      if (c.aliases?.length) entry.aliases = [...new Set([...entry.aliases, ...c.aliases])];
    }
    for (const r of input.relations ?? []) {
      const ev = makeEvidence('original_script', sourceId, `structured:relation:${r.from}->${r.to}`, { sha256: fileSha256 });
      const fromChar = ensureChar(r.from, ev);
      const toChar = ensureChar(r.to, ev);
      const relId = `REL_${crypto.createHash('sha1').update(`${fromChar.characterId}:${toChar.characterId}:${r.relationType}`).digest('hex').slice(0, 8)}`;
      if (!relations.some((x) => x.relationId === relId)) {
        relations.push({
          relationId: relId,
          fromRef: fromChar.characterId,
          toRef: toChar.characterId,
          relationType: r.relationType,
          description: r.description || r.relationType,
          isFormalRelation: true,
          meta: makeScriptMeta(sourceId, envelopeVersion, { level: 'character', scopeId: relId }, [ev], now),
        });
      }
    }
    for (const s of input.explicitSettings ?? []) {
      const settingId = `SET_${crypto.createHash('sha1').update(s.key).digest('hex').slice(0, 8)}`;
      const ev = makeEvidence('original_script', sourceId, `structured:setting:${s.key}`, { sha256: fileSha256 });
      explicitUserSettings.push({
        settingId,
        key: s.key,
        value: s.value,
        description: s.description || `${s.key}=${String(s.value)}`,
        meta: makeScriptMeta(sourceId, envelopeVersion, { level: 'setting', scopeId: settingId }, [ev], now, {
          authorityLevel: 'P3_ORIGINAL_SCRIPT_OR_OFFICIAL_ASSET',
        }),
      });
    }

    const sceneBlocks = parseSceneBlocks(lines, header.firstSceneLineIndex < lines.length ? header.firstSceneLineIndex : 0);
    const scenes: UnifiedSceneFact[] = [];
    const dialogues: UnifiedDialogueFact[] = [];
    const actions: UnifiedActionFact[] = [];
    const events: UnifiedEventFact[] = [];
    const unknowns: UnifiedUnknownItem[] = [];
    const ambiguities: UnifiedAmbiguityItem[] = [];

    let dlgSeq = 0;
    let actSeq = 0;
    let evSeq = 0;

    for (const block of sceneBlocks) {
      const sceneEv = makeEvidence(
        'original_script',
        sourceId,
        `${resolvedFilePath || sourceId}:L${block.startLine}-L${block.endLine}`,
        {
          filePath: resolvedFilePath,
          sha256: fileSha256,
          excerpt: block.title.slice(0, 100),
        },
      );
      const sceneDialogueIds: string[] = [];
      const sceneParticipants = new Set<string>();
      const rawBlockText = [block.title, ...block.lines.map((l) => l.text)].join('\n');

      // 通用中文剧本动作主体/对象/提及角色归属解析器（BUG-5：严禁按 characters 声明顺序首次 includes 误绑）
      const PRE_OBLIQUE_RE =
        /(?:替|给|向|对|把|朝|跟|与|和|同|由|从|被|让|令|使|叫|请|帮|怕|见|找|找到|看见|撞见|迎面撞见|盯着|盯住|留|留下|拉住|推开|推到|问|质问|拦住|劝|亮给|交给|递给|告诉|提醒|针对|嫁祸|怀疑|揭穿|面对|指向|看向|望向|转向|走向|靠近|远离|躲开|避开|防备|保护|威胁|逼退|击溃|当众揭穿|带走|押走|[打落停映放递指]在)\s*$/;
      const COLLECTIVE_SUBJECT_RE =
        /^(?:两人|二人|三人|四人|众人|大家|他们|她们|双方|彼此|几人|所有人|全场|警员们|法警们|工作人员|听证会|审讯室)/;
      const ADVERBIAL_CLAUSE_RE =
        /^(?:同一时间|与此同时|此时此刻|此时|此刻|随后|紧接着|片刻后|良久|次日(?:清晨|上午|下午|晚间)?|当日(?:清晨|上午|下午|晚间)?|深夜|凌晨|傍晚|清晨|午后|一旁|门外|门内|室内|室外|屋外|屋内|窗边|窗外|台下|台上|桌前|桌上|走廊(?:拐角处|里|内|外)?|会场(?:内|外|中)?|包间(?:内|外)?|天台(?:上)?|大厅(?:内|外)?|角落(?:里|处)?|暗处|远处|近处|见状|闻言)$/;

      const extractActionRoles = (
        actionText: string,
      ): {
        actorRef: string | null;
        actorEpistemicStatus: EpistemicStatus;
        targetRef?: string;
        mentionedCharacterRefs: string[];
        outerParticipantIds: string[];
      } => {
        if (characters.length === 0) {
          return {
            actorRef: null,
            actorEpistemicStatus: 'UNKNOWN',
            mentionedCharacterRefs: [],
            outerParticipantIds: [],
          };
        }

        // 1) 剥离引号内引语（短信/转述/画外引用），引号内角色只进入 mentionedCharacterRefs，不作为外层动作主体
        const quoteRanges: Array<{ start: number; end: number }> = [];
        const quoteRegex = /“[^”]*”|"[^"]*"|「[^」]*」|『[^』]*』|‘[^’]*’/g;
        let qm: RegExpExecArray | null;
        while ((qm = quoteRegex.exec(actionText)) !== null) {
          quoteRanges.push({ start: qm.index, end: qm.index + qm[0].length });
        }
        const isInsideQuote = (pos: number): boolean =>
          quoteRanges.some((r) => pos >= r.start && pos < r.end);

        // 2) 按长度降序匹配所有已注册角色出现位置，并按文本先后顺序排列（消除重叠匹配）
        const sortedChars = [...characters].sort((a, b) => b.name.length - a.name.length);
        const occupied = new Uint8Array(actionText.length);
        const rawHits: Array<{ characterId: string; name: string; start: number; end: number; inQuote: boolean }> = [];
        for (const ch of sortedChars) {
          if (!ch.name) continue;
          let from = 0;
          while (from < actionText.length) {
            const idx = actionText.indexOf(ch.name, from);
            if (idx === -1) break;
            let overlap = false;
            for (let k = idx; k < idx + ch.name.length; k += 1) {
              if (occupied[k]) {
                overlap = true;
                break;
              }
            }
            if (!overlap) {
              for (let k = idx; k < idx + ch.name.length; k += 1) occupied[k] = 1;
              rawHits.push({
                characterId: ch.characterId,
                name: ch.name,
                start: idx,
                end: idx + ch.name.length,
                inQuote: isInsideQuote(idx),
              });
            }
            from = idx + ch.name.length;
          }
        }
        rawHits.sort((a, b) => a.start - b.start);

        const outerHits = rawHits.filter((h) => !h.inQuote);
        const quotedIds = [...new Set(rawHits.filter((h) => h.inQuote).map((h) => h.characterId))];
        const outerIds = [...new Set(outerHits.map((h) => h.characterId))];

        if (outerHits.length === 0) {
          return {
            actorRef: null,
            actorEpistemicStatus: 'UNKNOWN',
            mentionedCharacterRefs: quotedIds,
            outerParticipantIds: [],
          };
        }

        // 3) 定位首个非时间/地点状语的子句，判断是否集体主语或非人物主语
        const firstSentenceEnd = actionText.search(/[。！？；\n]/);
        const firstSentence = firstSentenceEnd === -1 ? actionText : actionText.slice(0, firstSentenceEnd);
        const subclauses = firstSentence.split(/[，,]/).map((s) => s.trim()).filter(Boolean);
        const firstContentClause =
          subclauses.find((cl) => !ADVERBIAL_CLAUSE_RE.test(cl)) ?? subclauses[0] ?? firstSentence;

        // 集体/复数主语（如“两人僵持”、“三人交换眼神”）直接标 UNKNOWN
        if (COLLECTIVE_SUBJECT_RE.test(firstContentClause)) {
          return {
            actorRef: null,
            actorEpistemicStatus: 'UNKNOWN',
            mentionedCharacterRefs: [...new Set([...outerIds, ...quotedIds])],
            outerParticipantIds: outerIds,
          };
        }

        // 4) 检查被动句式：“<受事>被<施事>...”
        let actorId: string | null = null;
        let targetId: string | undefined;

        for (let i = 0; i + 1 < outerHits.length; i += 1) {
          const between = actionText.slice(outerHits[i].end, outerHits[i + 1].start).trim();
          if (/^被$/.test(between) && outerHits[i].start < firstSentence.length) {
            actorId = outerHits[i + 1].characterId;
            targetId = outerHits[i].characterId !== actorId ? outerHits[i].characterId : undefined;
            break;
          }
        }

        // 5) 识别句首/主句语法主语（排除介词/动词宾语位置，并识别并列复数主语）
        if (!actorId) {
          for (let i = 0; i < outerHits.length; i += 1) {
            const hit = outerHits[i];
            if (hit.start >= firstSentence.length) break;
            const clauseStart = Math.max(
              actionText.lastIndexOf('，', hit.start - 1),
              actionText.lastIndexOf(',', hit.start - 1),
              actionText.lastIndexOf('。', hit.start - 1),
              actionText.lastIndexOf('；', hit.start - 1),
            );
            const prefixInClause = actionText.slice(clauseStart + 1, hit.start).trim();

            if (PRE_OBLIQUE_RE.test(prefixInClause)) {
              continue;
            }
            // 前缀为空，或前缀仅为短状语/虚词，才视作真实语法主语
            const cleanPrefix = prefixInClause.replace(/^(?:但|却|而|只见|这时|此时|忽然|突然|随即|紧接着|随后|一旁|门外|屋内|室内)\s*/, '');
            if (cleanPrefix.length === 0 || ADVERBIAL_CLAUSE_RE.test(cleanPrefix)) {
              // 检查是否紧跟并列连词构成复数联合主语（如“林晚与顾沉在铁门外对峙”）
              const nextHit = outerHits[i + 1];
              if (nextHit) {
                const gap = actionText.slice(hit.end, nextHit.start).trim();
                if (/^(?:与|和|跟|同|、)$/.test(gap)) {
                  actorId = null;
                  break;
                }
              }
              actorId = hit.characterId;
              break;
            }
          }
        }

        // 6) 识别动作对象 targetRef（位于介词/动词宾语位置且与 actorRef 不同的首个外层角色）
        if (!targetId) {
          for (const hit of outerHits) {
            if (hit.characterId === actorId) continue;
            const clauseStart = Math.max(
              actionText.lastIndexOf('，', hit.start - 1),
              actionText.lastIndexOf(',', hit.start - 1),
              actionText.lastIndexOf('。', hit.start - 1),
              actionText.lastIndexOf('；', hit.start - 1),
            );
            const prefixInClause = actionText.slice(clauseStart + 1, hit.start).trim();
            if (PRE_OBLIQUE_RE.test(prefixInClause)) {
              targetId = hit.characterId;
              break;
            }
          }
        }

        const mentionedCharacterRefs = [...new Set([...outerIds, ...quotedIds])].filter(
          (id) => id !== actorId && id !== targetId,
        );

        return {
          actorRef: actorId,
          actorEpistemicStatus: actorId ? 'FACT' : 'UNKNOWN',
          ...(targetId ? { targetRef: targetId } : {}),
          mentionedCharacterRefs,
          outerParticipantIds: outerIds,
        };
      };

      for (const item of block.lines) {
        const lineEv = makeEvidence('original_script', sourceId, `${resolvedFilePath || sourceId}:L${item.lineNo}`, {
          filePath: resolvedFilePath,
          sha256: fileSha256,
          excerpt: item.text.slice(0, 120),
        });

        // 1. 显式事件标记（事件：...）
        const eventMatch = item.text.match(/^(?:事件|剧情事件)\s*[：:]\s*(.+)$/);
        if (eventMatch) {
          evSeq += 1;
          const eventId = `EV_${String(evSeq).padStart(2, '0')}`;
          events.push({
            eventId,
            sceneId: block.sceneId,
            shotIds: [],
            eventType: 'SCRIPT_EVENT',
            description: eventMatch[1].trim(),
            participants: [...sceneParticipants],
            dialogueIds: [...sceneDialogueIds],
            temporalPrecedesEventIds: [],
            causalRelations: [],
            meta: makeScriptMeta(
              sourceId,
              envelopeVersion,
              { level: 'event', scopeId: eventId, sceneId: block.sceneId },
              [lineEv],
              now,
            ),
          });
          continue;
        }

        // 2. 动作描述行（△... 或 [动作]...）
        const actionMatch = item.text.match(/^(?:△|▲|【动作】|\[动作\]|动作\s*[：:])\s*(.+)$/);
        if (actionMatch) {
          actSeq += 1;
          const actionId = `ACT_${String(actSeq).padStart(2, '0')}`;
          const desc = actionMatch[1].trim();
          const roles = extractActionRoles(desc);
          if (roles.actorRef) {
            sceneParticipants.add(roles.actorRef);
            if (roles.targetRef) sceneParticipants.add(roles.targetRef);
          } else {
            for (const pid of roles.outerParticipantIds) sceneParticipants.add(pid);
          }
          actions.push({
            actionId,
            sceneId: block.sceneId,
            shotIds: [],
            actorRef: roles.actorRef,
            actorEpistemicStatus: roles.actorEpistemicStatus,
            ...(roles.targetRef ? { targetRef: roles.targetRef } : {}),
            ...(roles.mentionedCharacterRefs.length > 0 ? { mentionedCharacterRefs: roles.mentionedCharacterRefs } : {}),
            description: desc,
            meta: makeScriptMeta(
              sourceId,
              envelopeVersion,
              { level: 'scene', scopeId: block.sceneId, sceneId: block.sceneId },
              [lineEv],
              now,
            ),
          });
          continue;
        }

        // 3. 对白行（说话人（表演提示）：台词 / 说话人：台词）
        const dlgMatch = item.text.match(/^([^\s：:（(]{1,16})(?:[（(]([^）)]{1,40})[）)])?\s*[：:]\s*(.+)$/);
        if (dlgMatch && !/^(人物|角色|关系|人物关系|角色关系|设定|用户设定|时间|地点|注|备注|歧义)$/.test(dlgMatch[1])) {
          const speakerName = dlgMatch[1].trim();
          const deliveryCue = dlgMatch[2]?.trim() || null;
          const speechText = dlgMatch[3].trim();
          dlgSeq += 1;
          const dialogueId = `DLG_${String(dlgSeq).padStart(2, '0')}`;
          const isUnknownSpeaker = /^(未知|某人|神秘人|\?+|？+|画外音)$/.test(speakerName);
          let speakerRef: string | null = null;
          let speakerEpistemicStatus: EpistemicStatus = 'UNKNOWN';
          if (!isUnknownSpeaker) {
            const char = ensureChar(speakerName, lineEv);
            speakerRef = char.characterId;
            speakerEpistemicStatus = 'FACT';
            sceneParticipants.add(char.characterId);
          } else {
            unknowns.push({
              unknownId: `UNK_SPK_${dialogueId}`,
              category: 'speaker',
              scope: { level: 'dialogue', scopeId: dialogueId, sceneId: block.sceneId },
              description: `第 ${block.sceneIndex} 场对白 ${dialogueId} 的说话人未在原始剧本中明确身份（标记为「${speakerName}」）`,
              missingEvidence: ['speaker_identity'],
              epistemicStatus: 'UNKNOWN',
              sourceType: 'original_script',
              sourceId,
            });
          }

          sceneDialogueIds.push(dialogueId);
          dialogues.push({
            dialogueId,
            sceneId: block.sceneId,
            shotIds: [],
            speakerRef,
            speakerEpistemicStatus,
            text: speechText,
            deliveryCue,
            verificationStatus: 'SCRIPT_ORIGINAL',
            meta: makeScriptMeta(
              sourceId,
              envelopeVersion,
              { level: 'dialogue', scopeId: dialogueId, sceneId: block.sceneId },
              [lineEv],
              now,
            ),
          });
          continue;
        }

        // 4. 其余非空正文作为场景动作/叙事记录
        actSeq += 1;
        const actionId = `ACT_${String(actSeq).padStart(2, '0')}`;
        const roles = extractActionRoles(item.text);
        if (roles.actorRef) {
          sceneParticipants.add(roles.actorRef);
          if (roles.targetRef) sceneParticipants.add(roles.targetRef);
        } else {
          for (const pid of roles.outerParticipantIds) sceneParticipants.add(pid);
        }
        actions.push({
          actionId,
          sceneId: block.sceneId,
          shotIds: [],
          actorRef: roles.actorRef,
          actorEpistemicStatus: roles.actorEpistemicStatus,
          ...(roles.targetRef ? { targetRef: roles.targetRef } : {}),
          ...(roles.mentionedCharacterRefs.length > 0 ? { mentionedCharacterRefs: roles.mentionedCharacterRefs } : {}),
          description: item.text,
          meta: makeScriptMeta(
            sourceId,
            envelopeVersion,
            { level: 'scene', scopeId: block.sceneId, sceneId: block.sceneId },
            [lineEv],
            now,
          ),
        });
      }

      // 若该场尚无显式事件条目，但存在真实对白或动作，生成一条基于场内原文的场级剧情事件记录（不编造因果）
      if (!events.some((e) => e.sceneId === block.sceneId) && (sceneDialogueIds.length > 0 || actions.some((a) => a.sceneId === block.sceneId))) {
        evSeq += 1;
        const eventId = `EV_${String(evSeq).padStart(2, '0')}`;
        events.push({
          eventId,
          sceneId: block.sceneId,
          shotIds: [],
          eventType: 'SCENE_PLOT_UNIT',
          description: `${block.title}（含 ${sceneDialogueIds.length} 条对白）`,
          participants: [...sceneParticipants],
          dialogueIds: [...sceneDialogueIds],
          temporalPrecedesEventIds: [],
          causalRelations: [],
          meta: makeScriptMeta(
            sourceId,
            envelopeVersion,
            { level: 'event', scopeId: eventId, sceneId: block.sceneId },
            [sceneEv],
            now,
          ),
        });
      }

      // 缺失地点/时间记录为 UNKNOWN（绝不自动补全）
      if (!block.timeOfDay) {
        unknowns.push({
          unknownId: `UNK_TIME_${block.sceneId}`,
          category: 'timeline',
          scope: { level: 'scene', scopeId: block.sceneId, sceneId: block.sceneId },
          description: `场景 ${block.sceneId} 未在原始剧本中指明时间段（日/夜），保持 UNKNOWN`,
          missingEvidence: ['scene_time_of_day'],
          epistemicStatus: 'UNKNOWN',
          sourceType: 'original_script',
          sourceId,
        });
      }

      scenes.push({
        sceneId: block.sceneId,
        sceneIndex: block.sceneIndex,
        title: block.title,
        location: block.location,
        timeOfDay: block.timeOfDay,
        shotIds: [],
        rawTextExcerpt: rawBlockText.slice(0, 240),
        contentHash: sha256String(rawBlockText),
        meta: makeScriptMeta(
          sourceId,
          envelopeVersion,
          { level: 'scene', scopeId: block.sceneId, sceneId: block.sceneId },
          [sceneEv],
          now,
        ),
      });
    }

    // 多人物但剧本未说明人物关系时，诚实登记 UNKNOWN（绝不编造关系）
    if (characters.length >= 2 && relations.length === 0) {
      unknowns.push({
        unknownId: 'UNK_REL_UNSPECIFIED',
        category: 'character_relation',
        scope: { level: 'work', scopeId: 'WORK' },
        description: `原始剧本出现 ${characters.length} 位人物但未明确人物关系，保持 UNKNOWN`,
        missingEvidence: ['character_relation_statement'],
        epistemicStatus: 'UNKNOWN',
        sourceType: 'original_script',
        sourceId,
      });
    }

    // 原始剧本不含视频与音轨
    unknowns.push({
      unknownId: 'UNK_MEDIA_SCRIPT_ONLY',
      category: 'audio',
      scope: { level: 'work', scopeId: 'WORK' },
      description: '当前输入为纯原始剧本，无实拍视频与音轨证据',
      missingEvidence: ['video_file', 'audio_track'],
      epistemicStatus: 'UNKNOWN',
      sourceType: 'original_script',
      sourceId,
    });

    for (const amb of input.ambiguities ?? []) {
      ambiguities.push({
        ...amb,
        status: 'OPEN',
        evidenceRefs: amb.evidenceRefs?.length
          ? amb.evidenceRefs
          : [makeEvidence('original_script', sourceId, `${resolvedFilePath || sourceId}:ambiguity:${amb.ambiguityId}`, { sha256: fileSha256 })],
      });
    }

    const baseEnvelope: UnifiedStoryFactsEnvelope = {
      schemaVersion: FACTS_ENVELOPE_SCHEMA_VERSION,
      envelopeId: `env_${identity.workId}_v${envelopeVersion}`,
      envelopeVersion,
      createdAt: now,
      updatedAt: now,
      identity: {
        projectId: identity.projectId,
        workId: identity.workId,
        runId: identity.runId,
        projectDisplayName: identity.projectDisplayName,
        workDisplayName: identity.workDisplayName,
        workKind: identity.workKind,
        auditKey: identity.auditKey,
        ...(identity.reverseItemId ? { reverseItemId: identity.reverseItemId } : {}),
      },
      sourceSummary: {
        primaryInputKind: 'original_script',
        sources,
      },
      timeline: {
        hasVideo: false,
        hasAudio: false,
        durationSec: null,
        fps: null,
        shots: [],
      },
      scenes,
      characters,
      visualCharacterInstances: [],
      characterIdentityCandidates: [],
      characterRelations: relations,
      dialogues,
      actions,
      events,
      explicitUserSettings,
      unknowns,
      ambiguities,
      conflicts: [],
      confirmationsApplied: {
        ledgerVersion: 0,
        activeConfirmationIds: [],
        rejectedOverrideCount: 0,
      },
      scopeDigests: {},
      integrityChecks: {
        noVisualInstanceAutoPromoted: true,
        noCandidatePromotedToFormalRelation: true,
        noTemporalPromotedToCausal: true,
        noAiGuessDisguisedAsScriptFact: true,
        missingEvidenceKeptUnknown: true,
        scriptNotOverwrittenByReverse: true,
      },
    };

    baseEnvelope.scopeDigests = computeEnvelopeScopeDigests(baseEnvelope);
    baseEnvelope.integrityChecks = evaluateEnvelopeIntegrity(baseEnvelope);

    const persisted = input.persist !== false ? persistFactsEnvelope(identity, baseEnvelope) : undefined;
    return { envelope: baseEnvelope, persisted };
  }
}

// ---- ReverseFactsAdapter（反推视频与分析产物只读适配） ----------------------

export interface ReverseArtifactsInput {
  identity: ResolvedWorkIdentity;
  activeRoot: string;
  itemId: string;
  /** 可选指定某次 P0-C 技能运行目录（缺省自动读取 `_latest_skill_run.json`）。 */
  skillRunDir?: string;
  /** 可选显式 plot_understanding.json 路径。 */
  plotUnderstandingPath?: string;
  /** 显式补充歧义（可选）。 */
  ambiguities?: Array<Omit<UnifiedAmbiguityItem, 'status' | 'evidenceRefs'> & { evidenceRefs?: EvidenceRef[] }>;
  persist?: boolean;
}

function safeReadJsonInDir(baseDir: string, filePath: string | undefined): {
  data: Record<string, unknown>;
  absPath: string;
  relPath: string;
  sha256: string;
  byteLength: number;
} | null {
  if (!filePath) return null;
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) return null;
  assertWithinRoot(baseDir, absPath, '反推证据文件');
  const { sha256, byteLength } = sha256File(absPath);
  const data = JSON.parse(fs.readFileSync(absPath, 'utf8')) as Record<string, unknown>;
  const relPath = path.relative(baseDir, absPath).split(path.sep).join('/');
  return { data, absPath, relPath, sha256, byteLength };
}

function findLatestSkillRunDir(itemDir: string): string | null {
  const latestMeta = path.join(itemDir, 'skills', '_latest_skill_run.json');
  if (fs.existsSync(latestMeta)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(latestMeta, 'utf8')) as { runManifestPath?: string };
      if (parsed.runManifestPath && fs.existsSync(parsed.runManifestPath)) {
        const dir = path.dirname(parsed.runManifestPath);
        assertWithinRoot(itemDir, dir, '最新反推技能运行目录');
        return dir;
      }
    } catch {
      // 忽略损坏指针，回退目录扫描
    }
  }
  const skillsRoot = path.join(itemDir, 'skills');
  if (!fs.existsSync(skillsRoot)) return null;
  const runs = fs
    .readdirSync(skillsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith('run_'))
    .map((d) => d.name)
    .sort()
    .reverse();
  return runs.length > 0 ? path.join(skillsRoot, runs[0]) : null;
}

export class ReverseFactsAdapter {
  /**
   * 严格只读地把反推作品目录中的真实产物适配为 UnifiedStoryFactsEnvelope。
   * 铁律：
   * - 绝不修改 itemDir 下的任何原始文件；
   * - 视觉人物实例（VI）永不升级为正式角色；
   * - 身份候选（CC）永不升级为正式人物关系；
   * - 镜头先后关系（BEFORE）永不升级为因果关系（CAUSES）；
   * - 缺失音轨/对白/说话人/剧情理解全部诚实保留为 UNKNOWN。
   */
  static adapt(input: ReverseArtifactsInput): {
    envelope: UnifiedStoryFactsEnvelope;
    persisted?: { versionedPath: string; latestPath: string };
  } {
    const now = new Date().toISOString();
    const { identity } = input;
    const adapter = createReverseStorageAdapter(input.activeRoot);
    const itemDir = adapter.getItemDir(input.itemId);
    if (!fs.existsSync(itemDir)) {
      throw new Error(`反推作品目录不存在：${input.itemId}`);
    }

    const prevEnvelope = loadLatestFactsEnvelope(identity);
    const envelopeVersion = (prevEnvelope?.envelopeVersion ?? 0) + 1;
    const sources: SourceArtifactFingerprint[] = [];

    const registerSource = (
      sourceType: SourceArtifactFingerprint['sourceType'],
      sourceId: string,
      loaded: { relPath: string; sha256: string; byteLength: number },
      version = `v${envelopeVersion}`,
    ): void => {
      sources.push({
        sourceId,
        sourceType,
        label: loaded.relPath,
        filePath: loaded.relPath,
        sha256: loaded.sha256,
        byteLength: loaded.byteLength,
        version,
        capturedAt: now,
      });
    };

    const runDir = input.skillRunDir
      ? assertWithinRoot(itemDir, input.skillRunDir, '反推运行目录')
      : findLatestSkillRunDir(itemDir);

    const analysisFile = safeReadJsonInDir(itemDir, path.join(itemDir, 'analysis.json'));
    const shotStructureFile = runDir ? safeReadJsonInDir(itemDir, path.join(runDir, 'shot-boundary', 'structure.json')) : null;
    const sceneFile = runDir ? safeReadJsonInDir(itemDir, path.join(runDir, 'scene-segmentation', 'scenes.json')) : null;
    const dialogueFile = runDir ? safeReadJsonInDir(itemDir, path.join(runDir, 'dialogue-context', 'dialogue_context.json')) : null;
    const prosodyFile = runDir ? safeReadJsonInDir(itemDir, path.join(runDir, 'prosody-performance', 'prosody_performance.json')) : null;
    const storyBeatFile = runDir ? safeReadJsonInDir(itemDir, path.join(runDir, 'story-beats', 'story_beats.json')) : null;
    const charContFile = runDir ? safeReadJsonInDir(itemDir, path.join(runDir, 'character-continuity', 'character_continuity.json')) : null;
    const plotFile = safeReadJsonInDir(
      itemDir,
      input.plotUnderstandingPath || (runDir ? path.join(runDir, 'plot-event-understanding', 'plot_understanding.json') : undefined),
    );

    // 记录原视频指纹（若存在）
    const sourceVideoPath = path.join(itemDir, 'source.mp4');
    const hasVideoFile = fs.existsSync(sourceVideoPath);
    if (hasVideoFile) {
      const vStat = sha256File(sourceVideoPath);
      sources.push({
        sourceId: `reverse:${input.itemId}:source.mp4`,
        sourceType: 'official_asset',
        label: 'source.mp4',
        filePath: 'source.mp4',
        sha256: vStat.sha256,
        byteLength: vStat.byteLength,
        version: 'raw',
        capturedAt: now,
      });
    }

    if (analysisFile) registerSource('reverse_analysis_json', `reverse:${input.itemId}:analysis`, analysisFile);
    if (shotStructureFile) registerSource('reverse_shot_boundary', `reverse:${input.itemId}:shots`, shotStructureFile);
    if (sceneFile) registerSource('reverse_scene_segmentation', `reverse:${input.itemId}:scenes`, sceneFile);
    if (dialogueFile) registerSource('reverse_dialogue_asr', `reverse:${input.itemId}:dialogue`, dialogueFile);
    if (prosodyFile) registerSource('reverse_prosody', `reverse:${input.itemId}:prosody`, prosodyFile);
    if (storyBeatFile) registerSource('reverse_story_beat', `reverse:${input.itemId}:story_beats`, storyBeatFile);
    if (charContFile) registerSource('reverse_character_continuity', `reverse:${input.itemId}:character_continuity`, charContFile);
    if (plotFile) registerSource('reverse_plot_understanding', `reverse:${input.itemId}:plot_understanding`, plotFile);

    const shots: UnifiedShotFact[] = [];
    const scenes: UnifiedSceneFact[] = [];
    const visualCharacterInstances: UnifiedVisualInstanceFact[] = [];
    const characterIdentityCandidates: UnifiedIdentityCandidateFact[] = [];
    const characterRelations: UnifiedRelationFact[] = [];
    const dialogues: UnifiedDialogueFact[] = [];
    const actions: UnifiedActionFact[] = [];
    const events: UnifiedEventFact[] = [];
    const unknowns: UnifiedUnknownItem[] = [];
    const ambiguities: UnifiedAmbiguityItem[] = [];

    // 1. 镜头与时间轴（P4 反推直接观察 + FACT）
    let durationSec: number | null = null;
    let fps: number | null = null;
    let hasAudio = false;

    if (shotStructureFile) {
      const rawShots = Array.isArray(shotStructureFile.data.shots)
        ? (shotStructureFile.data.shots as Array<Record<string, unknown>>)
        : [];
      if (typeof shotStructureFile.data.durationSec === 'number') durationSec = shotStructureFile.data.durationSec;
      if (typeof shotStructureFile.data.fps === 'number') fps = shotStructureFile.data.fps;
      if (typeof shotStructureFile.data.hasAudio === 'boolean') hasAudio = shotStructureFile.data.hasAudio;

      rawShots.forEach((s, idx) => {
        const shotId = String(s.shotId || `S${String(idx + 1).padStart(2, '0')}`);
        const startSec = Number(s.startSec ?? s.start ?? 0);
        const endSec = Number(s.endSec ?? s.end ?? startSec);
        const ev = makeEvidence('reverse_shot_boundary', `reverse:${input.itemId}:shots`, `${shotStructureFile.relPath}#${shotId}`, {
          filePath: shotStructureFile.relPath,
          sha256: shotStructureFile.sha256,
          timeRangeSec: [startSec, endSec],
        });
        shots.push({
          shotId,
          shotIndex: Number(s.shotIndex ?? idx + 1),
          sceneId: s.sceneId ? String(s.sceneId) : null,
          startSec,
          endSec,
          durationSec: Number(s.durationSec ?? Math.max(0, endSec - startSec)),
          ...(s.frameRel ? { framePath: String(s.frameRel) } : {}),
          ...(s.frameSha256 ? { frameSha256: String(s.frameSha256) } : {}),
          meta: {
            epistemicStatus: 'FACT',
            authorityLevel: 'P4_REVERSE_DIRECT_OBSERVATION',
            sourceType: 'reverse_shot_boundary',
            sourceId: `reverse:${input.itemId}:shots`,
            evidenceRefs: [ev],
            version: envelopeVersion,
            scope: { level: 'shot', scopeId: shotId, shotId, ...(s.sceneId ? { sceneId: String(s.sceneId) } : {}) },
            updatedAt: now,
          },
        });
      });
    } else if (analysisFile) {
      const probe = (analysisFile.data.probe ?? {}) as Record<string, unknown>;
      if (typeof probe.duration === 'number') durationSec = probe.duration;
      if (typeof probe.fps === 'number') fps = probe.fps;
      if (typeof probe.hasAudio === 'boolean') hasAudio = probe.hasAudio;
      const rawShots = Array.isArray(analysisFile.data.shots) ? (analysisFile.data.shots as Array<Record<string, unknown>>) : [];
      rawShots.forEach((s, idx) => {
        const shotId = String(s.shotId || s.clipId || `S${String(idx + 1).padStart(2, '0')}`);
        const startSec = Number(s.startSec ?? 0);
        const endSec = Number(s.endSec ?? startSec);
        const ev = makeEvidence('reverse_analysis_json', `reverse:${input.itemId}:analysis`, `${analysisFile.relPath}#shots[${idx}]`, {
          filePath: analysisFile.relPath,
          sha256: analysisFile.sha256,
          timeRangeSec: [startSec, endSec],
        });
        shots.push({
          shotId,
          shotIndex: idx + 1,
          sceneId: s.sceneId ? String(s.sceneId) : null,
          startSec,
          endSec,
          durationSec: Math.max(0, endSec - startSec),
          meta: {
            epistemicStatus: 'FACT',
            authorityLevel: 'P4_REVERSE_DIRECT_OBSERVATION',
            sourceType: 'reverse_analysis_json',
            sourceId: `reverse:${input.itemId}:analysis`,
            evidenceRefs: [ev],
            version: envelopeVersion,
            scope: { level: 'shot', scopeId: shotId, shotId },
            updatedAt: now,
          },
        });
      });
    }

    // 2. 场景切分（P4 反推直接观察）
    if (sceneFile && Array.isArray(sceneFile.data.scenes)) {
      const rawScenes = sceneFile.data.scenes as Array<Record<string, unknown>>;
      rawScenes.forEach((sc, idx) => {
        const sceneId = String(sc.sceneId || `SCN_${String(idx + 1).padStart(2, '0')}`);
        const shotIds = Array.isArray(sc.shotIds) ? sc.shotIds.map(String) : [];
        const startSec = typeof sc.startSec === 'number' ? sc.startSec : undefined;
        const endSec = typeof sc.endSec === 'number' ? sc.endSec : undefined;
        const ev = makeEvidence('reverse_scene_segmentation', `reverse:${input.itemId}:scenes`, `${sceneFile.relPath}#${sceneId}`, {
          filePath: sceneFile.relPath,
          sha256: sceneFile.sha256,
          ...(startSec !== undefined && endSec !== undefined ? { timeRangeSec: [startSec, endSec] as [number, number] } : {}),
        });
        // 回填镜头归属场景
        for (const sh of shots) {
          if (shotIds.includes(sh.shotId) && !sh.sceneId) sh.sceneId = sceneId;
        }
        scenes.push({
          sceneId,
          sceneIndex: idx + 1,
          title: String(sc.title || `反推场景 ${idx + 1}`),
          location: sc.location ? String(sc.location) : null,
          timeOfDay: sc.timeOfDay ? String(sc.timeOfDay) : null,
          ...(startSec !== undefined ? { startSec } : {}),
          ...(endSec !== undefined ? { endSec } : {}),
          shotIds,
          contentHash: sha256String(JSON.stringify({ sceneId, shotIds, startSec, endSec })),
          meta: {
            epistemicStatus: 'FACT',
            authorityLevel: 'P4_REVERSE_DIRECT_OBSERVATION',
            sourceType: 'reverse_scene_segmentation',
            sourceId: `reverse:${input.itemId}:scenes`,
            evidenceRefs: [ev],
            version: envelopeVersion,
            scope: { level: 'scene', scopeId: sceneId, sceneId },
            updatedAt: now,
          },
        });
      });
    }

    // 3. 对白与声音证据（缺音轨或无说话人证据诚实保持 UNKNOWN）
    if (dialogueFile) {
      if (typeof dialogueFile.data.hasAudio === 'boolean') {
        hasAudio = dialogueFile.data.hasAudio;
      } else if (Array.isArray(dialogueFile.data.dialogues) && dialogueFile.data.dialogues.length > 0) {
        hasAudio = true;
      }
      const rawDialogues = Array.isArray(dialogueFile.data.dialogues)
        ? (dialogueFile.data.dialogues as Array<Record<string, unknown>>)
        : [];
      for (const d of rawDialogues) {
        const dialogueId = String(d.dialogueId || `DLG_${dialogues.length + 1}`);
        const startSec = typeof d.startSec === 'number' ? d.startSec : undefined;
        const endSec = typeof d.endSec === 'number' ? d.endSec : undefined;
        const speakerConfirmed = d.speakerStatus === 'CONFIRMED' && Boolean(d.speakerId);
        const humanVerifiedAsr =
          d.humanVerified === true ||
          d.verificationStatus === 'HUMAN_VERIFIED' ||
          d.status === 'CONFIRMED';
        const asrEngine = typeof d.asrEngine === 'string'
          ? d.asrEngine
          : typeof dialogueFile.data.asrEngine === 'string'
            ? dialogueFile.data.asrEngine
            : 'machine_asr';
        const ev = makeEvidence('reverse_dialogue_asr', `reverse:${input.itemId}:dialogue`, `${dialogueFile.relPath}#${dialogueId}`, {
          filePath: dialogueFile.relPath,
          sha256: dialogueFile.sha256,
          excerpt: String(d.text || '').slice(0, 100),
          ...(startSec !== undefined && endSec !== undefined ? { timeRangeSec: [startSec, endSec] as [number, number] } : {}),
        });
        // 铁律（A2 核验修复）：未经人工核对的 ASR 转写绝不能无条件标为已确认对白 FACT，必须保留机器识别来源与不确定性
        dialogues.push({
          dialogueId,
          sceneId: d.linkedSceneId ? String(d.linkedSceneId) : null,
          shotIds: Array.isArray(d.linkedShotIds) ? d.linkedShotIds.map(String) : [],
          speakerRef: speakerConfirmed ? String(d.speakerId) : null,
          speakerEpistemicStatus: speakerConfirmed ? 'FACT' : 'UNKNOWN',
          text: String(d.text || ''),
          ...(startSec !== undefined ? { startSec } : {}),
          ...(endSec !== undefined ? { endSec } : {}),
          verificationStatus: humanVerifiedAsr ? 'HUMAN_VERIFIED' : 'UNVERIFIED_MACHINE_ASR',
          asrMeta: {
            machineGenerated: true,
            humanVerified: humanVerifiedAsr,
            engine: asrEngine,
            ...(humanVerifiedAsr
              ? {}
              : { uncertaintyNote: '未经人工核对的机器 ASR 转写，可能存在错字、断句或说话人归属误差' }),
          },
          meta: {
            epistemicStatus: humanVerifiedAsr ? 'FACT' : 'CANDIDATE_INFERENCE',
            authorityLevel: 'P4_REVERSE_DIRECT_OBSERVATION',
            sourceType: 'reverse_dialogue_asr',
            sourceId: `reverse:${input.itemId}:dialogue`,
            evidenceRefs: [ev],
            version: envelopeVersion,
            scope: {
              level: 'dialogue',
              scopeId: dialogueId,
              ...(d.linkedSceneId ? { sceneId: String(d.linkedSceneId) } : {}),
            },
            confidence: typeof d.confidence === 'number' ? d.confidence : undefined,
            updatedAt: now,
            ...(!humanVerifiedAsr ? { unknownReason: 'ASR 转写尚未人工核对' } : {}),
          },
        });
        if (!speakerConfirmed) {
          unknowns.push({
            unknownId: `UNK_SPK_${dialogueId}`,
            category: 'speaker',
            scope: { level: 'dialogue', scopeId: dialogueId, ...(d.linkedSceneId ? { sceneId: String(d.linkedSceneId) } : {}) },
            description: `反推对白 ${dialogueId} 缺少说话人确认证据，保持 UNKNOWN`,
            missingEvidence: ['speaker_diarization_or_user_confirmation'],
            epistemicStatus: 'UNKNOWN',
            sourceType: 'reverse_dialogue_asr',
            sourceId: `reverse:${input.itemId}:dialogue`,
          });
        }
      }
    }

    if (!hasAudio) {
      unknowns.push({
        unknownId: `UNK_AUDIO_${input.itemId}`,
        category: 'audio',
        scope: { level: 'work', scopeId: 'WORK' },
        description: '反推视频缺少有效音轨或未检测到音频证据，对白与韵律信息保持 UNKNOWN',
        missingEvidence: ['audio_track'],
        epistemicStatus: 'UNKNOWN',
        sourceType: dialogueFile ? 'reverse_dialogue_asr' : 'reverse_analysis_json',
        sourceId: `reverse:${input.itemId}:audio`,
      });
    }

    // 4. 视觉人物实例（VI）与身份候选（CC）——严格隔离，绝不自动升级为正式角色或正式关系！
    if (charContFile) {
      const rawInstances = Array.isArray(charContFile.data.instances)
        ? (charContFile.data.instances as Array<Record<string, unknown>>)
        : [];
      for (const inst of rawInstances) {
        const viId = String(inst.visualInstanceId || `VI_${visualCharacterInstances.length + 1}`);
        const shotId = String(inst.shotId || '');
        const sceneId = inst.sceneId ? String(inst.sceneId) : null;
        const ev = makeEvidence(
          'reverse_character_continuity',
          `reverse:${input.itemId}:character_continuity`,
          `${charContFile.relPath}#${viId}`,
          {
            filePath: charContFile.relPath,
            sha256: charContFile.sha256,
          },
        );
        visualCharacterInstances.push({
          visualInstanceId: viId,
          shotId,
          sceneId,
          timestampSec: Number(inst.timestamp ?? 0),
          ...(inst.frameRel ? { framePath: String(inst.frameRel) } : {}),
          ...(inst.frameSha256 ? { frameSha256: String(inst.frameSha256) } : {}),
          visibilityStatus: String(inst.visibilityStatus || 'UNKNOWN'),
          promotedToFormalCharacter: false,
          meta: {
            epistemicStatus: 'FACT',
            authorityLevel: 'P4_REVERSE_DIRECT_OBSERVATION',
            sourceType: 'reverse_character_continuity',
            sourceId: `reverse:${input.itemId}:character_continuity`,
            evidenceRefs: [ev],
            version: envelopeVersion,
            scope: { level: 'shot', scopeId: shotId || viId, shotId, ...(sceneId ? { sceneId } : {}) },
            confidence: typeof inst.confidence === 'number' ? inst.confidence : undefined,
            updatedAt: now,
          },
        });
      }

      const rawCandidates = Array.isArray(charContFile.data.identityCandidates)
        ? (charContFile.data.identityCandidates as Array<Record<string, unknown>>)
        : Array.isArray(charContFile.data.candidates)
          ? (charContFile.data.candidates as Array<Record<string, unknown>>)
          : [];
      for (const cand of rawCandidates) {
        const ccId = String(cand.characterCandidateId || cand.candidateId || `CC_${characterIdentityCandidates.length + 1}`);
        const viIds = Array.isArray(cand.visualInstanceIds) ? cand.visualInstanceIds.map(String) : [];
        const ev = makeEvidence(
          'reverse_character_continuity',
          `reverse:${input.itemId}:character_continuity`,
          `${charContFile.relPath}#${ccId}`,
          {
            filePath: charContFile.relPath,
            sha256: charContFile.sha256,
          },
        );
        // 铁律：身份候选最多为 CANDIDATE_INFERENCE，boundFormalCharacterId 始终为 null（须经 P1/P2 用户确认）
        characterIdentityCandidates.push({
          candidateId: ccId,
          visualInstanceIds: viIds,
          boundFormalCharacterId: null,
          meta: {
            epistemicStatus: 'CANDIDATE_INFERENCE',
            authorityLevel: 'P5_EVIDENCED_AI_INFERENCE',
            sourceType: 'reverse_character_continuity',
            sourceId: `reverse:${input.itemId}:character_continuity`,
            evidenceRefs: [ev],
            version: envelopeVersion,
            scope: { level: 'character', scopeId: ccId },
            confidence: typeof cand.confidence === 'number' ? cand.confidence : undefined,
            updatedAt: now,
          },
        });
      }

      // 连续性关系仅作为非正式候选关系保留，绝不升级为正式人物关系
      const rawRels = Array.isArray(charContFile.data.continuityRelations)
        ? (charContFile.data.continuityRelations as Array<Record<string, unknown>>)
        : [];
      for (const r of rawRels) {
        const relId = String(r.relationId || `CREL_${characterRelations.length + 1}`);
        const ev = makeEvidence(
          'reverse_character_continuity',
          `reverse:${input.itemId}:character_continuity`,
          `${charContFile.relPath}#${relId}`,
          {
            filePath: charContFile.relPath,
            sha256: charContFile.sha256,
          },
        );
        characterRelations.push({
          relationId: relId,
          fromRef: String(r.sourceVisualInstanceId || r.fromRef || 'UNKNOWN'),
          toRef: String(r.targetVisualInstanceId || r.toRef || 'UNKNOWN'),
          relationType: String(r.relationType || 'SAME_CHARACTER_CANDIDATE'),
          description: '反推视觉连续性候选（非正式人物关系）',
          isFormalRelation: false,
          meta: {
            epistemicStatus: 'CANDIDATE_INFERENCE',
            authorityLevel: 'P5_EVIDENCED_AI_INFERENCE',
            sourceType: 'reverse_character_continuity',
            sourceId: `reverse:${input.itemId}:character_continuity`,
            evidenceRefs: [ev],
            version: envelopeVersion,
            scope: { level: 'character', scopeId: relId },
            confidence: typeof r.confidence === 'number' ? r.confidence : undefined,
            updatedAt: now,
          },
        });
      }

      if (visualCharacterInstances.length > 0) {
        unknowns.push({
          unknownId: `UNK_CHAR_ID_${input.itemId}`,
          category: 'character_identity',
          scope: { level: 'work', scopeId: 'WORK' },
          description: `已观察到 ${visualCharacterInstances.length} 个视觉人物实例，但缺少剧本/用户确认的正式角色身份与人物关系`,
          missingEvidence: ['formal_character_identity_confirmation'],
          epistemicStatus: 'UNKNOWN',
          sourceType: 'reverse_character_continuity',
          sourceId: `reverse:${input.itemId}:character_continuity`,
        });
      }
    }

    // 5. 剧情事件候选（P0-C2 story_beats）——时间先后（BEFORE）绝不升级为因果（CAUSES）
    if (storyBeatFile) {
      const rawEvents = Array.isArray(storyBeatFile.data.events)
        ? (storyBeatFile.data.events as Array<Record<string, unknown>>)
        : [];
      const rawRelations = Array.isArray(storyBeatFile.data.relations)
        ? (storyBeatFile.data.relations as Array<Record<string, unknown>>)
        : [];
      const shotToScene = new Map<string, string>();
      for (const sh of shots) {
        if (sh.shotId && sh.sceneId) shotToScene.set(sh.shotId, sh.sceneId);
      }

      for (const e of rawEvents) {
        const eventId = String(e.eventId || `REV_EV_${events.length + 1}`);
        const ev = makeEvidence('reverse_story_beat', `reverse:${input.itemId}:story_beats`, `${storyBeatFile.relPath}#${eventId}`, {
          filePath: storyBeatFile.relPath,
          sha256: storyBeatFile.sha256,
        });
        const sceneIds = Array.isArray(e.sceneIds) ? e.sceneIds.map(String).filter(Boolean) : [];
        const shotIds = Array.isArray(e.shotIds) ? e.shotIds.map(String).filter(Boolean) : [];
        const explicitScene =
          typeof e.sceneId === 'string' && e.sceneId.trim()
            ? e.sceneId.trim()
            : typeof e.linkedSceneId === 'string' && e.linkedSceneId.trim()
              ? e.linkedSceneId.trim()
              : sceneIds.length === 1
                ? sceneIds[0]
                : null;
        const derivedScenes = [...new Set(shotIds.map((sid) => shotToScene.get(sid)).filter((s): s is string => Boolean(s)))];
        const resolvedSceneId = explicitScene ?? (derivedScenes.length === 1 ? derivedScenes[0] : null);
        const beforeTargets = rawRelations
          .filter((r) => String(r.sourceEventId) === eventId && String(r.relationType) === 'BEFORE')
          .map((r) => String(r.targetEventId));

        events.push({
          eventId,
          sceneId: resolvedSceneId,
          shotIds,
          eventType: String(e.eventType || 'CANDIDATE_EVENT'),
          description: String(e.description || ''),
          participants: Array.isArray(e.participants) ? e.participants.map(String) : [],
          dialogueIds: Array.isArray(e.dialogueIds) ? e.dialogueIds.map(String) : [],
          ...(typeof e.startTime === 'number' ? { startSec: e.startTime } : {}),
          ...(typeof e.endTime === 'number' ? { endSec: e.endTime } : {}),
          temporalPrecedesEventIds: beforeTargets,
          // 铁律：绝不把镜头先后 BEFORE 改写成 CAUSES
          causalRelations: beforeTargets.map((targetId) => ({
            targetEventId: targetId,
            relationType: 'BEFORE' as const,
            epistemicStatus: 'FACT' as const,
            evidenceRefs: [ev],
          })),
          meta: {
            epistemicStatus: 'CANDIDATE_INFERENCE',
            authorityLevel: 'P5_EVIDENCED_AI_INFERENCE',
            sourceType: 'reverse_story_beat',
            sourceId: `reverse:${input.itemId}:story_beats`,
            evidenceRefs: [ev],
            version: envelopeVersion,
            scope: { level: 'event', scopeId: eventId, ...(resolvedSceneId ? { sceneId: resolvedSceneId } : {}) },
            confidence: typeof e.confidence === 'number' ? e.confidence : undefined,
            updatedAt: now,
          },
        });
      }
    }

    // 6. plot_understanding 已有结果（候选观察事件，保留视觉实例绑定与证据）
    if (plotFile) {
      const rawPlotEvents = Array.isArray(plotFile.data.events)
        ? (plotFile.data.events as Array<Record<string, unknown>>)
        : [];
      for (const pe of rawPlotEvents) {
        const eventId = String(pe.eventId || `PLOT_EV_${events.length + 1}`);
        const ev = makeEvidence(
          'reverse_plot_understanding',
          `reverse:${input.itemId}:plot_understanding`,
          `${plotFile.relPath}#${eventId}`,
          {
            filePath: plotFile.relPath,
            sha256: plotFile.sha256,
            excerpt: String(pe.action || pe.summary || pe.description || '').slice(0, 120),
          },
        );
        const sceneId = pe.sceneId ? String(pe.sceneId) : null;
        const shotIds = Array.isArray(pe.shotIds) ? pe.shotIds.map(String) : [];
        const actors = Array.isArray(pe.actors) ? (pe.actors as Array<Record<string, unknown>>) : [];
        const actorRefs = actors.map((a) => String(a.actorRef || 'UNKNOWN'));

        events.push({
          eventId,
          sceneId,
          shotIds,
          eventType: String(pe.eventType || 'VISIBLE_ACTION'),
          description: String(pe.summary || pe.action || pe.description || ''),
          participants: actorRefs,
          dialogueIds: Array.isArray(pe.dialogueRefs) ? pe.dialogueRefs.map(String) : [],
          ...(typeof pe.startSec === 'number' ? { startSec: pe.startSec } : {}),
          ...(typeof pe.endSec === 'number' ? { endSec: pe.endSec } : {}),
          temporalPrecedesEventIds: [],
          causalRelations: [],
          meta: {
            epistemicStatus: 'CANDIDATE_INFERENCE',
            authorityLevel: 'P5_EVIDENCED_AI_INFERENCE',
            sourceType: 'reverse_plot_understanding',
            sourceId: `reverse:${input.itemId}:plot_understanding`,
            evidenceRefs: [ev],
            version: envelopeVersion,
            scope: { level: 'event', scopeId: eventId, ...(sceneId ? { sceneId } : {}) },
            confidence: typeof pe.confidence === 'number' ? pe.confidence : undefined,
            updatedAt: now,
          },
        });
      }
    } else {
      unknowns.push({
        unknownId: `UNK_PLOT_EVENT_${input.itemId}`,
        category: 'plot_causality',
        scope: { level: 'work', scopeId: 'WORK' },
        description: '当前反推作品尚未生成 plot_understanding 结果，事件语义与因果保持 UNKNOWN',
        missingEvidence: ['plot_understanding_artifact'],
        epistemicStatus: 'UNKNOWN',
        sourceType: 'reverse_analysis_json',
        sourceId: `reverse:${input.itemId}`,
      });
    }

    for (const amb of input.ambiguities ?? []) {
      ambiguities.push({
        ...amb,
        status: 'OPEN',
        evidenceRefs: amb.evidenceRefs?.length
          ? amb.evidenceRefs
          : [makeEvidence('reverse_analysis_json', `reverse:${input.itemId}`, `ambiguity:${amb.ambiguityId}`)],
      });
    }

    const envelope: UnifiedStoryFactsEnvelope = {
      schemaVersion: FACTS_ENVELOPE_SCHEMA_VERSION,
      envelopeId: `env_${identity.workId}_v${envelopeVersion}`,
      envelopeVersion,
      createdAt: now,
      updatedAt: now,
      identity: {
        projectId: identity.projectId,
        workId: identity.workId,
        runId: identity.runId,
        projectDisplayName: identity.projectDisplayName,
        workDisplayName: identity.workDisplayName,
        workKind: 'reverse_video',
        auditKey: identity.auditKey,
        reverseItemId: input.itemId,
      },
      sourceSummary: {
        primaryInputKind: 'reverse_video',
        sources,
      },
      timeline: {
        hasVideo: hasVideoFile || shots.length > 0,
        hasAudio,
        durationSec,
        fps,
        shots,
      },
      scenes,
      // 铁律：反推模式绝不凭视觉实例自动捏造正式角色
      characters: [],
      visualCharacterInstances,
      characterIdentityCandidates,
      characterRelations,
      dialogues,
      actions,
      events,
      explicitUserSettings: [],
      unknowns,
      ambiguities,
      conflicts: [],
      confirmationsApplied: {
        ledgerVersion: 0,
        activeConfirmationIds: [],
        rejectedOverrideCount: 0,
      },
      scopeDigests: {},
      integrityChecks: {
        noVisualInstanceAutoPromoted: true,
        noCandidatePromotedToFormalRelation: true,
        noTemporalPromotedToCausal: true,
        noAiGuessDisguisedAsScriptFact: true,
        missingEvidenceKeptUnknown: true,
        scriptNotOverwrittenByReverse: true,
      },
    };

    envelope.scopeDigests = computeEnvelopeScopeDigests(envelope);
    envelope.integrityChecks = evaluateEnvelopeIntegrity(envelope);

    const persisted = input.persist !== false ? persistFactsEnvelope(identity, envelope) : undefined;
    return { envelope, persisted };
  }
}

// ---- 原始剧本 + 反推证据双源合并（保留冲突，绝不覆盖原始剧本） ---------------

export function mergeScriptAndReverseEnvelopes(
  scriptEnvelope: UnifiedStoryFactsEnvelope,
  reverseEnvelope: UnifiedStoryFactsEnvelope,
): UnifiedStoryFactsEnvelope {
  const now = new Date().toISOString();
  const conflicts: UnifiedFactConflict[] = [...scriptEnvelope.conflicts, ...reverseEnvelope.conflicts];

  // 检查同场对白冲突：若反推对白与原始剧本对白不一致，保留 P3 原始剧本并把两边来源都写入 conflicts[]
  const mergedDialogues: UnifiedDialogueFact[] = [...scriptEnvelope.dialogues];
  for (const revDlg of reverseEnvelope.dialogues) {
    const matchedScript = scriptEnvelope.dialogues.find(
      (sd) => sd.dialogueId === revDlg.dialogueId || (sd.sceneId && sd.sceneId === revDlg.sceneId && sd.text !== revDlg.text),
    );
    if (matchedScript && matchedScript.text !== revDlg.text) {
      conflicts.push({
        conflictId: `conf_dlg_${crypto.createHash('sha1').update(`${matchedScript.dialogueId}:${revDlg.dialogueId}`).digest('hex').slice(0, 8)}`,
        key: `dialogue:${matchedScript.dialogueId}`,
        scope: matchedScript.meta.scope,
        description: `原始剧本对白与反推观察对白存在差异：保留 P3 原始剧本，同时留存 P4 反推证据供核查`,
        retainedSide: {
          value: matchedScript.text,
          authorityLevel: matchedScript.meta.authorityLevel,
          epistemicStatus: matchedScript.meta.epistemicStatus,
          sourceType: matchedScript.meta.sourceType,
          sourceId: matchedScript.meta.sourceId,
          evidenceRefs: matchedScript.meta.evidenceRefs,
        },
        conflictingSide: {
          value: revDlg.text,
          authorityLevel: revDlg.meta.authorityLevel,
          epistemicStatus: revDlg.meta.epistemicStatus,
          sourceType: revDlg.meta.sourceType,
          sourceId: revDlg.meta.sourceId,
          evidenceRefs: revDlg.meta.evidenceRefs,
        },
        resolution: 'PRESERVED_BOTH_SOURCES',
        detectedAt: now,
      });
    } else if (!matchedScript) {
      mergedDialogues.push(revDlg);
    }
  }

  const merged: UnifiedStoryFactsEnvelope = {
    ...scriptEnvelope,
    envelopeVersion: Math.max(scriptEnvelope.envelopeVersion, reverseEnvelope.envelopeVersion) + 1,
    updatedAt: now,
    identity: {
      ...scriptEnvelope.identity,
      workKind: 'hybrid',
      ...(reverseEnvelope.identity.reverseItemId ? { reverseItemId: reverseEnvelope.identity.reverseItemId } : {}),
    },
    sourceSummary: {
      primaryInputKind: 'hybrid',
      sources: [...scriptEnvelope.sourceSummary.sources, ...reverseEnvelope.sourceSummary.sources],
    },
    timeline: reverseEnvelope.timeline,
    // 保留 P3 原始剧本场景/人物/设定，补充反推视觉实例、候选身份与补充事件
    scenes: scriptEnvelope.scenes.length > 0 ? scriptEnvelope.scenes : reverseEnvelope.scenes,
    characters: scriptEnvelope.characters,
    visualCharacterInstances: reverseEnvelope.visualCharacterInstances,
    characterIdentityCandidates: reverseEnvelope.characterIdentityCandidates,
    characterRelations: [...scriptEnvelope.characterRelations, ...reverseEnvelope.characterRelations],
    dialogues: mergedDialogues,
    actions: [...scriptEnvelope.actions, ...reverseEnvelope.actions],
    events: [...scriptEnvelope.events, ...reverseEnvelope.events],
    explicitUserSettings: scriptEnvelope.explicitUserSettings,
    unknowns: [
      ...scriptEnvelope.unknowns.filter((u) => u.unknownId !== 'UNK_MEDIA_SCRIPT_ONLY'),
      ...reverseEnvelope.unknowns,
    ],
    ambiguities: [...scriptEnvelope.ambiguities, ...reverseEnvelope.ambiguities],
    conflicts,
  };

  merged.scopeDigests = computeEnvelopeScopeDigests(merged);
  merged.integrityChecks = evaluateEnvelopeIntegrity(merged);
  return merged;
}

/** 构造一条受保护的 AI 推断条目辅助函数（强制 P5/P6 + CANDIDATE_INFERENCE，绝不冒充 P3/FACT）。 */
export function createAiInferenceMeta(params: {
  sourceId: string;
  scope: FactRecordMeta['scope'];
  evidenceRefs: EvidenceRef[];
  confidence: number;
  version?: number;
}): FactRecordMeta {
  const authorityLevel: AuthorityLevel =
    params.evidenceRefs.length > 0 && params.confidence >= 0.5
      ? 'P5_EVIDENCED_AI_INFERENCE'
      : 'P6_LOW_EVIDENCE_GUESS';
  return {
    epistemicStatus: 'CANDIDATE_INFERENCE',
    authorityLevel,
    sourceType: 'ai_inference',
    sourceId: params.sourceId,
    evidenceRefs: params.evidenceRefs,
    version: params.version ?? 1,
    scope: params.scope,
    confidence: params.confidence,
    updatedAt: new Date().toISOString(),
  };
}
