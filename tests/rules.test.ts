import { describe, expect, it } from 'vitest';
import { evaluateFaces, isTooSimilar } from '../src/pipeline/rules.ts';

const T = { minHeightRatio: 0.12, minPx: 80, secondaryRatio: 0.4 };
const face = (height: number) => ({ x: 0, y: 0, width: height * 0.8, height, score: 0.9 });
const H = 1600;

describe('evaluateFaces', () => {
  it('NO_FACE when nothing is detected', () => {
    const v = evaluateFaces([], H, T);
    expect(v.reasons).toEqual(['NO_FACE']);
    expect(v.blurCheckApplicable).toBe(false);
  });

  it('accepts one large face and enables the blur check', () => {
    const v = evaluateFaces([face(400)], H, T);
    expect(v.reasons).toEqual([]);
    expect(v.faceCount).toBe(1);
    expect(v.blurCheckApplicable).toBe(true);
    expect(v.heightRatio).toBeCloseTo(0.25);
  });

  it('MULTIPLE_FACES when a second face is comparable in size', () => {
    const v = evaluateFaces([face(400), face(300)], H, T);
    expect(v.reasons).toEqual(['MULTIPLE_FACES']);
    expect(v.faceCount).toBe(2);
    expect(v.blurCheckApplicable).toBe(false);
  });

  it('ignores a tiny background face (below the secondary ratio of the main face)', () => {
    const v = evaluateFaces([face(400), face(100)], H, T);
    expect(v.reasons).toEqual([]);
    expect(v.faceCount).toBe(1);
  });

  it('FACE_TOO_SMALL by relative size', () => {
    expect(evaluateFaces([face(150)], H, T).reasons).toEqual(['FACE_TOO_SMALL']); // 9.4% < 12%
  });

  it('FACE_TOO_SMALL by absolute pixels even when the image is tiny', () => {
    expect(evaluateFaces([face(60)], 400, T).reasons).toEqual(['FACE_TOO_SMALL']); // 15% but only 60 px
  });

  it('exactly at the thresholds passes', () => {
    expect(evaluateFaces([face(192)], H, T).reasons).toEqual([]); // 12% and >= 80px
  });
});

describe('isTooSimilar', () => {
  const ref = { sha256: 'a'.repeat(64), phash: '00000000000000ff' };

  it('exact SHA match is similar regardless of phash', () => {
    expect(isTooSimilar({ sha256: ref.sha256, phash: 'ffffffffffffffff' }, [ref], 10)).toBe(true);
  });

  it('phash within the distance is similar, beyond it is not', () => {
    expect(isTooSimilar({ sha256: 'b'.repeat(64), phash: '00000000000003ff' }, [ref], 10)).toBe(true); // 2 bits
    expect(isTooSimilar({ sha256: 'b'.repeat(64), phash: 'ffffffffffffffff' }, [ref], 10)).toBe(false);
  });

  it('empty reference set is never similar; missing hashes do not match', () => {
    expect(isTooSimilar({ sha256: 'c', phash: '0' }, [], 10)).toBe(false);
    expect(isTooSimilar({ sha256: null, phash: null }, [ref], 10)).toBe(false);
  });
});
