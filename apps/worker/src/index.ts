import crypto from 'node:crypto';
import dotenv from 'dotenv';
import pino from 'pino';
import { connectDatabases, loadConfig, redactConnectionUri } from '@databridge/migration-core';
import { claimNextJob, releaseLease, renewLease } from './queue/job-queue.js';
import { executeJob } from './runner/execute-job.js';

dotenv.config();

async function startWorker(): Promise<void> {
  const config = loadConfig();
  const logger = pino({ level: config.LOG_LEVEL, name: 'databridge-worker' });
  const workerId = `worker-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;

  logger.info(
    {
      workerId,
      mongo: redactConnectionUri(config.MONGO_URI),
      postgres: redactConnectionUri(config.DATABASE_URL)
    },
    'Starting DataBridge worker'
  );

  const conns = await connectDatabases(config.MONGO_URI, config.DATABASE_URL);
  let shuttingDown = false;
  let activeAbort: AbortController | null = null;
  let activeJob: { id: string; ownerToken: string } | null = null;

  const shutdown = async (sig: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ sig, workerId }, 'Graceful shutdown initiated');
    activeAbort?.abort();
    if (activeJob) {
      await releaseLease(conns.pgPool, activeJob.id, activeJob.ownerToken).catch(() => {});
    }
    await conns.close();
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  while (!shuttingDown) {
    try {
      const job = await claimNextJob(conns.pgPool, workerId, config.WORKER_LEASE_MS);
      if (!job) {
        await new Promise((r) => setTimeout(r, config.WORKER_POLL_INTERVAL_MS));
        continue;
      }

      logger.info({ jobId: job.id, mappingId: job.mapping_id, attempt: job.attempt_count }, 'Claimed job');
      activeAbort = new AbortController();
      activeJob = { id: job.id, ownerToken: job.owner_token! };

      const heartbeat = setInterval(() => {
        if (activeJob) {
          void renewLease(conns.pgPool, activeJob.id, activeJob.ownerToken, config.WORKER_LEASE_MS).catch((err) => {
            logger.warn({ err, jobId: job.id }, 'Heartbeat lease renewal failed');
          });
        }
      }, config.WORKER_HEARTBEAT_MS);

      try {
        const targetDb = job.source_db ? conns.mongoClient.db(job.source_db) : conns.mongoDb;
        await executeJob({
          job,
          mongoDb: targetDb,
          pgPool: conns.pgPool,
          logger,
          maxRetries: config.WORKER_MAX_RETRIES,
          signal: activeAbort.signal
        });
      } finally {
        clearInterval(heartbeat);
        activeAbort = null;
        activeJob = null;
      }
    } catch (err) {
      if (!shuttingDown) {
        logger.error({ err }, 'Worker loop error');
        await new Promise((r) => setTimeout(r, config.WORKER_POLL_INTERVAL_MS));
      }
    }
  }
}

startWorker().catch((err) => {
  console.error('Fatal worker startup error:', err);
  process.exitCode = 1;
});
