import { ObjectId, type Db, type Document, type Filter } from 'mongodb';
import type { CollectionMapping } from '@databridge/shared';

export function buildMongoProjection(col: CollectionMapping): Record<string, 1> {
  const projection: Record<string, 1> = { _id: 1 };
  for (const field of col.fields) {
    if (field.sourcePath) {
      projection[field.sourcePath] = 1;
    }
  }
  for (const arr of col.arrays) {
    projection[arr.sourcePath] = 1;
  }
  return projection;
}

export async function countCollectionDocs(db: Db, collectionName: string): Promise<number> {
  return db.collection(collectionName).countDocuments({});
}

export async function captureUpperBoundId(db: Db, collectionName: string): Promise<ObjectId | null> {
  const latest = await db
    .collection(collectionName)
    .find({}, { projection: { _id: 1 } })
    .sort({ _id: -1 })
    .limit(1)
    .toArray();

  if (latest.length === 0) return null;
  const id = latest[0]!._id;
  return id instanceof ObjectId ? id : new ObjectId(String(id));
}

export async function sampleCollectionDocs(
  db: Db,
  col: CollectionMapping,
  limit: number
): Promise<Document[]> {
  const projection = buildMongoProjection(col);
  const cursor = db
    .collection(col.sourceCollection)
    .find({}, { projection })
    .sort({ _id: 1 })
    .limit(limit);
  try {
    return await cursor.toArray();
  } finally {
    await cursor.close();
  }
}

export interface BatchStreamOptions {
  batchSize: number;
  afterId?: string | null;
  upperBoundId?: ObjectId | null;
  signal?: AbortSignal;
}

export async function* streamCollectionBatches(
  db: Db,
  col: CollectionMapping,
  options: BatchStreamOptions
): AsyncGenerator<Document[], void, unknown> {
  const filter: Filter<Document> = {};
  const idCondition: Record<string, ObjectId> = {};

  if (options.afterId) {
    idCondition.$gt = new ObjectId(options.afterId);
  }
  if (options.upperBoundId) {
    idCondition.$lte = options.upperBoundId;
  }
  if (Object.keys(idCondition).length > 0) {
    filter._id = idCondition;
  }

  const projection = buildMongoProjection(col);
  const cursor = db
    .collection(col.sourceCollection)
    .find(filter, {
      projection,
      batchSize: options.batchSize
    })
    .sort({ _id: 1 });

  let buffer: Document[] = [];
  try {
    for await (const doc of cursor) {
      if (options.signal?.aborted) {
        break;
      }
      buffer.push(doc);
      if (buffer.length >= options.batchSize) {
        yield buffer;
        buffer = [];
      }
    }
    if (buffer.length > 0 && !options.signal?.aborted) {
      yield buffer;
    }
  } finally {
    await cursor.close();
  }
}
