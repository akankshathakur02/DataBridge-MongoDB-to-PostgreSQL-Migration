import crypto from 'node:crypto';
import type { Db } from 'mongodb';
import type { Pool } from 'pg';
import type {
  BatchResultRecord,
  CreateJobRequest,
  DryRunCollectionPreview,
  DryRunResult,
  JobStepRecord,
  MigrationJobRecord,
  MigrationMapping,
  ReconciliationResultRecord,
  RejectedRecord
} from '@databridge/shared';
import {
  countCollectionDocs,
  DataBridgeError,
  DocumentValidationError,
  generateDdlPreview,
  JobStateError,
  loadPredefinedMappings,
  sampleCollectionDocs,
  transformDocument,
  validateAndNormalizeMapping,
  validateTransformedDocument
} from '@databridge/migration-core';

const ALLOWED_JOB_SORT_COLUMNS = new Map<string, string>([
  ['created_at', 'created_at'],
  ['started_at', 'started_at'],
  ['finished_at', 'finished_at'],
  ['status', 'status'],
  ['docs_scanned', 'docs_scanned']
]);

export class MigrationService {
  constructor(
    private readonly deps: {
      pgPool: Pool;
      mongoDb: Db;
      configsDir: string;
    }
  ) {}

  async listMappings() {
    const items = await loadPredefinedMappings(this.deps.configsDir);
    return items.map((i) => ({
      id: i.mapping.id,
      name: i.mapping.name,
      version: i.mapping.version,
      description: i.mapping.description ?? '',
      mappingHash: i.mappingHash,
      executionOrder: i.orderedCollections.map((c) => c.sourceCollection),
      collectionCount: i.mapping.collections.length
    }));
  }

  async getMapping(mappingId: string) {
    const items = await loadPredefinedMappings(this.deps.configsDir);
    const found = items.find((i) => i.mapping.id === mappingId);
    if (!found) {
      throw new DataBridgeError('NOT_FOUND', `Mapping "${mappingId}" not found`, { statusCode: 404 });
    }
    return {
      mapping: found.mapping,
      mappingHash: found.mappingHash,
      executionOrder: found.orderedCollections.map((c) => c.sourceCollection)
    };
  }

  validatePlan(rawMapping: unknown) {
    const { mapping, orderedCollections, mappingHash } = validateAndNormalizeMapping(rawMapping);
    return {
      valid: true,
      mappingId: mapping.id,
      mappingHash,
      executionOrder: orderedCollections.map((c) => c.sourceCollection),
      ddlPreviews: orderedCollections.map((c) => ({
        collection: c.sourceCollection,
        targetTable: `${c.targetSchema}.${c.targetTable}`,
        ddl: generateDdlPreview(c)
      }))
    };
  }

  async dryRunPlan(
    mappingId: string,
    sampleSize = 10,
    validationMode: 'strict' | 'lenient' = 'lenient'
  ): Promise<DryRunResult> {
    const { mapping, mappingHash } = await this.getMapping(mappingId);
    const { orderedCollections } = validateAndNormalizeMapping(mapping);

    const previews: DryRunCollectionPreview[] = [];
    const warnings: string[] = [];
    let isValid = true;

    for (let i = 0; i < orderedCollections.length; i++) {
      const col = orderedCollections[i]!;
      const sourceCount = await countCollectionDocs(this.deps.mongoDb, col.sourceCollection);
      const samples = await sampleCollectionDocs(this.deps.mongoDb, col, sampleSize);

      let validSampleCount = 0;
      let rejectedSampleCount = 0;
      const sampleErrors: Array<{ sourceId: string; reason: string }> = [];

      for (const doc of samples) {
        const sid = doc._id ? String(doc._id) : 'unknown';
        try {
          const transformed = transformDocument(doc, col);
          validateTransformedDocument(transformed, col);
          validSampleCount++;
        } catch (err) {
          rejectedSampleCount++;
          if (err instanceof DocumentValidationError) {
            sampleErrors.push({ sourceId: sid, reason: `${err.reasonCode}: ${err.message}` });
          } else {
            sampleErrors.push({ sourceId: sid, reason: String(err) });
          }
        }
      }

      if (validationMode === 'strict' && rejectedSampleCount > 0) {
        isValid = false;
      }
      if (sourceCount === 0) {
        warnings.push(`Source collection "${col.sourceCollection}" is currently empty.`);
      }

      previews.push({
        collection: col.sourceCollection,
        targetTable: `${col.targetSchema}.${col.targetTable}`,
        dependencyOrder: i + 1,
        sourceCount,
        sampledCount: samples.length,
        validSampleCount,
        rejectedSampleCount,
        sampleErrors,
        ddlPreview: generateDdlPreview(col)
      });
    }

    return {
      mappingId: mapping.id,
      mappingHash,
      executionOrder: orderedCollections.map((c) => c.sourceCollection),
      isValid,
      collections: previews,
      warnings
    };
  }

  async createJob(
    req: CreateJobRequest,
    idempotencyKey?: string
  ): Promise<{ job: MigrationJobRecord; created: boolean }> {
    const key = idempotencyKey?.trim() || crypto.randomUUID();
    const existing = await this.deps.pgPool.query<MigrationJobRecord>(
      `SELECT * FROM ops.migration_jobs WHERE idempotency_key = $1`,
      [key]
    );
    if (existing.rows.length > 0) {
      return { job: existing.rows[0]!, created: false };
    }

    const { mapping, mappingHash } = await this.getMapping(req.mappingId);
    const sourceDb = req.sourceDatabase || this.deps.mongoDb.databaseName;

    const inserted = await this.deps.pgPool.query<MigrationJobRecord>(
      `INSERT INTO ops.migration_jobs (
         idempotency_key, mapping_id, mapping_version, mapping_hash, mapping_snapshot,
         mode, validation_mode, batch_size, status, source_db
       )
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, 'queued', $9)
       RETURNING *`,
      [
        key,
        mapping.id,
        mapping.version,
        mappingHash,
        JSON.stringify(mapping),
        req.mode,
        req.validationMode,
        req.batchSize,
        sourceDb
      ]
    );

    return { job: inserted.rows[0]!, created: true };
  }

  async listJobs(params: {
    limit?: number;
    offset?: number;
    status?: string;
    sortBy?: string;
    sortDir?: 'asc' | 'desc';
  }) {
    const limit = Math.min(100, Math.max(1, params.limit ?? 20));
    const offset = Math.max(0, params.offset ?? 0);
    const sortCol = ALLOWED_JOB_SORT_COLUMNS.get(params.sortBy ?? 'created_at') ?? 'created_at';
    const sortDir = params.sortDir === 'asc' ? 'ASC' : 'DESC';

    const whereClauses: string[] = [];
    const values: unknown[] = [];
    if (params.status) {
      values.push(params.status);
      whereClauses.push(`status = $${values.length}`);
    }
    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    const countRes = await this.deps.pgPool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM ops.migration_jobs ${whereSql}`,
      values
    );
    const total = Number(countRes.rows[0]?.cnt ?? 0);

    values.push(limit, offset);
    const rowsRes = await this.deps.pgPool.query<MigrationJobRecord>(
      `SELECT * FROM ops.migration_jobs
       ${whereSql}
       ORDER BY ${sortCol} ${sortDir}
       LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values
    );

    return { items: rowsRes.rows, total, limit, offset };
  }

  async getJob(jobId: string): Promise<MigrationJobRecord> {
    const res = await this.deps.pgPool.query<MigrationJobRecord>(
      `SELECT * FROM ops.migration_jobs WHERE id = $1`,
      [jobId]
    );
    if (res.rows.length === 0) {
      throw new DataBridgeError('NOT_FOUND', `Job "${jobId}" not found`, { statusCode: 404 });
    }
    return res.rows[0]!;
  }

  async getJobSteps(jobId: string): Promise<JobStepRecord[]> {
    await this.getJob(jobId);
    const res = await this.deps.pgPool.query<JobStepRecord>(
      `SELECT * FROM ops.job_steps WHERE job_id = $1 ORDER BY step_order ASC`,
      [jobId]
    );
    return res.rows;
  }

  async getJobBatches(jobId: string, limit = 100, offset = 0): Promise<BatchResultRecord[]> {
    await this.getJob(jobId);
    const res = await this.deps.pgPool.query<BatchResultRecord>(
      `SELECT * FROM ops.batch_results WHERE job_id = $1 ORDER BY created_at ASC, batch_index ASC LIMIT $2 OFFSET $3`,
      [jobId, Math.min(500, limit), Math.max(0, offset)]
    );
    return res.rows;
  }

  async getJobRejects(jobId: string, limit = 100, offset = 0): Promise<RejectedRecord[]> {
    await this.getJob(jobId);
    const res = await this.deps.pgPool.query<RejectedRecord>(
      `SELECT * FROM ops.rejected_records WHERE job_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
      [jobId, Math.min(500, limit), Math.max(0, offset)]
    );
    return res.rows;
  }

  async getJobReconciliation(jobId: string): Promise<ReconciliationResultRecord[]> {
    await this.getJob(jobId);
    const res = await this.deps.pgPool.query<ReconciliationResultRecord>(
      `SELECT * FROM ops.reconciliation_results WHERE job_id = $1 ORDER BY collection_name ASC`,
      [jobId]
    );
    return res.rows;
  }

  async getJobReport(jobId: string) {
    const job = await this.getJob(jobId);
    const [steps, reconciliation, rejects] = await Promise.all([
      this.getJobSteps(jobId),
      this.getJobReconciliation(jobId),
      this.getJobRejects(jobId, 50, 0)
    ]);

    const durationMs =
      job.started_at && job.finished_at
        ? new Date(job.finished_at).getTime() - new Date(job.started_at).getTime()
        : null;
    const throughputDocsPerSec =
      durationMs && durationMs > 0
        ? Number(((Number(job.docs_scanned) * 1000) / durationMs).toFixed(2))
        : null;

    return {
      job: {
        id: job.id,
        mappingId: job.mapping_id,
        mappingVersion: job.mapping_version,
        mappingHash: job.mapping_hash,
        mode: job.mode,
        validationMode: job.validation_mode,
        batchSize: job.batch_size,
        status: job.status,
        totalSourceDocs: job.total_source_docs !== null ? Number(job.total_source_docs) : null,
        docsScanned: Number(job.docs_scanned),
        docsInserted: Number(job.docs_inserted),
        docsUpdated: Number(job.docs_updated),
        docsUnchanged: Number(job.docs_unchanged),
        docsRejected: Number(job.docs_rejected),
        durationMs,
        throughputDocsPerSec,
        errorMessage: job.error_message,
        createdAt: job.created_at,
        startedAt: job.started_at,
        finishedAt: job.finished_at
      },
      steps,
      reconciliation,
      sampleRejects: rejects
    };
  }

  async cancelJob(jobId: string): Promise<MigrationJobRecord> {
    const job = await this.getJob(jobId);
    if (job.status === 'queued') {
      const res = await this.deps.pgPool.query<MigrationJobRecord>(
        `UPDATE ops.migration_jobs SET status = 'canceled', finished_at = NOW() WHERE id = $1 AND status = 'queued' RETURNING *`,
        [jobId]
      );
      if (res.rows[0]) return res.rows[0];
    }
    if (job.status === 'running') {
      const res = await this.deps.pgPool.query<MigrationJobRecord>(
        `UPDATE ops.migration_jobs SET status = 'cancel_requested' WHERE id = $1 AND status = 'running' RETURNING *`,
        [jobId]
      );
      if (res.rows[0]) return res.rows[0];
    }
    throw new JobStateError(`Cannot cancel job in state "${job.status}"`);
  }

  async resumeJob(jobId: string): Promise<MigrationJobRecord> {
    const job = await this.getJob(jobId);
    if (job.status !== 'failed' && job.status !== 'canceled') {
      throw new JobStateError(`Only failed or canceled jobs can be resumed (current: "${job.status}")`);
    }

    // Verify mapping hash matches current mapping snapshot
    const snapshot = job.mapping_snapshot as MigrationMapping;
    const { mappingHash } = validateAndNormalizeMapping(snapshot);
    if (mappingHash !== job.mapping_hash) {
      throw new JobStateError('Mapping hash mismatch; cannot resume job with altered mapping');
    }

    const res = await this.deps.pgPool.query<MigrationJobRecord>(
      `UPDATE ops.migration_jobs
       SET status = 'queued',
           mode = 'resume',
           error_message = NULL,
           finished_at = NULL,
           owner_token = NULL,
           lease_expires_at = NULL
       WHERE id = $1 AND status IN ('failed', 'canceled')
       RETURNING *`,
      [jobId]
    );
    if (!res.rows[0]) {
      throw new JobStateError(`Failed to transition job "${jobId}" to queued`);
    }
    return res.rows[0];
  }
}
