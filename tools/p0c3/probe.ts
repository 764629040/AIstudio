import path from 'node:path';
import { reverseCharacterContinuityManifest } from '../../server/director/skills/reverse-character-continuity-analysis.skill.ts';
const root=path.resolve('.p0c3_lab'); const item='P0C3_PROBE';
const ctx:any={activeRoot:root,itemId:item,taskId:'p0c3_probe',inputs:{videoPath:path.join(root,'.director_reverse_lab',item,'source.mp4'),outDir:path.join(root,'.director_reverse_lab',item,'skills','probe'),structurePath:path.join(root,'.director_reverse_lab',item,'structure.json')},upstream:{}};
const m=reverseCharacterContinuityManifest();
console.log(m.skillId, typeof m.handler);
const r=await m.handler!(ctx); console.log(JSON.stringify({status:r.status,reason:r.reason,output:r.output},null,2));
