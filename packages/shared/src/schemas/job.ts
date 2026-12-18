import { z } from 'zod';

export const JobModeSchema = z.enum(['full', 'resume', 'incremental']);
export const ValidationModeSchema = z.enum(['strict', 'lenient']);
export const JobStatusSchema = z.enum([
  'queued',
  'running',
  'completed',
  'completed_with_rejections',
  'failed',
  'cancel_requested',
  'canceled'
]);

export const CreateJobRequestSchema = z.object({
  mappingId: z.string().min(1).max(64),
  mode: JobModeSchema.default('full'),
  validationMode: ValidationModeSchema.default('lenient'),
  batchSize: z.number().int().min(100).max(5000).default(500),
  sourceDatabase: z.string().min(1).max(64).optional()
});

export const DryRunRequestSchema = z.object({
  mappingId: z.string().min(1).max(64),
  sampleSize: z.number().int().min(1).max(100).default(10),
  validationMode: ValidationModeSchema.default('lenient')
});

export type JobMode = z.infer<typeof JobModeSchema>;
export type ValidationMode = z.infer<typeof ValidationModeSchema>;
export type JobStatus = z.infer<typeof JobStatusSchema>;
export type CreateJobRequest = z.infer<typeof CreateJobRequestSchema>;
export type DryRunRequest = z.infer<typeof DryRunRequestSchema>;
