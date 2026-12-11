import path from 'node:path';
import { registerBuiltinExecutableSkills } from '../../server/director/register-builtin.ts';
import { runReverseSkillPipeline } from '../../server/director/reverse-skill-pipeline.ts';
registerBuiltinExecutableSkills();
const root=path.resolve('.p0c3_lab'); const id='P0C3_B2';
const run=await runReverseSkillPipeline(root,{itemId:id,videoPath:path.join(root,'.director_reverse_lab',id,'source.mp4'),videoRel:`${id}/source.mp4`,analysisGoal:'full_film_structure'});
console.log(JSON.stringify({status:run.summary.status,steps:run.summary.steps.map(s=>({id:s.skillId,status:s.status,reason:s.reason})),outputs:run.summary.outputs},null,2));
