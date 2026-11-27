import { describe, expect, it } from 'vitest';
import { decodeYuNet, INPUT_SIZE, iou, nms } from '../src/pipeline/face/yunet.ts';

const box = (x: number, y: number, w: number, h: number, score = 0.9) => ({ x, y, width: w, height: h, score });

describe('iou', () => {
  it('is 1 for identical boxes, 0 for disjoint, partial for overlap', () => {
    expect(iou(box(0, 0, 10, 10), box(0, 0, 10, 10))).toBe(1);
    expect(iou(box(0, 0, 10, 10), box(20, 20, 10, 10))).toBe(0);
    expect(iou(box(0, 0, 10, 10), box(5, 0, 10, 10))).toBeCloseTo(50 / 150);
  });
});

describe('nms', () => {
  it('keeps the highest-scoring box among overlapping ones and keeps separate faces', () => {
    const kept = nms([box(0, 0, 100, 100, 0.8), box(5, 5, 100, 100, 0.95), box(300, 300, 100, 100, 0.7)], 0.3);
    expect(kept).toHaveLength(2);
    expect(kept[0]!.score).toBe(0.95);
    expect(kept.map((k) => k.score)).toContain(0.7);
  });
});

describe('decodeYuNet', () => {
  const emptyOutputs = () => {
    const out: Record<string, Float32Array> = {};
    for (const s of [8, 16, 32]) {
      const n = (INPUT_SIZE / s) ** 2;
      out[`cls_${s}`] = new Float32Array(n);
      out[`obj_${s}`] = new Float32Array(n);
      out[`bbox_${s}`] = new Float32Array(n * 4);
    }
    return out;
  };

  it('returns nothing when all scores are below the threshold', () => {
    expect(decodeYuNet(emptyOutputs(), 0.5)).toEqual([]);
  });

  it('decodes a single confident cell into the right box (stride 16, row 5, col 7)', () => {
    const out = emptyOutputs();
    const cols = INPUT_SIZE / 16;
    const idx = 5 * cols + 7;
    out.cls_16![idx] = 0.9;
    out.obj_16![idx] = 0.9;
    // centre offset (0.5, 0.25) cells, size exp(log 4) = 4 cells => 64 px
    out.bbox_16!.set([0.5, 0.25, Math.log(4), Math.log(4)], idx * 4);
    const [d] = decodeYuNet(out, 0.5);
    expect(d!.score).toBeCloseTo(0.9);
    expect(d!.width).toBeCloseTo(64);
    expect(d!.height).toBeCloseTo(64);
    const cx = (7 + 0.5) * 16;
    const cy = (5 + 0.25) * 16;
    expect(d!.x).toBeCloseTo(cx - 32);
    expect(d!.y).toBeCloseTo(cy - 32);
  });

  it('score is sqrt(cls * obj), clipped to [0,1]', () => {
    const out = emptyOutputs();
    out.cls_8![0] = 1.5; // clipped to 1
    out.obj_8![0] = 0.25;
    out.bbox_8!.set([0, 0, 0, 0], 0);
    const [d] = decodeYuNet(out, 0.1);
    expect(d!.score).toBeCloseTo(0.5);
  });
});
