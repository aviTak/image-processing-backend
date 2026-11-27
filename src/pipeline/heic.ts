import { fileURLToPath } from 'node:url';
import { Piscina } from 'piscina';

/**
 * HEIC decoding (WASM libheif) is CPU- and memory-heavy and runs on the main thread otherwise:
 * spike 0c measured ~0.3 s per megapixel and ~55 MB RSS per megapixel, which would freeze the
 * GraphQL API. It runs in a single worker thread instead (one decode at a time bounds memory).
 */
let pool: Piscina | null = null;

function getPool(): Piscina {
  pool ??= new Piscina({
    filename: fileURLToPath(new URL('../workers/heic-worker.mjs', import.meta.url)),
    minThreads: 1,
    maxThreads: 1,
    resourceLimits: { maxOldGenerationSizeMb: 1536 },
  });
  return pool;
}

/** Decode a HEIC/HEIF buffer to a JPEG buffer. */
export async function decodeHeicToJpeg(heic: Buffer): Promise<Buffer> {
  // Structured clone copies the bytes into the worker; negligible next to the decode itself.
  // new Uint8Array(heic) copies into an exactly-sized buffer (a Buffer view could drag a pooled slab along).
  const out = (await getPool().run({ buffer: new Uint8Array(heic) })) as Uint8Array;
  return Buffer.from(out.buffer, out.byteOffset, out.byteLength);
}

export async function destroyHeicPool(): Promise<void> {
  if (pool) {
    await pool.destroy();
    pool = null;
  }
}
