import { PgBoss } from 'pg-boss';
import { env } from '../config/env.ts';
import { errorFields, log } from '../lib/logger.ts';

export const QUEUES = {
  processImage: 'process-image',
  processImageDlq: 'process-image-dlq',
  maintenance: 'maintenance',
} as const;

export interface ProcessImageJob {
  imageId: string;
}

export const boss = new PgBoss({
  connectionString: env.DATABASE_URL,
  application_name: 'image-processing',
  max: 5,
});

boss.on('error', (err) => log.error('pg-boss error', errorFields(err)));

/**
 * Starts pg-boss and (idempotently) declares the queues.
 * `exclusive` policy + singletonKey = imageId guarantees at most one queued-or-active job per image,
 * which is what makes enqueueing from the API and from the reconciler safe to repeat.
 */
export async function startBoss(): Promise<void> {
  await boss.start();
  await boss.createQueue(QUEUES.processImageDlq);
  const processOptions = {
    retryLimit: env.JOB_RETRY_LIMIT,
    retryDelay: 5,
    retryBackoff: true,
    expireInSeconds: env.JOB_EXPIRE_SECONDS,
  };
  await boss.createQueue(QUEUES.processImage, {
    policy: 'exclusive',
    deadLetter: QUEUES.processImageDlq,
    ...processOptions,
  });
  // createQueue does not change an existing queue, so keep tunable settings in sync with env.
  await boss.updateQueue(QUEUES.processImage, processOptions);
  await boss.createQueue(QUEUES.maintenance, { policy: 'exclusive', expireInSeconds: 120 });
}

/** Safe to call repeatedly for the same image (deduplicated by the queue). */
export async function enqueueImage(imageId: string): Promise<void> {
  await boss.send(QUEUES.processImage, { imageId } satisfies ProcessImageJob, { singletonKey: imageId });
}

export async function stopBoss(): Promise<void> {
  await boss.stop({ graceful: true, timeout: 20_000 });
}
