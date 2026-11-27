// Integration tests against the real (dev) Postgres: concurrency guarantees of the commit stage
// and the reconciler. Run with: npm run test:int
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../../src/db/prisma.ts';
import type { Analysis } from '../../src/pipeline/analyze.ts';
import { commitAnalysis } from '../../src/pipeline/process.ts';
import { boss, startBoss, stopBoss } from '../../src/queue/boss.ts';
import { reconcile } from '../../src/queue/reconciler.ts';

const createdSets: string[] = [];

async function makeSet(maxAccepted = 10) {
  const ps = await prisma.photoSet.create({
    data: { tokenHash: randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, ''), minRequired: 1, maxAccepted, maxAttempts: 20, createdAt: new Date() },
  });
  createdSets.push(ps.id);
  return ps;
}

async function makeImage(photoSetId: string, data: Partial<{ status: 'PROCESSING' | 'PENDING_UPLOAD' | 'QUEUED'; deletedAt: Date; createdAt: Date }> = {}) {
  const id = randomUUID();
  return prisma.image.create({
    data: {
      id,
      photoSetId,
      originalName: 'x.jpg',
      declaredMime: 'image/jpeg',
      originalKey: `integration-test/${photoSetId}/${id}/original`,
      status: data.status ?? 'PROCESSING',
      createdAt: data.createdAt ?? new Date(),
      deletedAt: data.deletedAt ?? null,
    },
  });
}

const ok = (phash: string, sha = randomUUID()): Analysis => ({ reasons: [], sha256: sha, phash, width: 1000, height: 1000 });

beforeAll(async () => {
  await startBoss();
});

afterAll(async () => {
  await prisma.photoSet.deleteMany({ where: { id: { in: createdSets } } });
  await stopBoss();
  await prisma.$disconnect();
});

describe('commitAnalysis (per-PhotoSet advisory lock)', () => {
  it('two near-identical images committed concurrently: exactly one wins', async () => {
    const ps = await makeSet();
    const [a, b] = await Promise.all([makeImage(ps.id), makeImage(ps.id)]);
    const results = await Promise.all([
      commitAnalysis(a.id, ps.id, ok('00000000000000ff')),
      commitAnalysis(b.id, ps.id, ok('00000000000001ff')), // 1 bit apart
    ]);
    expect(results.sort()).toEqual(['ACCEPTED', 'REJECTED']);
    const rows = await prisma.image.findMany({ where: { photoSetId: ps.id } });
    const loser = rows.find((r) => r.status === 'REJECTED')!;
    expect(loser.rejectionReasons).toEqual(['TOO_SIMILAR']);
  });

  it('accepted cap holds under concurrency (4 distinct images, cap 2)', async () => {
    const ps = await makeSet(2);
    const imgs = await Promise.all([1, 2, 3, 4].map(() => makeImage(ps.id)));
    const hashes = ['0000000000000000', 'ffffffffffffffff', 'f0f0f0f0f0f0f0f0', '0f0f0f0f0f0f0f0f'];
    await Promise.all(imgs.map((img, i) => commitAnalysis(img.id, ps.id, ok(hashes[i]!))));
    const rows = await prisma.image.findMany({ where: { photoSetId: ps.id } });
    expect(rows.filter((r) => r.status === 'ACCEPTED')).toHaveLength(2);
    const rejected = rows.filter((r) => r.status === 'REJECTED');
    expect(rejected).toHaveLength(2);
    expect(rejected.every((r) => r.rejectionReasons.includes('LIMIT_REACHED'))).toBe(true);
  });

  it('a rejected image never becomes a similarity reference', async () => {
    const ps = await makeSet();
    const [bad, good] = await Promise.all([makeImage(ps.id), makeImage(ps.id)]);
    await commitAnalysis(bad.id, ps.id, { ...ok('00000000000000ff'), reasons: ['BLURRY'] });
    // Same hash as the rejected one: must still be accepted.
    expect(await commitAnalysis(good.id, ps.id, ok('00000000000000ff'))).toBe('ACCEPTED');
  });

  it('reasons from earlier checks are kept and TOO_SIMILAR is added', async () => {
    const ps = await makeSet();
    const [first, second] = await Promise.all([makeImage(ps.id), makeImage(ps.id)]);
    await commitAnalysis(first.id, ps.id, ok('00000000000000ff'));
    await commitAnalysis(second.id, ps.id, { ...ok('00000000000000ff'), reasons: ['BLURRY'] });
    const row = await prisma.image.findUniqueOrThrow({ where: { id: second.id } });
    expect(row.rejectionReasons.sort()).toEqual(['BLURRY', 'TOO_SIMILAR']);
  });

  it('does not resurrect a soft-deleted image, and is idempotent on redelivery', async () => {
    const ps = await makeSet();
    const deleted = await makeImage(ps.id, { deletedAt: new Date() });
    expect(await commitAnalysis(deleted.id, ps.id, ok('1111111111111111'))).toBe('SKIPPED');
    expect((await prisma.image.findUniqueOrThrow({ where: { id: deleted.id } })).status).toBe('PROCESSING');

    const img = await makeImage(ps.id);
    expect(await commitAnalysis(img.id, ps.id, ok('2222222222222222'))).toBe('ACCEPTED');
    expect(await commitAnalysis(img.id, ps.id, ok('2222222222222222'))).toBe('SKIPPED'); // second delivery
  });
});

describe('reconciler', () => {
  it('re-enqueues stale QUEUED images, purges abandoned uploads and soft-deleted rows', async () => {
    const ps = await makeSet();
    const old = new Date(Date.now() - 3 * 3600 * 1000);
    const stale = await makeImage(ps.id, { status: 'QUEUED' });
    await prisma.$executeRaw`UPDATE "Image" SET "updatedAt" = ${old} WHERE id = ${stale.id}::uuid`;
    const abandoned = await makeImage(ps.id, { status: 'PENDING_UPLOAD', createdAt: old });
    const softDeleted = await makeImage(ps.id, { deletedAt: new Date() });

    const res = await reconcile();
    expect(res.requeued).toBeGreaterThanOrEqual(1);
    expect(res.purgedPending).toBeGreaterThanOrEqual(1);
    expect(res.purgedDeleted).toBeGreaterThanOrEqual(1);

    expect(await prisma.image.findUnique({ where: { id: abandoned.id } })).toBeNull();
    expect(await prisma.image.findUnique({ where: { id: softDeleted.id } })).toBeNull();

    // The stale image got a job; sending again is deduplicated by the exclusive queue + singletonKey.
    const jobs = await boss.findJobs('process-image', { key: stale.id });
    expect(jobs.length).toBeGreaterThanOrEqual(1);
    await boss.deleteJob('process-image', jobs.map((j) => j.id));
  });
});
