import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import dotenv from 'dotenv';
import pino from 'pino';
import {
  ConnectionError,
  connectDatabases,
  loadConfig
} from '@databridge/migration-core';
import { MigrationService } from '@databridge/api';
import { executeJob } from '@databridge/worker';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONFIGS_DIR = path.resolve(__dirname, '../../../configs');

function createLogger() {
  return pino({ level: process.env.LOG_LEVEL || 'info', name: 'databridge-cli' });
}

async function withServices<T>(fn: (svc: MigrationService, conns: Awaited<ReturnType<typeof connectDatabases>>) => Promise<T>): Promise<T> {
  const cfg = loadConfig();
  const conns = await connectDatabases(cfg.MONGO_URI, cfg.DATABASE_URL);
  try {
    const svc = new MigrationService({
      pgPool: conns.pgPool,
      mongoDb: conns.mongoDb,
      configsDir: DEFAULT_CONFIGS_DIR
    });
    return await fn(svc, conns);
  } finally {
    await conns.close();
  }
}

const program = new Command();
program
  .name('databridge')
  .description('DataBridge MongoDB -> PostgreSQL Migration CLI')
  .version('1.0.0');

program
  .command('plan')
  .description('Validate a mapping JSON file and preview dependency order + DDL')
  .requiredOption('-f, --file <path>', 'Path to mapping JSON file')
  .action(async (opts: { file: string }) => {
    const raw = JSON.parse(await fs.readFile(path.resolve(opts.file), 'utf8')) as unknown;
    const cfg = loadConfig();
    const conns = await connectDatabases(cfg.MONGO_URI, cfg.DATABASE_URL).catch(() => null);
    try {
      const svc = new MigrationService({
        pgPool: conns?.pgPool as never,
        mongoDb: conns?.mongoDb as never,
        configsDir: DEFAULT_CONFIGS_DIR
      });
      const result = svc.validatePlan(raw);
      console.log(JSON.stringify(result, null, 2));
    } finally {
      await conns?.close();
    }
  });

program
  .command('dry-run')
  .description('Run preflight validation and sample transformation without writing target tables')
  .requiredOption('-m, --mapping <id>', 'Mapping ID (e.g. org_demo_v1)')
  .option('-s, --sample <n>', 'Sample size per collection', '10')
  .option('--mode <mode>', 'Validation mode: strict | lenient', 'lenient')
  .action(async (opts: { mapping: string; sample: string; mode: 'strict' | 'lenient' }) => {
    const result = await withServices((svc) =>
      svc.dryRunPlan(opts.mapping, Number(opts.sample), opts.mode)
    );
    console.log(JSON.stringify(result, null, 2));
    if (!result.isValid) {
      process.exitCode = 3;
    }
  });

program
  .command('migrate')
  .description('Create and execute a migration job inline')
  .requiredOption('-m, --mapping <id>', 'Mapping ID (e.g. org_demo_v1)')
  .option('-b, --batch-size <n>', 'Batch size (100-5000)', '500')
  .option('--validation <mode>', 'strict | lenient', 'lenient')
  .option('--enqueue-only', 'Only enqueue job for background worker without running inline', false)
  .action(async (opts: { mapping: string; batchSize: string; validation: 'strict' | 'lenient'; enqueueOnly: boolean }) => {
    const logger = createLogger();
    await withServices(async (svc, conns) => {
      const { job } = await svc.createJob({
        mappingId: opts.mapping,
        mode: 'full',
        validationMode: opts.validation,
        batchSize: Number(opts.batchSize)
      });

      if (opts.enqueueOnly) {
        console.log(JSON.stringify({ enqueued: true, jobId: job.id, status: job.status }, null, 2));
        return;
      }

      const ownerToken = crypto.randomUUID();
      const claimed = await conns.pgPool.query(
        `UPDATE ops.migration_jobs
         SET status = 'running', worker_id = 'cli-inline', owner_token = $2,
             lease_expires_at = NOW() + INTERVAL '10 minutes', started_at = NOW()
         WHERE id = $1 AND status = 'queued'
         RETURNING *`,
        [job.id, ownerToken]
      );
      const activeJob = claimed.rows[0];
      if (!activeJob) {
        throw new Error(`Failed to claim job ${job.id}`);
      }

      await executeJob({
        job: activeJob,
        mongoDb: conns.mongoDb,
        pgPool: conns.pgPool,
        logger,
        maxRetries: 3
      });

      const report = await svc.getJobReport(job.id);
      console.log(JSON.stringify(report, null, 2));
      if (report.job.status === 'failed') {
        process.exitCode = 3;
      }
    });
  });

program
  .command('status')
  .description('Show status of a migration job')
  .requiredOption('-j, --job <id>', 'Job UUID')
  .action(async (opts: { job: string }) => {
    const job = await withServices((svc) => svc.getJob(opts.job));
    console.log(JSON.stringify(job, null, 2));
  });

program
  .command('resume')
  .description('Resume a failed or canceled migration job')
  .requiredOption('-j, --job <id>', 'Job UUID')
  .action(async (opts: { job: string }) => {
    const job = await withServices((svc) => svc.resumeJob(opts.job));
    console.log(JSON.stringify(job, null, 2));
  });

program
  .command('report')
  .description('Print full migration and reconciliation report')
  .requiredOption('-j, --job <id>', 'Job UUID')
  .action(async (opts: { job: string }) => {
    const report = await withServices((svc) => svc.getJobReport(opts.job));
    console.log(JSON.stringify(report, null, 2));
    if (report.job.status === 'failed') {
      process.exitCode = 3;
    }
  });

program.parseAsync(process.argv).catch((err) => {
  console.error('CLI error:', err instanceof Error ? err.message : err);
  process.exitCode = err instanceof ConnectionError ? 2 : 1;
});
