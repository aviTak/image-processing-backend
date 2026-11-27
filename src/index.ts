import { createApp } from './app.ts';
import { env } from './config/env.ts';
import { prisma } from './db/prisma.ts';
import { errorFields, log } from './lib/logger.ts';
import { destroyHeicPool } from './pipeline/heic.ts';
import { YuNetDetector } from './pipeline/face/yunet.ts';
import { startBoss, stopBoss } from './queue/boss.ts';
import { startWorkers } from './queue/worker.ts';

async function main() {
  const shutdownTasks: Array<() => Promise<void>> = [];

  // pg-boss is needed by every role: the API enqueues jobs, workers consume them.
  await startBoss();
  shutdownTasks.push(stopBoss);

  if (env.ROLE === 'api' || env.ROLE === 'all') {
    const { httpServer, server } = await createApp();
    await new Promise<void>((resolve) => httpServer.listen(env.PORT, resolve));
    log.info('api listening', { port: env.PORT, role: env.ROLE });
    shutdownTasks.unshift(async () => {
      await server.stop();
    });
  }

  if (env.ROLE === 'worker' || env.ROLE === 'all') {
    const detector = new YuNetDetector({ minScore: env.FACE_MIN_CONFIDENCE, nmsIou: 0.3 });
    await startWorkers(detector);
    log.info('workers started', { concurrency: env.WORKER_CONCURRENCY });
    shutdownTasks.push(destroyHeicPool);
  }

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info('shutting down', { signal });
    // Stop taking new work, let in-flight jobs finish (pg-boss graceful stop), then close connections.
    for (const task of shutdownTasks) {
      try {
        await task();
      } catch (err) {
        log.error('shutdown task failed', errorFields(err));
      }
    }
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  log.error('fatal startup error', errorFields(err));
  process.exit(1);
});
