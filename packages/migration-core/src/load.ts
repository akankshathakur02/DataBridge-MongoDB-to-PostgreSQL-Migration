import type { PoolClient } from 'pg';
import type { Document } from 'mongodb';
import type { CollectionMapping, ValidationMode } from '@databridge/shared';
import { DocumentValidationError, JobStateError } from './errors.js';
import { transformDocument, type TransformedDocument } from './transform.js';
import { validateTransformedDocument } from './validate.js';
import { upsertCheckpoint } from './checkpoint.js';

export interface RejectedItem {
  sourceId: string;
  reasonCode: string;
  reasonMessage: string;
  fieldName: string | null;
}

export interface BatchLoadResult {
  docsScanned: number;
  docsInserted: number;
  docsUpdated: number;
  docsUnchanged: number;
  docsRejected: number;
  rejectedItems: RejectedItem[];
  lastKey: string;
}

export function normalizeReturnedId(row: Record<string, unknown> | undefined): number {
  if (!row || row.id === undefined || row.id === null) {
    throw new Error('PostgreSQL RETURNING id did not return an identifier');
  }
  const parsed = typeof row.id === 'number' ? row.id : Number(row.id);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid returned PostgreSQL id: ${String(row.id)}`);
  }
  return parsed;
}

async function bulkLookupIdMap(
  client: PoolClient,
  sourceSystem: string,
  sourceCollection: string,
  targetSchema: string,
  targetTable: string,
  sourceIds: string[]
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (sourceIds.length === 0) return result;

  const uniqueIds = Array.from(new Set(sourceIds));
  const res = await client.query<{ source_id: string; target_id: string }>(
    `SELECT source_id, target_id::text AS target_id
     FROM ops.id_map
     WHERE source_system = $1
       AND source_collection = $2
       AND target_schema = $3
       AND target_table = $4
       AND source_id = ANY($5::text[])`,
    [sourceSystem, sourceCollection, targetSchema, targetTable, uniqueIds]
  );

  for (const row of res.rows) {
    result.set(row.source_id, Number(row.target_id));
  }
  return result;
}

export async function processAndLoadBatch(
  client: PoolClient,
  params: {
    jobId: string;
    ownerToken: string;
    sourceSystem: string;
    mappingHash: string;
    collectionMapping: CollectionMapping;
    batchIndex: number;
    docs: Document[];
    validationMode: ValidationMode;
    upperBoundKey: string | null;
    beforeCommitHook?: () => Promise<void>;
  }
): Promise<BatchLoadResult> {
  const {
    jobId,
    ownerToken,
    sourceSystem,
    mappingHash,
    collectionMapping,
    batchIndex,
    docs,
    validationMode,
    upperBoundKey,
    beforeCommitHook
  } = params;

  const startedAt = Date.now();
  const rejectedItems: RejectedItem[] = [];
  const validDocs: TransformedDocument[] = [];
  let lastKey = '';

  // 1. Transform and validate each document in memory (pure, no input mutation)
  for (const doc of docs) {
    const rawId = doc._id ? String(doc._id) : 'unknown';
    lastKey = rawId;
    try {
      const transformed = transformDocument(doc, collectionMapping);
      validateTransformedDocument(transformed, collectionMapping);
      validDocs.push(transformed);
    } catch (err) {
      if (err instanceof DocumentValidationError) {
        rejectedItems.push({
          sourceId: rawId,
          reasonCode: err.reasonCode,
          reasonMessage: err.message,
          fieldName: err.fieldName ?? null
        });
      } else {
        throw err;
      }
    }
  }

  // 2. Bulk-resolve Foreign Keys and Join Table Foreign Keys from ops.id_map
  const fkLookupsByCollection = new Map<string, { targetTable: string; ids: Set<string> }>();
  for (const item of validDocs) {
    for (const fk of item.foreignKeyRefs) {
      if (fk.sourceFkId) {
        const entry = fkLookupsByCollection.get(fk.targetCollection) ?? {
          targetTable: fk.targetTable,
          ids: new Set<string>()
        };
        entry.ids.add(fk.sourceFkId);
        fkLookupsByCollection.set(fk.targetCollection, entry);
      }
    }
    for (const link of item.joinLinks) {
      const entry = fkLookupsByCollection.get(link.relatedCollection) ?? {
        targetTable: link.relatedCollection,
        ids: new Set<string>()
      };
      entry.ids.add(link.relatedSourceId);
      fkLookupsByCollection.set(link.relatedCollection, entry);
    }
  }

  const resolvedIdMaps = new Map<string, Map<string, number>>();
  for (const [colName, info] of fkLookupsByCollection.entries()) {
    const map = await bulkLookupIdMap(
      client,
      sourceSystem,
      colName,
      collectionMapping.targetSchema,
      info.targetTable,
      Array.from(info.ids)
    );
    resolvedIdMaps.set(colName, map);
  }

  // Apply FK resolution & filter out any docs with missing required FK or missing join FK
  const fkValidDocs: TransformedDocument[] = [];
  for (const item of validDocs) {
    let failed = false;
    for (const fk of item.foreignKeyRefs) {
      if (!fk.sourceFkId) continue;
      const targetId = resolvedIdMaps.get(fk.targetCollection)?.get(fk.sourceFkId);
      if (targetId === undefined) {
        if (fk.required) {
          rejectedItems.push({
            sourceId: item.sourceId,
            reasonCode: 'MISSING_TARGET_FK',
            reasonMessage: `Referenced ${fk.targetCollection} (${fk.sourceFkId}) not found in id_map`,
            fieldName: fk.targetColumn
          });
          failed = true;
          break;
        }
        item.columns[fk.targetColumn] = null;
      } else {
        item.columns[fk.targetColumn] = targetId;
      }
    }
    if (failed) continue;

    // Check join links
    for (const link of item.joinLinks) {
      const relTargetId = resolvedIdMaps.get(link.relatedCollection)?.get(link.relatedSourceId);
      if (relTargetId === undefined) {
        rejectedItems.push({
          sourceId: item.sourceId,
          reasonCode: 'MISSING_JOIN_TARGET',
          reasonMessage: `Referenced ${link.relatedCollection} (${link.relatedSourceId}) not found in id_map`,
          fieldName: link.relatedFkColumn
        });
        failed = true;
        break;
      }
    }
    if (!failed) {
      fkValidDocs.push(item);
    }
  }

  // 3. Deduplicate natural keys within batch and against existing target rows with different source_id
  const readyDocs: TransformedDocument[] = [];
  const seenNaturalKeys = new Map<string, Set<string>>();
  for (const nkCol of collectionMapping.naturalKeyColumns) {
    seenNaturalKeys.set(nkCol, new Set<string>());
  }

  // Check existing natural keys in target table
  const existingNaturalKeyOwners = new Map<string, Map<string, string>>();
  if (fkValidDocs.length > 0 && collectionMapping.naturalKeyColumns.length > 0) {
    for (const nkCol of collectionMapping.naturalKeyColumns) {
      const values = Array.from(
        new Set(fkValidDocs.map((d) => d.columns[nkCol]).filter((v) => v !== null && v !== undefined).map(String))
      );
      const ownerMap = new Map<string, string>();
      if (values.length > 0) {
        const res = await client.query<{ nk_val: string; source_id: string }>(
          `SELECT ${nkCol}::text AS nk_val, source_id
           FROM ${collectionMapping.targetSchema}.${collectionMapping.targetTable}
           WHERE ${nkCol} = ANY($1::text[])`,
          [values]
        );
        for (const r of res.rows) {
          ownerMap.set(r.nk_val, r.source_id);
        }
      }
      existingNaturalKeyOwners.set(nkCol, ownerMap);
    }
  }

  for (const item of fkValidDocs) {
    let dupReason: { col: string; msg: string } | null = null;
    for (const nkCol of collectionMapping.naturalKeyColumns) {
      const val = item.columns[nkCol];
      if (val === null || val === undefined) continue;
      const strVal = String(val);

      const batchSet = seenNaturalKeys.get(nkCol)!;
      if (batchSet.has(strVal)) {
        dupReason = { col: nkCol, msg: `Duplicate natural key "${nkCol}" within batch` };
        break;
      }

      const existingOwner = existingNaturalKeyOwners.get(nkCol)?.get(strVal);
      if (existingOwner && existingOwner !== item.sourceId) {
        dupReason = { col: nkCol, msg: `Natural key "${nkCol}" already belongs to another source_id` };
        break;
      }
      batchSet.add(strVal);
    }

    if (dupReason) {
      rejectedItems.push({
        sourceId: item.sourceId,
        reasonCode: 'DUPLICATE_NATURAL_KEY',
        reasonMessage: dupReason.msg,
        fieldName: dupReason.col
      });
    } else {
      readyDocs.push(item);
    }
  }

  if (validationMode === 'strict' && rejectedItems.length > 0) {
    const first = rejectedItems[0]!;
    throw new DocumentValidationError(
      first.reasonCode,
      `Strict validation failed on ${rejectedItems.length} record(s); first error (${first.sourceId}): ${first.reasonMessage}`,
      first.fieldName ?? undefined
    );
  }

  // 4. Verify fencing token (owner_token) before writing
  const fenceRes = await client.query<{ status: string }>(
    `SELECT status FROM ops.migration_jobs WHERE id = $1 AND owner_token = $2 FOR SHARE`,
    [jobId, ownerToken]
  );
  if (fenceRes.rows.length === 0) {
    throw new JobStateError(`Worker lost lease/ownership for job ${jobId}; aborting batch commit`);
  }

  // 5. Parameterized multi-row upserts (chunked to stay well under PG 65535 param limit)
  let docsInserted = 0;
  let docsUpdated = 0;
  let docsUnchanged = 0;
  const targetIdBySourceId = new Map<string, number>();

  if (readyDocs.length > 0) {
    const dataCols = collectionMapping.fields.map((f) => f.targetColumn);
    for (const arr of collectionMapping.arrays) {
      if (arr.policy === 'jsonb' && arr.targetColumn) {
        dataCols.push(arr.targetColumn);
      }
    }
    const allCols = ['source_id', ...dataCols];
    const maxRowsPerChunk = Math.max(1, Math.floor(30000 / allCols.length));

    const updateSetClause = dataCols.map((c) => `${c} = EXCLUDED.${c}`).join(', ');
    const distinctClause = dataCols
      .map((c) => `${collectionMapping.targetTable}.${c} IS DISTINCT FROM EXCLUDED.${c}`)
      .join(' OR ');

    for (let offset = 0; offset < readyDocs.length; offset += maxRowsPerChunk) {
      const chunk = readyDocs.slice(offset, offset + maxRowsPerChunk);
      const values: unknown[] = [];
      const placeholders: string[] = [];

      let paramIdx = 1;
      for (const doc of chunk) {
        const rowPlaceholders: string[] = [];
        values.push(doc.sourceId);
        rowPlaceholders.push(`$${paramIdx++}`);
        for (const col of dataCols) {
          values.push(doc.columns[col] ?? null);
          rowPlaceholders.push(`$${paramIdx++}`);
        }
        placeholders.push(`(${rowPlaceholders.join(', ')})`);
      }

      const sql = `
        INSERT INTO ${collectionMapping.targetSchema}.${collectionMapping.targetTable} (${allCols.join(', ')})
        VALUES ${placeholders.join(', ')}
        ON CONFLICT (source_id) DO UPDATE
        SET ${updateSetClause}
        WHERE ${distinctClause}
        RETURNING id, source_id, (xmax = 0) AS inserted
      `;

      const upsertRes = await client.query<{ id: string | number; source_id: string; inserted: boolean }>(
        sql,
        values
      );

      for (const row of upsertRes.rows) {
        const id = normalizeReturnedId(row);
        targetIdBySourceId.set(row.source_id, id);
        if (row.inserted) {
          docsInserted++;
        } else {
          docsUpdated++;
        }
      }

      const chunkUnchanged = chunk.length - upsertRes.rows.length;
      docsUnchanged += chunkUnchanged;
    }

    // Fetch target IDs for any unchanged rows not returned by RETURNING
    const missingIdSources = readyDocs
      .map((d) => d.sourceId)
      .filter((sid) => !targetIdBySourceId.has(sid));

    if (missingIdSources.length > 0) {
      const existingRes = await client.query<{ id: string | number; source_id: string }>(
        `SELECT id, source_id FROM ${collectionMapping.targetSchema}.${collectionMapping.targetTable}
         WHERE source_id = ANY($1::text[])`,
        [missingIdSources]
      );
      for (const row of existingRes.rows) {
        targetIdBySourceId.set(row.source_id, normalizeReturnedId(row));
      }
    }

    // 6. Bulk upsert ops.id_map
    const idMapValues: unknown[] = [];
    const idMapPlaceholders: string[] = [];
    let p = 1;
    for (const doc of readyDocs) {
      const targetId = targetIdBySourceId.get(doc.sourceId);
      if (targetId === undefined) {
        throw new Error(`Missing target_id for source_id ${doc.sourceId}`);
      }
      idMapValues.push(
        sourceSystem,
        collectionMapping.sourceCollection,
        doc.sourceId,
        doc.sourceIdType,
        collectionMapping.targetSchema,
        collectionMapping.targetTable,
        targetId
      );
      idMapPlaceholders.push(
        `($${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++})`
      );
    }

    await client.query(
      `INSERT INTO ops.id_map (
         source_system, source_collection, source_id, source_id_type,
         target_schema, target_table, target_id
       )
       VALUES ${idMapPlaceholders.join(', ')}
       ON CONFLICT (source_system, source_collection, source_id, target_schema, target_table)
       DO UPDATE SET target_id = EXCLUDED.target_id, updated_at = NOW()`,
      idMapValues
    );

    // 7. Deterministic join-table synchronization
    const joinTables = collectionMapping.arrays.filter((a) => a.policy === 'join_table');
    for (const joinCfg of joinTables) {
      const parentTargetIds = readyDocs
        .map((d) => targetIdBySourceId.get(d.sourceId)!)
        .filter((id) => id !== undefined);

      if (parentTargetIds.length > 0) {
        await client.query(
          `DELETE FROM ${collectionMapping.targetSchema}.${joinCfg.joinTable!}
           WHERE ${joinCfg.selfFkColumn!} = ANY($1::bigint[])`,
          [parentTargetIds]
        );
      }

      const joinRowsToInsert: Array<{
        selfId: number;
        relId: number;
        extra: Record<string, unknown>;
      }> = [];

      for (const doc of readyDocs) {
        const selfId = targetIdBySourceId.get(doc.sourceId)!;
        for (const link of doc.joinLinks) {
          if (link.joinTable !== joinCfg.joinTable) continue;
          const relId = resolvedIdMaps.get(link.relatedCollection)?.get(link.relatedSourceId);
          if (relId !== undefined) {
            joinRowsToInsert.push({ selfId, relId, extra: link.extraColumns });
          }
        }
      }

      if (joinRowsToInsert.length > 0) {
        const extraCols = joinCfg.extraFields.map((e) => e.targetColumn);
        const cols = [joinCfg.selfFkColumn!, joinCfg.relatedFkColumn!, ...extraCols];
        const jValues: unknown[] = [];
        const jPlaceholders: string[] = [];
        let jp = 1;
        for (const jr of joinRowsToInsert) {
          const rowP: string[] = [];
          jValues.push(jr.selfId);
          rowP.push(`$${jp++}`);
          jValues.push(jr.relId);
          rowP.push(`$${jp++}`);
          for (const ec of extraCols) {
            jValues.push(jr.extra[ec] ?? null);
            rowP.push(`$${jp++}`);
          }
          jPlaceholders.push(`(${rowP.join(', ')})`);
        }

        await client.query(
          `INSERT INTO ${collectionMapping.targetSchema}.${joinCfg.joinTable!} (${cols.join(', ')})
           VALUES ${jPlaceholders.join(', ')}
           ON CONFLICT (${joinCfg.selfFkColumn!}, ${joinCfg.relatedFkColumn!}) DO NOTHING`,
          jValues
        );
      }
    }
  }

  // Optional test hook for simulating mid-batch failure before commit
  if (beforeCommitHook) {
    await beforeCommitHook();
  }

  // 8. Persist rejected records
  if (rejectedItems.length > 0) {
    const rValues: unknown[] = [];
    const rPlaceholders: string[] = [];
    let rp = 1;
    for (const rej of rejectedItems) {
      rValues.push(
        jobId,
        collectionMapping.sourceCollection,
        rej.sourceId,
        rej.reasonCode,
        rej.reasonMessage,
        rej.fieldName
      );
      rPlaceholders.push(`($${rp++}, $${rp++}, $${rp++}, $${rp++}, $${rp++}, $${rp++})`);
    }
    await client.query(
      `INSERT INTO ops.rejected_records (
         job_id, collection_name, source_id, reason_code, reason_message, field_name
       ) VALUES ${rPlaceholders.join(', ')}`,
      rValues
    );
  }

  // 9. Advance checkpoint and record batch result
  if (lastKey) {
    await upsertCheckpoint(client, {
      jobId,
      sourceSystem,
      collectionName: collectionMapping.sourceCollection,
      mappingHash,
      lastCommittedKey: lastKey,
      lastBatchIndex: batchIndex,
      upperBoundKey
    });
  }

  const durationMs = Date.now() - startedAt;
  const startKey = docs[0]?._id ? String(docs[0]._id) : null;
  await client.query(
    `INSERT INTO ops.batch_results (
       job_id, collection_name, batch_index, start_key, end_key,
       docs_scanned, docs_inserted, docs_updated, docs_unchanged, docs_rejected,
       duration_ms, status
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'committed')`,
    [
      jobId,
      collectionMapping.sourceCollection,
      batchIndex,
      startKey,
      lastKey || null,
      docs.length,
      docsInserted,
      docsUpdated,
      docsUnchanged,
      rejectedItems.length,
      durationMs
    ]
  );

  // 10. Update step and job counters
  await client.query(
    `UPDATE ops.job_steps
     SET docs_scanned = docs_scanned + $3,
         docs_inserted = docs_inserted + $4,
         docs_updated = docs_updated + $5,
         docs_unchanged = docs_unchanged + $6,
         docs_rejected = docs_rejected + $7
     WHERE job_id = $1 AND collection_name = $2`,
    [
      jobId,
      collectionMapping.sourceCollection,
      docs.length,
      docsInserted,
      docsUpdated,
      docsUnchanged,
      rejectedItems.length
    ]
  );

  await client.query(
    `UPDATE ops.migration_jobs
     SET docs_scanned = docs_scanned + $2,
         docs_inserted = docs_inserted + $3,
         docs_updated = docs_updated + $4,
         docs_unchanged = docs_unchanged + $5,
         docs_rejected = docs_rejected + $6,
         heartbeat_at = NOW()
     WHERE id = $1 AND owner_token = $7`,
    [
      jobId,
      docs.length,
      docsInserted,
      docsUpdated,
      docsUnchanged,
      rejectedItems.length,
      ownerToken
    ]
  );

  return {
    docsScanned: docs.length,
    docsInserted,
    docsUpdated,
    docsUnchanged,
    docsRejected: rejectedItems.length,
    rejectedItems,
    lastKey
  };
}
