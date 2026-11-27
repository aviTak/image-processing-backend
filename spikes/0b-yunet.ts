import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { YuNetDetector } from '../src/pipeline/face/yunet.ts';
import { faceBlurScore } from '../src/pipeline/blur.ts';

const det = new YuNetDetector({ minScore: 0.6, nmsIou: 0.3 });
const root = 'spikes/fixtures/raw';
for (const cat of fs.readdirSync(root).filter((n) => !n.endsWith('.json'))) {
  for (const f of fs.readdirSync(path.join(root, cat))) {
    const p = path.join(root, cat, f);
    const buf = await sharp(p).rotate().jpeg({ quality: 90 }).toBuffer();
    const t0 = performance.now();
    const { faces, imageWidth: W, imageHeight: H } = await det.detect(buf);
    const ms = performance.now() - t0;
    const rows = [];
    for (const fc of faces.sort((a, b) => b.height - a.height)) {
      const blur = await faceBlurScore(buf, fc, W, H);
      rows.push(`  score=${fc.score.toFixed(2)} h=${Math.round(fc.height)}px (${(fc.height / H * 100).toFixed(1)}% of H) blurVar=${blur.toFixed(0)}`);
    }
    console.log(`${cat}/${f}  ${W}x${H}  faces=${faces.length}  ${ms.toFixed(0)}ms`);
    rows.slice(0, 4).forEach((r) => console.log(r));
    const k = Math.min(1, 900 / W);
    const OW = Math.round(W * k);
    const OH = Math.round(H * k);
    const rects = faces.map((fc) => `<rect x="${fc.x * k}" y="${fc.y * k}" width="${fc.width * k}" height="${fc.height * k}" fill="none" stroke="lime" stroke-width="3"/>`).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${OW}" height="${OH}">${rects}</svg>`;
    const base = await sharp(buf).resize(OW, OH).jpeg().toBuffer();
    await sharp(base).composite([{ input: Buffer.from(svg), top: 0, left: 0 }]).jpeg().toFile(`spikes/out/${cat}-${f}`);
  }
}
