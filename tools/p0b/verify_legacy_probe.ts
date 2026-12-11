/** 验证旧反推链路探针修复：短镜不再丢弃、时间轴覆盖完整。 */
import path from 'node:path';
import { probeAndPrepareVideoMedia } from '../../server/reverse-lab.ts';

const video = path.resolve(process.argv[2] || '.p0b_lab/s3/source.mp4');
const outDir = path.resolve('.p0b_lab/_legacy_probe');
const res = await probeAndPrepareVideoMedia(video, outDir, 'P0B_legacy_probe');
console.log(JSON.stringify({
  sample: path.basename(path.dirname(video)),
  duration: res.probe.duration,
  shotCount: res.probe.shotCount,
  avgShotLen: res.probe.avgShotLen,
  veryShortShotCount: res.probe.veryShortShotCount,
  timelineCoveredSec: res.probe.timelineCoveredSec,
  timelineGapSec: res.probe.timelineGapSec,
  sumShotDurs: Math.round(res.probe.shotDurs.reduce((a, b) => a + b, 0) * 100) / 100,
}, null, 2));
