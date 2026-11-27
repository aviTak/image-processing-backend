import fs from 'node:fs';
import path from 'node:path';
import convert from 'heic-convert';
import sharp from 'sharp';
import { imageSize } from 'image-size';

const dir = 'spikes/fixtures/heic';
for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.heic'))) {
  const buf = fs.readFileSync(path.join(dir, f));
  console.log(`\n== ${f} (${(buf.length / 1024).toFixed(0)} KB)`);
  for (const n of [4096, 65536, buf.length]) {
    try { const d = imageSize(buf.subarray(0, Math.min(n, buf.length))); console.log(`image-size @${n}B ->`, d.width, 'x', d.height, d.type); }
    catch (e) { console.log(`image-size @${n}B -> FAIL ${e.message.slice(0, 70)}`); }
  }
  const before = process.memoryUsage();
  const t0 = performance.now();
  const out = await convert({ buffer: buf, format: 'JPEG', quality: 0.9 });
  const ms = performance.now() - t0;
  const after = process.memoryUsage();
  const meta = await sharp(Buffer.from(out)).metadata();
  console.log(`heic-convert: ${ms.toFixed(0)} ms -> JPEG ${(out.byteLength / 1024).toFixed(0)} KB, ${meta.width}x${meta.height}, rss +${((after.rss - before.rss) / 1048576).toFixed(0)} MB, heapUsed +${((after.heapUsed - before.heapUsed) / 1048576).toFixed(0)} MB, external +${((after.external - before.external) / 1048576).toFixed(0)} MB`);
  const mp = (meta.width * meta.height) / 1e6;
  console.log(`  => ${(ms / mp).toFixed(0)} ms per megapixel (${mp.toFixed(1)} MP)`);
  // Does sharp read HEIC directly?
  try { const m = await sharp(buf).metadata(); console.log('sharp direct metadata:', m.format, m.width, m.height); await sharp(buf).jpeg().toBuffer(); console.log('sharp direct decode: OK'); }
  catch (e) { console.log('sharp direct decode: FAIL', e.message.slice(0, 90)); }
}
