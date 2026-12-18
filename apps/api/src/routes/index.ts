import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { CreateJobRequestSchema, DryRunRequestSchema } from '@databridge/shared';
import type { MigrationService } from '../services/migration-service.js';
import { requireOperatorToken } from '../middleware/auth.js';

const UuidParamSchema = z.string().uuid('Invalid job ID format');

export function createApiRouter(opts: {
  service: MigrationService;
  operatorToken: string;
  rateLimitWindowMs: number;
  rateLimitMaxMutations: number;
}): Router {
  const router = Router();
  const auth = requireOperatorToken(opts.operatorToken);

  const mutationLimiter = rateLimit({
    windowMs: opts.rateLimitWindowMs,
    max: opts.rateLimitMaxMutations,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many mutation requests, please try again later'
      }
    }
  });

  router.get('/mappings', async (_req, res, next) => {
    try {
      const items = await opts.service.listMappings();
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  router.get('/mappings/:id', async (req, res, next) => {
    try {
      const data = await opts.service.getMapping(req.params.id);
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  router.post('/plans/validate', mutationLimiter, (req, res, next) => {
    try {
      const result = opts.service.validatePlan(req.body);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/plans/dry-run', mutationLimiter, async (req, res, next) => {
    try {
      const parsed = DryRunRequestSchema.parse(req.body);
      const result = await opts.service.dryRunPlan(
        parsed.mappingId,
        parsed.sampleSize,
        parsed.validationMode
      );
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/jobs', auth, mutationLimiter, async (req, res, next) => {
    try {
      const parsed = CreateJobRequestSchema.parse(req.body);
      const idempotencyKey = req.header('idempotency-key') ?? undefined;
      const { job, created } = await opts.service.createJob(parsed, idempotencyKey);
      res.status(created ? 202 : 200).json({ job, idempotentReplay: !created });
    } catch (err) {
      next(err);
    }
  });

  router.get('/jobs', async (req, res, next) => {
    try {
      const limit = req.query.limit ? Number(req.query.limit) : 20;
      const offset = req.query.offset ? Number(req.query.offset) : 0;
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy : 'created_at';
      const sortDir = req.query.sortDir === 'asc' ? 'asc' : 'desc';
      const result = await opts.service.listJobs({ limit, offset, status, sortBy, sortDir });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/jobs/:id', async (req, res, next) => {
    try {
      const id = UuidParamSchema.parse(req.params.id);
      const job = await opts.service.getJob(id);
      res.json({ job });
    } catch (err) {
      next(err);
    }
  });

  router.get('/jobs/:id/steps', async (req, res, next) => {
    try {
      const id = UuidParamSchema.parse(req.params.id);
      const items = await opts.service.getJobSteps(id);
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  router.get('/jobs/:id/batches', async (req, res, next) => {
    try {
      const id = UuidParamSchema.parse(req.params.id);
      const limit = req.query.limit ? Number(req.query.limit) : 100;
      const offset = req.query.offset ? Number(req.query.offset) : 0;
      const items = await opts.service.getJobBatches(id, limit, offset);
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  router.get('/jobs/:id/rejects', async (req, res, next) => {
    try {
      const id = UuidParamSchema.parse(req.params.id);
      const limit = req.query.limit ? Number(req.query.limit) : 100;
      const offset = req.query.offset ? Number(req.query.offset) : 0;
      const items = await opts.service.getJobRejects(id, limit, offset);
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  router.get('/jobs/:id/reconciliation', async (req, res, next) => {
    try {
      const id = UuidParamSchema.parse(req.params.id);
      const items = await opts.service.getJobReconciliation(id);
      res.json({ items });
    } catch (err) {
      next(err);
    }
  });

  router.get('/jobs/:id/report', async (req, res, next) => {
    try {
      const id = UuidParamSchema.parse(req.params.id);
      const report = await opts.service.getJobReport(id);
      res.json(report);
    } catch (err) {
      next(err);
    }
  });

  router.post('/jobs/:id/cancel', auth, mutationLimiter, async (req, res, next) => {
    try {
      const id = UuidParamSchema.parse(req.params.id);
      const job = await opts.service.cancelJob(id);
      res.json({ job });
    } catch (err) {
      next(err);
    }
  });

  router.post('/jobs/:id/resume', auth, mutationLimiter, async (req, res, next) => {
    try {
      const id = UuidParamSchema.parse(req.params.id);
      const job = await opts.service.resumeJob(id);
      res.json({ job });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
