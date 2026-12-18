import crypto from 'node:crypto';
import type { Db } from 'mongodb';
import type { Pool } from 'pg';
import type { CollectionMapping, ReconciliationResultRecord } from '@databridge/shared';
import { buildMongoProjection } from './extract.js';
import { normalizeDecimalString, transformDocument } from './transform.js';
import { validateTransformedDocument } from './validate.js';
import { DocumentValidationError } from './errors.js';

export function decimalStringToCents(val: unknown): bigint {
  if (val === null || val === undefined) return 0n;
  const norm = normalizeDecimalString(String(val), 2);
  const neg = norm.startsWith('-');
  const unsigned = neg ? norm.slice(1) : norm;
  const [intPart = '0', fracPart = '00'] = unsigned.split('.');
  const cents = BigInt(intPart) * 100n + BigInt(fracPart.padEnd(2, '0').slice(0, 2));
  return neg ? -cents : cents;
}

export function centsToDecimalString(cents: bigint): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const intPart = abs / 100n;
  const fracPart = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${intPart.toString()}.${fracPart}`;
}

function canonicalRowDigest(rows: Array<{ sourceId: string; values: Record<string, unknown> }>): string {
  const sorted = [...rows].sort((a, b) => a.sourceId.localeCompare(b.sourceId));
  const hash = crypto.createHash('sha256');
  for (const row of sorted) {
    hash.update(row.sourceId);
    hash.update(':');
    const keys = Object.keys(row.values).sort();
    for (const k of keys) {
      const v = row.values[k];
      hash.update(`${k}=${v === null || v === undefined ? 'NULL' : String(v)};`);
    }
    hash.update('\n');
  }
  return hash.digest('hex');
}

export async function reconcileCollection(params: {
  mongoDb: Db;
  pgPool: Pool;
  jobId: string;
  collectionMapping: CollectionMapping;
  stepStats: {
    docsScanned: number;
    docsInserted: number;
    docsUpdated: number;
    docsUnchanged: number;
    docsRejected: number;
  };
}): Promise<ReconciliationResultRecord> {
  const { mongoDb, pgPool, jobId, collectionMapping, stepStats } = params;
  const mismatches: Array<{ type: string; sourceId?: string; detail: string }> = [];

  // Load rejected source_ids for this job & collection so we know which docs were excluded
  const rejRes = await pgPool.query<{ source_id: string }>(
    `SELECT source_id FROM ops.rejected_records WHERE job_id = $1 AND collection_name = $2`,
    [jobId, collectionMapping.sourceCollection]
  );
  const rejectedIds = new Set(rejRes.rows.map((r) => r.source_id));

  // Scan eligible source documents in sorted _id order
  const projection = buildMongoProjection(collectionMapping);
  const cursor = mongoDb
    .collection(collectionMapping.sourceCollection)
    .find({}, { projection })
    .sort({ _id: 1 });

  const eligibleSourceIds: string[] = [];
  const sourceSumsCents = new Map<string, bigint>();
  for (const col of collectionMapping.sumCheckColumns) {
    sourceSumsCents.set(col, 0n);
  }
  let joinPairSourceCount = 0;
  const sourceDigestRows: Array<{ sourceId: string; values: Record<string, unknown> }> = [];

  // Non-FK scalar columns for checksum comparison
  const scalarCols = collectionMapping.fields
    .filter((f) => !f.foreignKey)
    .map((f) => f.targetColumn);

  try {
    for await (const doc of cursor) {
      const rawId = doc._id ? String(doc._id) : 'unknown';
      if (rejectedIds.has(rawId)) continue;

      try {
        const transformed = transformDocument(doc, collectionMapping);
        validateTransformedDocument(transformed, collectionMapping);

        eligibleSourceIds.push(transformed.sourceId);
        for (const sumCol of collectionMapping.sumCheckColumns) {
          const prev = sourceSumsCents.get(sumCol) ?? 0n;
          sourceSumsCents.set(sumCol, prev + decimalStringToCents(transformed.columns[sumCol]));
        }
        joinPairSourceCount += transformed.joinLinks.length;

        const rowVals: Record<string, unknown> = {};
        for (const col of scalarCols) {
          const v = transformed.columns[col];
          rowVals[col] = v instanceof Date ? v.toISOString() : v;
        }
        sourceDigestRows.push({ sourceId: transformed.sourceId, values: rowVals });
      } catch (err) {
        if (err instanceof DocumentValidationError) {
          // Document was invalid in source
          continue;
        }
        throw err;
      }
    }
  } finally {
    await cursor.close();
  }

  // 1. Check accounting identity: scanned = inserted + updated + unchanged + rejected
  const accountingSum =
    stepStats.docsInserted +
    stepStats.docsUpdated +
    stepStats.docsUnchanged +
    stepStats.docsRejected;
  if (stepStats.docsScanned !== accountingSum) {
    mismatches.push({
      type: 'ACCOUNTING_MISMATCH',
      detail: `scanned (${stepStats.docsScanned}) != inserted+updated+unchanged+rejected (${accountingSum})`
    });
  }

  // 2. Scoped target count & sums
  const targetSchema = collectionMapping.targetSchema;
  const targetTable = collectionMapping.targetTable;
  let targetMappedCount = 0;
  const targetSumsCents = new Map<string, bigint>();
  for (const col of collectionMapping.sumCheckColumns) {
    targetSumsCents.set(col, 0n);
  }
  const targetDigestRows: Array<{ sourceId: string; values: Record<string, unknown> }> = [];

  if (eligibleSourceIds.length > 0) {
    const selectCols = ['source_id', ...scalarCols];
    const targetRes = await pgPool.query<Record<string, unknown>>(
      `SELECT ${selectCols.join(', ')}
       FROM ${targetSchema}.${targetTable}
       WHERE source_id = ANY($1::text[])`,
      [eligibleSourceIds]
    );
    targetMappedCount = targetRes.rows.length;

    const foundTargetIds = new Set<string>();
    for (const row of targetRes.rows) {
      const sid = String(row.source_id);
      foundTargetIds.add(sid);
      for (const sumCol of collectionMapping.sumCheckColumns) {
        const prev = targetSumsCents.get(sumCol) ?? 0n;
        targetSumsCents.set(sumCol, prev + decimalStringToCents(row[sumCol]));
      }
      const rowVals: Record<string, unknown> = {};
      for (const col of scalarCols) {
        const v = row[col];
        if (v instanceof Date) {
          rowVals[col] = v.toISOString();
        } else if (typeof v === 'string' && collectionMapping.sumCheckColumns.includes(col)) {
          rowVals[col] = normalizeDecimalString(v, 2);
        } else {
          rowVals[col] = v;
        }
      }
      targetDigestRows.push({ sourceId: sid, values: rowVals });
    }

    for (const sid of eligibleSourceIds) {
      if (!foundTargetIds.has(sid)) {
        mismatches.push({
          type: 'MISSING_TARGET_ROW',
          sourceId: sid,
          detail: `Eligible source_id ${sid} not found in ${targetSchema}.${targetTable}`
        });
        if (mismatches.length >= 25) break;
      }
    }
  }

  if (targetMappedCount !== eligibleSourceIds.length) {
    mismatches.push({
      type: 'COUNT_MISMATCH',
      detail: `eligible (${eligibleSourceIds.length}) != target_mapped_count (${targetMappedCount})`
    });
  }

  // 3. Exact Decimal sum checks
  const sourceSumCheck: Record<string, string> = {};
  const targetSumCheck: Record<string, string> = {};
  for (const sumCol of collectionMapping.sumCheckColumns) {
    const sStr = centsToDecimalString(sourceSumsCents.get(sumCol) ?? 0n);
    const tStr = centsToDecimalString(targetSumsCents.get(sumCol) ?? 0n);
    sourceSumCheck[sumCol] = sStr;
    targetSumCheck[sumCol] = tStr;
    if (sStr !== tStr) {
      mismatches.push({
        type: 'SUM_MISMATCH',
        detail: `Column "${sumCol}" sum mismatch: source=${sStr}, target=${tStr}`
      });
    }
  }

  // 4. Duplicate source_id check in target
  const dupRes = await pgPool.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
     FROM (
       SELECT source_id FROM ${targetSchema}.${targetTable}
       GROUP BY source_id HAVING COUNT(*) > 1
     ) sub`
  );
  const duplicateSourceIdCount = Number(dupRes.rows[0]?.cnt ?? 0);
  if (duplicateSourceIdCount > 0) {
    mismatches.push({
      type: 'DUPLICATE_SOURCE_ID',
      detail: `Found ${duplicateSourceIdCount} duplicate source_id entries in ${targetSchema}.${targetTable}`
    });
  }

  // 5. Orphan FK check
  let orphanFkCount = 0;
  for (const field of collectionMapping.fields) {
    if (!field.foreignKey) continue;
    const orphanRes = await pgPool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM ${targetSchema}.${targetTable} child
       LEFT JOIN ${targetSchema}.${field.foreignKey.targetTable} parent
         ON child.${field.targetColumn} = parent.id
       WHERE child.${field.targetColumn} IS NOT NULL AND parent.id IS NULL`
    );
    orphanFkCount += Number(orphanRes.rows[0]?.cnt ?? 0);
  }
  if (orphanFkCount > 0) {
    mismatches.push({
      type: 'ORPHAN_FK',
      detail: `Found ${orphanFkCount} orphan foreign key references in ${targetSchema}.${targetTable}`
    });
  }

  // 6. Join-pair count check (scoped to eligible source IDs)
  let joinPairTargetCount = 0;
  for (const arr of collectionMapping.arrays) {
    if (arr.policy !== 'join_table' || !arr.joinTable) continue;
    if (eligibleSourceIds.length > 0) {
      const joinRes = await pgPool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt
         FROM ${targetSchema}.${arr.joinTable} j
         JOIN ${targetSchema}.${targetTable} p ON j.${arr.selfFkColumn!} = p.id
         WHERE p.source_id = ANY($1::text[])`,
        [eligibleSourceIds]
      );
      joinPairTargetCount += Number(joinRes.rows[0]?.cnt ?? 0);
    }
  }
  if (joinPairSourceCount !== joinPairTargetCount) {
    mismatches.push({
      type: 'JOIN_PAIR_MISMATCH',
      detail: `Join pair count mismatch: source=${joinPairSourceCount}, target=${joinPairTargetCount}`
    });
  }

  // 7. Canonical row checksum comparison
  const checksumSource = canonicalRowDigest(sourceDigestRows);
  const checksumTarget = canonicalRowDigest(targetDigestRows);
  if (checksumSource !== checksumTarget) {
    mismatches.push({
      type: 'CHECKSUM_MISMATCH',
      detail: `Canonical checksum mismatch: source=${checksumSource.slice(0, 12)}..., target=${checksumTarget.slice(0, 12)}...`
    });
  }

  const status: 'passed' | 'failed' = mismatches.length === 0 ? 'passed' : 'failed';

  const insertRes = await pgPool.query<ReconciliationResultRecord>(
    `INSERT INTO ops.reconciliation_results (
       job_id, collection_name, target_table, status,
       source_scanned, source_eligible, target_mapped_count,
       docs_inserted, docs_updated, docs_unchanged, docs_rejected,
       source_sum_check, target_sum_check,
       orphan_fk_count, duplicate_source_id_count,
       join_pair_source_count, join_pair_target_count,
       checksum_source, checksum_target, mismatches
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb, $14, $15, $16, $17, $18, $19, $20::jsonb)
     ON CONFLICT (job_id, collection_name)
     DO UPDATE SET
       status = EXCLUDED.status,
       source_scanned = EXCLUDED.source_scanned,
       source_eligible = EXCLUDED.source_eligible,
       target_mapped_count = EXCLUDED.target_mapped_count,
       docs_inserted = EXCLUDED.docs_inserted,
       docs_updated = EXCLUDED.docs_updated,
       docs_unchanged = EXCLUDED.docs_unchanged,
       docs_rejected = EXCLUDED.docs_rejected,
       source_sum_check = EXCLUDED.source_sum_check,
       target_sum_check = EXCLUDED.target_sum_check,
       orphan_fk_count = EXCLUDED.orphan_fk_count,
       duplicate_source_id_count = EXCLUDED.duplicate_source_id_count,
       join_pair_source_count = EXCLUDED.join_pair_source_count,
       join_pair_target_count = EXCLUDED.join_pair_target_count,
       checksum_source = EXCLUDED.checksum_source,
       checksum_target = EXCLUDED.checksum_target,
       mismatches = EXCLUDED.mismatches,
       created_at = NOW()
     RETURNING *`,
    [
      jobId,
      collectionMapping.sourceCollection,
      `${targetSchema}.${targetTable}`,
      status,
      stepStats.docsScanned,
      eligibleSourceIds.length,
      targetMappedCount,
      stepStats.docsInserted,
      stepStats.docsUpdated,
      stepStats.docsUnchanged,
      stepStats.docsRejected,
      JSON.stringify(sourceSumCheck),
      JSON.stringify(targetSumCheck),
      orphanFkCount,
      duplicateSourceIdCount,
      joinPairSourceCount,
      joinPairTargetCount,
      checksumSource,
      checksumTarget,
      JSON.stringify(mismatches)
    ]
  );

  return insertRes.rows[0]!;
}
