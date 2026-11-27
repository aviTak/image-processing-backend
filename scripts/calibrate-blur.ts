// Prints face-crop blur variance for sharp vs blurred fixtures to show the margin around BLUR_MIN_VARIANCE.
// Run: npx tsx scripts/calibrate-blur.ts
import { readdirSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { faceBlurScore } from '../src/pipeline/blur.ts';
import { YuNetDetector } from '../src/pipeline/face/yunet.ts';

const det = new YuNetDetector({ minScore: 0.6, nmsIou: 0.3 });
const dir = 'spikes/fixtures/generated';
const rows: { file: string; score: number }[] = [];
for (const f of readdirSync(dir).filter((n) => /^(good|blurry|exif|near)/.test(n))) {
  const buf = await sharp(path.join(dir, f)).rotate().jpeg({ quality: 90 }).toBuffer();
  const { faces, imageWidth, imageHeight } = await det.detect(buf);
  if (faces.length === 0) continue;
  const face = faces.sort((a, b) => b.height - a.height)[0]!;
  rows.push({ file: f, score: await faceBlurScore(buf, face, imageWidth, imageHeight) });
}
// Extra: progressively blur a good portrait to see where the score crosses the threshold.
const base = await sharp('spikes/fixtures/raw/portrait/portrait-2.jpg').jpeg({ quality: 90 }).toBuffer();
for (const sigma of [0.5, 1, 1.5, 2, 3, 5]) {
  const b = await sharp(base).blur(sigma).jpeg({ quality: 90 }).toBuffer();
  const { faces, imageWidth, imageHeight } = await det.detect(b);
  if (faces.length) rows.push({ file: `portrait-2 + blur(${sigma})`, score: await faceBlurScore(b, faces[0]!, imageWidth, imageHeight) });
}
for (const r of rows.sort((a, b) => b.score - a.score)) console.log(r.score.toFixed(0).padStart(6), r.file);
