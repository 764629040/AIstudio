#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  applySkillEvolution,
  claimEvolutionTask,
  completeEvolutionTask,
  getEvolutionState,
  resolveSkillRoot,
} from './evolution-core.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STUDIO_DIR = path.resolve(__dirname, '..');
const PRIMARY_ROOT = '/Volumes/SD/VSCode/豆包/AI 短剧';
const DRAMA_ROOT =
  process.env.DRAMA_ROOT ||
  (fs.existsSync(PRIMARY_ROOT) ? PRIMARY_ROOT : path.resolve(STUDIO_DIR, 'drama_library'));

function argVal(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : '';
}

const cmd = process.argv[2] || 'help';

try {
  if (cmd === 'state') {
    const s = getEvolutionState({ dramaRoot: DRAMA_ROOT, studioDir: STUDIO_DIR });
    console.log(
      JSON.stringify(
        {
          dramaRoot: DRAMA_ROOT,
          skillRoot: s.skillRoot,
          isPrimarySkill: s.isPrimarySkill,
          skillFiles: s.skillFiles.map((f) => ({ rel: f.rel, lines: f.lines })),
          pendingCount: s.queue.filter((t) => t.status === 'pending').length,
          historyCount: s.history.length,
        },
        null,
        2,
      ),
    );
  } else if (cmd === 'list-pending') {
    const s = getEvolutionState({ dramaRoot: DRAMA_ROOT, studioDir: STUDIO_DIR });
    console.log(
      JSON.stringify(
        {
          skillRoot: s.skillRoot,
          pending: s.queue.filter((t) => t.status === 'pending' || t.status === 'processing'),
          existingSkills: s.skillFiles.map((f) => f.rel),
        },
        null,
        2,
      ),
    );
  } else if (cmd === 'claim') {
    const taskId = argVal('--id');
    const note = argVal('--note');
    console.log(JSON.stringify(claimEvolutionTask({ dramaRoot: DRAMA_ROOT, taskId, agentNote: note }), null, 2));
  } else if (cmd === 'apply') {
    const targetRel = argVal('--target');
    const filePath = argVal('--file');
    const summary = argVal('--summary');
    const purified = argVal('--purified');
    const taskId = argVal('--task');
    const newContent = filePath ? fs.readFileSync(path.resolve(filePath), 'utf8') : fs.readFileSync(0, 'utf8');
    console.log(
      JSON.stringify(
        applySkillEvolution({
          dramaRoot: DRAMA_ROOT,
          studioDir: STUDIO_DIR,
          targetRel,
          newContent,
          changeSummary: summary,
          purifiedNotes: purified,
          taskId,
        }),
        null,
        2,
      ),
    );
  } else if (cmd === 'complete') {
    const taskId = argVal('--id');
    const summary = argVal('--summary');
    const purified = argVal('--purified');
    const status = argVal('--status') || 'done';
    const filesRaw = argVal('--files');
    const updatedFiles = filesRaw ? filesRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];
    console.log(
      JSON.stringify(
        completeEvolutionTask({
          dramaRoot: DRAMA_ROOT,
          taskId,
          status,
          resultSummary: summary,
          purifiedNotes: purified,
          updatedFiles,
        }),
        null,
        2,
      ),
    );
  } else if (cmd === 'skill-root') {
    console.log(resolveSkillRoot(STUDIO_DIR));
  } else {
    console.log(
      [
        '用法: node server/evolution-cli.mjs <command>',
        '  state | list-pending | skill-root',
        '  claim --id <taskId> [--note "..."]',
        '  apply --target <rel> [--file <path>] --summary "..." [--purified "..."] [--task <id>]',
        '  complete --id <taskId> --summary "..." [--files "a.md,b.md"] [--status done|rejected]',
      ].join('\n'),
    );
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
