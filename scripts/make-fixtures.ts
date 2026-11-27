// Generates the QA fixture set (derived from the downloaded public-domain portraits).
// Run: npx tsx scripts/make-fixtures.ts
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { YuNetDetector } from '../src/pipeline/face/yunet.ts';

const RAW = 'spikes/fixtures/raw';
const OUT = 'spikes/fixtures/generated';
mkdirSync(OUT, { recursive: true });
const out = (n: string) => path.join(OUT, n);

// Straight copies used as "good" portraits and for specific rules.
for (const [src, dst] of [
  ['portrait/portrait-1.jpg', 'good-1.jpg'],
  ['portrait/portrait-2.jpg', 'good-2.jpg'],
  ['portrait/portrait-3.jpg', 'good-3.jpg'],
  ['portrait/portrait-5.jpg', 'good-5.jpg'],
  ['portrait/portrait-6.jpg', 'good-6-with-dogs.jpg'],
  ['portrait/portrait-7.jpg', 'good-7.jpg'],
  ['group/group-4.jpg', 'multiple-faces.jpg'],
  ['far/far-2.jpg', 'far-full-length.jpg'],
] as const) copyFileSync(path.join(RAW, src), out(dst));

const p2 = path.join(RAW, 'portrait/portrait-2.jpg');
const p3 = path.join(RAW, 'portrait/portrait-3.jpg');
const p1 = path.join(RAW, 'portrait/portrait-1.jpg');
const p5 = path.join(RAW, 'portrait/portrait-5.jpg');

// Whole-image blur (a clearly blurry selfie).
await sharp(p5).blur(10).jpeg({ quality: 90 }).toFile(out('blurry.jpg'));

// Blurry FACE with a sharp background: blur only the face region. Face-crop blur must catch this.
{
  const det = new YuNetDetector({ minScore: 0.6, nmsIou: 0.3 });
  const base = await sharp(p1).jpeg({ quality: 92 }).toBuffer();
  const { faces } = await det.detect(base);
  const f = faces.sort((a, b) => b.height - a.height)[0]!;
  const left = Math.max(0, Math.round(f.x - f.width * 0.1));
  const top = Math.max(0, Math.round(f.y - f.height * 0.1));
  const width = Math.round(f.width * 1.2);
  const height = Math.round(f.height * 1.2);
  const blurredFace = await sharp(base).extract({ left, top, width, height }).blur(12).toBuffer();
  await sharp(base).composite([{ input: blurredFace, left, top }]).jpeg({ quality: 92 }).toFile(out('blurry-face-sharp-bg.jpg'));
}

// Too small (bytes AND pixels) and low resolution (enough bytes, too few pixels).
await sharp(p1).resize(64).jpeg({ quality: 30 }).toFile(out('tiny.jpg'));
await sharp(p1).resize(380).jpeg({ quality: 95 }).toFile(out('low-resolution.jpg'));

// Near duplicate (recompressed + slightly resized) and exact duplicate of earlier uploads.
await sharp(p2).resize(1100).jpeg({ quality: 60 }).toFile(out('near-duplicate-of-good-2.jpg'));
copyFileSync(path.join(RAW, 'portrait/portrait-3.jpg'), out('exact-duplicate-of-good-3.jpg'));
void p3;

// Face far away: shrink the portrait into a large empty canvas.
{
  const small = await sharp(p5).resize(420).jpeg().toBuffer();
  await sharp({ create: { width: 1600, height: 1600, channels: 3, background: '#7a7a7a' } })
    .composite([{ input: small, left: 500, top: 600 }])
    .jpeg({ quality: 90 })
    .toFile(out('face-too-far.jpg'));
}

// No face: a landscape-ish texture.
{
  const noise = Buffer.alloc(1200 * 1200 * 3);
  for (let i = 0; i < noise.length; i++) noise[i] = (Math.sin(i / 3000) * 90 + 128 + ((i * 2654435761) % 40)) & 255;
  await sharp(noise, { raw: { width: 1200, height: 1200, channels: 3 } }).blur(2).jpeg({ quality: 90 }).toFile(out('no-face.jpg'));
}

// EXIF-rotated: pixels stored sideways + orientation tag 6. After auto-orient this is a normal portrait.
await sharp(p1).rotate(270).withMetadata({ orientation: 6 }).jpeg({ quality: 92 }).toFile(out('exif-rotated-good.jpg'));

// Disguised files: not images at all, but named .jpg.
writeFileSync(out('disguised-text.jpg'), Buffer.from('this is not an image\n'.repeat(1500)));
writeFileSync(out('disguised-gif.jpg'), Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(30_000, 1)]));
writeFileSync(out('corrupt-truncated.jpg'), (await sharp(p2).jpeg().toBuffer()).subarray(0, 40_000));

// HEIC sample (real HEIC from libheif examples).
copyFileSync('spikes/fixtures/heic/libheif-example.heic', out('sample.heic'));

console.log('fixtures written to', OUT);
