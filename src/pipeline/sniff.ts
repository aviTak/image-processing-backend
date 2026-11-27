import { fileTypeFromBuffer } from 'file-type';
import { imageSize } from 'image-size';
import type { DetectedFormat } from './types.ts';

const MIME_TO_FORMAT: Record<string, DetectedFormat> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/heic': 'heic',
  'image/heif': 'heic',
  'image/heic-sequence': 'heic',
  'image/heif-sequence': 'heic',
};

/** Identify the real format from magic bytes. Extension and client MIME type are never trusted. */
export async function sniffFormat(head: Buffer): Promise<DetectedFormat | null> {
  const type = await fileTypeFromBuffer(head);
  return type ? (MIME_TO_FORMAT[type.mime] ?? null) : null;
}

export const FORMAT_MIME: Record<DetectedFormat, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  heic: 'image/heic',
};

/**
 * Read dimensions from the file header only, without decoding pixels.
 * Returns null when the header is too short/unusual: callers then fall through to the full decode,
 * which is guarded separately (this must never turn into a CORRUPT verdict on its own).
 */
export function readHeaderDimensions(head: Buffer): { width: number; height: number } | null {
  try {
    const { width, height } = imageSize(head);
    return width && height ? { width, height } : null;
  } catch {
    return null;
  }
}
