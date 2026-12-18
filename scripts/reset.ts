import dotenv from 'dotenv';
import { connectDatabases, loadConfig } from '@databridge/migration-core';

dotenv.config();

async function resetDemoDatabases(): Promise<void> {
  if (process.env.ALLOW_DESTRUCTIVE_RESET !== 'true') {
    throw new Error('Refusing destructive reset: set ALLOW_DESTRUCTIVE_RESET=true');
  }
  if (!process.argv.includes('--confirm')) {
    throw new Error('Refusing destructive reset: pass --confirm flag explicitly');
  }

  const config = loadConfig();
  const mongoUri = process.env.MONGO_ADMIN_URI || config.MONGO_URI;
  const conns = await connectDatabases(mongoUri, config.DATABASE_URL);

  try {
    await Promise.all([
      conns.mongoDb.collection('departments').deleteMany({}),
      conns.mongoDb.collection('awards').deleteMany({}),
      conns.mongoDb.collection('employees').deleteMany({})
    ]);

    await conns.pgPool.query(`
      TRUNCATE TABLE
        demo.employee_awards,
        demo.employees,
        demo.awards,
        demo.departments,
        ops.reconciliation_results,
        ops.rejected_records,
        ops.checkpoints,
        ops.batch_results,
        ops.job_steps,
        ops.id_map,
        ops.migration_jobs
      RESTART IDENTITY CASCADE
    `);

    console.log('Demo MongoDB collections and PostgreSQL tables truncated.');
  } finally {
    await conns.close();
  }
}

resetDemoDatabases().catch((err) => {
  console.error('Reset failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
