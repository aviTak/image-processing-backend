import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { faceBlurScore, laplacianVariance } from '../src/pipeline/blur.ts';

const checker = (w: number, h: number, cell: number) => {
  const px = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px[y * w + x] = (Math.floor(x / cell) + Math.floor(y / cell)) % 2 ? 255 : 0;
  return px;
};

describe('laplacianVariance', () => {
  it('is 0 for a flat image and for degenerate sizes', () => {
    expect(laplacianVariance(new Uint8Array(100).fill(128), 10, 10)).toBe(0);
    expect(laplacianVariance(new Uint8Array(4), 2, 2)).toBe(0);
  });

  it('is high for sharp edges and low once the same image is blurred', async () => {
    const w = 128;
    const sharpPx = checker(w, w, 4);
    const blurred = await sharp(Buffer.from(sharpPx), { raw: { width: w, height: w, channels: 1 } }).blur(3).raw().toBuffer();
    const sharpVar = laplacianVariance(sharpPx, w, w);
    const blurVar = laplacianVariance(new Uint8Array(blurred), w, w);
    expect(sharpVar).toBeGreaterThan(blurVar * 20);
  });
});

describe('faceBlurScore', () => {
  it('only looks at the face region (sharp background cannot hide a blurry face)', async () => {
    const w = 600;
    // Sharp checkerboard everywhere, except a heavily blurred square in the middle (the "face").
    const base = await sharp(Buffer.from(checker(w, w, 4)), { raw: { width: w, height: w, channels: 1 } }).jpeg({ quality: 95 }).toBuffer();
    const face = { x: 200, y: 200, width: 200, height: 200 };
    // The blurred area covers the face box plus the 10% padding that faceBlurScore adds around it.
    const blurredFace = await sharp(base).extract({ left: 150, top: 150, width: 300, height: 300 }).blur(8).toBuffer();
    const image = await sharp(base).composite([{ input: blurredFace, left: 150, top: 150 }]).jpeg({ quality: 95 }).toBuffer();
    const faceScore = await faceBlurScore(image, face, w, w);
    const backgroundScore = await faceBlurScore(image, { x: 0, y: 0, width: 150, height: 150 }, w, w);
    expect(backgroundScore).toBeGreaterThan(faceScore * 10);
  });

  it('does not upscale small crops (a small sharp face must not look blurry)', async () => {
    const w = 400;
    const img = await sharp(Buffer.from(checker(w, w, 2)), { raw: { width: w, height: w, channels: 1 } }).jpeg({ quality: 98 }).toBuffer();
    const small = await faceBlurScore(img, { x: 100, y: 100, width: 80, height: 80 }, w, w);
    expect(small).toBeGreaterThan(1000);
  });
});
