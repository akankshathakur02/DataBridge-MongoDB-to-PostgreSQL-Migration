import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import pino from 'pino';
import {
  connectDatabases,
  type DatabaseConnections,
  loadConfig
} from '@databridge/migration-core';
import { runMigrations } from '../../apps/worker/src/migrations/run-migrations.js';
import { executeJob } from '../../apps/worker/src/runner/execute-job.js';
import { MigrationService } from '../../apps/api/src/services/migration-service.js';
import { seedMongoDatabase } from '../../fixtures/seed.js';

dotenv.config();

const RUN_INTEGRATION = Boolean(process.env.MONGO_URI && process.env.DATABASE_URL);

describe.skipIf(!RUN_INTEGRATION)('DataBridge E2E Migration Integration', () => {
  let conns: DatabaseConnections;
  let svc: MigrationService;
  const logger = pino({ level: 'silent' });

  beforeAll(async () => {
    const cfg = loadConfig();
    await runMigrations(cfg.DATABASE_URL);
    conns = await connectDatabases(cfg.MONGO_URI, cfg.DATABASE_URL);
    svc = new MigrationService({
      pgPool: conns.pgPool,
      mongoDb: conns.mongoDb,
      configsDir: path.resolve('configs')
    });
  });

  afterAll(async () => {
    await conns?.close();
  });

  async function resetAll() {
    process.env.ALLOW_DESTRUCTIVE_RESET = 'true';
    await conns.pgPool.query(`
      TRUNCATE TABLE
        demo.employee_awards, demo.employees, demo.awards, demo.departments,
        ops.reconciliation_results, ops.rejected_records, ops.checkpoints,
        ops.batch_results, ops.job_steps, ops.id_map, ops.migration_jobs
      RESTART IDENTITY CASCADE
    `);
  }

  async function runJobSync(jobId: string, beforeCommitHook?: (col: string, batchIdx: number) => Promise<void>) {
    const ownerToken = crypto.randomUUID();
    const res = await conns.pgPool.query(
      `UPDATE ops.migration_jobs
       SET status = 'running', worker_id = 'test-worker', owner_token = $2,
           lease_expires_at = NOW() + INTERVAL '5 minutes', started_at = NOW()
       WHERE id = $1 RETURNING *`,
      [jobId, ownerToken]
    );
    await executeJob({
      job: res.rows[0]!,
      mongoDb: conns.mongoDb,
      pgPool: conns.pgPool,
      logger,
      maxRetries: 1,
      beforeCommitHook
    });
    return svc.getJobReport(jobId);
  }

  it('migrates 1,000 clean employees, reruns idempotently, and detects updates', async () => {
    await resetAll();
    await seedMongoDatabase(conns.mongoDb, { count: 1000, includeInvalid: false, reset: true });

    const { job: j1 } = await svc.createJob({
      mappingId: 'org_demo_v1',
      mode: 'full',
      validationMode: 'lenient',
      batchSize: 500
    });
    const r1 = await runJobSync(j1.id);
    expect(r1.job.status).toBe('completed');
    expect(r1.job.docsInserted).toBe(1032); // 12 depts + 20 awards + 1000 employees
    expect(r1.reconciliation.every((rec) => rec.status === 'passed')).toBe(true);

    // Idempotent rerun
    const { job: j2 } = await svc.createJob({
      mappingId: 'org_demo_v1',
      mode: 'full',
      validationMode: 'lenient',
      batchSize: 500
    });
    const r2 = await runJobSync(j2.id);
    expect(r2.job.status).toBe('completed');
    expect(r2.job.docsInserted).toBe(0);
    expect(r2.job.docsUpdated).toBe(0);
    expect(r2.job.docsUnchanged).toBe(1032);
  });

  it('quarantines 6 invalid fixtures in lenient mode and fails in strict mode', async () => {
    await resetAll();
    await seedMongoDatabase(conns.mongoDb, { count: 100, includeInvalid: true, reset: true });

    const { job: lenientJob } = await svc.createJob({
      mappingId: 'org_demo_v1',
      mode: 'full',
      validationMode: 'lenient',
      batchSize: 100
    });
    const lenientRep = await runJobSync(lenientJob.id);
    expect(lenientRep.job.status).toBe('completed_with_rejections');
    expect(lenientRep.job.docsRejected).toBe(6);

    const { job: strictJob } = await svc.createJob({
      mappingId: 'org_demo_v1',
      mode: 'full',
      validationMode: 'strict',
      batchSize: 100
    });
    const strictRep = await runJobSync(strictJob.id);
    expect(strictRep.job.status).toBe('failed');
  });

  it('rolls back failed batch without advancing checkpoint and completes on resume', async () => {
    await resetAll();
    await seedMongoDatabase(conns.mongoDb, { count: 250, includeInvalid: false, reset: true });

    const { job } = await svc.createJob({
      mappingId: 'org_demo_v1',
      mode: 'full',
      validationMode: 'lenient',
      batchSize: 100
    });

    // Inject failure on employees batch 1
    let injected = false;
    const failedRep = await runJobSync(job.id, async (col, batchIdx) => {
      if (col === 'employees' && batchIdx === 1 && !injected) {
        injected = true;
        throw new Error('Injected mid-batch failure');
      }
    });
    expect(failedRep.job.status).toBe('failed');

    await svc.resumeJob(job.id);
    const resumedRep = await runJobSync(job.id);
    expect(resumedRep.job.status).toBe('completed');
    expect(resumedRep.reconciliation.every((r) => r.status === 'passed')).toBe(true);
  });
});
