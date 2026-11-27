export const ALLOWED_EXTENSIONS = ['jpg', 'jpeg', 'png', 'heic', 'heif'] as const;
// Browsers (notably Chrome on Windows) report '' for .heic, so an empty type is tolerated here.
// This is only a cheap pre-check: the worker re-validates from the real bytes.
export const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/heic', 'image/heif', '']);

export interface FileInputData {
  name: string;
  mimeType: string;
  sizeBytes: number;
}

export type FileCheck = { ok: true; cleanName: string } | { ok: false; message: string };

/** Strip path components and control characters. The name is display-only and never used in keys. */
export function sanitizeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  // eslint-disable-next-line no-control-regex
  return base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 255);
}

export function checkFileInput(file: FileInputData, maxBytes: number): FileCheck {
  const cleanName = sanitizeFileName(file.name);
  if (!cleanName) return { ok: false, message: 'File name is required' };
  const ext = cleanName.includes('.') ? cleanName.split('.').pop()!.toLowerCase() : '';
  if (!(ALLOWED_EXTENSIONS as readonly string[]).includes(ext)) {
    return { ok: false, message: `${cleanName}: only JPG, PNG and HEIC files are allowed` };
  }
  if (!ALLOWED_MIME.has(file.mimeType.toLowerCase())) {
    return { ok: false, message: `${cleanName}: unsupported file type ${file.mimeType}` };
  }
  if (!Number.isInteger(file.sizeBytes) || file.sizeBytes <= 0) {
    return { ok: false, message: `${cleanName}: file is empty` };
  }
  if (file.sizeBytes > maxBytes) {
    return { ok: false, message: `${cleanName}: file is larger than ${Math.floor(maxBytes / 1024 / 1024)} MB` };
  }
  return { ok: true, cleanName };
}
