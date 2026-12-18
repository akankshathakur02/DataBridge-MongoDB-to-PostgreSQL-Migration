import crypto from 'node:crypto';
import type { Pool } from 'pg';
import type { JobStatus, MigrationJobRecord } from '@databridge/shared';

export async function claimNextJob(
  pg: Pool,
  workerId: string,
  leaseMs: number
): Promise<MigrationJobRecord | null> {
  const ownerToken = crypto.randomUUID();
  const client = await pg.connect();

  try {
    await client.query('BEGIN');

    // Claim either a queued job or an expired-lease running job,
    // while serializing jobs for the same mapping_id so two workers don't collide.
    const candidate = await client.query<{ id: string }>(
      `SELECT j.id
       FROM ops.migration_jobs j
       WHERE (
         j.status = 'queued'
         OR (j.status = 'running' AND j.lease_expires_at < NOW())
       )
       AND NOT EXISTS (
         SELECT 1 FROM ops.migration_jobs active
         WHERE active.mapping_id = j.mapping_id
           AND active.id <> j.id
           AND active.status IN ('running', 'cancel_requested')
           AND active.lease_expires_at >= NOW()
       )
       ORDER BY j.created_at ASC
       FOR UPDATE SKIP LOCKED
       LIMIT 1`
    );

    if (candidate.rows.length === 0) {
      await client.query('COMMIT');
      return null;
    }

    const jobId = candidate.rows[0]!.id;
    const updated = await client.query<MigrationJobRecord>(
      `UPDATE ops.migration_jobs
       SET status = 'running',
           worker_id = $2,
           owner_token = $3,
           lease_expires_at = NOW() + ($4::integer * INTERVAL '1 millisecond'),
           heartbeat_at = NOW(),
           attempt_count = attempt_count + 1,
           started_at = COALESCE(started_at, NOW())
       WHERE id = $1
       RETURNING *`,
      [jobId, workerId, ownerToken, leaseMs]
    );

    await client.query('COMMIT');
    return updated.rows[0] ?? null;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function renewLease(
  pg: Pool,
  jobId: string,
  ownerToken: string,
  leaseMs: number
): Promise<boolean> {
  const res = await pg.query(
    `UPDATE ops.migration_jobs
     SET lease_expires_at = NOW() + ($3::integer * INTERVAL '1 millisecond'),
         heartbeat_at = NOW()
     WHERE id = $1 AND owner_token = $2 AND status IN ('running', 'cancel_requested')`,
    [jobId, ownerToken, leaseMs]
  );
  return (res.rowCount ?? 0) > 0;
}

export async function releaseLease(
  pg: Pool,
  jobId: string,
  ownerToken: string
): Promise<void> {
  await pg.query(
    `UPDATE ops.migration_jobs
     SET lease_expires_at = NOW() - INTERVAL '1 second'
     WHERE id = $1 AND owner_token = $2 AND status = 'running'`,
    [jobId, ownerToken]
  );
}

export async function isCancelRequested(pg: Pool, jobId: string): Promise<boolean> {
  const res = await pg.query<{ status: string }>(
    `SELECT status FROM ops.migration_jobs WHERE id = $1`,
    [jobId]
  );
  return res.rows[0]?.status === 'cancel_requested';
}

export async function markJobFinished(
  pg: Pool,
  jobId: string,
  ownerToken: string,
  status: Extract<JobStatus, 'completed' | 'completed_with_rejections' | 'failed' | 'canceled'>,
  errorMessage?: string | null
): Promise<void> {
  await pg.query(
    `UPDATE ops.migration_jobs
     SET status = $3,
         error_message = $4,
         finished_at = NOW(),
         lease_expires_at = NULL
     WHERE id = $1 AND owner_token = $2`,
    [jobId, ownerToken, status, errorMessage ?? null]
  );
}
