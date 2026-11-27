import { env } from '../config/env.ts';
import { errorFields, log } from '../lib/logger.ts';
import type { FaceDetector } from '../pipeline/face/detector.ts';
import { markFailed, processImage } from '../pipeline/process.ts';
import { boss, QUEUES, type ProcessImageJob } from './boss.ts';
import { reconcile } from './reconciler.ts';

export async function startWorkers(detector: FaceDetector): Promise<void> {
  await boss.work<ProcessImageJob, void, { localConcurrency: number; includeMetadata: true }>(
    QUEUES.processImage,
    { localConcurrency: env.WORKER_CONCURRENCY, includeMetadata: true },
    async ([job]) => {
      if (!job) return;
      const { imageId } = job.data;
      try {
        await processImage(imageId, detector);
      } catch (err) {
        log.error('processing attempt failed', { imageId, attempt: job.retryCount, ...errorFields(err) });
        // On the last attempt record FAILED right away (the DLQ worker below is the backstop for
        // jobs that never reach this catch, e.g. a crash or an expiry).
        if (job.retryCount >= job.retryLimit) {
          await markFailed(imageId, err instanceof Error ? err.message : 'Processing failed');
        }
        throw err; // lets pg-boss retry with backoff, then dead-letter
      }
    },
  );

  // Dead-letter handler: a job that exhausted its retries or expired never touches Image.status by
  // itself, so translate it into the FAILED state (idempotent).
  await boss.work<ProcessImageJob>(QUEUES.processImageDlq, async ([job]) => {
    if (!job) return;
    await markFailed(job.data.imageId, 'Processing failed after several attempts');
  });

  // Reconciler on a 1-minute cron.
  await boss.work(QUEUES.maintenance, async () => {
    try {
      await reconcile();
    } catch (err) {
      log.error('reconciler failed', errorFields(err));
      throw err;
    }
  });
  await boss.schedule(QUEUES.maintenance, '* * * * *');
}
