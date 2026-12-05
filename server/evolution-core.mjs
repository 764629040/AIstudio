import fs from 'node:fs';
import path from 'node:path';

export const PRIMARY_SKILL_DIR = '/Volumes/SD/VSCode/Antigravity/skills/short-drama-director';
const ALLOWED_SKILL_FILE_RE = /^(SKILL\.md|(library|references|adapters|styles)\/[a-zA-Z0-9._\-\u4e00-\u9fa5]+\.md)$/;

export function nowStr() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function resolveSkillRoot(studioDir) {
  const envDir = process.env.SKILL_DIR?.trim();
  if (envDir && fs.existsSync(envDir)) return path.resolve(envDir);
  if (fs.existsSync(PRIMARY_SKILL_DIR)) return PRIMARY_SKILL_DIR;
  return path.resolve(studioDir || process.cwd(), 'skills/short-drama-director');
}

export function resolveEvolutionRoot(dramaRoot) {
  const dir = path.join(path.resolve(dramaRoot), '.director_evolution');
  fs.mkdirSync(path.join(dir, '.backups'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'uploads'), { recursive: true });
  return dir;
}

function readJson(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

export function normalizeSkillRel(targetRel) {
  const clean = String(targetRel || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!clean || clean.includes('..') || !ALLOWED_SKILL_FILE_RE.test(clean)) {
    throw new Error(`目标技能文件不在白名单内：${targetRel}（仅允许 SKILL.md 及 library/、references/、adapters/、styles/ 下的 .md）`);
  }
  return clean;
}

export function safeSkillPath(skillRoot, targetRel) {
  const rel = normalizeSkillRel(targetRel);
  const rootAbs = path.resolve(skillRoot);
  const full = path.resolve(rootAbs, rel);
  if (full !== rootAbs && !full.startsWith(rootAbs + path.sep)) {
    throw new Error('非法技能路径越界');
  }
  return { rel, full };
}

export function listSkillFiles(skillRoot) {
  const rootAbs = path.resolve(skillRoot);
  if (!fs.existsSync(rootAbs)) return [];
  const candidates = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (['library', 'references', 'adapters', 'styles'].includes(entry.name)) walk(full);
      } else if (entry.name.endsWith('.md')) {
        const rel = path.relative(rootAbs, full).replace(/\\/g, '/');
        if (ALLOWED_SKILL_FILE_RE.test(rel)) {
          const content = fs.readFileSync(full, 'utf8');
          const st = fs.statSync(full);
          candidates.push({
            rel,
            title: rel,
            lines: content.split(/\r?\n/).length,
            size: st.size,
            mtime: st.mtimeMs,
            content,
          });
        }
      }
    }
  };
  walk(rootAbs);
  return candidates.sort((a, b) => (a.rel === 'SKILL.md' ? -1 : b.rel === 'SKILL.md' ? 1 : a.rel.localeCompare(b.rel)));
}

export function getEvolutionState({ dramaRoot, studioDir }) {
  const skillRoot = resolveSkillRoot(studioDir);
  const evoRoot = resolveEvolutionRoot(dramaRoot);
  const queueData = readJson(path.join(evoRoot, 'queue.json'), { tasks: [] });
  const historyData = readJson(path.join(evoRoot, 'history.json'), { records: [] });
  return {
    skillRoot,
    isPrimarySkill: path.resolve(skillRoot) === path.resolve(PRIMARY_SKILL_DIR),
    evoRoot,
    skillFiles: listSkillFiles(skillRoot),
    queue: queueData.tasks || [],
    history: historyData.records || [],
  };
}

/**
 * @param {{ dramaRoot: string; sourceType?: string; category?: string; rawInput: string; userGoal?: string; attachments?: string[] }} opts
 */
export function enqueueEvolution({
  dramaRoot,
  sourceType = 'link',
  category = 'auto',
  rawInput,
  userGoal = '',
  attachments = [],
}) {
  const raw = String(rawInput || '').trim();
  if (!raw && (!attachments || attachments.length === 0)) {
    throw new Error('请粘贴样片链接、提示词或技能源码，或上传参考截图');
  }
  const evoRoot = resolveEvolutionRoot(dramaRoot);
  const queuePath = path.join(evoRoot, 'queue.json');
  const queueData = readJson(queuePath, { tasks: [] });
  const task = {
    id: `evo_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    createdAt: nowStr(),
    sourceType,
    category,
    rawInput: raw,
    userGoal: String(userGoal || '').trim(),
    attachments: Array.isArray(attachments) ? attachments : [],
    status: 'pending',
    resultSummary: '',
    purifiedNotes: '',
    updatedFiles: [],
    completedAt: '',
  };
  queueData.tasks = [task, ...(queueData.tasks || [])].slice(0, 200);
  writeJson(queuePath, queueData);
  return task;
}

export function claimEvolutionTask({ dramaRoot, taskId, agentNote = '' }) {
  const evoRoot = resolveEvolutionRoot(dramaRoot);
  const queuePath = path.join(evoRoot, 'queue.json');
  const queueData = readJson(queuePath, { tasks: [] });
  const task = (queueData.tasks || []).find((t) => t.id === taskId);
  if (!task) throw new Error(`找不到进化任务：${taskId}`);
  task.status = 'processing';
  if (agentNote) task.resultSummary = String(agentNote);
  task.claimedAt = nowStr();
  writeJson(queuePath, queueData);
  return task;
}

export function applySkillEvolution({
  dramaRoot,
  studioDir,
  targetRel,
  newContent,
  changeSummary,
  purifiedNotes = '',
  taskId = '',
}) {
  if (typeof newContent !== 'string' || !newContent.trim()) {
    throw new Error('newContent 不能为空');
  }
  const skillRoot = resolveSkillRoot(studioDir);
  const { rel, full } = safeSkillPath(skillRoot, targetRel);
  const evoRoot = resolveEvolutionRoot(dramaRoot);
  const tsStamp = nowStr().replace(/[: ]/g, '-');
  let backupRel = '';

  if (fs.existsSync(full)) {
    const safeBackupName = `${rel.replace(/\//g, '__')}__${tsStamp}.bak`;
    backupRel = `.backups/${safeBackupName}`;
    fs.copyFileSync(full, path.join(evoRoot, backupRel));
  }

  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, newContent, 'utf8');

  const historyPath = path.join(evoRoot, 'history.json');
  const historyData = readJson(historyPath, { records: [] });
  const record = {
    id: `hist_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    createdAt: nowStr(),
    taskId: taskId || '',
    targetRel: rel,
    backupRel,
    changeSummary: String(changeSummary || '提纯写入新规则').trim(),
    purifiedNotes: String(purifiedNotes || '').trim(),
    linesAfter: newContent.split(/\r?\n/).length,
    action: 'apply',
  };
  historyData.records = [record, ...(historyData.records || [])].slice(0, 300);
  writeJson(historyPath, historyData);

  return { ok: true, skillRoot, targetRel: rel, backupRel, record };
}

/**
 * @param {{ dramaRoot: string; taskId: string; status?: string; resultSummary?: string; purifiedNotes?: string; updatedFiles?: string[] }} opts
 */
export function completeEvolutionTask({
  dramaRoot,
  taskId,
  status = 'done',
  resultSummary = '',
  purifiedNotes = '',
  updatedFiles = [],
}) {
  const evoRoot = resolveEvolutionRoot(dramaRoot);
  const queuePath = path.join(evoRoot, 'queue.json');
  const queueData = readJson(queuePath, { tasks: [] });
  const task = (queueData.tasks || []).find((t) => t.id === taskId);
  if (!task) throw new Error(`找不到进化任务：${taskId}`);
  task.status = status === 'rejected' ? 'rejected' : 'done';
  task.resultSummary = String(resultSummary || task.resultSummary || '已完成吸收与净化');
  if (purifiedNotes) task.purifiedNotes = String(purifiedNotes);
  task.updatedFiles = Array.isArray(updatedFiles) ? updatedFiles : [];
  task.completedAt = nowStr();
  writeJson(queuePath, queueData);
  return task;
}

export function rollbackEvolution({ dramaRoot, studioDir, historyId }) {
  const evoRoot = resolveEvolutionRoot(dramaRoot);
  const historyPath = path.join(evoRoot, 'history.json');
  const historyData = readJson(historyPath, { records: [] });
  const target = (historyData.records || []).find((r) => r.id === historyId);
  if (!target) throw new Error(`找不到进化记录：${historyId}`);
  if (!target.backupRel) throw new Error('该条记录是新建文件，无历史备份可回滚');

  const backupAbs = path.join(evoRoot, target.backupRel);
  if (!fs.existsSync(backupAbs)) throw new Error(`备份文件已丢失：${target.backupRel}`);

  const skillRoot = resolveSkillRoot(studioDir);
  const { rel, full } = safeSkillPath(skillRoot, target.targetRel);
  const prevContent = fs.readFileSync(backupAbs, 'utf8');

  // 回滚前也先备份当前文件，保证二次可逆
  const tsStamp = nowStr().replace(/[: ]/g, '-');
  const preRollbackBackup = `.backups/${rel.replace(/\//g, '__')}__pre_rollback_${tsStamp}.bak`;
  if (fs.existsSync(full)) {
    fs.copyFileSync(full, path.join(evoRoot, preRollbackBackup));
  }
  fs.writeFileSync(full, prevContent, 'utf8');

  const record = {
    id: `hist_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    createdAt: nowStr(),
    taskId: target.taskId || '',
    targetRel: rel,
    backupRel: preRollbackBackup,
    changeSummary: `回滚到 ${target.createdAt} 修改前版本（原变更：${target.changeSummary}）`,
    purifiedNotes: '已恢复旧版快照',
    linesAfter: prevContent.split(/\r?\n/).length,
    action: 'rollback',
  };
  historyData.records = [record, ...(historyData.records || [])].slice(0, 300);
  writeJson(historyPath, historyData);

  return { ok: true, targetRel: rel, record };
}
