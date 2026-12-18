import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import pino from 'pino';
import path from 'node:path';
import fs from 'node:fs/promises';
import { createApp } from '../../apps/api/src/app.js';

function createMockApp(opts: { dbReady?: boolean } = {}) {
  const dbReady = opts.dbReady ?? true;
  const pgPool = {
    query: vi.fn(async (sql: string) => {
      if (sql.includes('SELECT 1')) {
        if (!dbReady) throw new Error('pg down');
        return { rows: [{ ok: 1 }] };
      }
      if (sql.includes('SELECT * FROM ops.migration_jobs WHERE idempotency_key')) {
        return { rows: [] };
      }
      if (sql.includes('INSERT INTO ops.migration_jobs')) {
        return {
          rows: [
            {
              id: '11111111-1111-1111-1111-111111111111',
              mapping_id: 'org_demo_v1',
              status: 'queued',
              batch_size: 500
            }
          ]
        };
      }
      return { rows: [] };
    })
  };
  const mongoDb = {
    databaseName: 'databridge_demo',
    command: vi.fn(async () => {
      if (!dbReady) throw new Error('mongo down');
      return { ok: 1 };
    })
  };

  return createApp({
    pgPool: pgPool as never,
    mongoDb: mongoDb as never,
    configsDir: path.resolve('configs'),
    logger: pino({ level: 'silent' }),
    corsOrigin: 'http://localhost:5173',
    operatorToken: 'test-secret-token'
  });
}

describe('REST API', () => {
  it('returns /health/live and /health/ready (200 when ready, 503 when down)', async () => {
    const okApp = createMockApp({ dbReady: true });
    const live = await request(okApp).get('/health/live');
    expect(live.status).toBe(200);
    expect(live.body.status).toBe('ok');

    const ready = await request(okApp).get('/health/ready');
    expect(ready.status).toBe(200);

    const downApp = createMockApp({ dbReady: false });
    const notReady = await request(downApp).get('/health/ready');
    expect(notReady.status).toBe(503);
  });

  it('requires operator token on POST /api/v1/jobs and returns 202 when authorized', async () => {
    const app = createMockApp();

    const unauth = await request(app)
      .post('/api/v1/jobs')
      .send({ mappingId: 'org_demo_v1', batchSize: 500 });
    expect(unauth.status).toBe(401);

    const badBatch = await request(app)
      .post('/api/v1/jobs')
      .set('Authorization', 'Bearer test-secret-token')
      .send({ mappingId: 'org_demo_v1', batchSize: 50 }); // below min 100
    expect(badBatch.status).toBe(400);

    const created = await request(app)
      .post('/api/v1/jobs')
      .set('Authorization', 'Bearer test-secret-token')
      .set('Idempotency-Key', 'idem-123')
      .send({ mappingId: 'org_demo_v1', batchSize: 500 });
    expect(created.status).toBe(202);
    expect(created.body.job.status).toBe('queued');
  });

  it('rejects invalid mapping on POST /api/v1/plans/validate with 422', async () => {
    const app = createMockApp();
    const invalidRaw = JSON.parse(
      await fs.readFile(path.resolve('configs/sample-invalid-mapping.json'), 'utf8')
    ) as unknown;

    const res = await request(app).post('/api/v1/plans/validate').send(invalidRaw);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('MAPPING_VALIDATION_ERROR');
  });
});
