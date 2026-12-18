import { Decimal128, ObjectId, type Document } from 'mongodb';
import type {
  CollectionMapping,
  DestinationType,
  FieldMapping,
  TransformOp
} from '@databridge/shared';
import { DocumentValidationError } from './errors.js';

export interface TransformedJoinLink {
  joinTable: string;
  selfFkColumn: string;
  relatedFkColumn: string;
  relatedCollection: string;
  relatedSourceId: string;
  extraColumns: Record<string, unknown>;
}

export interface TransformedDocument {
  sourceId: string;
  sourceIdType: string;
  columns: Record<string, unknown>;
  foreignKeyRefs: Array<{
    targetColumn: string;
    targetCollection: string;
    targetTable: string;
    sourceFkId: string | null;
    required: boolean;
  }>;
  joinLinks: TransformedJoinLink[];
}

export function bsonIdToString(value: unknown): { id: string; idType: string } | null {
  if (value === null || value === undefined) return null;
  if (value instanceof ObjectId) {
    return { id: value.toHexString(), idType: 'objectId' };
  }
  if (typeof value === 'object' && value !== null) {
    const maybeBson = value as { _bsontype?: string; toHexString?: () => string; toString?: () => string };
    if (maybeBson._bsontype === 'ObjectId' || maybeBson._bsontype === 'ObjectID') {
      const hex = typeof maybeBson.toHexString === 'function' ? maybeBson.toHexString() : String(value);
      return { id: hex, idType: 'objectId' };
    }
  }
  if (typeof value === 'string' && /^[a-fA-F0-9]{24}$/.test(value)) {
    return { id: value.toLowerCase(), idType: 'objectId' };
  }
  if (typeof value === 'string' && value.length > 0) {
    return { id: value, idType: 'string' };
  }
  return null;
}

export function extractNestedPath(doc: Record<string, unknown>, dotPath: string): unknown {
  const parts = dotPath.split('.');
  let current: unknown = doc;
  for (const part of parts) {
    if (part === '__proto__' || part === 'constructor' || part === 'prototype') {
      return undefined;
    }
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined;
    }
    if (!Object.hasOwn(current, part)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

export function bsonDecimalToString(value: unknown): string {
  if (value instanceof Decimal128) {
    return normalizeDecimalString(value.toString());
  }
  if (typeof value === 'object' && value !== null) {
    const maybe = value as { _bsontype?: string; toString?: () => string };
    if (maybe._bsontype === 'Decimal128' && typeof maybe.toString === 'function') {
      return normalizeDecimalString(maybe.toString());
    }
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new DocumentValidationError('INVALID_NUMERIC', 'Non-finite number cannot be converted to NUMERIC');
    }
    return normalizeDecimalString(value.toString());
  }
  if (typeof value === 'bigint') {
    return `${value.toString()}.00`;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^-?\d+(\.\d+)?$/.test(trimmed)) {
      throw new DocumentValidationError('INVALID_NUMERIC', 'Invalid decimal string format');
    }
    return normalizeDecimalString(trimmed);
  }
  throw new DocumentValidationError('INVALID_NUMERIC', `Cannot convert value of type ${typeof value} to NUMERIC`);
}

export function normalizeDecimalString(raw: string, scale = 2): string {
  const trimmed = raw.trim();
  const neg = trimmed.startsWith('-');
  const unsigned = neg ? trimmed.slice(1) : trimmed;
  const [intPart = '0', fracPart = ''] = unsigned.split('.');
  const cleanInt = intPart.replace(/^0+(?=\d)/, '') || '0';
  const paddedFrac = fracPart.padEnd(scale, '0').slice(0, scale);
  return `${neg ? '-' : ''}${cleanInt}.${paddedFrac}`;
}

export function normalizeTimestamp(value: unknown): string {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new DocumentValidationError('INVALID_DATE', 'Invalid Date object');
    }
    return value.toISOString();
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) {
      throw new DocumentValidationError('INVALID_DATE', 'Unparseable timestamp value');
    }
    return d.toISOString();
  }
  throw new DocumentValidationError('INVALID_DATE', `Expected Date or ISO string, got ${typeof value}`);
}

export function castToTargetType(
  value: unknown,
  targetType: DestinationType,
  transformOp: TransformOp,
  fieldName: string
): unknown {
  if (value === null || value === undefined) return null;

  try {
    switch (targetType) {
      case 'text': {
        if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
          throw new DocumentValidationError('TYPE_MISMATCH', `Expected text for ${fieldName}`, fieldName);
        }
        let str = String(value);
        if (transformOp === 'trim') str = str.trim();
        if (transformOp === 'lowercase') str = str.trim().toLowerCase();
        if (transformOp === 'uppercase') str = str.trim().toUpperCase();
        return str;
      }
      case 'integer': {
        const num = typeof value === 'number' ? value : Number(String(value).trim());
        if (!Number.isInteger(num) || num < -2147483648 || num > 2147483647) {
          throw new DocumentValidationError('TYPE_MISMATCH', `Expected 32-bit integer for ${fieldName}`, fieldName);
        }
        return num;
      }
      case 'bigint': {
        if (typeof value === 'bigint') return value.toString();
        if (typeof value === 'number') {
          if (!Number.isSafeInteger(value)) {
            throw new DocumentValidationError('TYPE_MISMATCH', `Unsafe integer for ${fieldName}`, fieldName);
          }
          return String(value);
        }
        if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
          return value.trim();
        }
        throw new DocumentValidationError('TYPE_MISMATCH', `Expected bigint for ${fieldName}`, fieldName);
      }
      case 'numeric': {
        return bsonDecimalToString(value);
      }
      case 'boolean': {
        if (typeof value === 'boolean') return value;
        if (value === 'true' || value === 1) return true;
        if (value === 'false' || value === 0) return false;
        throw new DocumentValidationError('TYPE_MISMATCH', `Expected boolean for ${fieldName}`, fieldName);
      }
      case 'timestamptz': {
        return normalizeTimestamp(value);
      }
      case 'jsonb': {
        return JSON.stringify(convertBsonForJson(value));
      }
    }
  } catch (err) {
    if (err instanceof DocumentValidationError) throw err;
    throw new DocumentValidationError('TYPE_MISMATCH', `Failed to cast field ${fieldName}`, fieldName);
  }
}

export function convertBsonForJson(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  const idInfo = bsonIdToString(value);
  if (idInfo && typeof value === 'object') return idInfo.id;
  if (value instanceof Decimal128) return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(convertBsonForJson);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = convertBsonForJson(v);
    }
    return out;
  }
  return value;
}

function resolveFieldValue(doc: Document, field: FieldMapping): unknown {
  if (field.transform === 'constant') {
    return field.constantValue ?? null;
  }
  const raw = field.sourcePath ? extractNestedPath(doc, field.sourcePath) : undefined;
  if (raw === undefined) {
    return field.defaultValue !== undefined ? field.defaultValue : undefined;
  }
  if (raw === null) {
    return null;
  }
  return raw;
}

export function transformDocument(doc: Document, mapping: CollectionMapping): TransformedDocument {
  const idInfo = bsonIdToString(doc._id);
  if (!idInfo) {
    throw new DocumentValidationError('INVALID_SOURCE_ID', 'Document is missing a valid _id', '_id');
  }

  const columns: Record<string, unknown> = {};
  const foreignKeyRefs: TransformedDocument['foreignKeyRefs'] = [];

  for (const field of mapping.fields) {
    const rawVal = resolveFieldValue(doc, field);

    if (field.foreignKey) {
      if (rawVal === undefined || rawVal === null) {
        if (field.foreignKey.required && !field.nullable) {
          throw new DocumentValidationError(
            'MISSING_REQUIRED_FK',
            `Missing required foreign key "${field.targetColumn}"`,
            field.targetColumn
          );
        }
        columns[field.targetColumn] = null;
        foreignKeyRefs.push({
          targetColumn: field.targetColumn,
          targetCollection: field.foreignKey.targetCollection,
          targetTable: field.foreignKey.targetTable,
          sourceFkId: null,
          required: field.foreignKey.required
        });
        continue;
      }

      const fkId = bsonIdToString(rawVal);
      if (!fkId) {
        throw new DocumentValidationError(
          'MALFORMED_FK_ID',
          `Malformed foreign key ID in "${field.targetColumn}"`,
          field.targetColumn
        );
      }

      foreignKeyRefs.push({
        targetColumn: field.targetColumn,
        targetCollection: field.foreignKey.targetCollection,
        targetTable: field.foreignKey.targetTable,
        sourceFkId: fkId.id,
        required: field.foreignKey.required
      });
      // Resolved later in bulk FK lookup
      columns[field.targetColumn] = null;
      continue;
    }

    if (rawVal === undefined || rawVal === null) {
      if (!field.nullable) {
        throw new DocumentValidationError(
          'MISSING_REQUIRED_FIELD',
          `Missing required field "${field.targetColumn}"`,
          field.targetColumn
        );
      }
      columns[field.targetColumn] = null;
      continue;
    }

    const castVal = castToTargetType(rawVal, field.targetType, field.transform, field.targetColumn);
    columns[field.targetColumn] = castVal;
  }

  const joinLinks: TransformedJoinLink[] = [];
  const seenPairs = new Set<string>();

  for (const arrMap of mapping.arrays) {
    const rawArr = extractNestedPath(doc, arrMap.sourcePath);
    if (rawArr === undefined || rawArr === null) {
      if (arrMap.policy === 'jsonb' && arrMap.targetColumn) {
        columns[arrMap.targetColumn] = '[]';
      }
      continue;
    }
    if (!Array.isArray(rawArr)) {
      throw new DocumentValidationError(
        'EXPECTED_ARRAY',
        `Expected array at "${arrMap.sourcePath}"`,
        arrMap.sourcePath
      );
    }

    if (arrMap.policy === 'reject' && rawArr.length > 0) {
      throw new DocumentValidationError(
        'UNSUPPORTED_ARRAY',
        `Array field "${arrMap.sourcePath}" is disallowed by mapping policy`,
        arrMap.sourcePath
      );
    }

    if (arrMap.policy === 'jsonb' && arrMap.targetColumn) {
      columns[arrMap.targetColumn] = JSON.stringify(convertBsonForJson(rawArr));
      continue;
    }

    if (arrMap.policy === 'join_table') {
      for (const item of rawArr) {
        let relatedRawId: unknown = item;
        const extraColumns: Record<string, unknown> = {};

        if (arrMap.relatedIdPath && typeof item === 'object' && item !== null && !bsonIdToString(item)) {
          relatedRawId = extractNestedPath(item as Record<string, unknown>, arrMap.relatedIdPath);
          for (const extra of arrMap.extraFields) {
            const extraRaw = extractNestedPath(item as Record<string, unknown>, extra.sourcePath);
            if (extraRaw === undefined || extraRaw === null) {
              if (!extra.nullable) {
                throw new DocumentValidationError(
                  'MISSING_JOIN_EXTRA_FIELD',
                  `Missing required join field "${extra.targetColumn}"`,
                  extra.targetColumn
                );
              }
              extraColumns[extra.targetColumn] = null;
            } else {
              extraColumns[extra.targetColumn] = castToTargetType(
                extraRaw,
                extra.targetType,
                extra.transform,
                extra.targetColumn
              );
            }
          }
        }

        const relIdInfo = bsonIdToString(relatedRawId);
        if (!relIdInfo) {
          throw new DocumentValidationError(
            'INVALID_JOIN_FK',
            `Invalid related ID in array "${arrMap.sourcePath}"`,
            arrMap.sourcePath
          );
        }

        const pairKey = `${arrMap.joinTable}:${relIdInfo.id}`;
        if (seenPairs.has(pairKey)) {
          // Deduplicate duplicate award links deterministically
          continue;
        }
        seenPairs.add(pairKey);

        joinLinks.push({
          joinTable: arrMap.joinTable!,
          selfFkColumn: arrMap.selfFkColumn!,
          relatedFkColumn: arrMap.relatedFkColumn!,
          relatedCollection: arrMap.relatedCollection!,
          relatedSourceId: relIdInfo.id,
          extraColumns
        });
      }
    }
  }

  return {
    sourceId: idInfo.id,
    sourceIdType: idInfo.idType,
    columns,
    foreignKeyRefs,
    joinLinks
  };
}
