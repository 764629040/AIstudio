import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { callStudioTextAI } from './ai-channel.ts';
import {
  loadGuidedProjectState,
  withKeyLock,
  writeAndVerify,
  type GuidedStarAdoption,
} from './guided-director.ts';

const execFileAsync = promisify(execFile);

export interface ShotImageVersionRecord {
  rel: string;
  version: string;
  generatedAt: string;
  sourceShotTextHash: string;
  sourceAssetStarsHash: string;
  prompt: string;
  engine?: string;
}

export interface ShotVideoVersionRecord {
  rel: string;
  boundAt: string;
  sourceType: 'generated' | 'bound_existing' | 'imported';
  sourceShotTextHash: string;
  sourceImageRel: string | null;
  note?: string;
}

export interface ShotReferenceAssetBinding {
  assetId: string;
  assetType: 'character' | 'scene' | 'prop';
  assetName: string;
  rel: string;
  starGroupKey: string;
}

export interface ShotProductionRecord {
  projectId: string;
  episodeId: string;
  shotId: string;
  order: number;
  sceneName: string;
  sceneId: string;
  characters: string[];
  props: string[];
  scriptSegment: string;
  shotScale: string;
  cameraMove: string;
  durationSec: number;
  visual: string;
  action: string;
  dialogue: string;
  ambientSound: string;
  mood: string;
  shotTextHash: string;
  storyboardImagePaths: ShotImageVersionRecord[];
  activeStoryboardImageRel: string | null;
  adoptedReferenceAssets: ShotReferenceAssetBinding[];
  videoPaths: ShotVideoVersionRecord[];
  activeVideoRel: string | null;
  promptPackVersion: string | null;
  generationStatus: {
    text: 'done' | 'missing';
    image: 'not_started' | 'queued' | 'running' | 'done' | 'stale' | 'failed';
    video: 'not_started' | 'done' | 'stale' | 'failed';
  };
  reviewStatus: 'draft' | 'needs_review' | 'approved';
  staleReasons: string[];
  includedInFinalCut: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface StoryboardVersionMeta {
  rel: string;
  version: string;
  reason: string;
  sourceScriptRel: string;
  sourceScriptVersion: string;
  sourceScriptSha256: string;
  at: string;
  shotCount: number;
  confirmed?: boolean;
}

export interface PromptPackShotItem {
  episodeId: string;
  shotId: string;
  order: number;
  sceneName: string;
  visualDescription: string;
  characterLocks: { assetId: string; name: string; lockText: string; refRel: string }[];
  sceneLock: { assetId: string; name: string; lockText: string; refRel: string } | null;
  propLocks: { assetId: string; name: string; lockText: string; refRel: string }[];
  referenceImagesOrdered: { index: number; assetId: string; assetType: string; name: string; rel: string; role: string }[];
  actionAndPerformance: string;
  cameraAndComposition: string;
  dialogueAndVoice: string;
  ambientAndSfx: string;
  platformParams: {
    aspectRatio: '9:16' | '16:9';
    durationSec: number;
    fps: number;
    resolution: string;
  };
  continuityConstraints: string;
  negativePrompt: string;
  imagePromptText: string;
  videoPromptText: string;
  sourceShotTextHash: string;
  sourceAssetStarsHash: string;
  sourceScriptVersion: string;
  sourceStoryboardVersion: string;
  stale: boolean;
  staleReasons: string[];
  editedByUser?: boolean;
  updatedAt: string;
}

export interface PromptPackRecord {
  version: string;
  projectId: string;
  episodeId: string;
  sourceScriptRel: string;
  sourceScriptVersion: string;
  sourceScriptSha256: string;
  sourceStoryboardRel: string;
  sourceStoryboardVersion: string;
  generatedAt: string;
  updatedAt: string;
  exportMdRel?: string;
  exportJsonRel?: string;
  shots: PromptPackShotItem[];
}

export interface FinalCutExportMeta {
  rel: string;
  exportedAt: string;
  bytes: number;
  durationSec: number;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string;
  clipCount: number;
  shotIds: string[];
  decodedVerified: boolean;
}

export interface ShotProductionStore {
  version: 1;
  projectId: string;
  episodeId: string;
  sourceScriptRel: string;
  sourceScriptVersion: string;
  sourceScriptSha256: string;
  storyboardRel: string;
  storyboardVersion: string;
  storyboardConfirmed: boolean;
  storyboardHistory: StoryboardVersionMeta[];
  shots: ShotProductionRecord[];
  promptPack: PromptPackRecord | null;
  finalCut: {
    orderedShotIds: string[];
    excludedShotIds: string[];
    lastExport: FinalCutExportMeta | null;
    exportHistory: FinalCutExportMeta[];
  };
  updatedAt: string;
}

const SHOT_PROD_REL = '.pipeline/shot-production.json';
const shotProdLocks = new Map<string, Promise<void>>();

function safeProjectDir(activeRoot: string, projectName: string): string {
  const root = path.resolve(activeRoot);
  const safeName = path.basename(projectName.trim());
  if (!safeName || safeName === '.' || safeName === '..') {
    throw new Error('非法的项目名称');
  }
  const pDir = path.resolve(root, safeName);
  if (!pDir.startsWith(root + path.sep)) {
    throw new Error('安全拦截：检测到越权路径访问');
  }
  return pDir;
}

export function computeShotTextHash(shot: {
  sceneName?: string;
  shotScale?: string;
  cameraMove?: string;
  durationSec?: number;
  visual?: string;
  action?: string;
  dialogue?: string;
  ambientSound?: string;
  mood?: string;
  characters?: string[];
  props?: string[];
}): string {
  const canonical = JSON.stringify({
    sceneName: (shot.sceneName || '').trim(),
    shotScale: (shot.shotScale || '').trim(),
    cameraMove: (shot.cameraMove || '').trim(),
    durationSec: Number(shot.durationSec || 0),
    visual: (shot.visual || '').trim(),
    action: (shot.action || '').trim(),
    dialogue: (shot.dialogue || '').trim(),
    ambientSound: (shot.ambientSound || '').trim(),
    mood: (shot.mood || '').trim(),
    characters: [...(shot.characters || [])].sort(),
    props: [...(shot.props || [])].sort(),
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 16);
}

export function computeAssetStarsHash(
  adoptedRefs: ShotReferenceAssetBinding[],
  stars: Record<string, GuidedStarAdoption>,
): string {
  const relevant = adoptedRefs
    .map((r) => {
      const cur = stars[r.starGroupKey]?.rel || r.rel;
      return `${r.assetType}:${r.assetId}:${cur}`;
    })
    .sort()
    .join('|');
  return crypto.createHash('sha256').update(relevant, 'utf8').digest('hex').slice(0, 16);
}

function readShotStoreRaw(pDir: string): ShotProductionStore | null {
  const abs = path.join(pDir, SHOT_PROD_REL);
  if (!fs.existsSync(abs)) return null;
  try {
    return JSON.parse(fs.readFileSync(abs, 'utf8')) as ShotProductionStore;
  } catch {
    return null;
  }
}

function saveShotStore(pDir: string, store: ShotProductionStore): void {
  store.updatedAt = new Date().toISOString();
  writeAndVerify(pDir, SHOT_PROD_REL, `${JSON.stringify(store, null, 2)}\n`);
}

function resolveConfirmedAssetsForShot(
  shot: { characters: string[]; sceneId: string; sceneName: string; props: string[] },
  stars: Record<string, GuidedStarAdoption>,
  discovered: ReturnType<typeof loadGuidedProjectState>['artifacts']['discoveredAssets'],
): ShotReferenceAssetBinding[] {
  const out: ShotReferenceAssetBinding[] = [];
  const seen = new Set<string>();

  const tryPick = (
    assetType: 'character' | 'scene' | 'prop',
    tokens: string[],
    groups: typeof discovered.characters,
  ) => {
    for (const tok of tokens) {
      const clean = String(tok || '').trim().toLowerCase();
      if (!clean) continue;
      const g = groups.find(
        (x) =>
          x.id.toLowerCase() === clean ||
          (x.name && clean.includes(x.name.toLowerCase())) ||
          (x.name && x.name.toLowerCase().includes(clean)),
      );
      if (!g || !g.adoptedRel) continue;
      const key = `${assetType}:${g.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        assetId: g.id,
        assetType,
        assetName: g.name,
        rel: g.adoptedRel,
        starGroupKey: g.starGroupKey,
      });
    }
  };

  tryPick('character', shot.characters || [], discovered.characters);
  tryPick('scene', [shot.sceneId, shot.sceneName].filter(Boolean), discovered.scenes);
  tryPick('prop', shot.props || [], discovered.props);

  // 确保所有引用都严格存在于 stars（绝不把未确认资产塞进正式参考图）
  const starRels = new Set(Object.values(stars || {}).map((s) => s?.rel).filter(Boolean));
  return out.filter((r) => starRels.has(r.rel));
}

function parseLegacyStoryboardTable(
  projectId: string,
  raw: string,
  nowIso: string,
): ShotProductionRecord[] {
  if (!raw.trim()) return [];
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  let headers: string[] = [];
  let rows: string[][] = [];
  const tableLines = lines.filter((l) => l.startsWith('|') && l.endsWith('|'));
  if (tableLines.length >= 3) {
    const splitRow = (r: string) =>
      r
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim());
    headers = splitRow(tableLines[0]);
    rows = tableLines.slice(2).map(splitRow);
  } else if (lines.length >= 2 && lines[0].includes(',')) {
    const splitCsv = (r: string) => r.split(',').map((c) => c.replace(/^"|"$/g, '').trim());
    headers = splitCsv(lines[0]);
    rows = lines.slice(1).map(splitCsv);
  }
  if (headers.length === 0) return [];

  const findIdx = (re: RegExp) => headers.findIndex((h) => re.test(h));
  const idIdx = findIdx(/镜号|编号|shot|id/i);
  const sceneIdx = findIdx(/场次|场景|scene/i);
  const scaleIdx = findIdx(/景别|scale/i);
  const camIdx = findIdx(/运镜|机位|camera/i);
  const visualIdx = findIdx(/画面|内容|动作|描述|visual/i);
  const dlgIdx = findIdx(/台词|对白|旁白|声音|dialogue/i);
  const durIdx = findIdx(/时长|秒|duration/i);

  const out: ShotProductionRecord[] = [];
  for (const cells of rows) {
    if (cells.every((c) => !c || /^[-:]+$/.test(c))) continue;
    const idx = out.length + 1;
    const rawId = (idIdx >= 0 ? cells[idIdx] : '') || `SH${String(idx).padStart(2, '0')}`;
    const shotId = rawId.replace(/\s+/g, '');
    const visual = visualIdx >= 0 ? cells[visualIdx] || '' : cells[1] || '';
    const durMatch = (durIdx >= 0 ? cells[durIdx] || '' : '').match(/(\d+(?:\.\d+)?)/);
    const durationSec = durMatch ? Number(durMatch[1]) : 4;
    const rec: ShotProductionRecord = {
      projectId,
      episodeId: 'ep01',
      shotId,
      order: idx,
      sceneName: sceneIdx >= 0 ? cells[sceneIdx] || '' : '',
      sceneId: '',
      characters: [],
      props: [],
      scriptSegment: '',
      shotScale: scaleIdx >= 0 ? cells[scaleIdx] || '' : '',
      cameraMove: camIdx >= 0 ? cells[camIdx] || '' : '',
      durationSec,
      visual,
      action: visual,
      dialogue: dlgIdx >= 0 ? cells[dlgIdx] || '' : '',
      ambientSound: '',
      mood: '',
      shotTextHash: '',
      storyboardImagePaths: [],
      activeStoryboardImageRel: null,
      adoptedReferenceAssets: [],
      videoPaths: [],
      activeVideoRel: null,
      promptPackVersion: null,
      generationStatus: {
        text: visual.trim() ? 'done' : 'missing',
        image: 'not_started',
        video: 'not_started',
      },
      reviewStatus: 'draft',
      staleReasons: [],
      includedInFinalCut: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    rec.shotTextHash = computeShotTextHash(rec);
    out.push(rec);
  }
  return out;
}

/**
 * 读取镜头级生产元数据，并动态与当前剧本版本、S4 定稿资产(stars)、磁盘视频进行精准对账。
 * 规则：
 * 1. 只标记文字或绑定定稿资产发生变化的单个镜头为 stale/needs_review，绝不误判整集所有镜头；
 * 2. 磁盘中未绑定到任何镜头的视频（如平台随机 UUID 命名）列入 unassignedVideos 待确认，绝不猜测。
 */
export function loadShotProductionState(
  activeRoot: string,
  projectName: string,
): {
  projectName: string;
  scriptChangedSinceStoryboard: boolean;
  store: ShotProductionStore;
  unassignedVideos: { rel: string; name: string; bytes: number; mtime: number }[];
} {
  const pDir = safeProjectDir(activeRoot, projectName);
  const guidedLoaded = loadGuidedProjectState(activeRoot, projectName);
  const stars = guidedLoaded.artifacts.stars || {};
  const discovered = guidedLoaded.artifacts.discoveredAssets;
  const nowIso = new Date().toISOString();

  let store = readShotStoreRaw(pDir);
  if (!store) {
    // 兼容旧项目：不覆盖磁盘，动态从已有分镜表构建只读视图；仅对文件名严格含完整 shotId 边界的图/视频建可靠映射
    const legacyShots = parseLegacyStoryboardTable(
      guidedLoaded.projectName,
      guidedLoaded.artifacts.shootingAssets.storyboardTableRaw,
      nowIso,
    );
    const kfList = guidedLoaded.artifacts.shootingAssets.keyframeImages || [];
    const vidList = guidedLoaded.artifacts.shootingAssets.videoClips || [];

    for (const s of legacyShots) {
      const idEsc = s.shotId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const boundaryRe = new RegExp(`(?:^|[^a-zA-Z0-9])${idEsc}(?:[^a-zA-Z0-9]|$)`, 'i');
      const matchedKfs = kfList.filter((img) => boundaryRe.test(img.name));
      if (matchedKfs.length > 0) {
        s.storyboardImagePaths = matchedKfs.map((img, i) => ({
          rel: img.rel,
          version: `v${String(i + 1).padStart(2, '0')}`,
          generatedAt: new Date(img.mtime).toISOString(),
          sourceShotTextHash: s.shotTextHash,
          sourceAssetStarsHash: '',
          prompt: '',
        }));
        s.activeStoryboardImageRel = matchedKfs[0].rel;
        s.generationStatus.image = 'done';
      }
      const matchedVids = vidList.filter((v) => boundaryRe.test(v.name));
      if (matchedVids.length > 0) {
        s.videoPaths = matchedVids.map((v) => ({
          rel: v.rel,
          boundAt: new Date(v.mtime).toISOString(),
          sourceType: 'bound_existing',
          sourceShotTextHash: s.shotTextHash,
          sourceImageRel: s.activeStoryboardImageRel,
        }));
        s.activeVideoRel = matchedVids[0].rel;
        s.generationStatus.video = 'done';
      }
    }

    store = {
      version: 1,
      projectId: guidedLoaded.projectName,
      episodeId: 'ep01',
      sourceScriptRel: guidedLoaded.guided?.scriptRel || '',
      sourceScriptVersion: guidedLoaded.artifacts.currentScriptVersion || '',
      sourceScriptSha256: guidedLoaded.artifacts.currentScriptSha256 || '',
      storyboardRel: guidedLoaded.artifacts.shootingAssets.storyboardRel || '',
      storyboardVersion: guidedLoaded.artifacts.shootingAssets.storyboardRel ? 'v01' : '',
      storyboardConfirmed: false,
      storyboardHistory: [],
      shots: legacyShots,
      promptPack: null,
      finalCut: {
        orderedShotIds: legacyShots.map((s) => s.shotId),
        excludedShotIds: [],
        lastExport: null,
        exportHistory: [],
      },
      updatedAt: nowIso,
    };
  }

  // 动态检测每个镜头的单镜文字过期 & 资产定稿变更波及
  const boundVideoRels = new Set<string>();
  for (const shot of store.shots) {
    const staleReasons: string[] = [];
    const currentHash = computeShotTextHash(shot);
    shot.shotTextHash = currentHash;

    // 实时同步该镜涉及的已确认定稿资产
    const currentRefs = resolveConfirmedAssetsForShot(shot, stars, discovered);
    shot.adoptedReferenceAssets = currentRefs;
    const currentStarsHash = computeAssetStarsHash(currentRefs, stars);

    // 校验分镜图真实存在与单镜过期
    const existingImgs = (shot.storyboardImagePaths || []).filter((img) =>
      fs.existsSync(path.join(pDir, img.rel)),
    );
    shot.storyboardImagePaths = existingImgs;
    if (shot.activeStoryboardImageRel && !existingImgs.some((x) => x.rel === shot.activeStoryboardImageRel)) {
      shot.activeStoryboardImageRel = existingImgs[existingImgs.length - 1]?.rel || null;
    }
    const activeImgRec = existingImgs.find((x) => x.rel === shot.activeStoryboardImageRel) || null;
    if (!activeImgRec) {
      if (shot.generationStatus.image !== 'queued' && shot.generationStatus.image !== 'running' && shot.generationStatus.image !== 'failed') {
        shot.generationStatus.image = 'not_started';
      }
    } else {
      let imgStale = false;
      if (activeImgRec.sourceShotTextHash && activeImgRec.sourceShotTextHash !== currentHash) {
        imgStale = true;
        staleReasons.push('本镜文字分镜已修改，分镜图需复审或重画');
      }
      if (activeImgRec.sourceAssetStarsHash && activeImgRec.sourceAssetStarsHash !== currentStarsHash) {
        imgStale = true;
        staleReasons.push('关联角色/场景定稿图已更新，分镜图需复审或重画');
      }
      shot.generationStatus.image = imgStale ? 'stale' : 'done';
    }

    // 校验视频真实存在与单镜来源过期
    const existingVids = (shot.videoPaths || []).filter((v) => fs.existsSync(path.join(pDir, v.rel)));
    shot.videoPaths = existingVids;
    for (const v of existingVids) boundVideoRels.add(v.rel);
    if (shot.activeVideoRel && !existingVids.some((x) => x.rel === shot.activeVideoRel)) {
      shot.activeVideoRel = existingVids[existingVids.length - 1]?.rel || null;
    }
    const activeVidRec = existingVids.find((x) => x.rel === shot.activeVideoRel) || null;
    if (!activeVidRec) {
      shot.generationStatus.video = 'not_started';
    } else {
      let vidStale = false;
      if (activeVidRec.sourceShotTextHash && activeVidRec.sourceShotTextHash !== currentHash) {
        vidStale = true;
        staleReasons.push('本镜文字分镜已变更，镜头视频来源已过期');
      }
      if (
        shot.activeStoryboardImageRel &&
        activeVidRec.sourceImageRel &&
        activeVidRec.sourceImageRel !== shot.activeStoryboardImageRel
      ) {
        vidStale = true;
        staleReasons.push('本镜分镜图已更新，镜头视频来源已过期');
      }
      shot.generationStatus.video = vidStale ? 'stale' : 'done';
    }

    shot.staleReasons = staleReasons;
    if (staleReasons.length > 0) {
      shot.reviewStatus = 'needs_review';
    }
  }

  // 检测提示词包各镜头是否过期（剧本/分镜/定稿资产任一变化）
  if (store.promptPack) {
    const shotMap = new Map(store.shots.map((s) => [s.shotId, s]));
    for (const pItem of store.promptPack.shots) {
      const reasons: string[] = [];
      const curShot = shotMap.get(pItem.shotId);
      if (!curShot) {
        reasons.push('原分镜已被移除或重编');
      } else {
        if (pItem.sourceShotTextHash !== curShot.shotTextHash) {
          reasons.push('该镜文字分镜已修改');
        }
        const curStarsHash = computeAssetStarsHash(curShot.adoptedReferenceAssets, stars);
        if (pItem.sourceAssetStarsHash !== curStarsHash) {
          reasons.push('关联的角色/场景定稿图已更新');
        }
      }
      if (
        guidedLoaded.artifacts.currentScriptSha256 &&
        store.promptPack.sourceScriptSha256 &&
        store.promptPack.sourceScriptSha256 !== guidedLoaded.artifacts.currentScriptSha256
      ) {
        reasons.push(`剧本已更新至 ${guidedLoaded.artifacts.currentScriptVersion}`);
      }
      pItem.stale = reasons.length > 0;
      pItem.staleReasons = reasons;
    }
  }

  // 磁盘中未被任何镜头绑定的视频列入 unassignedVideos（绝不猜测归属）
  const allDiskVideos = [
    ...(guidedLoaded.artifacts.shootingAssets.videoClips || []),
    ...(guidedLoaded.artifacts.shootingAssets.finalClips || []),
  ];
  const unassignedVideos = allDiskVideos.filter((v) => !boundVideoRels.has(v.rel));

  const scriptChangedSinceStoryboard = Boolean(
    store.sourceScriptSha256 &&
      guidedLoaded.artifacts.currentScriptSha256 &&
      store.sourceScriptSha256 !== guidedLoaded.artifacts.currentScriptSha256,
  );

  return {
    projectName: guidedLoaded.projectName,
    scriptChangedSinceStoryboard,
    store,
    unassignedVideos,
  };
}

/**
 * 局部修改单个镜头的文字分镜内容：仅重算该镜头 shotTextHash，绝不误判其他镜头过期。
 */
export async function updateSingleShotText(
  activeRoot: string,
  projectName: string,
  shotId: string,
  patch: Partial<
    Pick<
      ShotProductionRecord,
      'sceneName' | 'shotScale' | 'cameraMove' | 'durationSec' | 'visual' | 'action' | 'dialogue' | 'ambientSound' | 'mood' | 'includedInFinalCut'
    >
  >,
): Promise<{ store: ShotProductionStore; updatedShot: ShotProductionRecord }> {
  const pDir = safeProjectDir(activeRoot, projectName);
  return withKeyLock(shotProdLocks, pDir, async () => {
    const loaded = loadShotProductionState(activeRoot, projectName);
    const store = loaded.store;
    const shot = store.shots.find((s) => s.shotId === shotId);
    if (!shot) throw new Error(`找不到镜头 ${shotId}`);

    if (patch.sceneName !== undefined) shot.sceneName = String(patch.sceneName).trim();
    if (patch.shotScale !== undefined) shot.shotScale = String(patch.shotScale).trim();
    if (patch.cameraMove !== undefined) shot.cameraMove = String(patch.cameraMove).trim();
    if (patch.durationSec !== undefined) shot.durationSec = Math.max(1, Number(patch.durationSec) || 4);
    if (patch.visual !== undefined) shot.visual = String(patch.visual).trim();
    if (patch.action !== undefined) shot.action = String(patch.action).trim();
    if (patch.dialogue !== undefined) shot.dialogue = String(patch.dialogue).trim();
    if (patch.ambientSound !== undefined) shot.ambientSound = String(patch.ambientSound).trim();
    if (patch.mood !== undefined) shot.mood = String(patch.mood).trim();
    if (patch.includedInFinalCut !== undefined) shot.includedInFinalCut = Boolean(patch.includedInFinalCut);

    shot.shotTextHash = computeShotTextHash(shot);
    shot.generationStatus.text = shot.visual.trim() ? 'done' : 'missing';
    shot.updatedAt = new Date().toISOString();

    saveShotStore(pDir, store);
    const refreshed = loadShotProductionState(activeRoot, projectName);
    return {
      store: refreshed.store,
      updatedShot: refreshed.store.shots.find((s) => s.shotId === shotId)!,
    };
  });
}

/**
 * P1-1：将任意真实视频文件（包括 UUID 命名的视频）显式绑定到指定镜头，保留历史绑定记录。
 */
export async function bindVideoToShot(
  activeRoot: string,
  projectName: string,
  shotId: string,
  videoRel: string,
  note?: string,
): Promise<{ store: ShotProductionStore; shot: ShotProductionRecord }> {
  const pDir = safeProjectDir(activeRoot, projectName);
  const cleanRel = videoRel.replace(/\\/g, '/').replace(/^\/+/, '');
  const full = path.resolve(pDir, cleanRel);
  if (!full.startsWith(pDir + path.sep) || !fs.existsSync(full)) {
    throw new Error(`找不到真实视频文件：${videoRel}`);
  }
  const st = fs.statSync(full);
  if (!st.isFile() || st.size <= 0) {
    throw new Error(`视频文件为空或不可读：${videoRel}`);
  }

  return withKeyLock(shotProdLocks, pDir, async () => {
    const loaded = loadShotProductionState(activeRoot, projectName);
    const store = loaded.store;
    const shot = store.shots.find((s) => s.shotId === shotId);
    if (!shot) throw new Error(`找不到镜头 ${shotId}`);

    const nowIso = new Date().toISOString();
    const rec: ShotVideoVersionRecord = {
      rel: cleanRel,
      boundAt: nowIso,
      sourceType: 'bound_existing',
      sourceShotTextHash: shot.shotTextHash,
      sourceImageRel: shot.activeStoryboardImageRel,
      note: note || '手动绑定真实视频资产',
    };
    shot.videoPaths = [...shot.videoPaths.filter((v) => v.rel !== cleanRel), rec];
    shot.activeVideoRel = cleanRel;
    shot.generationStatus.video = 'done';
    shot.updatedAt = nowIso;

    if (!store.finalCut.orderedShotIds.includes(shotId)) {
      store.finalCut.orderedShotIds.push(shotId);
    }

    saveShotStore(pDir, store);
    const refreshed = loadShotProductionState(activeRoot, projectName);
    return {
      store: refreshed.store,
      shot: refreshed.store.shots.find((s) => s.shotId === shotId)!,
    };
  });
}

/**
 * 供 P1-3 后台队列成功落盘分镜图后调用：将真实图片版本写入该镜头的 storyboardImagePaths。
 */
export async function recordGeneratedStoryboardImage(
  activeRoot: string,
  projectName: string,
  params: {
    shotId: string;
    rel: string;
    prompt: string;
    engine: string;
  },
): Promise<ShotProductionRecord> {
  const pDir = safeProjectDir(activeRoot, projectName);
  return withKeyLock(shotProdLocks, pDir, async () => {
    const loaded = loadShotProductionState(activeRoot, projectName);
    const guidedLoaded = loadGuidedProjectState(activeRoot, projectName);
    const store = loaded.store;
    const shot = store.shots.find((s) => s.shotId === params.shotId);
    if (!shot) throw new Error(`找不到镜头 ${params.shotId}`);

    const stars = guidedLoaded.artifacts.stars || {};
    const starsHash = computeAssetStarsHash(shot.adoptedReferenceAssets, stars);
    const version = `v${String(shot.storyboardImagePaths.length + 1).padStart(2, '0')}`;
    const nowIso = new Date().toISOString();

    shot.storyboardImagePaths.push({
      rel: params.rel,
      version,
      generatedAt: nowIso,
      sourceShotTextHash: shot.shotTextHash,
      sourceAssetStarsHash: starsHash,
      prompt: params.prompt,
      engine: params.engine,
    });
    shot.activeStoryboardImageRel = params.rel;
    shot.generationStatus.image = 'done';
    shot.updatedAt = nowIso;

    saveShotStore(pDir, store);
    return shot;
  });
}

function nextStoryboardVersionRel(pDir: string): { rel: string; version: string } {
  const dir = path.join(pDir, '03_分镜');
  fs.mkdirSync(dir, { recursive: true });
  let maxVer = 0;
  for (const name of fs.readdirSync(dir)) {
    const m = name.match(/^ep01_分镜_v(\d+)\.(?:md|csv)$/i);
    if (m) {
      const n = Number(m[1]);
      if (n > maxVer) maxVer = n;
    }
  }
  const ver = `v${String(maxVer + 1).padStart(2, '0')}`;
  return { rel: `03_分镜/ep01_分镜_${ver}.md`, version: ver };
}

function renderStoryboardMarkdown(
  projectName: string,
  version: string,
  sourceScriptRel: string,
  shots: ShotProductionRecord[],
): string {
  const esc = (v: string) => String(v || '').replace(/\r?\n/g, ' ').replace(/\|/g, '｜').trim();
  const lines = [
    `> 状态：草稿 ${version}`,
    `> 上游依据：${sourceScriptRel}`,
    '',
    `# 第 1 集文字分镜｜${projectName}（${version}）`,
    '',
    '| 镜号 | 场景 | 景别 | 运镜 | 时长 | 出场角色 | 画面内容与动作 | 台词与声音 | 环境音 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const s of shots) {
    lines.push(
      `| ${esc(s.shotId)} | ${esc(s.sceneName)} | ${esc(s.shotScale)} | ${esc(s.cameraMove)} | ${s.durationSec}s | ${esc(s.characters.join('、'))} | ${esc(s.visual)} | ${esc(s.dialogue)} | ${esc(s.ambientSound)} |`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/**
 * P1-2：从当前已确认正式剧本自动生成结构化文字分镜，经过结构校验后以版本化+独占方式落盘，并初始化镜头级元数据。
 * 规则：
 * - 剧本未确认时拒绝生成；
 * - 已有人工确认的分镜时，必须显式传 confirmNewVersion=true 才生成新版本，绝不静默覆盖；
 * - 分镜生成成功绝不将图片或视频标记为已完成。
 */
export async function generateStoryboardFromScript(
  activeRoot: string,
  projectName: string,
  opts: { confirmNewVersion?: boolean; reason?: string } = {},
): Promise<{
  projectName: string;
  storyboardRel: string;
  storyboardVersion: string;
  shotCount: number;
  store: ShotProductionStore;
  engine: string;
}> {
  const pDir = safeProjectDir(activeRoot, projectName);
  return withKeyLock(shotProdLocks, pDir, async () => {
    const guidedLoaded = loadGuidedProjectState(activeRoot, projectName);
    const guided = guidedLoaded.guided;
    if (!guided || !guided.scriptRel || !guidedLoaded.artifacts.scriptContent) {
      throw new Error('当前项目还没有第 1 集剧本，无法生成文字分镜');
    }
    if (guided.scriptConfirmation?.status !== 'confirmed') {
      throw new Error('当前剧本尚未确认，请先在第 3 步确认当前版本剧本后再生成正式文字分镜');
    }

    const existing = readShotStoreRaw(pDir);
    if (existing?.storyboardConfirmed && !opts.confirmNewVersion) {
      throw new Error('当前项目已有已确认的文字分镜。如需重新生成新版本（保留旧版），请二次确认后再提交。');
    }

    const ext = guided.extractedAssets;
    const assetHint = ext
      ? `已知角色：${ext.characters.map((c) => `${c.id} ${c.name}`).join('、')}\n已知场景：${ext.scenes.map((s) => `${s.id} ${s.name}`).join('、')}\n已知道具：${ext.props.map((p) => `${p.id} ${p.name}`).join('、')}`
      : '请从剧本中直接识别出场角色、场景与道具。';

    const systemInstruction = `你是 AI 短剧分镜导演。请根据已确认的第 1 集剧本，拆解出清晰、小白能看懂、可直接用于后续生图与生视频的文字分镜列表（6-12 镜）。
硬性要求：
1. 每个镜头必须包含稳定 shotId（SH01, SH02...）、场景名、景别（特写/近景/中景/全景）、运镜（固定/推进/拉远/跟拍/摇镜）、时长（3-6 秒数字）、出场角色数组、画面可见动作白描（禁止写“悲伤/愤怒/绝望”等抽象情绪词，全部写可见表情和肢体动作）、台词（若无则空字符串）、环境音/音效、对应剧本段落摘要；
2. 严格输出纯 JSON 对象（无 markdown 围栏）：
{
  "shots": [
    {
      "shotId": "SH01",
      "sceneName": "云南山寨寨门",
      "sceneId": "SCN001",
      "characters": ["CH001", "阿草"],
      "props": ["PRP001"],
      "scriptSegment": "第1场开场",
      "shotScale": "中景",
      "cameraMove": "缓慢推进",
      "durationSec": 4,
      "visual": "清晨阳光斜照木栅栏寨门，阿草缩着脖子背着竹篓探头张望",
      "action": "阿草双手死死攥紧背篓带子，眼睛左右乱瞟",
      "dialogue": "阿草：各位大哥，我真不是官兵！",
      "ambientSound": "山风吹过树叶声、木门吱呀声",
      "mood": "紧张又滑稽"
    }
  ]
}`;

    const prompt = `【剧目】${guided.projectName}
【来源剧本】${guided.scriptRel}（${guidedLoaded.artifacts.currentScriptVersion}）
【资产参考】
${assetHint}

【第 1 集正式剧本】
${guidedLoaded.artifacts.scriptContent}

请输出严格纯 JSON：`;

    const aiRes = await callStudioTextAI({
      activeRoot,
      systemInstruction,
      prompt,
      jsonMode: true,
    });
    const parsed = JSON.parse(aiRes.text || '{}') as { shots?: Record<string, unknown>[] };
    const rawShots = Array.isArray(parsed.shots) ? parsed.shots : [];
    if (rawShots.length < 3) {
      throw new Error('结构校验失败：AI 返回的有效镜头少于 3 镜，请重试');
    }

    const nowIso = new Date().toISOString();
    const stars = guidedLoaded.artifacts.stars || {};
    const discovered = guidedLoaded.artifacts.discoveredAssets;
    const seenIds = new Set<string>();

    const shots: ShotProductionRecord[] = rawShots.map((raw, idx) => {
      let shotId = String(raw.shotId || `SH${String(idx + 1).padStart(2, '0')}`)
        .trim()
        .replace(/[^a-zA-Z0-9_-]/g, '');
      if (!shotId || seenIds.has(shotId)) {
        shotId = `SH${String(idx + 1).padStart(2, '0')}`;
      }
      seenIds.add(shotId);

      const visual = String(raw.visual || raw.action || '').trim();
      if (!visual) {
        throw new Error(`结构校验失败：镜头 ${shotId} 缺少画面内容描述`);
      }
      const chars = Array.isArray(raw.characters)
        ? raw.characters.map((x) => String(x || '').trim()).filter(Boolean)
        : [];
      const props = Array.isArray(raw.props)
        ? raw.props.map((x) => String(x || '').trim()).filter(Boolean)
        : [];
      const sceneName = String(raw.sceneName || '未命名场景').trim();
      const sceneId = String(raw.sceneId || '').trim();

      const rec: ShotProductionRecord = {
        projectId: guided.projectName,
        episodeId: 'ep01',
        shotId,
        order: idx + 1,
        sceneName,
        sceneId,
        characters: chars,
        props,
        scriptSegment: String(raw.scriptSegment || '').trim(),
        shotScale: String(raw.shotScale || '中景').trim(),
        cameraMove: String(raw.cameraMove || '固定').trim(),
        durationSec: Math.max(2, Math.min(12, Number(raw.durationSec) || 4)),
        visual,
        action: String(raw.action || visual).trim(),
        dialogue: String(raw.dialogue || '').trim(),
        ambientSound: String(raw.ambientSound || '自然环境底噪').trim(),
        mood: String(raw.mood || '').trim(),
        shotTextHash: '',
        // 严格遵守：分镜生成成功绝不将图片或视频状态标记为已完成
        storyboardImagePaths: [],
        activeStoryboardImageRel: null,
        adoptedReferenceAssets: resolveConfirmedAssetsForShot({ characters: chars, sceneId, sceneName, props }, stars, discovered),
        videoPaths: [],
        activeVideoRel: null,
        promptPackVersion: null,
        generationStatus: {
          text: 'done',
          image: 'not_started',
          video: 'not_started',
        },
        reviewStatus: 'draft',
        staleReasons: [],
        includedInFinalCut: true,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      rec.shotTextHash = computeShotTextHash(rec);
      return rec;
    });

    const { rel: storyboardRel, version: storyboardVersion } = nextStoryboardVersionRel(pDir);
    const md = renderStoryboardMarkdown(guided.projectName, storyboardVersion, guided.scriptRel, shots);
    writeAndVerify(pDir, storyboardRel, md, { exclusive: true });

    const nextStore: ShotProductionStore = {
      version: 1,
      projectId: guided.projectName,
      episodeId: 'ep01',
      sourceScriptRel: guided.scriptRel,
      sourceScriptVersion: guidedLoaded.artifacts.currentScriptVersion || 'v01',
      sourceScriptSha256: guidedLoaded.artifacts.currentScriptSha256 || '',
      storyboardRel,
      storyboardVersion,
      storyboardConfirmed: false,
      storyboardHistory: [
        ...(existing?.storyboardHistory || []),
        {
          rel: storyboardRel,
          version: storyboardVersion,
          reason: opts.reason || `基于剧本 ${guidedLoaded.artifacts.currentScriptVersion} 自动生成文字分镜`,
          sourceScriptRel: guided.scriptRel,
          sourceScriptVersion: guidedLoaded.artifacts.currentScriptVersion || 'v01',
          sourceScriptSha256: guidedLoaded.artifacts.currentScriptSha256 || '',
          at: nowIso,
          shotCount: shots.length,
        },
      ],
      shots,
      promptPack: existing?.promptPack || null,
      finalCut: {
        orderedShotIds: shots.map((s) => s.shotId),
        excludedShotIds: [],
        lastExport: existing?.finalCut?.lastExport || null,
        exportHistory: existing?.finalCut?.exportHistory || [],
      },
      updatedAt: nowIso,
    };

    saveShotStore(pDir, nextStore);
    return {
      projectName: guided.projectName,
      storyboardRel,
      storyboardVersion,
      shotCount: shots.length,
      store: nextStore,
      engine: aiRes.engine,
    };
  });
}

export async function confirmStoryboard(
  activeRoot: string,
  projectName: string,
): Promise<{ store: ShotProductionStore }> {
  const pDir = safeProjectDir(activeRoot, projectName);
  return withKeyLock(shotProdLocks, pDir, async () => {
    const loaded = loadShotProductionState(activeRoot, projectName);
    const store = loaded.store;
    if (store.shots.length === 0) {
      throw new Error('当前没有可确认的文字分镜');
    }
    store.storyboardConfirmed = true;
    for (const s of store.shots) {
      if (s.staleReasons.length === 0) s.reviewStatus = 'approved';
    }
    const lastHist = store.storyboardHistory[store.storyboardHistory.length - 1];
    if (lastHist) lastHist.confirmed = true;
    saveShotStore(pDir, store);
    return { store };
  });
}

/**
 * P1-4：正式完整提示词包生成（仅使用已确认的定稿资产与正式分镜，支持版本化导出 Markdown & JSON）。
 */
export async function buildAndSavePromptPack(
  activeRoot: string,
  projectName: string,
): Promise<{
  projectName: string;
  promptPack: PromptPackRecord;
  exportMdRel: string;
  exportJsonRel: string;
}> {
  const pDir = safeProjectDir(activeRoot, projectName);
  return withKeyLock(shotProdLocks, pDir, async () => {
    const guidedLoaded = loadGuidedProjectState(activeRoot, projectName);
    const shotLoaded = loadShotProductionState(activeRoot, projectName);
    const guided = guidedLoaded.guided;
    const store = shotLoaded.store;

    if (!guided || guided.scriptConfirmation?.status !== 'confirmed') {
      throw new Error('当前剧本尚未确认，无法生成正式完整提示词包');
    }
    if (store.shots.length === 0) {
      throw new Error('当前没有文字分镜，请先生成文字分镜后再生成完整提示词包');
    }

    const stars = guidedLoaded.artifacts.stars || {};
    const ext = guided.extractedAssets;
    const nowIso = new Date().toISOString();
    const prevVerNum = store.promptPack?.version ? Number(store.promptPack.version.replace(/^v/i, '')) || 0 : 0;
    const nextVer = `v${String(prevVerNum + 1).padStart(2, '0')}`;
    const aspectRatio = guided.aspectRatio || '9:16';
    const resolution = aspectRatio === '16:9' ? '1920x1080' : '1080x1920';

    const packShots: PromptPackShotItem[] = store.shots.map((shot) => {
      // 严格只使用已定稿（在 stars 中）的参考图，绝不把未确认资产作为正式参考图
      const charLocks = shot.adoptedReferenceAssets
        .filter((r) => r.assetType === 'character')
        .map((r) => {
          const meta = ext?.characters.find((c) => c.id === r.assetId || c.name === r.assetName);
          return {
            assetId: r.assetId,
            name: r.assetName,
            lockText: meta
              ? `${meta.name}（${meta.appearance}；服装：${meta.costume}；要求：${meta.designRequirements}）`
              : `${r.assetId} ${r.assetName}（严格按定稿参考图锁定人物面貌与服装）`,
            refRel: r.rel,
          };
        });

      const sceneBinding = shot.adoptedReferenceAssets.find((r) => r.assetType === 'scene') || null;
      const sceneMeta = sceneBinding
        ? ext?.scenes.find((s) => s.id === sceneBinding.assetId || s.name === sceneBinding.assetName)
        : null;
      const sceneLock = sceneBinding
        ? {
            assetId: sceneBinding.assetId,
            name: sceneBinding.assetName,
            lockText: sceneMeta
              ? `${sceneMeta.name}（${sceneMeta.timeAndPlace}；氛围：${sceneMeta.atmosphere}；要求：${sceneMeta.designRequirements}）`
              : `${sceneBinding.assetId} ${sceneBinding.assetName}（严格按定稿场景图锁定空间与光线）`,
            refRel: sceneBinding.rel,
          }
        : null;

      const propLocks = shot.adoptedReferenceAssets
        .filter((r) => r.assetType === 'prop')
        .map((r) => {
          const meta = ext?.props.find((p) => p.id === r.assetId || p.name === r.assetName);
          return {
            assetId: r.assetId,
            name: r.assetName,
            lockText: meta ? `${meta.name}（${meta.usage}；${meta.designRequirements}）` : `${r.assetId} ${r.assetName}`,
            refRel: r.rel,
          };
        });

      // 组装严格的参考图输入顺序（首帧分镜图优先 -> 角色定稿图 -> 场景定稿图 -> 道具定稿图）
      const referenceImagesOrdered: PromptPackShotItem['referenceImagesOrdered'] = [];
      if (shot.activeStoryboardImageRel) {
        referenceImagesOrdered.push({
          index: referenceImagesOrdered.length + 1,
          assetId: shot.shotId,
          assetType: 'storyboard',
          name: `${shot.shotId} 分镜首帧图`,
          rel: shot.activeStoryboardImageRel,
          role: '首帧构图与画面基准',
        });
      }
      for (const c of charLocks) {
        referenceImagesOrdered.push({
          index: referenceImagesOrdered.length + 1,
          assetId: c.assetId,
          assetType: 'character',
          name: c.name,
          rel: c.refRel,
          role: '锁定角色身份与服装外观',
        });
      }
      if (sceneLock) {
        referenceImagesOrdered.push({
          index: referenceImagesOrdered.length + 1,
          assetId: sceneLock.assetId,
          assetType: 'scene',
          name: sceneLock.name,
          rel: sceneLock.refRel,
          role: '锁定场景空间结构与光影基调',
        });
      }
      for (const p of propLocks) {
        referenceImagesOrdered.push({
          index: referenceImagesOrdered.length + 1,
          assetId: p.assetId,
          assetType: 'prop',
          name: p.name,
          rel: p.refRel,
          role: '锁定关键道具外形与材质',
        });
      }

      const refOrderDesc =
        referenceImagesOrdered.length > 0
          ? referenceImagesOrdered.map((r) => `<图片${r.index}>=${r.name}（${r.role}）`).join('；')
          : '当前无已定稿参考图，按文字设定生成';

      const continuityConstraints = [
        charLocks.length > 0 ? `角色外观与服装严格一致：${charLocks.map((c) => c.lockText).join('；')}` : '',
        sceneLock ? `场景空间与光色一致：${sceneLock.lockText}` : '',
        propLocks.length > 0 ? `道具保持一致：${propLocks.map((p) => p.lockText).join('；')}` : '',
        `画幅锁定 ${aspectRatio}，禁止画面文字、字幕、水印与 logo`,
      ]
        .filter(Boolean)
        .join('。');

      const negativePrompt =
        '畸形手指、多余肢体、人脸漂移、换装穿帮、画面文字、字幕、水印、logo、低清模糊、塑料CG油腻感、画面闪烁';

      const imagePromptText = [
        `【${shot.episodeId}-${shot.shotId} 分镜静帧图】${aspectRatio}，写实电影光影。`,
        `【景别与构图】${shot.shotScale}，${shot.cameraMove}，场景：${shot.sceneName}。`,
        `【画面内容】${shot.visual}。人物动作：${shot.action}。`,
        charLocks.length > 0 ? `【角色外观锁】${charLocks.map((c) => c.lockText).join('；')}。` : '',
        sceneLock ? `【场景锁】${sceneLock.lockText}。` : '',
        `【负面约束】${negativePrompt}。`,
      ]
        .filter(Boolean)
        .join('\n');

      const videoPromptText = [
        `【${shot.episodeId}-${shot.shotId} 单镜视频生成提示词｜${aspectRatio}｜${shot.durationSec}秒｜24fps｜${resolution}】`,
        `【参考图顺序】${refOrderDesc}`,
        `【画面与表演】${shot.shotScale}，${shot.cameraMove}。${shot.visual}。表演动作：${shot.action}。`,
        `【台词与声音】${shot.dialogue || '无人物对白'}。环境音/音效：${shot.ambientSound || '自然现场环境声'}。`,
        `【连续性约束】${continuityConstraints}`,
        `【负面提示词】${negativePrompt}`,
      ].join('\n');

      const starsHash = computeAssetStarsHash(shot.adoptedReferenceAssets, stars);
      shot.promptPackVersion = nextVer;

      return {
        episodeId: shot.episodeId,
        shotId: shot.shotId,
        order: shot.order,
        sceneName: shot.sceneName,
        visualDescription: shot.visual,
        characterLocks: charLocks,
        sceneLock,
        propLocks,
        referenceImagesOrdered,
        actionAndPerformance: shot.action,
        cameraAndComposition: `${shot.shotScale} · ${shot.cameraMove}`,
        dialogueAndVoice: shot.dialogue || '无人物对白',
        ambientAndSfx: shot.ambientSound || '自然环境底噪',
        platformParams: {
          aspectRatio,
          durationSec: shot.durationSec,
          fps: 24,
          resolution,
        },
        continuityConstraints,
        negativePrompt,
        imagePromptText,
        videoPromptText,
        sourceShotTextHash: shot.shotTextHash,
        sourceAssetStarsHash: starsHash,
        sourceScriptVersion: guidedLoaded.artifacts.currentScriptVersion || 'v01',
        sourceStoryboardVersion: store.storyboardVersion || 'v01',
        stale: false,
        staleReasons: [],
        updatedAt: nowIso,
      };
    });

    const exportDir = '04_视频/提示词包';
    const exportMdRel = `${exportDir}/ep01_完整提示词包_${nextVer}.md`;
    const exportJsonRel = `${exportDir}/ep01_完整提示词包_${nextVer}.json`;

    const promptPack: PromptPackRecord = {
      version: nextVer,
      projectId: guided.projectName,
      episodeId: 'ep01',
      sourceScriptRel: guided.scriptRel,
      sourceScriptVersion: guidedLoaded.artifacts.currentScriptVersion || 'v01',
      sourceScriptSha256: guidedLoaded.artifacts.currentScriptSha256 || '',
      sourceStoryboardRel: store.storyboardRel,
      sourceStoryboardVersion: store.storyboardVersion || 'v01',
      generatedAt: nowIso,
      updatedAt: nowIso,
      exportMdRel,
      exportJsonRel,
      shots: packShots,
    };

    const mdLines: string[] = [
      `# 完整提示词包｜${guided.projectName}（${promptPack.episodeId} · ${nextVer}）`,
      '',
      `- 来源剧本：\`${promptPack.sourceScriptRel}\`（${promptPack.sourceScriptVersion}）`,
      `- 来源分镜：\`${promptPack.sourceStoryboardRel}\`（${promptPack.sourceStoryboardVersion}）`,
      `- 生成时间：${nowIso}`,
      `- 镜头总数：${packShots.length} 镜`,
      '',
    ];
    for (const s of packShots) {
      mdLines.push(
        `## ${s.shotId}｜${s.sceneName}（${s.platformParams.durationSec}s · ${s.platformParams.aspectRatio}）`,
        '',
        '### 参考图输入顺序',
        ...(s.referenceImagesOrdered.length > 0
          ? s.referenceImagesOrdered.map((r) => `${r.index}. \`${r.rel}\` — ${r.name}（${r.role}）`)
          : ['- （无已定稿参考图）']),
        '',
        '### 分镜图片提示词（直接复制）',
        '```text',
        s.imagePromptText,
        '```',
        '',
        '### 单镜视频提示词（直接复制）',
        '```text',
        s.videoPromptText,
        '```',
        '',
      );
    }

    writeAndVerify(pDir, exportMdRel, `${mdLines.join('\n')}\n`, { exclusive: true });
    writeAndVerify(pDir, exportJsonRel, `${JSON.stringify(promptPack, null, 2)}\n`, { exclusive: true });

    store.promptPack = promptPack;
    saveShotStore(pDir, store);

    return {
      projectName: guided.projectName,
      promptPack,
      exportMdRel,
      exportJsonRel,
    };
  });
}

export async function updatePromptPackShot(
  activeRoot: string,
  projectName: string,
  shotId: string,
  patch: { imagePromptText?: string; videoPromptText?: string; negativePrompt?: string },
): Promise<{ promptPack: PromptPackRecord }> {
  const pDir = safeProjectDir(activeRoot, projectName);
  return withKeyLock(shotProdLocks, pDir, async () => {
    const loaded = loadShotProductionState(activeRoot, projectName);
    const store = loaded.store;
    if (!store.promptPack) throw new Error('尚未生成完整提示词包');
    const item = store.promptPack.shots.find((s) => s.shotId === shotId);
    if (!item) throw new Error(`提示词包中找不到镜头 ${shotId}`);
    if (patch.imagePromptText !== undefined) item.imagePromptText = String(patch.imagePromptText).trim();
    if (patch.videoPromptText !== undefined) item.videoPromptText = String(patch.videoPromptText).trim();
    if (patch.negativePrompt !== undefined) item.negativePrompt = String(patch.negativePrompt).trim();
    item.editedByUser = true;
    item.updatedAt = new Date().toISOString();
    store.promptPack.updatedAt = item.updatedAt;
    saveShotStore(pDir, store);
    return { promptPack: store.promptPack };
  });
}

/**
 * P1-5：持久化成片粗剪排序与纳入/移出状态（刷新、切页、重启均不丢失）。
 */
export async function saveFinalCutOrder(
  activeRoot: string,
  projectName: string,
  payload: { orderedShotIds: string[]; excludedShotIds?: string[] },
): Promise<{ store: ShotProductionStore }> {
  const pDir = safeProjectDir(activeRoot, projectName);
  return withKeyLock(shotProdLocks, pDir, async () => {
    const loaded = loadShotProductionState(activeRoot, projectName);
    const store = loaded.store;
    const validIds = new Set(store.shots.map((s) => s.shotId));
    const ordered = (payload.orderedShotIds || []).filter((id) => validIds.has(id));
    for (const s of store.shots) {
      if (!ordered.includes(s.shotId)) ordered.push(s.shotId);
    }
    const excludedSet = new Set((payload.excludedShotIds || []).filter((id) => validIds.has(id)));
    store.finalCut.orderedShotIds = ordered;
    store.finalCut.excludedShotIds = Array.from(excludedSet);
    for (const s of store.shots) {
      s.includedInFinalCut = !excludedSet.has(s.shotId);
    }
    saveShotStore(pDir, store);
    return { store };
  });
}

export async function checkFfmpegEnvironment(): Promise<{
  available: boolean;
  ffmpegVersion?: string;
  ffprobeVersion?: string;
  hint?: string;
}> {
  try {
    const [ff, fp] = await Promise.all([
      execFileAsync('ffmpeg', ['-version'], { timeout: 5000 }),
      execFileAsync('ffprobe', ['-version'], { timeout: 5000 }),
    ]);
    return {
      available: true,
      ffmpegVersion: (ff.stdout || '').split('\n')[0]?.trim(),
      ffprobeVersion: (fp.stdout || '').split('\n')[0]?.trim(),
    };
  } catch {
    return {
      available: false,
      hint: '本机未检测到 ffmpeg / ffprobe。请先在终端安装：brew install ffmpeg，再重试成片 MP4 导出。',
    };
  }
}

async function probeMediaInfo(absPath: string): Promise<{
  durationSec: number;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string;
  hasAudio: boolean;
}> {
  const { stdout } = await execFileAsync(
    'ffprobe',
    ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', absPath],
    { timeout: 15000 },
  );
  const parsed = JSON.parse(stdout || '{}') as {
    format?: { duration?: string };
    streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number }[];
  };
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const vStream = streams.find((s) => s.codec_type === 'video');
  const aStream = streams.find((s) => s.codec_type === 'audio');
  if (!vStream) {
    throw new Error(`媒体校验失败：${path.basename(absPath)} 不包含有效视频轨`);
  }
  return {
    durationSec: Number(parsed.format?.duration || 0),
    width: Number(vStream.width || 0),
    height: Number(vStream.height || 0),
    videoCodec: String(vStream.codec_name || 'unknown'),
    audioCodec: String(aStream?.codec_name || 'none'),
    hasAudio: Boolean(aStream),
  };
}

/**
 * P1-5：真正的 FFmpeg 成片 MP4 合成导出（标准化分辨率/帧率/音轨 + 顺序拼接 + ffprobe 媒体校验 + 解码验证）。
 */
export async function exportFinalCutMp4(
  activeRoot: string,
  projectName: string,
): Promise<{
  projectName: string;
  exportMeta: FinalCutExportMeta;
  store: ShotProductionStore;
}> {
  const env = await checkFfmpegEnvironment();
  if (!env.available) {
    throw new Error(env.hint || '本机未安装 ffmpeg，无法合成导出 MP4');
  }

  const pDir = safeProjectDir(activeRoot, projectName);
  return withKeyLock(shotProdLocks, pDir, async () => {
    const loaded = loadShotProductionState(activeRoot, projectName);
    const guidedLoaded = loadGuidedProjectState(activeRoot, projectName);
    const store = loaded.store;

    const excluded = new Set(store.finalCut.excludedShotIds || []);
    const shotMap = new Map(store.shots.map((s) => [s.shotId, s]));
    const orderedIds =
      store.finalCut.orderedShotIds.length > 0
        ? store.finalCut.orderedShotIds
        : store.shots.map((s) => s.shotId);

    const clipsToConcat: { shotId: string; absPath: string }[] = [];
    for (const sid of orderedIds) {
      if (excluded.has(sid)) continue;
      const s = shotMap.get(sid);
      if (!s || !s.includedInFinalCut || !s.activeVideoRel) continue;
      const abs = path.resolve(pDir, s.activeVideoRel);
      if (abs.startsWith(pDir + path.sep) && fs.existsSync(abs) && fs.statSync(abs).size > 0) {
        clipsToConcat.push({ shotId: sid, absPath: abs });
      }
    }

    if (clipsToConcat.length === 0) {
      throw new Error('当前成片序列中没有已绑定且纳入成片的真实视频片段，请先在镜头上绑定视频后再导出 MP4');
    }

    const aspectRatio = guidedLoaded.guided?.aspectRatio || '9:16';
    const targetW = aspectRatio === '16:9' ? 1280 : 720;
    const targetH = aspectRatio === '16:9' ? 720 : 1280;

    const outDir = path.join(pDir, '05_成片');
    fs.mkdirSync(outDir, { recursive: true });
    const existingExports = fs.readdirSync(outDir).filter((f) => /^ep01_成片_v\d+\.mp4$/i.test(f));
    const nextNum = existingExports.length + 1;
    const outName = `ep01_成片_v${String(nextNum).padStart(2, '0')}.mp4`;
    const outRel = `05_成片/${outName}`;
    const outAbs = path.join(pDir, outRel);
    const tmpDir = fs.mkdtempSync(path.join(outDir, '.tmp_export_'));

    try {
      // 1. 对每个镜头片段标准化转码（统一 H.264 + AAC 48kHz stereo + 统一分辨率/24fps，缺失音轨自动补静音轨）
      const normalizedPaths: string[] = [];
      for (let i = 0; i < clipsToConcat.length; i++) {
        const clip = clipsToConcat[i];
        const info = await probeMediaInfo(clip.absPath);
        const normPath = path.join(tmpDir, `seg_${String(i).padStart(3, '0')}.mp4`);
        const vf = `scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease,pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2:black,fps=24,format=yuv420p`;

        const args = info.hasAudio
          ? [
              '-y',
              '-i',
              clip.absPath,
              '-vf',
              vf,
              '-c:v',
              'libx264',
              '-preset',
              'veryfast',
              '-crf',
              '22',
              '-c:a',
              'aac',
              '-ar',
              '48000',
              '-ac',
              '2',
              '-shortest',
              normPath,
            ]
          : [
              '-y',
              '-i',
              clip.absPath,
              '-f',
              'lavfi',
              '-i',
              'anullsrc=channel_layout=stereo:sample_rate=48000',
              '-vf',
              vf,
              '-map',
              '0:v:0',
              '-map',
              '1:a:0',
              '-c:v',
              'libx264',
              '-preset',
              'veryfast',
              '-crf',
              '22',
              '-c:a',
              'aac',
              '-ar',
              '48000',
              '-ac',
              '2',
              '-shortest',
              normPath,
            ];
        await execFileAsync('ffmpeg', args, { timeout: 120000 });
        normalizedPaths.push(normPath);
      }

      // 2. 使用 concat demuxer 无损快速合并为最终 MP4，开启 faststart 便于浏览器播放
      const listFile = path.join(tmpDir, 'concat_list.txt');
      fs.writeFileSync(
        listFile,
        normalizedPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n') + '\n',
        'utf8',
      );
      const tmpOut = path.join(tmpDir, outName);
      await execFileAsync(
        'ffmpeg',
        ['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-movflags', '+faststart', tmpOut],
        { timeout: 120000 },
      );

      // 3. 真实媒体信息校验 + 完整解码验证（ffmpeg -v error -i tmpOut -f null -）
      const stat = fs.statSync(tmpOut);
      if (stat.size < 1024) {
        throw new Error(`导出的 MP4 文件异常偏小（${stat.size} bytes）`);
      }
      const outProbe = await probeMediaInfo(tmpOut);
      if (outProbe.durationSec <= 0 || outProbe.width <= 0 || outProbe.height <= 0) {
        throw new Error('导出的 MP4 媒体信息无效');
      }
      await execFileAsync('ffmpeg', ['-v', 'error', '-i', tmpOut, '-f', 'null', '-'], { timeout: 60000 });

      // 4. 原子落盘至 05_成片/
      fs.renameSync(tmpOut, outAbs);

      const exportMeta: FinalCutExportMeta = {
        rel: outRel,
        exportedAt: new Date().toISOString(),
        bytes: stat.size,
        durationSec: Number(outProbe.durationSec.toFixed(2)),
        width: outProbe.width,
        height: outProbe.height,
        videoCodec: outProbe.videoCodec,
        audioCodec: outProbe.audioCodec,
        clipCount: clipsToConcat.length,
        shotIds: clipsToConcat.map((c) => c.shotId),
        decodedVerified: true,
      };
      store.finalCut.lastExport = exportMeta;
      store.finalCut.exportHistory = [...(store.finalCut.exportHistory || []), exportMeta];
      saveShotStore(pDir, store);

      return {
        projectName: store.projectId,
        exportMeta,
        store,
      };
    } finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore tmp cleanup failure
      }
    }
  });
}
