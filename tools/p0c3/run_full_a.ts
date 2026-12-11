import path from 'node:path';
import { registerBuiltinExecutableSkills } from '../../server/director/register-builtin.ts';
import { runReverseSkillPipeline } from '../../server/director/reverse-skill-pipeline.ts';
registerBuiltinExecutableSkills();
const root=path.resolve('.p0c3_lab'); const id='P0C3_A';
const run=await runReverseSkillPipeline(root,{itemId:id,videoPath:path.join(root,'.director_reverse_lab',id,'source.mp4'),videoRel:`${id}/source.mp4`,analysisGoal:'full_film_structure'});
console.log(JSON.stringify(run.summary,null,2));
if(run.reverseResult) console.log('RESULT',JSON.stringify({analysis:Object.keys((run.reverseResult as any).analysis||{}),validation:Object.keys((run.reverseResult as any).validation||{}),char:(run.reverseResult as any).validation?.characterContinuity},null,2));
