import type { RejectionReason } from '@prisma/client';
import { env } from '../config/env.ts';
import { prisma } from '../db/prisma.ts';
import { log } from '../lib/logger.ts';
import { analyzeImage, type Analysis } from './analyze.ts';
import type { FaceDetector } from './face/detector.ts';
import { isTooSimilar } from './rules.ts';

/**
 * Processes one image. Delivery is at-least-once, so every step is idempotent:
 * the claim only succeeds for QUEUED (first delivery) or PROCESSING (redelivery after a crash)
 * rows that are not soft-deleted, and the final write is conditional on the same.
 */
export async function processImage(imageId: string, detector: FaceDetector): Promise<void> {
  const claimed = await prisma.image.updateMany({
    where: { id: imageId, status: { in: ['QUEUED', 'PROCESSING'] }, deletedAt: null },
    data: { status: 'PROCESSING', attemptCount: { increment: 1 } },
  });
  if (claimed.count === 0) {
    log.info('image not claimable (already processed or deleted)', { imageId });
    return;
  }

  const image = await prisma.image.findUniqueOrThrow({ where: { id: imageId } });
  const t0 = performance.now();
  const analysis = await analyzeImage(
    { imageId, photoSetId: image.photoSetId, originalKey: image.originalKey },
    detector,
  );
  const status = await commitAnalysis(imageId, image.photoSetId, analysis);
  log.info('image processed', {
    imageId,
    status,
    reasons: analysis.reasons,
    ms: Math.round(performance.now() - t0),
  });
}

/**
 * Final decision under a per-PhotoSet advisory lock. The heavy work happened outside the lock;
 * only this short transaction is serialized, so "first image to finish validation wins" for both
 * the similarity rule and the accepted-count cap (no race between concurrent workers).
 */
export async function commitAnalysis(imageId: string, photoSetId: string, a: Analysis): Promise<string> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${photoSetId}))`;

    const image = await tx.image.findFirst({ where: { id: imageId, deletedAt: null, status: 'PROCESSING' } });
    if (!image) return 'SKIPPED';
    const photoSet = await tx.photoSet.findUniqueOrThrow({ where: { id: photoSetId } });

    const reasons: RejectionReason[] = [...a.reasons];
    const accepted = await tx.image.findMany({
      where: { photoSetId, status: 'ACCEPTED', deletedAt: null, id: { not: imageId } },
      select: { sha256: true, phash: true },
    });

    if ((a.sha256 || a.phash) && isTooSimilar({ sha256: a.sha256 ?? null, phash: a.phash ?? null }, accepted, env.PHASH_MAX_DISTANCE)) {
      reasons.push('TOO_SIMILAR');
    }
    if (reasons.length === 0 && accepted.length >= photoSet.maxAccepted) {
      reasons.push('LIMIT_REACHED');
    }

    const status = reasons.length === 0 ? 'ACCEPTED' : 'REJECTED';
    await tx.image.update({
      where: { id: imageId },
      data: {
        status,
        rejectionReasons: reasons,
        failureMessage: null,
        processedAt: new Date(),
        detectedMime: a.detectedMime,
        sizeBytes: a.sizeBytes,
        width: a.width,
        height: a.height,
        processedKey: a.processedKey,
        thumbnailKey: a.thumbnailKey,
        sha256: a.sha256,
        phash: a.phash,
        blurScore: a.blurScore,
        faceCount: a.faceCount,
        faceHeightRatio: a.faceHeightRatio,
      },
    });
    return status;
  });
}

/** Infrastructure failure after retries: distinct from a validation REJECTED. */
export async function markFailed(imageId: string, message: string): Promise<void> {
  await prisma.image.updateMany({
    where: { id: imageId, status: { in: ['QUEUED', 'PROCESSING'] }, deletedAt: null },
    data: { status: 'FAILED', failureMessage: message.slice(0, 500) },
  });
}
