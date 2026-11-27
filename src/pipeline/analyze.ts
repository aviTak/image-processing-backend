import type { RejectionReason } from '@prisma/client';
import { env } from '../config/env.ts';
import { getObject, getRange, keys, putObject, headObject } from '../storage/s3.ts';
import { faceBlurScore } from './blur.ts';
import type { FaceDetector } from './face/detector.ts';
import { dHash, sha256 } from './hash.ts';
import { makeThumbnail, normalizeImage } from './normalize.ts';
import { evaluateFaces } from './rules.ts';
import { FORMAT_MIME, readHeaderDimensions, sniffFormat } from './sniff.ts';
import { RejectionError } from './types.ts';

/** Enough to cover the EXIF block of phone JPEGs so the SOF (dimensions) marker is inside. */
const HEAD_BYTES = 64 * 1024;

export interface AnalysisInput {
  imageId: string;
  photoSetId: string;
  originalKey: string;
}

/** Everything learned about an image, before the (locked) similarity/limit decision at commit time. */
export interface Analysis {
  reasons: RejectionReason[];
  detectedMime?: string;
  sizeBytes?: number;
  width?: number;
  height?: number;
  processedKey?: string;
  thumbnailKey?: string;
  sha256?: string;
  phash?: string;
  blurScore?: number;
  faceCount?: number;
  faceHeightRatio?: number;
}

const reject = (reasons: RejectionReason[], extra: Partial<Analysis> = {}): Analysis => ({ reasons, ...extra });

/**
 * The validation pipeline, cheapest checks first:
 *   1. size (HeadObject) 2. magic bytes + header dimensions (Range GET) 3. decode/normalize
 *   4. hashes 5. face rules 6. face-crop blur (only when there is exactly one usable face)
 * Deterministic failures return reasons; infrastructure errors throw (and are retried by the queue).
 */
export async function analyzeImage(input: AnalysisInput, detector: FaceDetector): Promise<Analysis> {
  // 1. size straight from object metadata
  const head = await headObject(input.originalKey);
  if (!head) throw new Error(`Original object missing: ${input.originalKey}`);
  if (head.size > env.MAX_FILE_BYTES) return reject(['FILE_TOO_LARGE'], { sizeBytes: head.size });
  if (head.size < env.MIN_FILE_BYTES) return reject(['FILE_TOO_SMALL'], { sizeBytes: head.size });

  // 2. real format from magic bytes (Range GET of the first 64 KB, not the whole file)
  const headBytes = await getRange(input.originalKey, 0, Math.min(head.size, HEAD_BYTES) - 1);
  const format = await sniffFormat(headBytes);
  if (!format) return reject(['UNSUPPORTED_FORMAT'], { sizeBytes: head.size });
  const detectedMime = FORMAT_MIME[format];

  // 2b. cheap pre-decode screen from the header. May be unavailable; then we just continue.
  const dims = readHeaderDimensions(headBytes);
  if (dims) {
    const pixelCap = format === 'heic' ? env.MAX_HEIC_PIXELS : env.MAX_PIXELS;
    if (dims.width * dims.height > pixelCap) return reject(['FILE_TOO_LARGE'], { sizeBytes: head.size, detectedMime });
    // Accept either orientation here; EXIF rotation is applied later and re-checked strictly.
    const fitsUpright = dims.width >= env.MIN_WIDTH && dims.height >= env.MIN_HEIGHT;
    const fitsRotated = dims.width >= env.MIN_HEIGHT && dims.height >= env.MIN_WIDTH;
    if (!fitsUpright && !fitsRotated) {
      return reject(['LOW_RESOLUTION'], { sizeBytes: head.size, detectedMime, width: dims.width, height: dims.height });
    }
  }

  // 3. decode + normalize (HEIC -> JPEG in a worker thread); everything below uses this output
  const original = await getObject(input.originalKey);
  let normalized;
  try {
    normalized = await normalizeImage(original, format);
  } catch (err) {
    if (err instanceof RejectionError) return reject(err.reasons, { sizeBytes: head.size, detectedMime });
    throw err;
  }
  const base: Partial<Analysis> = {
    sizeBytes: head.size,
    detectedMime,
    width: normalized.width,
    height: normalized.height,
  };
  if (normalized.width < env.MIN_WIDTH || normalized.height < env.MIN_HEIGHT) {
    return reject(['LOW_RESOLUTION'], base);
  }

  // Store the sanitized image + thumbnail; previews are only ever served from these.
  const processedKey = keys.processed(input.photoSetId, input.imageId, normalized.ext);
  const thumbnailKey = keys.thumbnail(input.photoSetId, input.imageId);
  const thumbnail = await makeThumbnail(normalized.buffer);
  await Promise.all([
    putObject(processedKey, normalized.buffer, normalized.mime),
    putObject(thumbnailKey, thumbnail, 'image/jpeg'),
  ]);

  // 4. features (similarity itself is decided at commit time, under the PhotoSet lock)
  const [hash, phash] = [sha256(normalized.buffer), await dHash(normalized.buffer)];
  const withFeatures: Partial<Analysis> = { ...base, processedKey, thumbnailKey, sha256: hash, phash };

  // 5. faces
  const { faces } = await detector.detect(normalized.buffer);
  const verdict = evaluateFaces(faces, normalized.height, {
    minHeightRatio: env.FACE_MIN_HEIGHT_RATIO,
    minPx: env.FACE_MIN_PX,
    secondaryRatio: env.FACE_SECONDARY_RATIO,
  });
  const withFaces: Partial<Analysis> = {
    ...withFeatures,
    faceCount: verdict.faceCount,
    ...(verdict.heightRatio !== null ? { faceHeightRatio: verdict.heightRatio } : {}),
  };
  if (verdict.reasons.length > 0) return reject(verdict.reasons, withFaces);

  // 6. blur of the face crop (never upscaled), only when the face checks passed
  const blurScore = await faceBlurScore(normalized.buffer, verdict.primary!, normalized.width, normalized.height);
  const reasons: RejectionReason[] = blurScore < env.BLUR_MIN_VARIANCE ? ['BLURRY'] : [];
  return { reasons, ...withFaces, blurScore };
}
