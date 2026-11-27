import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { dHash, dHashFromGrey9x8, hammingDistance, sha256 } from '../src/pipeline/hash.ts';

describe('hammingDistance', () => {
  it('is 0 for identical hashes and counts differing bits', () => {
    expect(hammingDistance('0000000000000000', '0000000000000000')).toBe(0);
    expect(hammingDistance('0000000000000000', 'ffffffffffffffff')).toBe(64);
    expect(hammingDistance('00000000000000ff', '0000000000000000')).toBe(8);
  });

  it('handles values with the top bit set (no signed overflow, hashes are hex strings)', () => {
    expect(hammingDistance('8000000000000000', '0000000000000000')).toBe(1);
    expect(hammingDistance('ffffffffffffffff', 'fffffffffffffffe')).toBe(1);
  });
});

describe('dHashFromGrey9x8', () => {
  it('produces 16 hex chars', () => {
    const px = new Uint8Array(72).map((_, i) => (i * 7) % 255);
    expect(dHashFromGrey9x8(px)).toMatch(/^[0-9a-f]{16}$/);
  });

  it('all-equal pixels hash to zero (no left>right edges)', () => {
    expect(dHashFromGrey9x8(new Uint8Array(72).fill(100))).toBe('0000000000000000');
  });
});

describe('dHash on real images', () => {
  const gradient = async (w: number, h: number) => {
    const data = Buffer.alloc(w * h * 3);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.fill(Math.round(255 - (x / w) * 255), (y * w + x) * 3, (y * w + x) * 3 + 3);
    return sharp(data, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
  };

  it('is stable under re-compression and resizing (near-duplicate)', async () => {
    const a = await gradient(800, 800);
    const b = await sharp(a).resize(600).jpeg({ quality: 50 }).toBuffer();
    expect(hammingDistance(await dHash(a), await dHash(b))).toBeLessThanOrEqual(4);
  });

  it('differs for different content', async () => {
    const a = await gradient(800, 800);
    const flipped = await sharp(a).flop().toBuffer();
    expect(hammingDistance(await dHash(a), await dHash(flipped))).toBeGreaterThan(20);
  });
});

describe('sha256', () => {
  it('is deterministic', () => {
    expect(sha256(Buffer.from('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
