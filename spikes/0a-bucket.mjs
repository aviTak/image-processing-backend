// Spike 0a: what does the Railway Bucket actually support?
// Run: node spikes/0a-bucket.mjs
import 'dotenv/config';
import {
  S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand,
  DeleteObjectCommand, GetBucketCorsCommand, PutBucketCorsCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';

const { S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY } = process.env;
const ORIGIN = 'http://localhost:5173';
const results = [];
const note = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`);
};

const makeClient = (forcePathStyle) => new S3Client({
  endpoint: S3_ENDPOINT, region: S3_REGION, forcePathStyle,
  credentials: { accessKeyId: S3_ACCESS_KEY_ID, secretAccessKey: S3_SECRET_ACCESS_KEY },
});

const keys = [];
const key = (n) => { const k = `spike/${Date.now()}-${n}`; keys.push(k); return k; };
const bytes = (n) => Buffer.alloc(n, 0x41);

async function attempt(name, fn) {
  try { const d = await fn(); note(name, true, d ?? ''); return true; }
  catch (e) { note(name, false, `${e.name || 'Error'}: ${String(e.message).slice(0, 160)}`); return false; }
}

// 1. Basic connectivity; pick addressing style that works.
let s3 = makeClient(false);
let style = 'virtual-hosted';
const k0 = key('basic');
if (!(await attempt('server PutObject (virtual-hosted)', async () => { await s3.send(new PutObjectCommand({ Bucket: S3_BUCKET, Key: k0, Body: bytes(100) })); }))) {
  s3 = makeClient(true); style = 'path-style';
  await attempt('server PutObject (path-style)', async () => { await s3.send(new PutObjectCommand({ Bucket: S3_BUCKET, Key: k0, Body: bytes(100) })); });
}
console.log('addressing style in use:', style);

// 2. HeadObject
await attempt('HeadObject returns ContentLength', async () => {
  const h = await s3.send(new HeadObjectCommand({ Bucket: S3_BUCKET, Key: k0 }));
  if (h.ContentLength !== 100) throw new Error('wrong length ' + h.ContentLength);
  return `ContentLength=${h.ContentLength}`;
});

// 3. Range GET
await attempt('Range GET bytes=0-15', async () => {
  const r = await s3.send(new GetObjectCommand({ Bucket: S3_BUCKET, Key: k0, Range: 'bytes=0-15' }));
  const buf = Buffer.from(await r.Body.transformToByteArray());
  if (buf.length !== 16) throw new Error('got ' + buf.length + ' bytes');
  return `got ${buf.length} bytes, ContentRange=${r.ContentRange}`;
});

// 4. Presigned PUT, no size signed
const kPut = key('put-plain');
const putUrl = await getSignedUrl(s3, new PutObjectCommand({ Bucket: S3_BUCKET, Key: kPut, ContentType: 'image/jpeg' }), { expiresIn: 300 });
await attempt('presigned PUT (unsigned size) 500B', async () => {
  const res = await fetch(putUrl, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: bytes(500) });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return `status ${res.status}`;
});

// 5. Presigned PUT with ContentLength signed: is mismatch rejected?
const kPutCl = key('put-cl');
const putClUrl = await getSignedUrl(s3, new PutObjectCommand({ Bucket: S3_BUCKET, Key: kPutCl, ContentType: 'image/jpeg', ContentLength: 1000 }), { expiresIn: 300, unhoistableHeaders: new Set(['content-length']) });
console.log('signed headers in PUT-with-ContentLength URL:', new URL(putClUrl).searchParams.get('X-Amz-SignedHeaders'));
await attempt('presigned PUT (ContentLength=1000) with exactly 1000B accepted', async () => {
  const res = await fetch(putClUrl, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: bytes(1000) });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 120)}`);
  return `status ${res.status}`;
});
const kPutCl2 = key('put-cl-mismatch');
const putClUrl2 = await getSignedUrl(s3, new PutObjectCommand({ Bucket: S3_BUCKET, Key: kPutCl2, ContentType: 'image/jpeg', ContentLength: 1000 }), { expiresIn: 300, unhoistableHeaders: new Set(['content-length']) });
{
  const res = await fetch(putClUrl2, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: bytes(5000) });
  note('presigned PUT (ContentLength=1000) with 5000B is REJECTED (size enforced)', !res.ok, `status ${res.status}`);
}

// 6. Presigned POST with content-length-range
const kPost = key('post');
const post = await createPresignedPost(s3, {
  Bucket: S3_BUCKET, Key: kPost, Expires: 300,
  Conditions: [['content-length-range', 0, 1000], ['eq', '$Content-Type', 'image/jpeg']],
  Fields: { 'Content-Type': 'image/jpeg' },
});
const postForm = (size) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(post.fields)) fd.append(k, v);
  fd.append('file', new Blob([bytes(size)], { type: 'image/jpeg' }), 'x.jpg');
  return fd;
};
{
  const res = await fetch(post.url, { method: 'POST', body: postForm(500) });
  note('presigned POST 500B (within range) accepted', res.ok, `status ${res.status} ${res.ok ? '' : (await res.text()).slice(0, 120)}`);
}
{
  const kPost2 = key('post-big');
  const post2 = await createPresignedPost(s3, { Bucket: S3_BUCKET, Key: kPost2, Expires: 300, Conditions: [['content-length-range', 0, 1000]] });
  const fd = new FormData();
  for (const [k, v] of Object.entries(post2.fields)) fd.append(k, v);
  fd.append('file', new Blob([bytes(5000)]), 'x.jpg');
  const res = await fetch(post2.url, { method: 'POST', body: fd });
  note('presigned POST 5000B (over range) REJECTED (size enforced)', !res.ok, `status ${res.status} ${(await res.text()).slice(0, 140)}`);
}

// 7. CORS: current config + preflight for PUT and POST
await attempt('GetBucketCors', async () => {
  const c = await s3.send(new GetBucketCorsCommand({ Bucket: S3_BUCKET }));
  return JSON.stringify(c.CORSRules);
});
await attempt('PutBucketCors (set allowed origin for browser)', async () => {
  await s3.send(new PutBucketCorsCommand({
    Bucket: S3_BUCKET,
    CORSConfiguration: { CORSRules: [{
      AllowedOrigins: [ORIGIN], AllowedMethods: ['GET', 'PUT', 'POST', 'HEAD'],
      AllowedHeaders: ['*'], ExposeHeaders: ['ETag'], MaxAgeSeconds: 3000,
    }] },
  }));
});
for (const [label, url, method] of [['PUT', putUrl, 'PUT'], ['POST', post.url, 'POST']]) {
  const res = await fetch(url, {
    method: 'OPTIONS',
    headers: { Origin: ORIGIN, 'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': 'content-type' },
  });
  const allow = res.headers.get('access-control-allow-origin');
  note(`CORS preflight ${label} from ${ORIGIN}`, !!allow && res.status < 300,
    `status ${res.status}, allow-origin=${allow}, allow-methods=${res.headers.get('access-control-allow-methods')}`);
}

// cleanup
for (const k of keys) { try { await s3.send(new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: k })); } catch {} }
console.log('\n--- summary ---');
console.log('addressing style:', style);
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}`);
