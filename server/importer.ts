import path from 'node:path';

export interface ImportedFileInput {
  originalRel: string; // e.g. "《云南续集》/02_资产/动物/AN001_v01.png" or "我的新剧/人物小传.md"
  buffer: Buffer;
}

export interface ClassifiedItem {
  originalRel: string; // relative path inside the imported drama folder (root folder stripped)
  destRel: string; // destination path inside the studio project folder
  step: 'S1' | 'S2' | 'S3' | 'S4' | 'S5' | 'S6' | 'S7' | 'S8' | 'UNASSIGNED';
  matchStatus: 'matched' | 'recorded';
  categoryLabel: string;
  usageHint: string;
  size: number;
  ext: string;
  /** 目录说明类（如 README.md）静默留档至 99_导入留档/，不进右侧信箱待裁决队列 */
  silentArchive?: boolean;
}

const IGNORED_SEGMENTS = new Set(['.DS_Store', '.git', '.vscode', 'node_modules', '__MACOSX', 'Thumbs.db']);

export function isSilentArchiveFile(rawPath: string): boolean {
  const base = path.basename(String(rawPath || '').replace(/\\/g, '/'));
  return /^readme(\.(md|txt|markdown))?$/i.test(base);
}

export function shouldIgnoreRel(rawRel: string): boolean {
  const parts = rawRel.replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.length === 0) return true;
  return parts.some((p) => IGNORED_SEGMENTS.has(p) || p.startsWith('._'));
}

export function stripLeadingFolder(rawRel: string): { rootFolder: string; innerRel: string } {
  const normalized = rawRel.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = normalized.split('/').filter((p) => p && p !== '.' && p !== '..');
  if (parts.length <= 1) {
    return { rootFolder: '', innerRel: parts[0] || '' };
  }
  return { rootFolder: parts[0], innerRel: parts.slice(1).join('/') };
}

export function sanitizeRelSegments(rel: string): string {
  return rel
    .replace(/\\/g, '/')
    .split('/')
    .filter((p) => p && p !== '.' && p !== '..')
    .map((seg) => seg.replace(/[\x00-\x1f<>:"|?*]/g, '_').trim())
    .filter(Boolean)
    .join('/');
}

function isTextExt(ext: string): boolean {
  return ['.md', '.txt', '.csv', '.json'].includes(ext);
}

function isImageExt(ext: string): boolean {
  return ['.png', '.jpg', '.jpeg', '.webp'].includes(ext);
}

function isVideoExt(ext: string): boolean {
  return ['.mp4', '.mov', '.webm'].includes(ext);
}

function isAudioExt(ext: string): boolean {
  return ['.mp3', '.wav', '.m4a', '.aac', '.flac'].includes(ext);
}

export function classifyImportedFile(innerRel: string, buffer: Buffer): ClassifiedItem {
  const cleanRel = sanitizeRelSegments(innerRel);
  const ext = path.extname(cleanRel).toLowerCase();
  const baseName = path.basename(cleanRel);
  const lowerRel = cleanRel.toLowerCase();
  const lowerName = baseName.toLowerCase();
  const topDir = cleanRel.split('/')[0] || '';
  const sampleText = isTextExt(ext) ? buffer.subarray(0, 6000).toString('utf8') : '';

  const make = (
    destRel: string,
    step: ClassifiedItem['step'],
    matchStatus: 'matched' | 'recorded',
    categoryLabel: string,
    usageHint: string,
    silentArchive = false,
  ): ClassifiedItem => ({
    originalRel: cleanRel,
    destRel,
    step,
    matchStatus,
    categoryLabel,
    usageHint,
    size: buffer.length,
    ext,
    silentArchive,
  });

  // 0. 目录说明型 README.md 静默归入 99_导入留档/，不计入人工待裁决信箱噪音
  if (isSilentArchiveFile(baseName)) {
    return make(
      `99_导入留档/${cleanRel}`,
      'UNASSIGNED',
      'recorded',
      '目录说明（静默留档）',
      '目录说明文档已原样静默留档至 99_导入留档/，不占用待裁决信箱',
      true,
    );
  }

  // 1. 已遵循标准 00_立项 ~ 05_成片 目录结构的本地剧目（如《云南续集》）
  if (topDir === '00_立项') {
    if (baseName.includes('立项卡') && ext === '.md') {
      return make(cleanRel, 'S1', 'matched', 'S1 立项卡', '已直接填入 S1 立项表单与台账');
    }
    if (['流程状态.md', '进度.md', '变更记录.md', '审核记录.md', '画布板.md'].includes(baseName)) {
      return make(cleanRel, 'S1', 'matched', '流程台账', '已自动接入导演台流程台账');
    }
    return make(
      cleanRel,
      'S1',
      'recorded',
      'S1 立项辅助/授权资料',
      '位于 00_立项/，暂未拆入 17 字段立项主表，已原样留档供 S1 立项参考',
    );
  }

  if (topDir === '01_剧本') {
    if (baseName.includes('骨架') || baseName.includes('大纲') || baseName.includes('梗概')) {
      return make(cleanRel, 'S2', 'matched', 'S2 故事骨架', '已自动归入 S2 故事骨架工作区');
    }
    if (ext === '.md' || ext === '.txt') {
      return make(cleanRel, 'S3', 'matched', 'S3 剧本正文', '已自动归入 S3 剧本工作区并执行配音稿/白描机审');
    }
    return make(
      cleanRel,
      'S3',
      'recorded',
      'S3 剧本附件',
      '位于 01_剧本/ 的非文本附件，暂未直接载入编辑器，已完整留档',
    );
  }

  if (topDir === '02_资产') {
    if (cleanRel.includes('旧稿存档') || baseName.includes('旧图') || baseName.includes('待生成') || baseName.includes('生成登记') || baseName.includes('审核总清单')) {
      return make(
        cleanRel,
        'S4',
        'recorded',
        'S4 资产辅助台账/旧稿',
        '适用于 S4 资产库核对与历史留痕（暂未直接映射进主画布，已原位保留不丢弃）',
      );
    }
    if (ext === '.json' || baseName.includes('短链映射')) {
      return make(
        cleanRel,
        'S4',
        'recorded',
        'S4 图片短链/结构化映射',
        '适用于 S4 资产库与 S7 外部贴图短链索引（暂未拆入表单，已完整留档并可供 Agent 读取）',
      );
    }
    if (isImageExt(ext)) {
      return make(cleanRel, 'S4', 'matched', 'S4 资产参考图', '已自动载入 S4 并排对比画布（支持角色/场景/道具/动物）');
    }
    if (baseName.includes('资产清单') || baseName.includes('资产提示词')) {
      return make(cleanRel, 'S4', 'matched', 'S4 资产清单/提示词', '已自动归入 S4 资产文字锁编辑区');
    }
    if (isAudioExt(ext)) {
      return make(cleanRel, 'S4', 'recorded', 'S4 音色参考素材', '适用于 S4 音色库与 S7 配音对齐（已原位留档）');
    }
    return make(
      cleanRel,
      'S4',
      'recorded',
      'S4 资产补充资料',
      '位于 02_资产/ 的补充文件，暂未自动匹配槽位，已完整留档',
    );
  }

  if (topDir === '03_分镜') {
    if (isImageExt(ext)) {
      const dest = cleanRel.startsWith('03_分镜/图/') ? cleanRel : `03_分镜/图/${baseName}`;
      return make(dest, 'S6', 'matched', 'S6 分镜关键帧', '已自动载入 S6 分镜图对比画布');
    }
    if (ext === '.csv') {
      return make(cleanRel, 'S5', 'matched', 'S5 分镜表/生成组表', '已自动载入 S5 分镜表格并运行机审');
    }
    if (
      ext === '.md' &&
      (baseName.includes('分镜') ||
        baseName.includes('镜表') ||
        baseName.includes('生成组') ||
        (sampleText.includes('|') && (sampleText.includes('镜号') || sampleText.includes('景别') || sampleText.includes('画面'))))
    ) {
      return make(cleanRel, 'S5', 'matched', 'S5 分镜表 (Markdown)', '已自动载入 S5 Markdown 分镜表格并运行机审');
    }
    return make(
      cleanRel,
      'S5',
      'recorded',
      'S5/S6 分镜辅助说明',
      '位于 03_分镜/ 的辅助文稿，暂未直接映射进表格，已原位留档',
    );
  }

  if (topDir === '04_视频') {
    if (cleanRel.includes('抽帧') || cleanRel.includes('核对')) {
      return make(
        cleanRel,
        'S7',
        'recorded',
        'S7 抽帧/核对辅助素材',
        '适用于 S7 视频生成后的抽帧核对与返修排查（已原位保留，避免混入正式成片）',
      );
    }
    if (baseName.includes('贴图对照')) {
      return make(
        cleanRel,
        'S7',
        'recorded',
        'S7 历史贴图对照表',
        '适用于 S7 手工画布贴图参考（已留档，同时可在 S7 提示词区查看）',
      );
    }
    if (isVideoExt(ext)) {
      return make(cleanRel, 'S7', 'matched', 'S7 视频生成片段', '已自动载入 S7 视频片段预览库');
    }
    if (ext === '.md' || ext === '.txt') {
      return make(cleanRel, 'S7', 'matched', 'S7 视频提示词单', '已自动载入 S7 提示词编辑区与贴图对位卡');
    }
    return make(cleanRel, 'S7', 'recorded', 'S7 视频生成附件', '位于 04_视频/ 的辅助文件，已原位留档');
  }

  if (topDir === '05_成片') {
    if (isVideoExt(ext)) {
      return make(cleanRel, 'S8', 'matched', 'S8 成片', '已自动载入 S8 成片审片室，支持全员只读预览');
    }
    return make(cleanRel, 'S8', 'recorded', 'S8 成片交付说明/附件', '位于 05_成片/ 的交付附件，已原位留档');
  }

  // 2. 非标准本地自定义创作文件夹（按文件名 + 路径关键词 + 正文内容智能识别）
  if (isVideoExt(ext)) {
    if (lowerName.includes('成片') || lowerName.includes('final') || lowerName.includes('终版') || lowerName.includes('导出')) {
      return make(`05_成片/${baseName}`, 'S8', 'matched', 'S8 剪辑成片', '根据文件名自动识别为成片，已归入 05_成片/');
    }
    return make(`04_视频/${baseName}`, 'S7', 'matched', 'S7 视频片段', '自动识别为视频生成素材，已归入 04_视频/');
  }

  if (ext === '.csv') {
    if (
      baseName.includes('分镜') ||
      baseName.includes('镜表') ||
      baseName.includes('生成组') ||
      sampleText.includes('镜号') ||
      sampleText.includes('生成组号')
    ) {
      return make(`03_分镜/${baseName}`, 'S5', 'matched', 'S5 分镜/生成组表', '检测到分镜 CSV 结构，已自动归入 03_分镜/');
    }
    return make(
      `99_导入留档/${cleanRel}`,
      'S5',
      'recorded',
      '未匹配 CSV 数据表',
      '非标准 16 列分镜 CSV，暂未自动填入 S5 表格，已完整留档至 99_导入留档/',
    );
  }

  if (isImageExt(ext)) {
    if (lowerRel.includes('分镜') || /(^|[_-])k\d+|s\d+_k\d+/i.test(baseName) || baseName.includes('首帧')) {
      return make(`03_分镜/图/${baseName}`, 'S6', 'matched', 'S6 分镜关键帧', '根据镜号特征自动归入 S6 分镜对比画布');
    }
    if (lowerRel.includes('场景') || lowerName.startsWith('scn')) {
      return make(`02_资产/场景/${baseName}`, 'S4', 'matched', 'S4 场景参考图', '自动归入 02_资产/场景/ 对比画布');
    }
    if (lowerRel.includes('道具') || lowerName.startsWith('pr')) {
      return make(`02_资产/道具/${baseName}`, 'S4', 'matched', 'S4 道具参考图', '自动归入 02_资产/道具/ 对比画布');
    }
    if (lowerRel.includes('动物') || lowerName.startsWith('an')) {
      return make(`02_资产/动物/${baseName}`, 'S4', 'matched', 'S4 动物参考图', '自动归入 02_资产/动物/ 对比画布');
    }
    if (lowerRel.includes('角色') || lowerRel.includes('人物') || lowerName.startsWith('ch') || lowerRel.includes('定妆')) {
      return make(`02_资产/角色/${baseName}`, 'S4', 'matched', 'S4 角色参考图', '自动归入 02_资产/角色/ 对比画布');
    }
    return make(
      `99_导入留档/${cleanRel}`,
      'S4',
      'recorded',
      '未分类参考图片',
      '推测用于 S4 资产或 S1 视觉风格参考，因无法确定归属分类已先留档至 99_导入留档/',
    );
  }

  if (ext === '.md' || ext === '.txt') {
    const looksLikePitch =
      baseName.includes('立项') ||
      baseName.includes('策划') ||
      baseName.includes('项目说明') ||
      baseName.includes('设定') ||
      (sampleText.includes('题材') && (sampleText.includes('受众') || sampleText.includes('画幅') || sampleText.includes('基调')));

    if (looksLikePitch) {
      return make(
        `00_立项/${baseName.includes('立项卡') ? baseName : `立项参考_${baseName}`}`,
        'S1',
        'matched',
        'S1 立项参考与字段提取',
        '识别为立项/策划信息，已存入 00_立项/ 并自动尝试抽取填入 17 字段立项卡',
      );
    }

    const looksLikeOutline =
      baseName.includes('骨架') ||
      baseName.includes('大纲') ||
      baseName.includes('梗概') ||
      baseName.includes('三段') ||
      sampleText.includes('一句话故事') ||
      sampleText.includes('故事三门槛');
    if (looksLikeOutline) {
      const destName = baseName.includes('故事骨架') ? baseName : `故事骨架_${baseName.replace(/\.txt$/i, '.md')}`;
      return make(`01_剧本/${destName}`, 'S2', 'matched', 'S2 故事骨架', '识别为故事大纲/骨架，已自动归入 S2');
    }

    const looksLikePrompt =
      baseName.includes('提示词') ||
      baseName.includes('prompt') ||
      sampleText.includes('## GRP') ||
      sampleText.includes('提交模型的 Prompt') ||
      sampleText.includes('【全局基因】');
    if (looksLikePrompt && !baseName.includes('资产提示词')) {
      return make(`04_视频/${baseName}`, 'S7', 'matched', 'S7 视频提示词单', '识别为视频生成提示词，已自动归入 S7');
    }

    const looksLikeStoryboardMd =
      baseName.includes('分镜') ||
      baseName.includes('镜表') ||
      baseName.includes('生成组') ||
      (sampleText.includes('|') && (sampleText.includes('镜号') || sampleText.includes('生成组号')));
    if (looksLikeStoryboardMd) {
      return make(`03_分镜/${baseName}`, 'S5', 'matched', 'S5 分镜表 (Markdown)', '识别为 Markdown 分镜表，已自动归入 S5');
    }

    const looksLikeAsset =
      baseName.includes('资产') ||
      baseName.includes('人设') ||
      baseName.includes('人物小传') ||
      baseName.includes('角色表') ||
      baseName.includes('场景表') ||
      sampleText.includes('文字锁');
    if (looksLikeAsset) {
      const destName = baseName.includes('资产') ? baseName : `资产清单_${baseName.replace(/\.txt$/i, '.md')}`;
      return make(`02_资产/${destName}`, 'S4', 'matched', 'S4 资产/人设文档', '识别为角色/场景资产设定，已自动归入 S4');
    }

    const looksLikeScript =
      baseName.includes('剧本') ||
      baseName.includes('台本') ||
      baseName.includes('正文') ||
      /ep0?\d+|第[一二三四五六七八九十\d]+集/i.test(baseName) ||
      /第[一二三四五六七八九十\d]+场|配音稿[：:]|阅读稿[：:]/.test(sampleText);
    if (looksLikeScript) {
      const destName = baseName.includes('剧本') ? baseName : `ep01_剧本_${baseName.replace(/\.txt$/i, '.md')}`;
      return make(`01_剧本/${destName}`, 'S3', 'matched', 'S3 短剧剧本', '识别为短剧剧情/台本，已自动归入 S3 剧本工作区');
    }

    return make(
      `99_导入留档/${cleanRel}`,
      'UNASSIGNED',
      'recorded',
      '未匹配文稿（已留档）',
      '未命中 S1–S8 明确分类规则，暂未自动填入主流程，已完整留档至 99_导入留档/，可一键指派 Agent 吸收整理',
    );
  }

  if (ext === '.json') {
    const isShortlink = lowerName.includes('短链') || lowerName.includes('映射') || lowerName.includes('asset');
    return make(
      `99_导入留档/${cleanRel}`,
      isShortlink ? 'S4' : 'UNASSIGNED',
      'recorded',
      isShortlink ? 'S4 短链/元数据 JSON' : '结构化 JSON 留档',
      isShortlink
        ? '推测用于 S4/S7 图片短链或资产映射，暂未自动导入主表，已完整留档'
        : '结构化配置文件，暂未直接映射，已完整留档至 99_导入留档/',
    );
  }

  if (isAudioExt(ext)) {
    return make(
      `02_资产/音色/${baseName}`,
      'S4',
      'recorded',
      '音频/音色参考素材',
      '适用于 S4 音色参考或 S7/S8 配乐音效，已留档至 02_资产/音色/',
    );
  }

  return make(
    `99_导入留档/${cleanRel}`,
    'UNASSIGNED',
    'recorded',
    `其他附件 (${ext || '无后缀'})`,
    '导演台暂不支持直接在线编辑该格式，已原样留档至 99_导入留档/，绝不丢弃',
  );
}

/**
 * 从导入的立项/参考文本中尽力抽取 17 字段键值，自动回填至立项卡（不覆盖已有非“待定”内容）
 */
export function extractPitchFieldsFromText(text: string): Record<string, string> {
  const extracted: Record<string, string> = {};
  const patterns: [string, RegExp][] = [
    ['暂定片名', /(?:暂定片名|片名|剧名)[：:| \t]+([^\r\n|]{1,40})/],
    ['题材组合', /(?:题材组合|题材|类型)[：:| \t]+([^\r\n|]{1,60})/],
    ['组合逻辑（一句）', /(?:组合逻辑|核心卖点|一句话卖点)[：:| \t]+([^\r\n|]{1,100})/],
    ['受众', /(?:目标受众|受众)[：:| \t]+([^\r\n|]{1,60})/],
    ['基调', /(?:整体基调|基调|氛围)[：:| \t]+([^\r\n|]{1,60})/],
    ['集数 × 单集时长', /(?:集数[ \t]*[×x*][ \t]*单集时长|集数时长|体量)[：:| \t]+([^\r\n|]{1,50})/],
    ['画幅 / 平台', /(?:画幅[ \t]*\/[ \t]*平台|画幅|发布平台)[：:| \t]+([^\r\n|]{1,50})/],
    ['画面基座（拟真/半漫/卡通/混合）', /(?:画面基座|画风基座)[：:| \t]+([^\r\n|]{1,40})/],
    ['视觉风格', /(?:视觉风格|美术风格|色调风格)[：:| \t]+([^\r\n|]{1,80})/],
    ['合规红线', /(?:合规红线|红线)[：:| \t]+([^\r\n|]{1,80})/],
    ['参考作品 ×3（各参考点）', /(?:参考作品|对标作品)[：:| \t]+([^\r\n|]{1,100})/],
  ];

  // 先尝试解析 Markdown 表格行 `| 字段 | 内容 |`
  const seenTableKeys = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().startsWith('|') && !line.includes('---')) {
      const cells = line.split('|').map((s) => s.trim());
      if (cells.length >= 3 && cells[1] && cells[1] !== '字段') {
        seenTableKeys.add(cells[1]);
        const cleanVal = cells[2].replace(/^\*\*|\*\*$/g, '').trim();
        if (cleanVal && cleanVal !== '待定' && cleanVal !== '待确认') {
          extracted[cells[1]] = cleanVal;
        }
      }
    }
  }

  for (const [field, regex] of patterns) {
    if (!extracted[field] && !seenTableKeys.has(field)) {
      const m = text.match(regex);
      if (m && m[1]) {
        const val = m[1].replace(/^[*#\s]+|[*#\s]+$/g, '').trim();
        if (val && val !== '待定' && val !== '待确认') extracted[field] = val;
      }
    }
  }

  return extracted;
}

export function mergePitchFieldsIntoCard(cardMd: string, fields: Record<string, string>): { md: string; filledKeys: string[] } {
  const filledKeys: string[] = [];
  const lines = cardMd.split(/\r?\n/).map((line) => {
    if (line.trim().startsWith('|') && !line.includes('---') && !line.includes('| 字段 |')) {
      const cells = line.split('|').map((s) => s.trim());
      const key = cells[1];
      if (key && fields[key]) {
        filledKeys.push(key);
        return `| ${key} | ${fields[key].replace(/\|/g, '｜')} |`;
      }
    }
    return line;
  });
  return { md: lines.join('\n'), filledKeys };
}
