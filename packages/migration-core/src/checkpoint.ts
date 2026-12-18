import type { Pool, PoolClient } from 'pg';
import { JobStateError } from './errors.js';

export interface CheckpointData {
  lastCommittedKey: string;
  lastBatchIndex: number;
  upperBoundKey: string | null;
}

export async function getCheckpoint(
  pg: Pool | PoolClient,
  jobId: string,
  sourceSystem: string,
  collectionName: string,
  mappingHash: string
): Promise<CheckpointData | null> {
  const res = await pg.query<{
    last_committed_key: string;
    last_batch_index: number;
    upper_bound_key: string | null;
  }>(
    `SELECT last_committed_key, last_batch_index, upper_bound_key
     FROM ops.checkpoints
     WHERE job_id = $1 AND source_system = $2 AND collection_name = $3`,
    [jobId, sourceSystem, collectionName]
  );

  if (res.rows.length === 0) return null;

  // Verify mapping_hash matches
  const hashCheck = await pg.query<{ mapping_hash: string }>(
    `SELECT mapping_hash
     FROM ops.checkpoints
     WHERE job_id = $1 AND source_system = $2 AND collection_name = $3`,
    [jobId, sourceSystem, collectionName]
  );
  if (hashCheck.rows[0]?.mapping_hash !== mappingHash) {
    throw new JobStateError(
      `Mapping hash mismatch on resume for collection "${collectionName}". Mapping changes are disallowed on resume.`
    );
  }

  const row = res.rows[0]!;
  return {
    lastCommittedKey: row.last_committed_key,
    lastBatchIndex: row.last_batch_index,
    upperBoundKey: row.upper_bound_key
  };
}

export async function upsertCheckpoint(
  client: PoolClient,
  params: {
    jobId: string;
    sourceSystem: string;
    collectionName: string;
    mappingHash: string;
    lastCommittedKey: string;
    lastBatchIndex: number;
    upperBoundKey: string | null;
  }
): Promise<void> {
  await client.query(
    `INSERT INTO ops.checkpoints (
       job_id, source_system, collection_name, mapping_hash,
       last_committed_key, last_batch_index, upper_bound_key, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
     ON CONFLICT (job_id, source_system, collection_name, mapping_hash)
     DO UPDATE SET
       last_committed_key = EXCLUDED.last_committed_key,
       last_batch_index = EXCLUDED.last_batch_index,
       upper_bound_key = EXCLUDED.upper_bound_key,
       updated_at = NOW()`,
    [
      params.jobId,
      params.sourceSystem,
      params.collectionName,
      params.mappingHash,
      params.lastCommittedKey,
      params.lastBatchIndex,
      params.upperBoundKey
    ]
  );
}
