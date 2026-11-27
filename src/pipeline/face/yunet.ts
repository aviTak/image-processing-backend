import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as ort from 'onnxruntime-node';
import type { Face } from '../types.ts';
import type { FaceDetector } from './detector.ts';

/**
 * YuNet (OpenCV Zoo, 2023mar, MIT). The ONNX model has a fixed 640x640 input and 12 outputs:
 * cls/obj/bbox/kps for strides 8, 16 and 32. Decoding mirrors the reference implementation in
 * opencv_zoo (models/face_detection_yunet/yunet.py).
 */
export const INPUT_SIZE = 640;
const STRIDES = [8, 16, 32] as const;

export interface YuNetOptions {
  minScore: number;
  nmsIou: number;
}

interface Candidate {
  x: number;
  y: number;
  width: number;
  height: number;
  score: number;
}

const clip01 = (v: number) => Math.min(1, Math.max(0, v));

/** Decode raw model outputs into candidate boxes in model-input (640x640) pixel space. */
export function decodeYuNet(outputs: Record<string, Float32Array>, minScore: number): Candidate[] {
  const out: Candidate[] = [];
  for (const stride of STRIDES) {
    const cls = outputs[`cls_${stride}`]!;
    const obj = outputs[`obj_${stride}`]!;
    const bbox = outputs[`bbox_${stride}`]!;
    const cols = INPUT_SIZE / stride;
    const cells = cols * cols;
    for (let idx = 0; idx < cells; idx++) {
      const score = Math.sqrt(clip01(cls[idx]!) * clip01(obj[idx]!));
      if (score < minScore) continue;
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      const cx = (c + bbox[idx * 4]!) * stride;
      const cy = (r + bbox[idx * 4 + 1]!) * stride;
      const w = Math.exp(bbox[idx * 4 + 2]!) * stride;
      const h = Math.exp(bbox[idx * 4 + 3]!) * stride;
      out.push({ x: cx - w / 2, y: cy - h / 2, width: w, height: h, score });
    }
  }
  return out;
}

export function iou(a: Candidate, b: Candidate): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a.width * a.height + b.width * b.height - inter;
  return union <= 0 ? 0 : inter / union;
}

/** Greedy non-maximum suppression, highest score first. */
export function nms<T extends Candidate>(boxes: T[], iouThreshold: number): T[] {
  const sorted = [...boxes].sort((a, b) => b.score - a.score);
  const kept: T[] = [];
  for (const box of sorted) {
    if (kept.every((k) => iou(k, box) <= iouThreshold)) kept.push(box);
  }
  return kept;
}

export class YuNetDetector implements FaceDetector {
  private session: Promise<ort.InferenceSession> | null = null;

  constructor(
    private readonly options: YuNetOptions,
    // Resolved from this file (src/ or dist/ -> project root), not from the process working directory.
    private readonly modelPath = fileURLToPath(new URL('../../../models/face_detection_yunet_2023mar.onnx', import.meta.url)),
  ) {}

  private getSession() {
    this.session ??= ort.InferenceSession.create(this.modelPath, {
      executionProviders: ['cpu'],
      intraOpNumThreads: 2,
      graphOptimizationLevel: 'all',
    });
    return this.session;
  }

  async detect(image: Buffer) {
    const meta = await sharp(image).metadata();
    const imageWidth = meta.width!;
    const imageHeight = meta.height!;
    const scale = Math.min(INPUT_SIZE / imageWidth, INPUT_SIZE / imageHeight);
    const resizedW = Math.max(1, Math.round(imageWidth * scale));
    const resizedH = Math.max(1, Math.round(imageHeight * scale));

    // Letterbox top-left into a black 640x640 canvas (the model input is fixed-size).
    const { data } = await sharp(image)
      .flatten({ background: '#ffffff' })
      .removeAlpha()
      .toColourspace('srgb')
      .resize(resizedW, resizedH, { fit: 'fill' })
      .extend({ right: INPUT_SIZE - resizedW, bottom: INPUT_SIZE - resizedH, background: '#000000' })
      .raw()
      .toBuffer({ resolveWithObject: true });

    // HWC RGB uint8 -> NCHW BGR float32 (0..255, no normalization), as the model expects.
    const plane = INPUT_SIZE * INPUT_SIZE;
    const tensorData = new Float32Array(3 * plane);
    for (let i = 0; i < plane; i++) {
      tensorData[i] = data[i * 3 + 2]!; // B
      tensorData[plane + i] = data[i * 3 + 1]!; // G
      tensorData[2 * plane + i] = data[i * 3]!; // R
    }

    const session = await this.getSession();
    const results = await session.run({ input: new ort.Tensor('float32', tensorData, [1, 3, INPUT_SIZE, INPUT_SIZE]) });
    const outputs: Record<string, Float32Array> = {};
    for (const name of session.outputNames) outputs[name] = results[name]!.data as Float32Array;

    const candidates = nms(decodeYuNet(outputs, this.options.minScore), this.options.nmsIou);
    const faces: Face[] = candidates.map((c) => {
      const x = Math.max(0, c.x / scale);
      const y = Math.max(0, c.y / scale);
      const x2 = Math.min(imageWidth, (c.x + c.width) / scale);
      const y2 = Math.min(imageHeight, (c.y + c.height) / scale);
      return { x, y, width: x2 - x, height: y2 - y, score: c.score };
    });
    return { faces: faces.filter((f) => f.width > 1 && f.height > 1), imageWidth, imageHeight };
  }
}
