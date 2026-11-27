import sharp from 'sharp';
import type { Box } from './types.ts';

const MAX_CROP_WIDTH = 256;
const CROP_PADDING = 0.1;

/**
 * Variance of the Laplacian: low = few sharp edges = blurry.
 * Heuristic caveats (documented): beards/texture inflate it, low light and smooth skin deflate it.
 */
export function laplacianVariance(grey: Uint8Array, width: number, height: number): number {
  if (width < 3 || height < 3) return 0;
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const v = grey[i - width]! + grey[i + width]! + grey[i - 1]! + grey[i + 1]! - 4 * grey[i]!;
      sum += v;
      sumSq += v * v;
      n++;
    }
  }
  const mean = sum / n;
  return sumSq / n - mean * mean;
}

/**
 * Blur score of the face region only (a sharp background must not hide a blurry face).
 * Large crops are downscaled to a fixed width so the score is comparable across resolutions;
 * small crops are never upscaled (upscaling would itself add blur and cause false positives).
 */
export async function faceBlurScore(image: Buffer, face: Box, imageWidth: number, imageHeight: number): Promise<number> {
  const padX = face.width * CROP_PADDING;
  const padY = face.height * CROP_PADDING;
  const left = Math.max(0, Math.floor(face.x - padX));
  const top = Math.max(0, Math.floor(face.y - padY));
  const width = Math.min(imageWidth - left, Math.ceil(face.width + 2 * padX));
  const height = Math.min(imageHeight - top, Math.ceil(face.height + 2 * padY));

  const { data, info } = await sharp(image)
    .extract({ left, top, width, height })
    .greyscale()
    .resize({ width: MAX_CROP_WIDTH, withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return laplacianVariance(data, info.width, info.height);
}
