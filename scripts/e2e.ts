// End-to-end QA against a running API (default http://localhost:4000/graphql).
// Run: npx tsx scripts/e2e.ts          (needs `npm run dev` in another terminal)
import { readFileSync } from 'node:fs';
import path from 'node:path';

const URL_ = process.env.API_URL ?? 'http://localhost:4000/graphql';
const DIR = 'spikes/fixtures/generated';

type Expect = 'ACCEPTED' | string[]; // ACCEPTED, or reasons that must all be present
interface Case {
  file: string;
  expect: Expect;
}

const groups: { name: string; cases: Case[] }[] = [
  {
    name: 'A: good photos, then duplicates',
    cases: [
      { file: 'good-1.jpg', expect: 'ACCEPTED' },
      { file: 'good-2.jpg', expect: 'ACCEPTED' },
      { file: 'good-3.jpg', expect: 'ACCEPTED' },
      { file: 'good-5.jpg', expect: 'ACCEPTED' },
      { file: 'good-6-with-dogs.jpg', expect: 'ACCEPTED' },
      { file: 'good-7.jpg', expect: 'ACCEPTED' },
      { file: 'near-duplicate-of-good-2.jpg', expect: ['TOO_SIMILAR'] },
      { file: 'exact-duplicate-of-good-3.jpg', expect: ['TOO_SIMILAR'] },
    ],
  },
  {
    name: 'B: rejection rules (isolated set)',
    cases: [
      { file: 'blurry.jpg', expect: ['BLURRY'] },
      { file: 'blurry-face-sharp-bg.jpg', expect: ['BLURRY'] },
      { file: 'tiny.jpg', expect: ['FILE_TOO_SMALL'] },
      { file: 'low-resolution.jpg', expect: ['LOW_RESOLUTION'] },
      { file: 'face-too-far.jpg', expect: ['FACE_TOO_SMALL'] },
      { file: 'far-full-length.jpg', expect: ['FACE_TOO_SMALL'] },
      { file: 'no-face.jpg', expect: ['NO_FACE'] },
      { file: 'multiple-faces.jpg', expect: ['MULTIPLE_FACES'] },
      { file: 'disguised-text.jpg', expect: ['UNSUPPORTED_FORMAT'] },
      { file: 'disguised-gif.jpg', expect: ['UNSUPPORTED_FORMAT'] },
      { file: 'corrupt-truncated.jpg', expect: ['CORRUPT'] },
    ],
  },
  {
    name: 'C: EXIF rotation + HEIC',
    cases: [
      { file: 'exif-rotated-good.jpg', expect: 'ACCEPTED' },
      { file: 'sample.heic', expect: 'ACCEPTED' }, // outcome depends on content; reported either way
    ],
  },
];

async function gql<T>(query: string, variables: object = {}, token?: string): Promise<{ data?: T; errors?: { message: string; extensions?: Record<string, unknown> }[] }> {
  const res = await fetch(URL_, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { 'x-photoset-token': token } : {}) },
    body: JSON.stringify({ query, variables }),
  });
  return res.json() as never;
}

const CREATE_SET = `mutation { createPhotoSet { token photoSet { id } } }`;
const CREATE_UPLOADS = `mutation($files:[FileInput!]!){ createUploads(files:$files){ imageId url expiresAt fields{name value} } }`;
const COMPLETE = `mutation($id:ID!){ completeUpload(id:$id){ id status } }`;
const BY_IDS = `query($ids:[ID!]!){ imagesByIds(ids:$ids){ id originalName status rejectionReasons failureMessage width height thumbnailUrl previewUrl } }`;
const mime = (f: string) => (f.endsWith('.heic') ? 'image/heic' : 'image/jpeg');

let failures = 0;
const check = (ok: boolean, label: string, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  ' + detail : ''}`);
};

async function runGroup(group: { name: string; cases: Case[] }) {
  console.log(`\n=== ${group.name}`);
  const set = await gql<{ createPhotoSet: { token: string } }>(CREATE_SET);
  const token = set.data!.createPhotoSet.token;
  const files = group.cases.map((c) => ({ name: c.file, mimeType: mime(c.file), sizeBytes: readFileSync(path.join(DIR, c.file)).length }));
  const up = await gql<{ createUploads: { imageId: string; url: string; fields: { name: string; value: string }[] }[] }>(CREATE_UPLOADS, { files }, token);
  if (!up.data) {
    check(false, 'createUploads', JSON.stringify(up.errors));
    return { token, ids: [] as string[] };
  }
  const tickets = up.data.createUploads;
  const ids: string[] = [];
  for (const [i, c] of group.cases.entries()) {
    const t = tickets[i]!;
    const form = new FormData();
    for (const f of t.fields) form.append(f.name, f.value);
    form.append('file', new Blob([readFileSync(path.join(DIR, c.file))], { type: mime(c.file) }), c.file);
    const put = await fetch(t.url, { method: 'POST', body: form });
    if (!put.ok) check(false, `upload ${c.file}`, `${put.status} ${(await put.text()).slice(0, 100)}`);
    const done = await gql(COMPLETE, { id: t.imageId }, token);
    if (done.errors) check(false, `completeUpload ${c.file}`, JSON.stringify(done.errors));
    ids.push(t.imageId);
  }

  // Poll like the frontend would, until everything is terminal.
  type Img = { id: string; originalName: string; status: string; rejectionReasons: string[]; failureMessage: string | null; width: number | null; height: number | null; thumbnailUrl: string | null; previewUrl: string | null };
  let images: Img[] = [];
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const res = await gql<{ imagesByIds: Img[] }>(BY_IDS, { ids }, token);
    images = res.data!.imagesByIds;
    if (images.every((i) => ['ACCEPTED', 'REJECTED', 'FAILED'].includes(i.status))) break;
    await new Promise((r) => setTimeout(r, 1000));
  }

  for (const [i, c] of group.cases.entries()) {
    const img = images.find((x) => x.id === ids[i]);
    if (!img) { check(false, c.file, 'image missing'); continue; }
    const detail = `status=${img.status} reasons=[${img.rejectionReasons.join(',')}] ${img.width ?? '?'}x${img.height ?? '?'}${img.failureMessage ? ' msg=' + img.failureMessage : ''}`;
    if (c.file === 'sample.heic') {
      check(['ACCEPTED', 'REJECTED'].includes(img.status), `${c.file} (processed, HEIC decode path)`, detail);
    } else if (c.expect === 'ACCEPTED') {
      check(img.status === 'ACCEPTED', c.file, detail);
    } else {
      check(img.status === 'REJECTED' && c.expect.every((r) => img.rejectionReasons.includes(r)), c.file, `expected ${c.expect.join('+')} -> ${detail}`);
    }
  }
  return { token, ids, images };
}

const results = [];
for (const g of groups) results.push(await runGroup(g));

// ---- API-level checks ----
console.log('\n=== API checks');
const a = results[0]!;
const b = results[1]!;

// IDOR: set B's token must not see or mutate set A's images.
if (a.ids?.length && b.token) {
  const foreign = await gql<{ imagesByIds: unknown[] }>(BY_IDS, { ids: a.ids }, b.token);
  check((foreign.data?.imagesByIds.length ?? -1) === 0, 'IDOR: foreign ids are not returned by imagesByIds');
  const del = await gql(`mutation($id:ID!){ deleteImage(id:$id) }`, { id: a.ids[0] }, b.token);
  check(del.errors?.[0]?.extensions?.code === 'NOT_FOUND', 'IDOR: deleteImage on foreign id -> NOT_FOUND');
}
// Malformed ids/cursors must be client errors, never a 500.
if (b.token) {
  for (const op of ['completeUpload', 'retryImage'] as const) {
    const r = await gql(`mutation($id:ID!){ ${op}(id:$id){ id } }`, { id: 'abc' }, b.token);
    check(r.errors?.[0]?.extensions?.code === 'NOT_FOUND', `${op} with a non-UUID id -> NOT_FOUND (not 500)`, JSON.stringify(r.errors?.[0]?.extensions));
  }
  const del = await gql(`mutation($id:ID!){ deleteImage(id:$id) }`, { id: "x'; DROP TABLE" }, b.token);
  check(del.errors?.[0]?.extensions?.code === 'NOT_FOUND', 'deleteImage with a hostile id string -> NOT_FOUND');
  const forged = Buffer.from(JSON.stringify({ c: new Date().toISOString(), i: 'abc' })).toString('base64url');
  const cur = await gql(`query($a:String){ images(after:$a){ items{ id } } }`, { a: forged }, b.token);
  check(cur.errors?.[0]?.extensions?.code === 'BAD_USER_INPUT', 'forged cursor -> BAD_USER_INPUT (not 500)', JSON.stringify(cur.errors?.[0]?.extensions));
}
const noAuth = await gql(`query { photoSet { id } }`);
check(noAuth.errors?.[0]?.extensions?.code === 'UNAUTHENTICATED', 'no token -> UNAUTHENTICATED');

// Slots: all-or-nothing batch.
{
  const s = await gql<{ createPhotoSet: { token: string } }>(CREATE_SET);
  const tok = s.data!.createPhotoSet.token;
  const many = Array.from({ length: 21 }, (_, i) => ({ name: `x${i}.jpg`, mimeType: 'image/jpeg', sizeBytes: 50_000 }));
  const r = await gql(CREATE_UPLOADS, { files: many }, tok);
  check(r.errors?.[0]?.extensions?.code === 'BAD_USER_INPUT' || r.errors?.[0]?.extensions?.code === 'UPLOAD_SLOTS_EXCEEDED', '21 files in one batch -> rejected as a whole', JSON.stringify(r.errors?.[0]?.extensions));
  const ok = await gql<{ createUploads: unknown[] }>(CREATE_UPLOADS, { files: many.slice(0, 18) }, tok);
  check(ok.data?.createUploads.length === 18, '18 files fit in a 20-slot set');
  const over = await gql(CREATE_UPLOADS, { files: many.slice(0, 5) }, tok);
  const ext = over.errors?.[0]?.extensions;
  check(ext?.code === 'UPLOAD_SLOTS_EXCEEDED' && ext?.remaining === 2, '5 more files with 2 slots left -> UPLOAD_SLOTS_EXCEEDED(remaining=2)', JSON.stringify(ext));
}

// Validation of client-declared input.
{
  const s = await gql<{ createPhotoSet: { token: string } }>(CREATE_SET);
  const tok = s.data!.createPhotoSet.token;
  const bad = await gql(CREATE_UPLOADS, { files: [{ name: 'evil.exe', mimeType: 'application/x-msdownload', sizeBytes: 1000 }] }, tok);
  check(bad.errors?.[0]?.extensions?.code === 'BAD_USER_INPUT', 'client pre-check rejects .exe');
  const huge = await gql(CREATE_UPLOADS, { files: [{ name: 'big.jpg', mimeType: 'image/jpeg', sizeBytes: 500 * 1024 * 1024 }] }, tok);
  check(huge.errors?.[0]?.extensions?.code === 'BAD_USER_INPUT', 'oversized file rejected at createUploads');
}

// Start over: clearPhotoSet removes this set's images, frees slots, and never touches other sets.
if (a.token && b.token && a.ids?.length) {
  const before = await gql<{ photoSet: { attemptCount: number; remainingSlots: number } }>(`query { photoSet { attemptCount remainingSlots } }`, {}, a.token);
  const cleared = await gql<{ clearPhotoSet: number }>(`mutation { clearPhotoSet }`, {}, a.token);
  const after = await gql<{ photoSet: { attemptCount: number; remainingSlots: number; acceptedCount: number } }>(`query { photoSet { attemptCount remainingSlots acceptedCount } }`, {}, a.token);
  check(cleared.data?.clearPhotoSet === before.data?.photoSet.attemptCount && before.data!.photoSet.attemptCount > 0, 'clearPhotoSet removes all of the set\'s images', `removed=${cleared.data?.clearPhotoSet}`);
  check(after.data?.photoSet.attemptCount === 0 && after.data?.photoSet.remainingSlots === 20 && after.data?.photoSet.acceptedCount === 0, 'after clearing, all slots are free again');
  const other = await gql<{ photoSet: { attemptCount: number } }>(`query { photoSet { attemptCount } }`, {}, b.token);
  check((other.data?.photoSet.attemptCount ?? 0) > 0, 'clearing one set does not affect another set');
}

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
