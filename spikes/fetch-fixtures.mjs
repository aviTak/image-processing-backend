// Downloads openly-licensed test photos from Wikimedia Commons into spikes/fixtures/raw/<category>/
// Run: node spikes/fetch-fixtures.mjs
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const UA = 'image-validation-test-fixtures/0.1 (local testing script)';
const OUT = path.resolve('spikes/fixtures/raw');
const API = 'https://commons.wikimedia.org/w/api.php';

const CATEGORIES = {
  portrait: { want: 7, queries: ['NASA official portrait astronaut', 'official portrait congresswoman', 'official portrait senator man glasses', 'NASA astronaut portrait woman', 'official portrait bearded man', 'official photo secretary portrait'] },
};
const TITLE_BLACKLIST = /painting|titian|van eyck|self-portrait|oil on|museum|gallery|drawing|statue|sculpture|bust|engraving/i;
const OK_LICENSE = /public domain|cc0|cc by(?!-nc)|cc-by(?!-nc)|pd/i;
const BAD_LICENSE = /nc|nd/i;

async function search(q) {
  const params = new URLSearchParams({
    action: 'query', format: 'json', generator: 'search', gsrnamespace: '6', gsrlimit: '30',
    gsrsearch: `${q} filetype:bitmap`, prop: 'imageinfo',
    iiprop: 'url|size|mime|extmetadata', iiurlwidth: '1280',
  });
  const res = await fetch(`${API}?${params}`, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`API ${res.status}`);
  const json = await res.json();
  return Object.values(json.query?.pages ?? {});
}

const seen = new Set();
const credits = [];
for (const [cat, { want, queries }] of Object.entries(CATEGORIES)) {
  await mkdir(path.join(OUT, cat), { recursive: true });
  let got = 0;
  for (const q of queries) {
    if (got >= want) break;
    let pages = [];
    try { pages = await search(q); } catch (e) { console.log('search failed', q, e.message); continue; }
    for (const p of pages) {
      if (got >= want) break;
      const ii = p.imageinfo?.[0];
      if (!ii || seen.has(p.title) || TITLE_BLACKLIST.test(p.title)) continue;
      const lic = ii.extmetadata?.LicenseShortName?.value ?? '';
      if (ii.mime !== 'image/jpeg' || ii.width < 1200 || ii.height < 1200 && cat === 'portrait') continue;
      if (!OK_LICENSE.test(lic) || BAD_LICENSE.test(lic)) continue;
      const url = ii.thumburl ?? ii.url;
      try {
        const r = await fetch(url, { headers: { 'User-Agent': UA } });
        if (!r.ok) { console.log('skip', p.title, r.status); continue; }
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length < 80_000) continue;
        seen.add(p.title);
        got++;
        const file = `${cat}-${got}.jpg`;
        await writeFile(path.join(OUT, cat, file), buf);
        credits.push({ file: `${cat}/${file}`, title: p.title, license: lic, artist: (ii.extmetadata?.Artist?.value ?? '').replace(/<[^>]+>/g, '').slice(0, 80), source: ii.descriptionurl });
        console.log(`saved ${cat}/${file}  (${(buf.length / 1024).toFixed(0)} KB)  ${p.title}  [${lic}]`);
        await new Promise((s) => setTimeout(s, 400));
      } catch (e) { console.log('download failed', p.title, e.message); }
    }
  }
  console.log(`== ${cat}: ${got}/${want}`);
}
await writeFile(path.join(OUT, 'CREDITS.json'), JSON.stringify(credits, null, 2));
console.log('done; credits saved');
