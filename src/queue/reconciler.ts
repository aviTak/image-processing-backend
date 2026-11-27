import { env } from '../config/env.ts';
import { prisma } from '../db/prisma.ts';
import { errorFields, log } from '../lib/logger.ts';
import { deleteObject, keys } from '../storage/s3.ts';
import { enqueueImage } from './boss.ts';

const BATCH = 100;

/**
 * Periodic self-healing (runs from a pg-boss cron). It only reads our own tables, so it does not
 * depend on pg-boss internals. Railway Buckets have no lifecycle rules, so cleanup lives here too.
 *
 * 1. QUEUED but stale  -> re-enqueue. Covers a crash between "row marked QUEUED" and "job sent".
 *                         Dedupe is guaranteed by the exclusive queue + singletonKey.
 * 2. PENDING_UPLOAD too old (client never called completeUpload) -> delete object + row.
 * 3. Soft-deleted rows -> delete their objects, then the row (retried next tick on failure).
 */
export async function reconcile(): Promise<{ requeued: number; purgedPending: number; purgedDeleted: number }> {
  const requeued = await requeueStale();
  const purgedPending = await purgeAbandonedUploads();
  const purgedDeleted = await purgeSoftDeleted();
  if (requeued || purgedPending || purgedDeleted) {
    log.info('reconciler pass', { requeued, purgedPending, purgedDeleted });
  }
  return { requeued, purgedPending, purgedDeleted };
}

async function requeueStale(): Promise<number> {
  const cutoff = new Date(Date.now() - env.RECONCILE_STALE_QUEUED_SECONDS * 1000);
  const stale = await prisma.image.findMany({
    where: { status: 'QUEUED', deletedAt: null, updatedAt: { lt: cutoff } },
    select: { id: true },
    take: BATCH,
  });
  for (const { id } of stale) await enqueueImage(id);
  return stale.length;
}

async function purgeAbandonedUploads(): Promise<number> {
  const cutoff = new Date(Date.now() - env.PENDING_UPLOAD_TTL_SECONDS * 1000);
  const abandoned = await prisma.image.findMany({
    where: { status: 'PENDING_UPLOAD', createdAt: { lt: cutoff } },
    select: { id: true, originalKey: true },
    take: BATCH,
  });
  let purged = 0;
  for (const img of abandoned) {
    try {
      await deleteObject(img.originalKey);
      await prisma.image.delete({ where: { id: img.id } });
      purged++;
    } catch (err) {
      log.warn('could not purge abandoned upload', { imageId: img.id, ...errorFields(err) });
    }
  }
  return purged;
}

async function purgeSoftDeleted(): Promise<number> {
  const rows = await prisma.image.findMany({
    where: { deletedAt: { not: null } },
    select: { id: true, originalKey: true, processedKey: true, thumbnailKey: true, photoSetId: true },
    take: BATCH,
  });
  let purged = 0;
  for (const img of rows) {
    try {
      // processed/thumbnail keys are deterministic, so an in-flight worker that wrote them after
      // the row was marked deleted is cleaned up too.
      const candidates = new Set<string>([
        img.originalKey,
        keys.processed(img.photoSetId, img.id, 'jpg'),
        keys.processed(img.photoSetId, img.id, 'png'),
        keys.thumbnail(img.photoSetId, img.id),
        ...(img.processedKey ? [img.processedKey] : []),
        ...(img.thumbnailKey ? [img.thumbnailKey] : []),
      ]);
      await Promise.all([...candidates].map((k) => deleteObject(k)));
      await prisma.image.delete({ where: { id: img.id } });
      purged++;
    } catch (err) {
      log.warn('could not purge deleted image', { imageId: img.id, ...errorFields(err) });
    }
  }
  return purged;
}
