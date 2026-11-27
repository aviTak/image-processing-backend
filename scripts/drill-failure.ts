// Failure drill: a job that cannot succeed (its original object does not exist).
// Expect: retries with backoff -> dead-letter -> Image.status FAILED -> retryImage works -> deleteImage + reconciler cleanup.
// Run with the API+worker running using a short retry budget, e.g.:
//   JOB_RETRY_LIMIT=1 npx tsx src/index.ts      (terminal 1)
//   npx tsx scripts/drill-failure.ts             (terminal 2)
import { randomUUID } from 'node:crypto';
import { prisma } from '../src/db/prisma.ts';
import { enqueueImage, startBoss, stopBoss } from '../src/queue/boss.ts';

const API = process.env.API_URL ?? 'http://localhost:4000/graphql';
const gql = async (query: string, variables: object, token: string) =>
  (await (await fetch(API, { method: 'POST', headers: { 'content-type': 'application/json', 'x-photoset-token': token }, body: JSON.stringify({ query, variables }) })).json()) as { data?: any; errors?: any[] };

let failed = 0;
const check = (ok: boolean, label: string, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label} ${detail}`);
};
const waitFor = async (fn: () => Promise<boolean>, ms: number) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
};

await startBoss();
const created = (await (await fetch(API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: 'mutation{createPhotoSet{token photoSet{id}}}' }) })).json()) as {
  data: { createPhotoSet: { token: string; photoSet: { id: string } } };
};
const token = created.data.createPhotoSet.token as string;
const photoSetId = created.data.createPhotoSet.photoSet.id as string;

const id = randomUUID();
await prisma.image.create({
  data: { id, photoSetId, originalName: 'ghost.jpg', declaredMime: 'image/jpeg', originalKey: `drill/${id}/missing`, status: 'QUEUED', createdAt: new Date() },
});
await enqueueImage(id);
console.log('enqueued a job whose object does not exist; waiting for retries + dead-letter...');

const gotFailed = await waitFor(async () => (await prisma.image.findUniqueOrThrow({ where: { id } })).status === 'FAILED', 120_000);
check(gotFailed, 'job exhausts retries and the image becomes FAILED (not REJECTED)');
const row = await prisma.image.findUniqueOrThrow({ where: { id } });
check(row.attemptCount >= 2, 'it was attempted more than once (retry with backoff)', `attempts=${row.attemptCount}`);
check(!!row.failureMessage, 'failure message recorded', row.failureMessage ?? '');

const viaApi = await gql('query($ids:[ID!]!){imagesByIds(ids:$ids){status failureMessage}}', { ids: [id] }, token);
check(viaApi.data?.imagesByIds?.[0]?.status === 'FAILED', 'API exposes FAILED to the client');

const notFailed = await gql('mutation($id:ID!){retryImage(id:$id){status}}', { id: randomUUID() }, token);
check(notFailed.errors?.[0]?.extensions?.code === 'NOT_FOUND', 'retryImage on unknown id -> NOT_FOUND');

const retry = await gql('mutation($id:ID!){retryImage(id:$id){status}}', { id }, token);
// A worker may claim the retried job before the mutation returns, so QUEUED and PROCESSING are both a successful retry.
check(['QUEUED', 'PROCESSING'].includes(retry.data?.retryImage?.status), 'retryImage moves FAILED -> QUEUED/PROCESSING (singletonKey allows a new job)', JSON.stringify(retry));
const failedAgain = await waitFor(async () => (await prisma.image.findUniqueOrThrow({ where: { id } })).status === 'FAILED', 120_000);
check(failedAgain, 'retried job fails again and ends FAILED (still not stuck)');

const retryAccepted = await gql('mutation($id:ID!){retryImage(id:$id){status}}', { id }, token);
await gql('mutation($id:ID!){deleteImage(id:$id)}', { id }, token);
const afterDelete = await gql('query($ids:[ID!]!){imagesByIds(ids:$ids){id}}', { ids: [id] }, token);
check(afterDelete.data?.imagesByIds?.length === 0, 'deleted image disappears from the API immediately', JSON.stringify(retryAccepted.errors?.[0]?.extensions ?? {}));
const purged = await waitFor(async () => (await prisma.image.findUnique({ where: { id } })) === null, 90_000);
check(purged, 'reconciler hard-deletes the soft-deleted row (and its objects)');

await prisma.photoSet.delete({ where: { id: photoSetId } }).catch(() => undefined);
await stopBoss();
await prisma.$disconnect();
console.log(failed === 0 ? '\nDRILL PASSED' : `\n${failed} DRILL CHECK(S) FAILED`);
process.exit(failed === 0 ? 0 : 1);
