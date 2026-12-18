import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import pino from 'pino';
import { connectDatabases, loadConfig, redactConnectionUri } from '@databridge/migration-core';
import { createApp } from './app.js';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONFIGS_DIR = path.resolve(__dirname, '../../../configs');

async function startApi(): Promise<void> {
  const config = loadConfig();
  const logger = pino({ level: config.LOG_LEVEL, name: 'databridge-api' });

  const port = Number(process.env.API_PORT || 4000);
  const host = process.env.API_HOST || '0.0.0.0';
  const corsOrigin = process.env.CORS_ORIGIN || 'http://localhost:5173';
  const operatorToken = process.env.OPERATOR_TOKEN || 'dev-operator-token-change-me';

  logger.info(
    {
      mongo: redactConnectionUri(config.MONGO_URI),
      postgres: redactConnectionUri(config.DATABASE_URL)
    },
    'Connecting databases for DataBridge API'
  );

  const conns = await connectDatabases(config.MONGO_URI, config.DATABASE_URL);
  const app = createApp({
    pgPool: conns.pgPool,
    mongoDb: conns.mongoDb,
    configsDir: DEFAULT_CONFIGS_DIR,
    logger,
    corsOrigin,
    operatorToken,
    rateLimitWindowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 60000),
    rateLimitMaxMutations: Number(process.env.RATE_LIMIT_MAX_MUTATIONS || 60)
  });

  const server = app.listen(port, host, () => {
    logger.info({ host, port }, 'DataBridge API listening');
  });

  const shutdown = async () => {
    logger.info('Shutting down DataBridge API');
    server.close();
    await conns.close();
  };

  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

startApi().catch((err) => {
  console.error('Fatal API startup error:', err);
  process.exitCode = 1;
});
