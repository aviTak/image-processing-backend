// Runs inside a worker thread (see src/pipeline/heic.ts). Plain .mjs on purpose: no TypeScript
// path/loader differences between `tsx` in development and compiled `dist/` in production.
import convert from 'heic-convert';

export default async function decodeHeic({ buffer }) {
  const out = await convert({ buffer: Buffer.from(buffer), format: 'JPEG', quality: 0.92 });
  return new Uint8Array(out);
}
