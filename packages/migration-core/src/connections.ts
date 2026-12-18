import { MongoClient, type Db } from 'mongodb';
import { Pool } from 'pg';
import { ConnectionError } from './errors.js';
import { redactConnectionUri } from './config.js';

export interface DatabaseConnections {
  mongoClient: MongoClient;
  mongoDb: Db;
  pgPool: Pool;
  close: () => Promise<void>;
}

export async function createMongoConnection(
  mongoUri: string,
  dbName?: string
): Promise<{ client: MongoClient; db: Db }> {
  const client = new MongoClient(mongoUri, {
    serverSelectionTimeoutMS: 5000,
    connectTimeoutMS: 5000,
    maxPoolSize: 10
  });
  try {
    await client.connect();
    const db = dbName ? client.db(dbName) : client.db();
    await db.command({ ping: 1 });
    return { client, db };
  } catch (err) {
    await client.close().catch(() => {});
    throw new ConnectionError(`Failed to connect to MongoDB at ${redactConnectionUri(mongoUri)}`, err);
  }
}

export async function createPostgresPool(databaseUrl: string): Promise<Pool> {
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 15,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000
  });
  try {
    await pool.query('SELECT 1 AS ok');
    return pool;
  } catch (err) {
    await pool.end().catch(() => {});
    throw new ConnectionError(
      `Failed to connect to PostgreSQL at ${redactConnectionUri(databaseUrl)}`,
      err
    );
  }
}

export async function connectDatabases(
  mongoUri: string,
  databaseUrl: string,
  mongoDbName?: string
): Promise<DatabaseConnections> {
  const { client: mongoClient, db: mongoDb } = await createMongoConnection(mongoUri, mongoDbName);
  let pgPool: Pool;
  try {
    pgPool = await createPostgresPool(databaseUrl);
  } catch (err) {
    await mongoClient.close().catch(() => {});
    throw err;
  }

  return {
    mongoClient,
    mongoDb,
    pgPool,
    close: async () => {
      await Promise.allSettled([mongoClient.close(), pgPool.end()]);
    }
  };
}
