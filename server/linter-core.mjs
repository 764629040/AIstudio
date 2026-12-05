/**
 * 16-审核.md 代码级机械校验内核（零第三方依赖纯 ESM，供 Web 服务端与 stdio MCP Server 共享）
 * 涵盖：G1 / A1 / C3 / C8 / E2 / E10 / E11 / E12 / E13 / E15 / E16 / H3 / H4 / H8
 */

const FORBIDDEN_EMOTIONS = [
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

const RELATIVE_DIRS = ['左边', '右边', '旁边', '对面', '身后'];

const EMPTY_BUZZWORDS = [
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

  // S1: A1 立项卡 17 字段检查
  if (step === 'S1') {
    const tableLines = content
      .split(/\r?\n/)
      .filter((l) => l.trim().startsWith('|') && !l.includes('---') && !l.includes('| 字段 |'));
    if (tableLines.length < 17) {
      add(
        'A1',
        filePath,
        `当前字段数 ${tableLines.length}`,
        '立项卡少于 17 个必填字段',
        '补齐 17 个字段（含画面基座与混搭容忍度），未定填"待定"',
        'S4 资产与 S5 分镜',
      );
    }
    tableLines.forEach((line) => {
      const parts = line.split('|').map((s) => s.trim());
      if (parts.length >= 3 && (!parts[2] || parts[2] === '')) {
        add(
          'A1',
          `${filePath} 字段「${parts[1]}」`,
          line,
          `字段「${parts[1]}」留空`,
          '填写具体值或明确写"待定"',
          '下游依据缺失',
        );
      }
    });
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
        const spoken = line
          .replace(/.*配音稿[：:]\s*/, '')
          .replace(/[“”"'《》【】()（）]/g, '');
        const sentences = spoken.split(/[。！？!?，,；;]/).filter(Boolean);
        sentences.forEach((s) => {
          if (s.trim().length > 15) {
            add(
              'C3',
              `${filePath} 第 ${idx + 1} 行`,
              s.trim(),
              `配音稿单句 ${s.trim().length} 字（超过 15 字上限）`,
              '拆成两句短口语，保证一口气念完',
              'S5 镜长与 S7 口型',
            );
          }
        });
      }
    });
  }

  // S5: E2 / E10 / E11 / E12 / E13 / E15 / E16
  if (step === 'S5' && filePath.endsWith('.csv')) {
    const { headers, rows } = parseCsv(content);
    if (!headers.includes('视线感知') || !headers.includes('连续性')) {
      add(
        'E15',
        filePath,
        headers.join(','),
        '镜头表缺少「视线感知」或「连续性」列',
        '升级为最新 16 列镜头表模板',
        'S6/S7 连续性',
      );
    }

    const segCams = {};
    const grpCams = {};
    const grpDur = {};
    const grpChars = {};
    let closeStreak = 0;

    rows.forEach((r) => {
      const shot = r['镜号'] || `第${r._line}行`;
      const seg = r['段号'] || 'SEG?';
      const grp = r['生成组号'] || shot;
      const dur = Number(r['时长(秒)'] || 0);
      const scale = r['景别'] || '';
      const cam = r['机位运镜'] || '';
      const action = r['画面动作'] || '';
      const lineText = r['台词'] || '';
      const isAnchor =
        (r['备注'] || '').includes('技术全景') || (r['功能标签'] || '').includes('技术全景');

      if (!isAnchor && (dur < 2 || dur > 8)) {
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
            action,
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
            action,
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

      if (!isAnchor) {
        grpDur[grp] = (grpDur[grp] || 0) + dur;
        grpChars[grp] = (grpChars[grp] || 0) + lineText.replace(/[，。！？、\s]/g, '').length;
      }
    });

    Object.entries(segCams).forEach(([seg, set]) => {
      if (set.size < 3) {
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

  // S7: 按所选模型协议解耦校验
  if (step === 'S7') {
    const blocks = content.split(/(?=^##\s+GRP)/m).filter((b) => b.trim().startsWith('## GRP'));
    blocks.forEach((block, idx) => {
      const label = (block.split('\n')[0] || `提示词组 #${idx + 1}`).replace(/^##\s*/, '').trim();
      const isMulti = block.includes('多镜') || /\d+-\d+s/.test(block);
      const limit = isMulti ? 400 : 200;
      const bodyOnly = block
        .split('\n')
        .filter((l) => !l.startsWith('##') && !l.startsWith('- **') && !l.startsWith('---'))
        .join('\n');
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
      if (!/`[^`]+\.(jpg|jpeg|png|webp)`/i.test(block)) {
        add(
          'H4',
          `${filePath} ${label}`,
          '未检测到绑定参考图路径',
          '生成组未绑定 S4/S6 已采用参考图，会导致贴图对位卡缺图',
          '在组头补充绑定参考图路径（如 `03_分镜/图/ep01_s01_k01_v01.jpg`）',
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
