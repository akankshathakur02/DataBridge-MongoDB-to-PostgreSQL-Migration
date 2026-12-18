import { z } from 'zod';

const EnvConfigSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  MONGO_URI: z.string().min(1).default('mongodb://localhost:27017/databridge_demo'),
  DATABASE_URL: z.string().min(1).default('postgres://databridge_app:databridge_app_pw@localhost:5432/databridge'),
  DEFAULT_BATCH_SIZE: z.coerce.number().int().min(100).max(5000).default(500),
  WORKER_POLL_INTERVAL_MS: z.coerce.number().int().min(100).max(60000).default(1000),
  WORKER_LEASE_MS: z.coerce.number().int().min(5000).max(300000).default(30000),
  WORKER_HEARTBEAT_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
  WORKER_MAX_RETRIES: z.coerce.number().int().min(0).max(10).default(3)
});

export type AppConfig = z.infer<typeof EnvConfigSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return EnvConfigSchema.parse(env);
}

export function redactConnectionUri(uri: string): string {
  try {
    const parsed = new URL(uri);
    if (parsed.password) {
      parsed.password = '***';
    }
    if (parsed.username) {
      parsed.username = '***';
    }
    return parsed.toString();
  } catch {
    return '[REDACTED_URI]';
  }
}
