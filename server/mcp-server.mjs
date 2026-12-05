#!/usr/bin/env node
/**
 * 轻量 stdio MCP Server（零第三方依赖，适配 Antigravity / Cursor / Claude Code 等任意 MCP 客户端）
 * 7 工具全闭环：列项目、读实时简报、读指令信箱、自检机审规则、只增不改安全写版本、上报进度、标记任务完成。
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { runStepLintCore, selectLatestFilesByLogicalUnit } from './linter-core.mjs';
import {
  applySkillEvolution,
  claimEvolutionTask,
  completeEvolutionTask,
  getEvolutionState,
} from './evolution-core.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_DIR = path.resolve(__dirname, '..');

const PRIMARY_ROOT = '/Volumes/SD/VSCode/豆包/AI 短剧';
const ROOT =
  process.env.DRAMA_ROOT ||
  (fs.existsSync(PRIMARY_ROOT) ? PRIMARY_ROOT : path.resolve(process.cwd(), 'drama_library'));

const ALLOWED_SAVE_DIRS = new Set([
  '00_立项',
  '01_剧本',
  '02_资产',
  '02_资产/角色',
  '02_资产/场景',
  '02_资产/道具',
  '02_资产/动物',
  '02_资产/音色',
  '03_分镜',
  '03_分镜/图',
  '04_视频',
  '05_成片',
]);

const ALLOWED_TEXT_EXTS = new Set(['.md', '.csv', '.txt', '.json']);

function nowStr() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function isAllowedTargetDir(dirRel) {
  const clean = String(dirRel || '')
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');
  if (!clean || clean.includes('..')) return false;
  if (ALLOWED_SAVE_DIRS.has(clean)) return true;
  // 允许按集子目录，例如 04_视频/ep01/提示词 或 04_视频/ep02
  if (/^04_视频\/ep\d{1,3}(\/(提示词|抽帧|核对|片段))?$/i.test(clean)) return true;
  if (/^03_分镜\/ep\d{1,3}$/i.test(clean)) return true;
  return false;
}

function listFilesRecursive(dir, baseDir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...listFilesRecursive(full, baseDir));
    } else {
      const st = fs.statSync(full);
      out.push({
        name: e.name,
        rel: path.relative(baseDir, full).replace(/\\/g, '/'),
        ext: path.extname(e.name).toLowerCase(),
        mtime: st.mtimeMs,
      });
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

function inferStepFromDir(targetDir, ext) {
  if (targetDir.startsWith('00_立项')) return 'S1';
  if (targetDir.startsWith('01_剧本')) return 'S3';
  if (targetDir.startsWith('02_资产')) return 'S4';
  if (targetDir.startsWith('03_分镜')) return ext === '.csv' || ext === '.md' ? 'S5' : 'S6';
  if (targetDir.startsWith('04_视频')) return 'S7';
  if (targetDir.startsWith('05_成片')) return 'S8';
  return '';
}

function nextVersionFileName(absDir, baseName, ext) {
  const cleanBase = String(baseName || '未命名')
    .replace(/[\/\\:*?"<>|\x00-\x1f]/g, '_')
    .replace(/_v\d+$/i, '')
    .trim();
  const safeBase = cleanBase || '未命名';
  const existing = fs.existsSync(absDir) ? fs.readdirSync(absDir) : [];
  let maxVer = 0;
  const re = new RegExp(`^${safeBase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}_v(\\d+)${ext.replace('.', '\\.')}$`, 'i');
  for (const fn of existing) {
    const m = fn.match(re);
    if (m) maxVer = Math.max(maxVer, Number(m[1]));
  }
  const nextVer = String(maxVer + 1).padStart(2, '0');
  return `${safeBase}_v${nextVer}${ext}`;
}

const TOOLS = [
  {
    name: 'director_list_projects',
    description: '列出剧库目录下所有短剧项目及待处理 Web 审片指令数量',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'director_get_brief',
    description:
      '读取导演台实时合成的引导简报（.pipeline/context_brief.md），一次看清当前步、两段角色授权、已锁★采用图、资产波及提醒、S7协议与待办指令',
    inputSchema: {
      type: 'object',
      properties: { project: { type: 'string', description: '剧名文件夹，例如 《雾锁镇雄》' } },
      required: ['project'],
    },
  },
  {
    name: 'director_get_inbox',
    description: '读取用户在 Web 审片台提交的待处理指令（如：生成参考图、退回修改某镜、选项卡决策、遗留资料吸收）',
    inputSchema: {
      type: 'object',
      properties: { project: { type: 'string', description: '剧名文件夹，例如 《雾锁镇雄》' } },
      required: ['project'],
    },
  },
  {
    name: 'director_run_lint',
    description:
      '调用导演台同源机审引擎自检指定步骤（S1/S3/S5/S7）或指定文件；Agent 交付前应先自检并修完红灯再呈报人工审片',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: '剧名文件夹，例如 《雾锁镇雄》' },
        step: { type: 'string', enum: ['S1', 'S2', 'S3', 'S4', 'S5', 'S7'], description: '要自检的步骤 ID' },
        file_rel: { type: 'string', description: '可选：指定剧目内相对路径（不填则自动挑该步最新产物）' },
      },
      required: ['project', 'step'],
    },
  },
  {
    name: 'director_save_version',
    description:
      '严格按“只增不改”规范保存新版本文稿/分镜CSV/提示词：自动递增 _v01→_v02、自动登记 00_立项/变更记录.md，并返回实时机审结果',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: '剧名文件夹，例如 《雾锁镇雄》' },
        target_dir: { type: 'string', description: '目标目录，如 01_剧本、02_资产、03_分镜、04_视频 或 04_视频/ep01/提示词' },
        base_name: { type: 'string', description: '不含版本号与后缀的文件基名，如 ep01_剧本、ep01_分镜、ep01_提示词' },
        ext: { type: 'string', enum: ['.md', '.csv', '.txt', '.json'], description: '文件扩展名，默认 .md' },
        content: { type: 'string', description: '完整文件内容' },
        reason: { type: 'string', description: '本次修订说明（自动写入变更记录.md）' },
        step: { type: 'string', description: '可选步骤 ID（S1/S2/S3/S4/S5/S7），用于保存后立刻运行机审' },
      },
      required: ['project', 'target_dir', 'base_name', 'content'],
    },
  },
  {
    name: 'director_report_progress',
    description: '实时向 Web 审片台推送当前 Agent 的执行进度（热更新显示）',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string' },
        status: { type: 'string', enum: ['running', 'idle', 'done', 'error'] },
        message: { type: 'string' },
      },
      required: ['project', 'status', 'message'],
    },
  },
  {
    name: 'director_complete_task',
    description: '将某条 Web 指令标为已完成，并登记新产出的本地文件路径（自动触发 Web 热更新）',
    inputSchema: {
      type: 'object',
      properties: {
        project: { type: 'string' },
        task_id: { type: 'string' },
        output_files: { type: 'array', items: { type: 'string' } },
        note: { type: 'string' },
      },
      required: ['project', 'task_id'],
    },
  },
  {
    name: 'director_get_evolution_queue',
    description: '读取 Web 导演台「技能进化中心」的全局待吸收队列（样片/提示词/外部技能）及当前技能库目录文件列表',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'director_claim_evolution_task',
    description: '认领一条待吸收的进化任务（标为 processing，防止重复处理）',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string' },
        agent_note: { type: 'string' },
      },
      required: ['task_id'],
    },
  },
  {
    name: 'director_apply_skill_evolution',
    description: '安全备份旧版后，将提纯去重后的中文技法写入技能库白名单文件（SKILL.md / library/*.md / references/*.md / adapters/*.md）',
    inputSchema: {
      type: 'object',
      properties: {
        target_rel: { type: 'string', description: '相对技能根目录的路径，例如 library/action-vfx.md' },
        new_content: { type: 'string', description: '去重净化后的完整文件内容' },
        change_summary: { type: 'string', description: '一句话变更说明' },
        purified_notes: { type: 'string', description: '剔除了哪些重复/空词/高敏版权词' },
        task_id: { type: 'string' },
      },
      required: ['target_rel', 'new_content', 'change_summary'],
    },
  },
  {
    name: 'director_complete_evolution',
    description: '把一条技能进化任务标记为已完成或退回，实时更新 Web 导演台「技能进化中心」',
    inputSchema: {
      type: 'object',
      properties: {
        task_id: { type: 'string' },
        status: { type: 'string', enum: ['done', 'rejected'] },
        result_summary: { type: 'string' },
        purified_notes: { type: 'string' },
        updated_files: { type: 'array', items: { type: 'string' } },
      },
      required: ['task_id', 'result_summary'],
    },
  },
];

function safeResolve(base, ...parts) {
  const root = path.resolve(base);
  const full = path.resolve(root, ...parts);
  if (full !== root && !full.startsWith(root + path.sep)) {
    throw new Error('非法路径越界');
  }
  return full;
}

function readStateJson(pDir) {
  const statePath = path.join(pDir, '.pipeline/state.json');
  try {
    return fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : {};
  } catch {
    return {};
  }
}

function pickLatestFilesForStep(pDir, step) {
  const files = listFilesRecursive(pDir, pDir);
  return selectLatestFilesByLogicalUnit(files, step);
}

function handleToolCall(name, args = {}) {
  if (name === 'director_list_projects') {
    if (!fs.existsSync(ROOT)) return { ok: false, error: `剧库目录不可用：${ROOT}` };
    const projects = fs
      .readdirSync(ROOT, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => {
        const inboxPath = path.join(ROOT, d.name, '.pipeline/inbox.json');
        let pending = 0;
        if (fs.existsSync(inboxPath)) {
          const j = JSON.parse(fs.readFileSync(inboxPath, 'utf8'));
          pending = (j.tasks || []).filter((t) => t.status === 'pending').length;
        }
        return { project: d.name, pending_web_tasks: pending };
      });
    return { root: ROOT, is_primary: path.resolve(ROOT) === path.resolve(PRIMARY_ROOT), projects };
  }

  if (name === 'director_get_evolution_queue') {
    const evo = getEvolutionState({ dramaRoot: ROOT, studioDir: STUDIO_DIR });
    return {
      ok: true,
      skill_root: evo.skillRoot,
      is_primary_skill: evo.isPrimarySkill,
      pending_tasks: evo.queue.filter((t) => t.status === 'pending' || t.status === 'processing'),
      existing_skills: evo.skillFiles.map((f) => ({ rel: f.rel, lines: f.lines })),
    };
  }
  if (name === 'director_claim_evolution_task') {
    try {
      return { ok: true, task: claimEvolutionTask({ dramaRoot: ROOT, taskId: args.task_id, agentNote: args.agent_note }) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }
  if (name === 'director_apply_skill_evolution') {
    try {
      return applySkillEvolution({
        dramaRoot: ROOT,
        studioDir: STUDIO_DIR,
        targetRel: args.target_rel,
        newContent: args.new_content,
        changeSummary: args.change_summary,
        purifiedNotes: args.purified_notes,
        taskId: args.task_id,
      });
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }
  if (name === 'director_complete_evolution') {
    try {
      return {
        ok: true,
        task: completeEvolutionTask({
          dramaRoot: ROOT,
          taskId: args.task_id,
          status: args.status,
          resultSummary: args.result_summary,
          purifiedNotes: args.purified_notes,
          updatedFiles: args.updated_files,
        }),
      };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }

  let pDir;
  try {
    pDir = safeResolve(ROOT, args.project || '');
  } catch (e) {
    return { error: e.message };
  }
  if (!fs.existsSync(pDir)) return { error: `剧目不存在：${args.project}` };

  if (name === 'director_get_brief') {
    const f = path.join(pDir, '.pipeline/context_brief.md');
    const brief = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '尚未生成简报，请先在导演台打开一次该剧目。';
    return { project: args.project, brief };
  }

  if (name === 'director_get_inbox') {
    const f = path.join(pDir, '.pipeline/inbox.json');
    const data = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { tasks: [] };
    return { project: args.project, pending_tasks: (data.tasks || []).filter((t) => t.status === 'pending') };
  }

  if (name === 'director_run_lint') {
    const step = String(args.step || '').toUpperCase();
    const state = readStateJson(pDir);
    const s7Protocol = state.s7Protocol === 'compact' ? 'compact' : 'doubao-five-part';
    const rootOk = path.resolve(ROOT) === path.resolve(PRIMARY_ROOT);
    let targetRels = [];
    if (args.file_rel) {
      try {
        const abs = safeResolve(pDir, String(args.file_rel));
        if (!fs.existsSync(abs)) return { error: `找不到文件：${args.file_rel}` };
        targetRels = [path.relative(pDir, abs).replace(/\\/g, '/')];
      } catch (e) {
        return { error: e.message };
      }
    } else {
      targetRels = pickLatestFilesForStep(pDir, step).map((f) => f.rel);
    }

    const mergedIssues = [];
    for (const rel of targetRels) {
      const content = fs.readFileSync(path.join(pDir, rel), 'utf8');
      const rep = runStepLintCore({
        step,
        filePath: rel,
        content,
        rootOk,
        strictPrimary: false,
        s7Protocol,
      });
      mergedIssues.push(...rep.issues);
    }

    return {
      ok: true,
      project: args.project,
      step,
      file: targetRels.length === 1 ? targetRels[0] : targetRels.length > 1 ? `已批量审核 ${targetRels.length} 个最新版本` : '(该步骤尚未产出文件)',
      checkedFiles: targetRels,
      s7Protocol,
      passed: mergedIssues.length === 0,
      issues: mergedIssues,
    };
  }

  if (name === 'director_save_version') {
    const targetDir = String(args.target_dir || '')
      .replace(/\\/g, '/')
      .replace(/^\/+|\/+$/g, '');
    if (!isAllowedTargetDir(targetDir)) {
      return { error: `目标目录不在白名单内：${targetDir}` };
    }
    const ext = String(args.ext || '.md').toLowerCase();
    if (!ALLOWED_TEXT_EXTS.has(ext)) {
      return { error: `仅允许保存文本格式（.md/.csv/.txt/.json），收到：${ext}` };
    }
    if (typeof args.content !== 'string') {
      return { error: 'content 必须为字符串' };
    }

    let absDir;
    try {
      absDir = safeResolve(pDir, targetDir);
    } catch (e) {
      return { error: e.message };
    }
    fs.mkdirSync(absDir, { recursive: true });

    const fileName = nextVersionFileName(absDir, args.base_name, ext);
    let absFile;
    try {
      absFile = safeResolve(absDir, fileName);
    } catch (e) {
      return { error: e.message };
    }
    if (fs.existsSync(absFile)) {
      return { error: `版本冲突：${fileName} 已存在，严禁覆盖` };
    }
    fs.writeFileSync(absFile, args.content, 'utf8');
    const savedRel = path.relative(pDir, absFile).replace(/\\/g, '/');

    // 自动追加变更记录.md
    const changeLogPath = path.join(pDir, '00_立项/变更记录.md');
    fs.mkdirSync(path.dirname(changeLogPath), { recursive: true });
    const reason = String(args.reason || 'Agent 通过 MCP 安全递增保存新版本').replace(/\|/g, '｜');
    const stepId = String(args.step || inferStepFromDir(targetDir, ext) || 'AGENT').toUpperCase();
    if (!fs.existsSync(changeLogPath)) {
      fs.writeFileSync(changeLogPath, `# 变更记录\n\n| 时间 | 步骤 | 新版本文件 | 变更原因 |\n|---|---|---|---|\n`, 'utf8');
    }
    fs.appendFileSync(changeLogPath, `| ${nowStr()} | ${stepId} | ${savedRel} | ${reason} |\n`, 'utf8');

    // 同步保存后立刻跑一次同源机审
    const state = readStateJson(pDir);
    const s7Protocol = state.s7Protocol === 'compact' ? 'compact' : 'doubao-five-part';
    const lint = ['S1', 'S2', 'S3', 'S4', 'S5', 'S7'].includes(stepId)
      ? runStepLintCore({
          step: stepId,
          filePath: savedRel,
          content: args.content,
          rootOk: path.resolve(ROOT) === path.resolve(PRIMARY_ROOT),
          strictPrimary: false,
          s7Protocol,
        })
      : { step: stepId, passed: true, issues: [] };

    return {
      ok: true,
      project: args.project,
      saved_rel: savedRel,
      step: stepId,
      lint,
    };
  }

  if (name === 'director_report_progress') {
    const f = path.join(pDir, '.pipeline/outbox.json');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const out = { status: args.status, message: args.message, updatedAt: nowStr() };
    fs.writeFileSync(f, JSON.stringify(out, null, 2), 'utf8');
    return { ok: true, out };
  }

  if (name === 'director_complete_task') {
    const f = path.join(pDir, '.pipeline/inbox.json');
    const data = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { tasks: [] };
    const t = (data.tasks || []).find((x) => x.id === args.task_id);
    if (!t) return { error: `找不到任务 ${args.task_id}` };
    t.status = 'done';
    t.completed_at = nowStr();
    t.output_files = args.output_files || [];
    t.agent_note = args.note || '';
    fs.writeFileSync(f, JSON.stringify(data, null, 2), 'utf8');
    fs.writeFileSync(
      path.join(pDir, '.pipeline/outbox.json'),
      JSON.stringify(
        {
          status: 'done',
          message: `已完成 ${args.task_id}：${args.note || '新版本已落盘'}`,
          updatedAt: nowStr(),
        },
        null,
        2,
      ),
      'utf8',
    );
    return { ok: true, task: t };
  }

  return { error: `未知工具：${name}` };
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = req;
  if (method === 'initialize') {
    return send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'short-drama-director', version: '0.3.0' },
      },
    });
  }
  if (method === 'notifications/initialized') return;
  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
  if (method === 'tools/call') {
    const res = handleToolCall(params?.name, params?.arguments);
    return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] } });
  }
  if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
});
