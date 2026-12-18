import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import pino from 'pino';
import { connectDatabases, loadConfig } from '@databridge/migration-core';
import { MigrationService } from '../apps/api/src/services/migration-service.js';
import { executeJob } from '../apps/worker/src/runner/execute-job.js';
import { seedMongoDatabase } from '../fixtures/seed.js';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIGS_DIR = path.resolve(__dirname, '../configs');

async function runBenchmark() {
  const countArgIdx = process.argv.indexOf('--count');
  const count = countArgIdx !== -1 ? Number(process.argv[countArgIdx + 1]) : 100_000;
  const batchSizes = [500, 1000];

  const config = loadConfig();
  const logger = pino({ level: 'warn' });
  const conns = await connectDatabases(config.MONGO_URI, config.DATABASE_URL);

  try {
    console.log(`Seeding ${count} employees into MongoDB...`);
    await seedMongoDatabase(conns.mongoDb, { count, includeInvalid: false, reset: true });

    const svc = new MigrationService({
      pgPool: conns.pgPool,
      mongoDb: conns.mongoDb,
      configsDir: CONFIGS_DIR
    });

    for (const batchSize of batchSizes) {
      await conns.pgPool.query(
        `TRUNCATE TABLE demo.employee_awards, demo.employees, demo.awards, demo.departments, ops.id_map RESTART IDENTITY CASCADE`
      );

      const { job } = await svc.createJob({
        mappingId: 'org_demo_v1',
        mode: 'full',
        validationMode: 'lenient',
        batchSize
      });

      const ownerToken = crypto.randomUUID();
      const claimed = await conns.pgPool.query(
        `UPDATE ops.migration_jobs
         SET status = 'running', worker_id = 'benchmark', owner_token = $2,
             lease_expires_at = NOW() + INTERVAL '30 minutes', started_at = NOW()
         WHERE id = $1 RETURNING *`,
        [job.id, ownerToken]
      );

      const startMem = process.memoryUsage().rss;
      const startTime = Date.now();
      await executeJob({
        job: claimed.rows[0]!,
        mongoDb: conns.mongoDb,
        pgPool: conns.pgPool,
        logger,
        maxRetries: 3
      });
      const wallMs = Date.now() - startTime;
      const endMem = process.memoryUsage().rss;
      const report = await svc.getJobReport(job.id);

      console.log(JSON.stringify({
        batchSize,
        employeeCount: count,
        totalDocsScanned: report.job.docsScanned,
        wallTimeSec: Number((wallMs / 1000).toFixed(2)),
        throughputDocsPerSec: Number(((report.job.docsScanned * 1000) / wallMs).toFixed(2)),
        rssMb: Number((Math.max(startMem, endMem) / (1024 * 1024)).toFixed(1)),
        status: report.job.status
      }, null, 2));
    }
  } finally {
    await conns.close();
  }
}

runBenchmark().catch((err) => {
  console.error('Benchmark failed:', err);
  process.exitCode = 1;
});
