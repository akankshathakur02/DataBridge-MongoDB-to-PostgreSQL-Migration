import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Logger } from 'pino';
import type { Db } from 'mongodb';
import type { Pool } from 'pg';
import { MigrationService } from './services/migration-service.js';
import { createApiRouter } from './routes/index.js';
import { errorHandler } from './middleware/error-handler.js';

export interface CreateAppOptions {
  pgPool: Pool;
  mongoDb: Db;
  configsDir: string;
  logger: Logger;
  corsOrigin: string;
  operatorToken: string;
  rateLimitWindowMs?: number;
  rateLimitMaxMutations?: number;
}

export function createApp(opts: CreateAppOptions) {
  const app = express();
  app.use(helmet());
  app.use(cors({ origin: opts.corsOrigin }));
  app.use(express.json({ limit: '256kb' }));

  app.use(
    pinoHttp({
      logger: opts.logger,
      redact: ['req.headers.authorization', 'req.headers["x-operator-token"]']
    })
  );

  app.get('/health/live', (_req, res) => {
    res.json({ status: 'ok', service: 'databridge-api' });
  });

  app.get('/health/ready', async (_req, res) => {
    try {
      await opts.pgPool.query('SELECT 1');
      await opts.mongoDb.command({ ping: 1 });
      res.json({ status: 'ready', postgres: 'ok', mongodb: 'ok' });
    } catch (err) {
      res.status(503).json({
        status: 'not_ready',
        error: err instanceof Error ? err.message : 'Dependency check failed'
      });
    }
  });

  app.get('/api/v1/openapi.json', (_req, res) => {
    res.json({
      openapi: '3.1.0',
      info: { title: 'DataBridge Migration API', version: '1.0.0' },
      paths: {
        '/health/live': { get: { summary: 'Liveness probe' } },
        '/health/ready': { get: { summary: 'Readiness probe (MongoDB + PostgreSQL)' } },
        '/api/v1/mappings': { get: { summary: 'List predefined mappings' } },
        '/api/v1/mappings/{id}': { get: { summary: 'Get mapping by ID' } },
        '/api/v1/plans/validate': { post: { summary: 'Validate mapping configuration' } },
        '/api/v1/plans/dry-run': { post: { summary: 'Run dry-run sample validation and DDL preview' } },
        '/api/v1/jobs': {
          get: { summary: 'List migration jobs' },
          post: { summary: 'Enqueue migration job (requires operator token)' }
        },
        '/api/v1/jobs/{id}': { get: { summary: 'Get migration job details' } },
        '/api/v1/jobs/{id}/steps': { get: { summary: 'Get job steps' } },
        '/api/v1/jobs/{id}/batches': { get: { summary: 'Get batch results' } },
        '/api/v1/jobs/{id}/rejects': { get: { summary: 'Get quarantined rejected records' } },
        '/api/v1/jobs/{id}/reconciliation': { get: { summary: 'Get reconciliation checks' } },
        '/api/v1/jobs/{id}/report': { get: { summary: 'Get full migration report' } },
        '/api/v1/jobs/{id}/cancel': { post: { summary: 'Cancel queued or running job (requires operator token)' } },
        '/api/v1/jobs/{id}/resume': { post: { summary: 'Resume failed or canceled job (requires operator token)' } }
      }
    });
  });

  const service = new MigrationService({
    pgPool: opts.pgPool,
    mongoDb: opts.mongoDb,
    configsDir: opts.configsDir
  });

  app.use(
    '/api/v1',
    createApiRouter({
      service,
      operatorToken: opts.operatorToken,
      rateLimitWindowMs: opts.rateLimitWindowMs ?? 60_000,
      rateLimitMaxMutations: opts.rateLimitMaxMutations ?? 60
    })
  );

  app.use(errorHandler);
  return app;
}
