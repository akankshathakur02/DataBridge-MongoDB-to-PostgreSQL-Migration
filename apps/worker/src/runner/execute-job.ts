import type { Db } from 'mongodb';
import type { Pool } from 'pg';
import type { Logger } from 'pino';
import type { MigrationJobRecord } from '@databridge/shared';
import {
  captureUpperBoundId,
  countCollectionDocs,
  getCheckpoint,
  isRetryableDbError,
  processAndLoadBatch,
  reconcileCollection,
  streamCollectionBatches,
  validateAndNormalizeMapping
} from '@databridge/migration-core';
import { isCancelRequested, markJobFinished } from '../queue/job-queue.js';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface ExecuteJobOptions {
  job: MigrationJobRecord;
  mongoDb: Db;
  pgPool: Pool;
  logger: Logger;
  maxRetries: number;
  signal?: AbortSignal;
  beforeCommitHook?: (collectionName: string, batchIndex: number) => Promise<void>;
}

export async function executeJob(opts: ExecuteJobOptions): Promise<void> {
  const { job, mongoDb, pgPool, logger, maxRetries, signal, beforeCommitHook } = opts;
  const ownerToken = job.owner_token!;
  const { mapping, orderedCollections, mappingHash } = validateAndNormalizeMapping(job.mapping_snapshot);

  if (mappingHash !== job.mapping_hash) {
    await markJobFinished(pgPool, job.id, ownerToken, 'failed', 'Mapping hash mismatch');
    return;
  }

  try {
    // 1. Preflight: count source docs and ensure job_steps exist
    let totalSourceDocs = 0;
    const collectionCounts = new Map<string, number>();
    for (let i = 0; i < orderedCollections.length; i++) {
      const col = orderedCollections[i]!;
      const count = await countCollectionDocs(mongoDb, col.sourceCollection);
      collectionCounts.set(col.sourceCollection, count);
      totalSourceDocs += count;

      await pgPool.query(
        `INSERT INTO ops.job_steps (
           job_id, collection_name, target_table, step_order, status, source_count
         ) VALUES ($1, $2, $3, $4, 'pending', $5)
         ON CONFLICT (job_id, collection_name)
         DO UPDATE SET source_count = EXCLUDED.source_count`,
        [job.id, col.sourceCollection, `${col.targetSchema}.${col.targetTable}`, i + 1, count]
      );
    }

    await pgPool.query(
      `UPDATE ops.migration_jobs SET total_source_docs = $2 WHERE id = $1 AND owner_token = $3`,
      [job.id, totalSourceDocs, ownerToken]
    );

    // 2. Process each collection in topological order
    for (const col of orderedCollections) {
      if (signal?.aborted || (await isCancelRequested(pgPool, job.id))) {
        await pgPool.query(
          `UPDATE ops.job_steps SET status = 'canceled' WHERE job_id = $1 AND status IN ('pending', 'running')`,
          [job.id]
        );
        await markJobFinished(pgPool, job.id, ownerToken, 'canceled', 'Canceled at collection boundary');
        return;
      }

      // Check if step already completed (e.g. on resume)
      const stepRes = await pgPool.query<{ status: string }>(
        `SELECT status FROM ops.job_steps WHERE job_id = $1 AND collection_name = $2`,
        [job.id, col.sourceCollection]
      );
      if (stepRes.rows[0]?.status === 'completed') {
        logger.info({ jobId: job.id, collection: col.sourceCollection }, 'Skipping already completed step');
        continue;
      }

      await pgPool.query(
        `UPDATE ops.job_steps
         SET status = 'running', started_at = COALESCE(started_at, NOW()), error_message = NULL
         WHERE job_id = $1 AND collection_name = $2`,
        [job.id, col.sourceCollection]
      );

      const checkpoint = await getCheckpoint(
        pgPool,
        job.id,
        mapping.sourceSystem,
        col.sourceCollection,
        mappingHash
      );

      const upperBoundId = await captureUpperBoundId(mongoDb, col.sourceCollection);
      let batchIndex = checkpoint ? checkpoint.lastBatchIndex + 1 : 0;

      try {
        for await (const docs of streamCollectionBatches(mongoDb, col, {
          batchSize: job.batch_size,
          afterId: checkpoint?.lastCommittedKey ?? null,
          upperBoundId,
          signal
        })) {
          if (signal?.aborted || (await isCancelRequested(pgPool, job.id))) {
            await pgPool.query(
              `UPDATE ops.job_steps SET status = 'canceled' WHERE job_id = $1 AND collection_name = $2`,
              [job.id, col.sourceCollection]
            );
            await markJobFinished(pgPool, job.id, ownerToken, 'canceled', 'Canceled at batch boundary');
            return;
          }

          let attempt = 0;
          while (true) {
            const client = await pgPool.connect();
            try {
              await client.query('BEGIN');
              await processAndLoadBatch(client, {
                jobId: job.id,
                ownerToken,
                sourceSystem: mapping.sourceSystem,
                mappingHash,
                collectionMapping: col,
                batchIndex,
                docs,
                validationMode: job.validation_mode,
                upperBoundKey: upperBoundId ? upperBoundId.toHexString() : null,
                beforeCommitHook: beforeCommitHook
                  ? () => beforeCommitHook(col.sourceCollection, batchIndex)
                  : undefined
              });
              await client.query('COMMIT');
              break;
            } catch (err) {
              await client.query('ROLLBACK').catch(() => {});
              if (isRetryableDbError(err) && attempt < maxRetries) {
                attempt++;
                const jitter = Math.floor(Math.random() * 200);
                const delayMs = Math.min(5000, 250 * 2 ** (attempt - 1) + jitter);
                logger.warn(
                  { jobId: job.id, collection: col.sourceCollection, batchIndex, attempt, delayMs, err },
                  'Retryable batch error; rolling back and retrying'
                );
                await sleep(delayMs);
                continue;
              }

              // Record rolled_back/failed batch attempt
              await pgPool
                .query(
                  `INSERT INTO ops.batch_results (
                     job_id, collection_name, batch_index, docs_scanned, status, error_message
                   ) VALUES ($1, $2, $3, $4, 'rolled_back', $5)`,
                  [
                    job.id,
                    col.sourceCollection,
                    batchIndex,
                    docs.length,
                    err instanceof Error ? err.message : String(err)
                  ]
                )
                .catch(() => {});
              throw err;
            } finally {
              client.release();
            }
          }

          batchIndex++;
        }

        if (signal?.aborted) {
          return;
        }

        await pgPool.query(
          `UPDATE ops.job_steps SET status = 'completed', finished_at = NOW()
           WHERE job_id = $1 AND collection_name = $2`,
          [job.id, col.sourceCollection]
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await pgPool.query(
          `UPDATE ops.job_steps SET status = 'failed', finished_at = NOW(), error_message = $3
           WHERE job_id = $1 AND collection_name = $2`,
          [job.id, col.sourceCollection, msg]
        );
        throw err;
      }
    }

    // 3. Reconcile all collections
    let allReconPassed = true;
    for (const col of orderedCollections) {
      const stepTotals = await pgPool.query<{
        docs_scanned: string;
        docs_inserted: string;
        docs_updated: string;
        docs_unchanged: string;
        docs_rejected: string;
      }>(
        `SELECT docs_scanned, docs_inserted, docs_updated, docs_unchanged, docs_rejected
         FROM ops.job_steps WHERE job_id = $1 AND collection_name = $2`,
        [job.id, col.sourceCollection]
      );
      const s = stepTotals.rows[0]!;
      const recon = await reconcileCollection({
        mongoDb,
        pgPool,
        jobId: job.id,
        collectionMapping: col,
        stepStats: {
          docsScanned: Number(s.docs_scanned),
          docsInserted: Number(s.docs_inserted),
          docsUpdated: Number(s.docs_updated),
          docsUnchanged: Number(s.docs_unchanged),
          docsRejected: Number(s.docs_rejected)
        }
      });
      if (recon.status !== 'passed') {
        allReconPassed = false;
        logger.error({ jobId: job.id, collection: col.sourceCollection, mismatches: recon.mismatches }, 'Reconciliation failed');
      }
    }

    if (!allReconPassed) {
      await markJobFinished(
        pgPool,
        job.id,
        ownerToken,
        'failed',
        'Post-migration reconciliation detected mismatches; see reconciliation report.'
      );
      return;
    }

    const finalJobRes = await pgPool.query<{ docs_rejected: string }>(
      `SELECT docs_rejected FROM ops.migration_jobs WHERE id = $1`,
      [job.id]
    );
    const totalRejected = Number(finalJobRes.rows[0]?.docs_rejected ?? 0);
    const finalStatus = totalRejected > 0 ? 'completed_with_rejections' : 'completed';
    await markJobFinished(pgPool, job.id, ownerToken, finalStatus, null);
    logger.info({ jobId: job.id, status: finalStatus, totalRejected }, 'Job finished');
  } catch (err) {
    if (signal?.aborted) {
      logger.warn({ jobId: job.id }, 'Job interrupted by worker shutdown');
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    logger.error({ jobId: job.id, err }, 'Job execution failed');
    await markJobFinished(pgPool, job.id, ownerToken, 'failed', msg);
  }
}
