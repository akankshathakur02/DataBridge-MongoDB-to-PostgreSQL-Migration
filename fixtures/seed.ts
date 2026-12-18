import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import type { Db } from 'mongodb';
import { createMongoConnection, loadConfig } from '@databridge/migration-core';
import { generateDemoDataset } from './generate.js';

dotenv.config();

export async function seedMongoDatabase(
  db: Db,
  options: { count?: number; includeInvalid?: boolean; reset?: boolean } = {}
): Promise<{ departments: number; awards: number; employees: number; expectedInvalidCount: number }> {
  const count = options.count ?? 1000;
  const includeInvalid = options.includeInvalid ?? false;

  if (options.reset) {
    if (process.env.ALLOW_DESTRUCTIVE_RESET !== 'true') {
      throw new Error('Refusing to reset MongoDB without ALLOW_DESTRUCTIVE_RESET=true');
    }
    await Promise.all([
      db.collection('departments').deleteMany({}),
      db.collection('awards').deleteMany({}),
      db.collection('employees').deleteMany({})
    ]);
  }

  const dataset = generateDemoDataset({ employeeCount: count, includeInvalid });

  const upsertAll = async (collectionName: string, docs: Array<Record<string, unknown>>) => {
    const chunkSize = 1000;
    for (let i = 0; i < docs.length; i += chunkSize) {
      const chunk = docs.slice(i, i + chunkSize);
      await db.collection(collectionName).bulkWrite(
        chunk.map((doc) => ({
          replaceOne: {
            filter: { _id: doc._id as never },
            replacement: doc,
            upsert: true
          }
        })),
        { ordered: false }
      );
    }
  };

  await upsertAll('departments', dataset.departments);
  await upsertAll('awards', dataset.awards);
  await upsertAll('employees', dataset.employees);

  return {
    departments: dataset.departments.length,
    awards: dataset.awards.length,
    employees: dataset.employees.length,
    expectedInvalidCount: dataset.expectedInvalidCount
  };
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const args = process.argv.slice(2);
  const countArgIdx = args.indexOf('--count');
  const count = countArgIdx !== -1 ? Number(args[countArgIdx + 1]) : 1000;
  const includeInvalid = args.includes('--include-invalid');
  const reset = args.includes('--reset');

  const config = loadConfig();
  const mongoUri = process.env.MONGO_ADMIN_URI || config.MONGO_URI;

  createMongoConnection(mongoUri)
    .then(async ({ client, db }) => {
      try {
        const res = await seedMongoDatabase(db, { count, includeInvalid, reset });
        console.log('Seeded MongoDB:', res);
      } finally {
        await client.close();
      }
    })
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exitCode = 1;
    });
}
