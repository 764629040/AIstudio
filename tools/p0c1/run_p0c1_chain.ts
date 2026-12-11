import path from 'node:path';
import fs from 'node:fs';
import { runReverseSkillPipeline } from '../../server/director/reverse-skill-pipeline.ts';

const activeRoot = path.resolve(process.env.P0C1_LAB || '.p0c1_lab');
const itemId = process.env.P0C1_ITEM || 'P0C1_CN';
const videoPath = path.join(activeRoot, '.director_reverse_lab', itemId, 'source.mp4');
if (!fs.existsSync(videoPath)) throw new Error(`missing ${videoPath}`);
const run = await runReverseSkillPipeline(activeRoot, {
  itemId,
  videoPath,
  videoRel: `${itemId}/source.mp4`,
  analysisGoal: 'full_film_structure',
});
console.log(JSON.stringify({ summary: run.summary, runManifestPath: run.summary.runManifestPath }, null, 2));
