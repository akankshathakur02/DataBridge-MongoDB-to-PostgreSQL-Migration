import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  ALLOWED_TARGET_SCHEMAS,
  ALLOWED_TARGET_TABLES,
  MigrationMappingSchema,
  type CollectionMapping,
  type DestinationType,
  type MigrationMapping
} from '@databridge/shared';
import { resolveDependencyOrder } from './dependency-graph.js';
import { MappingValidationError } from './errors.js';

const SQL_TYPE_MAP: Record<DestinationType, string> = {
  text: 'TEXT',
  integer: 'INTEGER',
  bigint: 'BIGINT',
  numeric: 'NUMERIC(14, 2)',
  boolean: 'BOOLEAN',
  timestamptz: 'TIMESTAMPTZ',
  jsonb: 'JSONB'
};

export function validateAndNormalizeMapping(raw: unknown): {
  mapping: MigrationMapping;
  orderedCollections: CollectionMapping[];
  mappingHash: string;
} {
  const parsed = MigrationMappingSchema.safeParse(raw);
  if (!parsed.success) {
    throw new MappingValidationError('Invalid migration mapping configuration', parsed.error.flatten());
  }

  const mapping = parsed.data;
  for (const col of mapping.collections) {
    if (!(ALLOWED_TARGET_SCHEMAS as readonly string[]).includes(col.targetSchema)) {
      throw new MappingValidationError(`Disallowed target schema: ${col.targetSchema}`);
    }
    if (!(ALLOWED_TARGET_TABLES as readonly string[]).includes(col.targetTable)) {
      throw new MappingValidationError(`Disallowed target table: ${col.targetTable}`);
    }
    for (const arr of col.arrays) {
      if (arr.policy === 'join_table' && arr.joinTable) {
        if (!(ALLOWED_TARGET_TABLES as readonly string[]).includes(arr.joinTable)) {
          throw new MappingValidationError(`Disallowed join table: ${arr.joinTable}`);
        }
      }
    }
  }

  const orderedCollections = resolveDependencyOrder(mapping);
  const mappingHash = computeMappingHash(mapping);
  return { mapping, orderedCollections, mappingHash };
}

export function computeMappingHash(mapping: MigrationMapping): string {
  const canonical = JSON.stringify(mapping);
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function generateDdlPreview(col: CollectionMapping): string {
  const lines: string[] = [];
  lines.push(`CREATE TABLE IF NOT EXISTS ${col.targetSchema}.${col.targetTable} (`);
  lines.push('  id BIGSERIAL PRIMARY KEY,');
  lines.push('  source_id TEXT NOT NULL UNIQUE,');

  for (const field of col.fields) {
    const sqlType = SQL_TYPE_MAP[field.targetType];
    const nullClause = field.nullable ? '' : ' NOT NULL';
    const fkClause = field.foreignKey
      ? ` REFERENCES ${col.targetSchema}.${field.foreignKey.targetTable}(id)`
      : '';
    lines.push(`  ${field.targetColumn} ${sqlType}${nullClause}${fkClause},`);
  }

  for (const arr of col.arrays) {
    if (arr.policy === 'jsonb' && arr.targetColumn) {
      lines.push(`  ${arr.targetColumn} JSONB NOT NULL DEFAULT '[]'::jsonb,`);
    }
  }

  // Remove trailing comma on last column
  const last = lines[lines.length - 1]!;
  lines[lines.length - 1] = last.replace(/,$/, '');
  lines.push(');');
  return lines.join('\n');
}

export async function loadMappingFromFile(filePath: string): Promise<{
  mapping: MigrationMapping;
  orderedCollections: CollectionMapping[];
  mappingHash: string;
}> {
  const rawText = await fs.readFile(filePath, 'utf8');
  const parsedJson = JSON.parse(rawText) as unknown;
  return validateAndNormalizeMapping(parsedJson);
}

export async function loadPredefinedMappings(configsDir: string): Promise<
  Array<{
    mapping: MigrationMapping;
    orderedCollections: CollectionMapping[];
    mappingHash: string;
    fileName: string;
  }>
> {
  const entries = await fs.readdir(configsDir, { withFileTypes: true });
  const results: Array<{
    mapping: MigrationMapping;
    orderedCollections: CollectionMapping[];
    mappingHash: string;
    fileName: string;
  }> = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name.includes('invalid')) {
      continue;
    }
    const fullPath = path.join(configsDir, entry.name);
    const loaded = await loadMappingFromFile(fullPath);
    results.push({ ...loaded, fileName: entry.name });
  }
  return results;
}
