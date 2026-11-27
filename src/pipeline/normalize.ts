import sharp from 'sharp';
import { env } from '../config/env.ts';
import { decodeHeicToJpeg } from './heic.ts';
import { RejectionError, type DetectedFormat } from './types.ts';

export interface NormalizedImage {
  buffer: Buffer;
  ext: 'jpg' | 'png';
  mime: 'image/jpeg' | 'image/png';
  width: number;
  height: number;
}

/**
 * Decode -> apply EXIF orientation -> re-encode. Everything downstream (hashes, face detection,
 * previews) uses this output, never the untrusted original. Re-encoding drops EXIF/GPS and any
 * trailing or polyglot payload. HEIC becomes JPEG; PNG stays PNG; JPEG stays JPEG.
 */
export async function normalizeImage(original: Buffer, format: DetectedFormat): Promise<NormalizedImage> {
  let source = original;
  let target: 'jpeg' | 'png' = format === 'png' ? 'png' : 'jpeg';

  if (format === 'heic') {
    // limitInputPixels cannot protect the HEIC decode (it happens before sharp sees pixels),
    // so check the pixel count from the header first. sharp reads HEIC headers without decoding.
    let pixels: number;
    try {
      const meta = await sharp(original).metadata();
      pixels = (meta.width ?? 0) * (meta.height ?? 0);
    } catch {
      throw new RejectionError(['CORRUPT'], 'Unreadable HEIC header');
    }
    if (pixels === 0) throw new RejectionError(['CORRUPT'], 'HEIC without dimensions');
    if (pixels > env.MAX_HEIC_PIXELS) throw new RejectionError(['FILE_TOO_LARGE'], `HEIC has ${pixels} pixels`);
    try {
      source = await decodeHeicToJpeg(original);
    } catch (err) {
      throw new RejectionError(['CORRUPT'], `HEIC decode failed: ${(err as Error).message}`);
    }
    target = 'jpeg';
  }

  try {
    let pipeline = sharp(source, { limitInputPixels: env.MAX_PIXELS, failOn: 'error' })
      .rotate() // applies EXIF orientation, then drops the tag
      .toColourspace('srgb');
    pipeline =
      target === 'png'
        ? pipeline.png({ compressionLevel: 9 })
        : pipeline.flatten({ background: '#ffffff' }).jpeg({ quality: 90 });
    const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
    return {
      buffer: data,
      ext: target === 'png' ? 'png' : 'jpg',
      mime: target === 'png' ? 'image/png' : 'image/jpeg',
      width: info.width,
      height: info.height,
    };
  } catch (err) {
    const message = (err as Error).message ?? '';
    if (/pixel limit/i.test(message)) throw new RejectionError(['FILE_TOO_LARGE'], message);
    throw new RejectionError(['CORRUPT'], message);
  }
}

export async function makeThumbnail(normalized: Buffer): Promise<Buffer> {
  return sharp(normalized)
    .resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 80 })
    .toBuffer();
}
