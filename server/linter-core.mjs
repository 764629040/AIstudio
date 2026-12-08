/**
 * 16-审核.md 代码级机械校验内核（零第三方依赖纯 ESM，供 Web 服务端与 stdio MCP Server 共享）
 * 涵盖：G1 / A1 / C3 / C8 / E2 / E10 / E11 / E12 / E13 / E15 / E16 / H3 / H4 / H8
 * 支持：
 * - S5 同时解析 .csv 与 .md（Markdown 镜表 / 生成组表）
 * - S7 同时解析「单文件多组 ## GRP/## G01」与「每组独立提示词 .md 文件」及表格/短链参考图绑定
 * - 按逻辑单元（去 _vNN 版本号）挑选每集/每组最新版本，避免漏审多文件或重复报旧版错
 */

export const FORBIDDEN_EMOTIONS = [
  '愤怒',
  '悲伤',
  '委屈',
  '绝望',
  '心酸',
  '不舍',
  '痛苦',
  '犹豫',
  '气氛压抑',
  '情绪到位',
  '悲伤欲绝',
];

export const RELATIVE_DIRS = ['左边', '右边', '旁边', '对面', '身后'];

export const EMPTY_BUZZWORDS = [
  '电影感',
  '4K',
  '8K',
  'masterpiece',
  '超写实',
  '绝美',
  '震撼',
  '绚丽',
  '炫酷',
  '毁天灭地',
];

function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return { headers: [], rows: [] };
  const headers = lines[0].split(',').map((h) => h.trim());
  const rows = lines.slice(1).map((line, idx) => {
    const cols = line.split(',').map((c) => c.trim());
    const obj = { _line: String(idx + 2) };
    headers.forEach((h, i) => {
      obj[h] = cols[i] ?? '';
    });
    return obj;
  });
  return { headers, rows };
}

function splitMdTableRow(line) {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((c) => c.trim());
}

function isMdSeparatorLine(line) {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const cells = splitMdTableRow(trimmed);
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

export function parseMarkdownTables(text) {
  const lines = text.split(/\r?\n/);
  const tables = [];
  let i = 0;
  while (i < lines.length - 1) {
    const cur = lines[i].trim();
    const next = lines[i + 1]?.trim() || '';
    if (cur.includes('|') && isMdSeparatorLine(next)) {
      const headers = splitMdTableRow(cur);
      const rows = [];
      let j = i + 2;
      while (j < lines.length) {
        const rowLine = lines[j].trim();
        if (!rowLine || !rowLine.includes('|') || isMdSeparatorLine(rowLine)) break;
        const cols = splitMdTableRow(rowLine);
        const obj = { _line: String(j + 1) };
        headers.forEach((h, idx) => {
          obj[h] = cols[idx] ?? '';
        });
        rows.push(obj);
        j += 1;
      }
      if (headers.length >= 2 && rows.length > 0) {
        tables.push({ headers, rows, startLine: i + 1 });
      }
      i = j;
    } else {
      i += 1;
    }
  }
  return tables;
}

function pickField(row, candidates) {
  for (const key of candidates) {
    if (row[key] !== undefined && row[key] !== '') return row[key];
  }
  const rowKeys = Object.keys(row);
  for (const cand of candidates) {
    const matchedKey = rowKeys.find((k) => k !== '_line' && k.includes(cand));
    if (matchedKey && row[matchedKey] !== '') return row[matchedKey];
  }
  return '';
}

function parseSeconds(raw) {
  if (!raw) return NaN;
  const m = String(raw).match(/(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : NaN;
}

function hasHeaderLike(headers, keywords) {
  return headers.some((h) => keywords.some((kw) => h.includes(kw)));
}

function extractVersionNumber(rel) {
  const m = String(rel || '').match(/_v(\d+)/i);
  return m ? Number(m[1]) : 0;
}

function logicalUnitKey(rel) {
  const normalized = String(rel || '').replace(/\\/g, '/');
  const lastSlash = normalized.lastIndexOf('/');
  const dir = lastSlash >= 0 ? normalized.slice(0, lastSlash) : '';
  const base = lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
  const stem = base.replace(/\.[^.]+$/, '');
  // 去掉 _v01 / _v05 等版本号，保留集数与组号（如 提示词_G01_v05_ep01 -> 提示词_G01_ep01）
  const cleanStem = stem.replace(/_v\d+(?=_|$)/gi, '').replace(/__+/g, '_').replace(/^_|_$/g, '');
  return `${dir}/${cleanStem}`.toLowerCase();
}

function dedupeLatestByUnit(fileList) {
  const map = new Map();
  for (const f of fileList) {
    const key = logicalUnitKey(f.rel);
    const prev = map.get(key);
    if (!prev) {
      map.set(key, f);
      continue;
    }
    const vCur = extractVersionNumber(f.rel);
    const vPrev = extractVersionNumber(prev.rel);
    if (vCur > vPrev || (vCur === vPrev && (f.mtime || 0) > (prev.mtime || 0))) {
      map.set(key, f);
    }
  }
  return [...map.values()].sort((a, b) => a.rel.localeCompare(b.rel, 'zh-CN'));
}

/**
 * 按步骤挑选每个逻辑单元（每集剧本 / 每集分镜表 / 每个生成组提示词）的最新版本
 */
export function selectLatestFilesByLogicalUnit(files, step) {
  const all = Array.isArray(files) ? files : [];
  if (step === 'S1') {
    const pitchCards = all.filter((f) => f.rel.startsWith('00_立项/立项卡_') && f.ext === '.md');
    const fallback = pitchCards.length
      ? pitchCards
      : all.filter((f) => f.rel.startsWith('00_立项/') && f.name.includes('立项') && f.ext === '.md');
    return dedupeLatestByUnit(fallback);
  }
  if (step === 'S2') {
    const outlines = all.filter(
      (f) =>
        f.rel.startsWith('01_剧本/') &&
        (f.name.includes('骨架') || f.name.includes('大纲') || f.name.includes('梗概')) &&
        (f.ext === '.md' || f.ext === '.txt'),
    );
    return dedupeLatestByUnit(outlines);
  }
  if (step === 'S3') {
    const scripts = all.filter(
      (f) =>
        f.rel.startsWith('01_剧本/') &&
        !f.name.includes('骨架') &&
        !f.name.includes('大纲') &&
        !f.name.includes('梗概') &&
        (f.ext === '.md' || f.ext === '.txt'),
    );
    const explicitScripts = scripts.filter((f) => f.name.includes('剧本') || /ep0?\d+|第.+集|上集|下集/i.test(f.name));
    return dedupeLatestByUnit(explicitScripts.length ? explicitScripts : scripts);
  }
  if (step === 'S4') {
    const lists = all.filter((f) => f.rel.startsWith('02_资产/资产清单_') && f.ext === '.md');
    const fallback = lists.length
      ? lists
      : all.filter(
          (f) =>
            f.rel.startsWith('02_资产/') &&
            !f.rel.includes('旧稿存档') &&
            (f.name.includes('资产清单') || f.name.includes('资产提示词')) &&
            f.ext === '.md',
        );
    return dedupeLatestByUnit(fallback);
  }
  if (step === 'S5') {
    const boards = all.filter(
      (f) =>
        f.rel.startsWith('03_分镜/') &&
        !f.rel.startsWith('03_分镜/图/') &&
        (f.ext === '.csv' || f.ext === '.md'),
    );
    const preferred = boards.filter(
      (f) => f.ext === '.csv' || f.name.includes('分镜') || f.name.includes('镜表') || f.name.includes('生成组'),
    );
    return dedupeLatestByUnit(preferred.length ? preferred : boards);
  }
  if (step === 'S7') {
    const allDocs = all.filter(
      (f) =>
        f.rel.startsWith('04_视频/') &&
        !f.rel.includes('/抽帧/') &&
        !f.rel.includes('/核对/') &&
        (f.ext === '.md' || f.ext === '.txt'),
    );
    // 排除纯汇总/贴图对照/规范说明文档（若存在具体提示词单/每组独立提示词文件）
    const promptDocs = allDocs.filter(
      (f) =>
        !f.name.includes('贴图对照') &&
        !f.name.includes('待审总表') &&
        !f.name.includes('审核总表') &&
        !f.name.includes('规范') &&
        !f.name.includes('指南') &&
        !/^readme/i.test(f.name) &&
        (f.rel.includes('/提示词/') || f.name.includes('提示词') || /(?:^|[_-])(?:GRP|G)\d+/i.test(f.name)),
    );
    return dedupeLatestByUnit(promptDocs.length ? promptDocs : allDocs.filter((f) => !f.name.includes('规范') && !/^readme/i.test(f.name)));
  }
  return [];
}

function extractS7Blocks(content, filePath) {
  // 1. 单文件多组结构：## GRP01 ... 或 ## G01 ...
  const multiBlocks = content
    .split(/(?=^#{2,3}\s+(?:GRP|G)\d+\b)/im)
    .filter((b) => /^#{2,3}\s+(?:GRP|G)\d+\b/im.test(b.trim()));
  if (multiBlocks.length > 0) {
    return multiBlocks.map((block, idx) => {
      const label = (block.split('\n')[0] || `提示词组 #${idx + 1}`).replace(/^#+\s*/, '').trim();
      const bodyOnly = block
        .split('\n')
        .filter((l) => !l.startsWith('#') && !l.startsWith('- **') && !l.startsWith('---'))
        .join('\n');
      return { label, fullBlock: block, bodyOnly };
    });
  }

  // 2. 每组独立提示词文件（如 04_视频/ep01/提示词/提示词_G01_v05_ep01.md）
  const baseName = String(filePath || '').split('/').pop() || '提示词单';
  const h1Match = content.match(/^#\s+(.+)$/m);
  const label = h1Match ? h1Match[1].trim() : baseName.replace(/\.[^.]+$/, '');

  // 若包含「## 提交模型的 Prompt 原文」或「## Prompt 原文」或五段式正文，精准截取正文段避免误检元数据表
  const promptSecMatch = content.match(
    /^#{2,3}\s+[^\n]*(?:提交模型|Prompt\s*原文|提示词正文|五段式)[^\n]*\r?\n([\s\S]*?)(?=\r?\n^##\s+|\s*$)/im,
  );
  if (promptSecMatch) {
    const bodyOnly = promptSecMatch[1]
      .replace(/```[a-z]*\r?\n?/gi, '')
      .replace(/```/g, '')
      .trim();
    return [{ label, fullBlock: content, bodyOnly }];
  }

  const looksLikePromptDoc =
    /【全局基因|【主体|【时间|【表演|【声音|0-0\.5s|0-1s|<图片\d+>|图片\s*1|@图片/i.test(content) ||
    /(?:^|[_-])(?:GRP|G)\d+/i.test(baseName);
  if (looksLikePromptDoc) {
    const bodyOnly = content
      .split('\n')
      .filter((l) => !l.startsWith('#') && !l.trim().startsWith('|') && !l.startsWith('---'))
      .join('\n')
      .trim();
    return [{ label, fullBlock: content, bodyOnly }];
  }

  return [];
}

function hasS7ReferenceBinding(fullBlock) {
  // 支持：反引号本地路径、Markdown 表格图片1/资产号/镜号、短链 URL、@图片1/<图片1> 与实际图片文件名
  if (/`[^`]+\.(jpg|jpeg|png|webp)`/i.test(fullBlock)) return true;
  if (/\b[\w\u4e00-\u9fa5\-/]+\.(?:jpg|jpeg|png|webp)\b/i.test(fullBlock)) return true;
  // Markdown 表格里的参考图映射行（如 | 图片 1 | k01 | ... 或 | 图片1 | CH002 | ... 或短链 https://...）
  const tables = parseMarkdownTables(fullBlock);
  for (const tbl of tables) {
    const isRefTable =
      hasHeaderLike(tbl.headers, ['图片', '参考', '槽位', '图号', '素材', '短链', '资产', '贴图']) ||
      tbl.rows.some((r) => Object.values(r).some((v) => /图片\s*\d+|<图片\d+>|@图片\d+/i.test(v)));
    if (!isRefTable) continue;
    const hasValidTarget = tbl.rows.some((r) => {
      const joined = Object.values(r).join(' ');
      return (
        /(?:CH|SCN|SC|PR|AN)\d+/i.test(joined) ||
        /(?:^|[\s|/_-])(?:s\d+_)?k\d+\b/i.test(joined) ||
        /\.(?:jpg|jpeg|png|webp)\b/i.test(joined) ||
        /https?:\/\/\S+/i.test(joined)
      );
    });
    if (hasValidTarget) return true;
  }
  return false;
}

export function runStepLintCore(params) {
  const {
    step,
    filePath,
    content,
    rootOk,
    strictPrimary = false,
    s7Protocol = 'doubao-five-part',
  } = params;
  const issues = [];
  const add = (code, loc, excerpt, problem, fix, impact = '需出新版本复审') => {
    issues.push({ code, loc, excerpt, problem, fix, impact });
  };

  if (strictPrimary && !rootOk) {
    add(
      'G1',
      filePath || '根目录',
      '主目录未挂载',
      '当前不在强制主目录 /Volumes/SD/VSCode/豆包/AI 短剧/',
      '请挂载外置盘后落盘，不要留在临时目录',
      '全剧路径',
    );
  }

  if (!content || !content.trim()) {
    return { step, passed: issues.length === 0, issues };
  }

  // S1: A1 立项卡核心字段检查（兼容合并字段写法，不再死卡 17 行）
  if (step === 'S1') {
    const rawTableLines = content.split(/\r?\n/).filter((l) => l.trim().startsWith('|') && !isMdSeparatorLine(l));
    let isThreeCol = false;
    const dataLines = [];
    for (const l of rawTableLines) {
      const cells = splitMdTableRow(l);
      if (
        dataLines.length === 0 &&
        cells.some((c) => /^(字段|项目|条目|维度|序号|#|编号)$/.test(c))
      ) {
        if (cells.length >= 3 && /^(#|序号|编号)$/.test(cells[0])) isThreeCol = true;
        continue;
      }
      dataLines.push(l);
    }

    // 校验每个已有字段行的值是否为空（兼容 2 列与 3 列编号表）
    const allFieldKeys = [];
    dataLines.forEach((line) => {
      const cells = splitMdTableRow(line);
      const colIs3 = isThreeCol || (cells.length >= 3 && /^\d{1,2}$/.test(cells[0]));
      const fieldName = (colIs3 ? cells[1] : cells[0]) || '';
      const rawVal = ((colIs3 ? cells[2] : cells[1]) || '').replace(/^\*\*|\*\*$/g, '').trim();
      if (fieldName) allFieldKeys.push(fieldName);
      if (fieldName && (!rawVal || rawVal === '待确认')) {
        issues.push({
          code: 'A1',
          loc: `${filePath} 字段「${fieldName}」`,
          fieldName,
          excerpt: line,
          problem: `「${fieldName}」还没有填写`,
          fix: '填写具体内容，或暂填「待定」',
          impact: '下游创作缺少参考依据',
        });
      }
    });

    // 按核心语义维度检查覆盖度（合并字段如「题材组合/组合逻辑」「集数与节奏」自动识别，不再对 16 行合法立项卡误报）
    const joinedKeys = allFieldKeys.join(' ');
    const coreDimensions = [
      { label: '片名', re: /片名|剧名/ },
      { label: '题材与卖点', re: /题材|类型|组合逻辑|卖点|定位/ },
      { label: '受众', re: /受众|观众|人群/ },
      { label: '基调', re: /基调|氛围|调性/ },
      { label: '篇幅与节奏', re: /集数|时长|体量|篇幅|更新|节奏/ },
      { label: '画幅与平台', re: /画幅|平台|竖屏|横屏|渠道/ },
      { label: '画面基座与风格', re: /基座|视觉|画风|美术|色调|风格/ },
      { label: '语言与制作方式', re: /语言|旁白|字幕|制作|工艺|生成/ },
      { label: '合规红线', re: /合规|红线|禁忌|底线/ },
      { label: '参考作品', re: /参考|对标|作品/ },
    ];
    const missingDims = coreDimensions.filter((d) => !d.re.test(joinedKeys));
    if (missingDims.length > 0) {
      add(
        'A1',
        filePath,
        `缺少核心维度：${missingDims.map((d) => d.label).join('、')}`,
        `立项卡缺少核心信息（${missingDims.map((d) => d.label).join('、')}）`,
        '补齐对应立项条目（暂未确定的可先填「待定」）',
        '影响后续资产与分镜制作',
      );
    }
  }

  // S3: C3 配音稿 ≤15 字 & C8 情绪不命名
  if (step === 'S3') {
    const lines = content.split(/\r?\n/);
    lines.forEach((line, idx) => {
      for (const word of FORBIDDEN_EMOTIONS) {
        if (line.includes(word)) {
          add(
            'C8',
            `${filePath} 第 ${idx + 1} 行`,
            line.trim().slice(0, 60),
            `直接命名情绪词「${word}」`,
            '按白描改成可见动作或物件状态',
            'S5 画面动作',
          );
        }
      }
      if (line.includes('配音稿')) {
        const afterLabel = line.replace(/.*配音稿[：:]\s*/, '');
        // 如果是 Markdown 表格行，仅截取当前单元格内容，防止把后面备注/标签列计入字数
        const cellOnly = line.trim().startsWith('|') ? afterLabel.split('|')[0] : afterLabel;
        const spoken = cellOnly
          .replace(/\*\*/g, '')
          .replace(/（[^）]*）|\([^)]*\)|【[^】]*】/g, '')
          .replace(/[“”"'《》]/g, '');
        const sentences = spoken.split(/[。！？!?，,；;／/…—]+/).filter(Boolean);
        sentences.forEach((rawSeg) => {
          // 剥离每段开头的「说话人：」「旁白：」等前缀后再计字
          const seg = rawSeg
            .trim()
            .replace(/^[\u4e00-\u9fa5A-Za-z0-9·]{1,10}[：:]\s*/, '')
            .replace(/\s+/g, '');
          if (seg.length > 15) {
            add(
              'C3',
              `${filePath} 第 ${idx + 1} 行`,
              seg,
              `配音稿单句 ${seg.length} 字（超过 15 字上限）`,
              '拆成两句短口语，保证一口气念完',
              'S5 镜长与 S7 口型',
            );
          }
        });
      }
    });
  }

  // S5: 同时支持 .csv 与 .md（Markdown 镜表 / 生成组表）
  if (step === 'S5' && (filePath.endsWith('.csv') || filePath.endsWith('.md'))) {
    let tables = [];
    if (filePath.endsWith('.csv')) {
      const parsed = parseCsv(content);
      if (parsed.headers.length > 0) tables = [parsed];
    } else {
      const allMdTables = parseMarkdownTables(content);
      tables = allMdTables.filter((t) =>
        hasHeaderLike(t.headers, ['镜号', '镜头', '画面动作', '画面', '景别', '生成组', '组号', '时长']),
      );
    }

    if (tables.length === 0) {
      add(
        'E15',
        filePath,
        '未解析到有效分镜表格',
        'S5 分镜文件中未找到包含镜号/画面动作/时长的结构化表格',
        '请使用 16 列 CSV 或标准 Markdown 分镜表格',
        'S6/S7 下游无法读取分镜',
      );
    }

    for (const tbl of tables) {
      const { headers, rows } = tbl;
      // 先按表头特征区分「生成组分配表」与「镜头表」，绝不按扩展名一刀切
      const hasShotVisualCols = hasHeaderLike(headers, ['景别', '画面动作', '画面描述']);
      const isGroupAllocTable =
        !hasShotVisualCols &&
        (hasHeaderLike(headers, ['组总时长', '有效画面时长', '包含镜号', '运镜列表', '台词总字数']) ||
          (hasHeaderLike(headers, ['组类型']) && hasHeaderLike(headers, ['生成组'])) ||
          /生成组.*分配表|分配表/.test(filePath));
      const isShotTable =
        !isGroupAllocTable && hasHeaderLike(headers, ['镜号', '镜头', '景别', '画面动作', '画面']);

      // 生成组分配表专属规则集（不跑镜头表专属的 E15 视线感知/连续性 和 E2 单镜时长）
      if (isGroupAllocTable) {
        rows.forEach((r) => {
          const grp = pickField(r, ['生成组号', '生成组', '组号']) || `第${r._line}行`;
          const totalDur = parseSeconds(pickField(r, ['组总时长(秒)', '组总时长']));
          const effDur = parseSeconds(pickField(r, ['有效画面时长(秒)', '有效画面时长']));
          const camListRaw = pickField(r, ['运镜列表(≤2种)', '运镜列表', '运镜']);
          const charCount = parseSeconds(pickField(r, ['台词总字数(≤40)', '台词总字数', '台词字数']));

          if (Number.isFinite(effDur) && effDur > 13) {
            add(
              'E16',
              `${filePath} ${grp}`,
              `有效画面时长 ${effDur}s`,
              '单条生成组有效画面超过 13 秒（含首尾黑场将超 15 秒档）',
              '同场内拆为两条生成组',
              'S7 超档位',
            );
          } else if (!Number.isFinite(effDur) && Number.isFinite(totalDur) && totalDur > 15) {
            add(
              'E16',
              `${filePath} ${grp}`,
              `组总时长 ${totalDur}s`,
              '单条生成组总时长超过 15 秒上限',
              '同场内拆为两条生成组',
              'S7 超档位',
            );
          }

          if (camListRaw) {
            const cams = camListRaw
              .split(/[;；/、,，+＋]+/)
              .map((s) => s.trim())
              .filter(Boolean);
            const uniqueCams = new Set(cams);
            if (uniqueCams.size > 2) {
              add(
                'E12',
                `${filePath} ${grp}`,
                `${grp} 含 ${uniqueCams.size} 种运镜（${[...uniqueCams].join('/')}）`,
                '同一生成组运镜超过 2 种，视频生成中途易糊',
                '拆分成两个生成组，或统一其中一镜运镜',
                'S7 生成质量',
              );
            }
          }

          if (Number.isFinite(charCount) && charCount > 40) {
            add(
              'E13',
              `${filePath} ${grp}`,
              `台词总字数 ${charCount} 字`,
              '单组片段台词超过 40 字红线',
              '拆分为两个生成组或回 S3 精简台词',
              'S7 语速过快',
            );
          }
        });
        continue;
      }

      // 视线感知/连续性允许内嵌在画面动作或备注中，不再硬卡独立列触发 E15 误报

      const segCams = {};
      const grpCams = {};
      const grpDur = {};
      const grpChars = {};
      let closeStreak = 0;

      rows.forEach((r) => {
        const shot = pickField(r, ['镜号', '镜头号', '镜头', '编号']) || `第${r._line}行`;
        const seg = pickField(r, ['段号', '场号', '场次', '段落']) || 'SEG?';
        const grp = pickField(r, ['生成组号', '生成组', '组号']) || shot;
        const rowGroupType = pickField(r, ['组类型(单镜/多镜)', '组类型']);
        // 含分号多镜合并或显式标明「多镜」的行，只走组级规则，绝不进单镜时长 E2 校验
        const isMultiShotRow =
          /[;；]/.test(shot) ||
          rowGroupType.includes('多镜') ||
          /[;；]/.test(pickField(r, ['包含镜号']));
        const dur = parseSeconds(pickField(r, ['单镜时长(秒)', '单镜时长', '时长(秒)', '时长', '秒数']));
        const scale = pickField(r, ['景别']);
        const cam = pickField(r, ['机位运镜', '运镜', '机位']);
        const action = pickField(r, ['画面动作', '画面描述', '动作描述', '画面', '动作']);
        const lineText = pickField(r, ['台词', '配音稿', '对白', '配音台词']);
        const note = pickField(r, ['备注', '功能标签', '标签']);
        const isAnchor = note.includes('技术全景') || shot.includes('全景');

        if (isShotTable && !isAnchor && !isMultiShotRow && Number.isFinite(dur) && (dur < 2 || dur > 8)) {
          add(
            'E2',
            `${filePath} ${shot}`,
            `时长 ${dur}s`,
            '常规单镜时长须在 2–8 秒之间',
            '大于 8 秒拆镜，小于 2 秒合并',
            'S7 生成稳定性',
          );
        }

        for (const word of FORBIDDEN_EMOTIONS) {
          if (action.includes(word)) {
            add(
              'E10',
              `${filePath} ${shot}`,
              action.slice(0, 60),
              `画面动作含主观情绪词「${word}」`,
              '改写成眼睛看得见的动作或物件状态',
              'S6 出图与 S7 表演',
            );
          }
        }

        for (const dir of RELATIVE_DIRS) {
          if (action.includes(dir)) {
            add(
              'E11',
              `${filePath} ${shot}`,
              action.slice(0, 60),
              `出现相对方位词「${dir}」未绑具名空间锚点`,
              '改成具体场景锚点名（如"从入户门走向翻倒供桌"）',
              '跨镜空间瞬移',
            );
          }
        }

        if (scale.includes('近景')) {
          closeStreak += 1;
          if (closeStreak >= 3) {
            add(
              'E12',
              `${filePath} ${shot}`,
              `连续第 ${closeStreak} 个近景`,
              '不允许连排三个近景（同景别连切无节奏）',
              '将本镜或前一镜调整为中景或特写',
              '剪辑节奏',
            );
          }
        } else {
          closeStreak = 0;
        }

        if (cam) {
          segCams[seg] = segCams[seg] || new Set();
          segCams[seg].add(cam);
          grpCams[grp] = grpCams[grp] || new Set();
          grpCams[grp].add(cam);
        }

        if (!isAnchor && Number.isFinite(dur)) {
          grpDur[grp] = (grpDur[grp] || 0) + dur;
        }
        if (!isAnchor && lineText) {
          grpChars[grp] = (grpChars[grp] || 0) + lineText.replace(/[，。！？、\s无\-—]/g, '').length;
        }
      });

      if (isShotTable) {
        Object.entries(segCams).forEach(([seg, set]) => {
          if (set.size < 3 && rows.length >= 4) {
            add(
              'E12',
              `${filePath} ${seg}`,
              `${seg} 仅 ${set.size} 种运镜（${[...set].join('/')}）`,
              '同段内运镜少于 3 种',
              '按动作与情绪补充推/拉/摇/跟等运镜变化',
              '节奏单调',
            );
          }
        });
        Object.entries(grpCams).forEach(([grp, set]) => {
          if (set.size > 2) {
            add(
              'E12',
              `${filePath} ${grp}`,
              `${grp} 含 ${set.size} 种运镜（${[...set].join('/')}）`,
              '同一生成组运镜超过 2 种，视频生成中途易糊',
              '拆分成两个生成组，或统一其中一镜运镜',
              'S7 生成质量',
            );
          }
        });
      }
      Object.entries(grpDur).forEach(([grp, sec]) => {
        if (sec > 13) {
          add(
            'E16',
            `${filePath} ${grp}`,
            `${grp} 有效画面 ${sec}s`,
            '单条生成组有效画面超过 13 秒（含首尾黑场将超 15 秒档）',
            '同场内拆为两条生成组',
            'S7 超档位',
          );
        }
      });
      Object.entries(grpChars).forEach(([grp, chars]) => {
        if (chars > 40) {
          add(
            'E13',
            `${filePath} ${grp}`,
            `${grp} 台词共 ${chars} 字`,
            '单组片段台词超过 40 字红线',
            '拆分为两个生成组或回 S3 精简台词',
            'S7 语速过快',
          );
        }
      });
    }
  }

  // S7: 同时支持单文件多组（## GRP/## G01）与每组独立 .md 文件 + 表格/短链贴图映射
  if (step === 'S7') {
    const blocks = extractS7Blocks(content, filePath);
    blocks.forEach(({ label, fullBlock, bodyOnly }) => {
      const isMulti = fullBlock.includes('多镜') || /\d+(?:\.\d+)?-\d+(?:\.\d+)?s/i.test(fullBlock);
      const limit = isMulti ? 400 : 200;
      const pureLen = bodyOnly.replace(/[#>*`|\-\s]/g, '').length;

      if (s7Protocol === 'compact' && pureLen > limit) {
        add(
          'H3',
          `${filePath} ${label}`,
          `正文约 ${pureLen} 字（精简协议上限 ${limit} 字）`,
          '通用精简协议下单条提示词超长，模型后半段易丢失指令',
          '删除修饰性形容词，或切换为「豆包五段式协议」',
          'S7 跑偏',
        );
      }
      if (!hasS7ReferenceBinding(fullBlock)) {
        add(
          'H4',
          `${filePath} ${label}`,
          '未检测到绑定参考图路径或贴图映射表',
          '生成组未绑定 S4/S6 参考图（未写本地路径，也未在映射表列出图片1/镜号/资产号）',
          '在组头补充反引号图片路径，或在参考图映射表中写明 图片 1 与资产号/镜号（如 k01 / CH002 / SCN001）',
          '画风与首帧失控',
        );
      }
      for (const bw of EMPTY_BUZZWORDS) {
        if (bodyOnly.includes(bw)) {
          add(
            'H3',
            `${filePath} ${label}`,
            `含空词「${bw}」`,
            '包含无执行信息的风格空词',
            '删除空词，替换为具体焦段、光位或材质',
            '干扰权重',
          );
        }
      }
      const hexMatch = bodyOnly.match(/#[0-9A-Fa-f]{6}\b/);
      if (hexMatch) {
        add(
          'H8',
          `${filePath} ${label}`,
          `出现色号 ${hexMatch[0]}`,
          '提示词中禁止写十六进制色号',
          '替换为具象颜色词（如"雨夜青灰""煤油灯暖琥珀"）',
          '模型无法识别',
        );
      }
    });
  }

  return { step, passed: issues.length === 0, issues };
}
