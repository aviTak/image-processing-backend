import { describe, expect, it } from 'vitest';
import { checkFileInput, sanitizeFileName } from '../src/services/uploadValidation.ts';

const MAX = 25 * 1024 * 1024;
const f = (name: string, mimeType = 'image/jpeg', sizeBytes = 1000) => ({ name, mimeType, sizeBytes });

describe('sanitizeFileName', () => {
  it('strips path components and control characters', () => {
    expect(sanitizeFileName('../../etc/passwd.jpg')).toBe('passwd.jpg');
    expect(sanitizeFileName('C:\\Users\\me\\pic.png')).toBe('pic.png');
    expect(sanitizeFileName('a\u0000b\nc.jpg')).toBe('abc.jpg');
  });
  it('caps the length', () => {
    expect(sanitizeFileName('x'.repeat(400) + '.jpg').length).toBe(255);
  });
});

describe('checkFileInput', () => {
  it('accepts jpg/jpeg/png/heic/heif (case-insensitive)', () => {
    for (const n of ['a.jpg', 'a.JPEG', 'a.png', 'a.HEIC', 'a.heif']) {
      expect(checkFileInput(f(n, n.toLowerCase().includes('heic') ? 'image/heic' : 'image/jpeg'), MAX).ok).toBe(true);
    }
  });
  it('accepts an empty MIME type (Chrome on Windows reports "" for .heic)', () => {
    expect(checkFileInput(f('IMG_1.heic', ''), MAX).ok).toBe(true);
  });
  it('rejects other extensions and MIME types', () => {
    expect(checkFileInput(f('a.gif', 'image/gif'), MAX).ok).toBe(false);
    expect(checkFileInput(f('a.exe', 'application/x-msdownload'), MAX).ok).toBe(false);
    expect(checkFileInput(f('noextension'), MAX).ok).toBe(false);
    expect(checkFileInput(f('a.jpg', 'text/html'), MAX).ok).toBe(false);
  });
  it('rejects empty, negative, fractional and oversized files', () => {
    expect(checkFileInput(f('a.jpg', 'image/jpeg', 0), MAX).ok).toBe(false);
    expect(checkFileInput(f('a.jpg', 'image/jpeg', -5), MAX).ok).toBe(false);
    expect(checkFileInput(f('a.jpg', 'image/jpeg', 1.5), MAX).ok).toBe(false);
    expect(checkFileInput(f('a.jpg', 'image/jpeg', MAX + 1), MAX).ok).toBe(false);
    expect(checkFileInput(f('a.jpg', 'image/jpeg', MAX), MAX).ok).toBe(true);
  });
  it('returns the cleaned name', () => {
    const r = checkFileInput(f('../x/y.jpg'), MAX);
    expect(r.ok && r.cleanName).toBe('y.jpg');
  });
});
