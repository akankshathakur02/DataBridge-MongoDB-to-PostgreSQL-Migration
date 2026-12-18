import { z } from 'zod';

export const ALLOWED_TARGET_SCHEMAS = ['demo'] as const;
export const ALLOWED_SOURCE_COLLECTIONS = ['departments', 'awards', 'employees'] as const;
export const ALLOWED_TARGET_TABLES = ['departments', 'awards', 'employees', 'employee_awards'] as const;

const SAFE_IDENTIFIER_REGEX = /^[a-z][a-z0-9_]{0,62}$/;
const SAFE_FIELD_PATH_REGEX = /^[a-zA-Z_][a-zA-Z0-9_.]*$/;
const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype', '$where', '$eval']);

export const SafeIdentifierSchema = z
  .string()
  .regex(SAFE_IDENTIFIER_REGEX, 'Identifier must match ^[a-z][a-z0-9_]{0,62}$');

export const SafeFieldPathSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(SAFE_FIELD_PATH_REGEX, 'Unsafe source field path')
  .refine((val) => {
    const parts = val.split('.');
    return parts.every((p) => !FORBIDDEN_PATH_SEGMENTS.has(p) && !p.startsWith('$'));
  }, 'Forbidden path segment in source field path');

export const DestinationTypeSchema = z.enum([
  'text',
  'integer',
  'bigint',
  'numeric',
  'boolean',
  'timestamptz',
  'jsonb'
]);

export const TransformOpSchema = z.enum([
  'none',
  'trim',
  'lowercase',
  'uppercase',
  'cast',
  'constant',
  'normalize_timestamp'
]);

export const ForeignKeyRefSchema = z.object({
  targetCollection: SafeIdentifierSchema,
  targetTable: SafeIdentifierSchema,
  required: z.boolean().default(true)
});

export const FieldMappingSchema = z.object({
  sourcePath: SafeFieldPathSchema.optional(),
  targetColumn: SafeIdentifierSchema,
  targetType: DestinationTypeSchema,
  nullable: z.boolean().default(false),
  defaultValue: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
  transform: TransformOpSchema.default('none'),
  constantValue: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
  maxLength: z.number().int().positive().optional(),
  minValue: z.number().optional(),
  maxValue: z.number().optional(),
  foreignKey: ForeignKeyRefSchema.optional(),
  isNaturalKey: z.boolean().default(false)
}).refine((f) => f.transform === 'constant' || typeof f.sourcePath === 'string', {
  message: 'sourcePath is required unless transform is constant'
});

export const JoinTableExtraFieldSchema = z.object({
  sourcePath: SafeFieldPathSchema,
  targetColumn: SafeIdentifierSchema,
  targetType: DestinationTypeSchema,
  nullable: z.boolean().default(true),
  transform: TransformOpSchema.default('none')
});

export const ArrayMappingSchema = z.object({
  sourcePath: SafeFieldPathSchema,
  policy: z.enum(['join_table', 'jsonb', 'reject']),
  targetColumn: SafeIdentifierSchema.optional(), // for jsonb
  joinTable: SafeIdentifierSchema.optional(),    // for join_table
  selfFkColumn: SafeIdentifierSchema.optional(),
  relatedFkColumn: SafeIdentifierSchema.optional(),
  relatedCollection: SafeIdentifierSchema.optional(),
  relatedIdPath: SafeFieldPathSchema.optional(), // e.g., 'award_id' when embedded object, or undefined if bare ObjectId
  extraFields: z.array(JoinTableExtraFieldSchema).default([])
}).refine((arr) => {
  if (arr.policy === 'join_table') {
    return Boolean(arr.joinTable && arr.selfFkColumn && arr.relatedFkColumn && arr.relatedCollection);
  }
  if (arr.policy === 'jsonb') {
    return Boolean(arr.targetColumn);
  }
  return true;
}, {
  message: 'join_table requires joinTable, selfFkColumn, relatedFkColumn, relatedCollection; jsonb requires targetColumn'
});

export const CollectionMappingSchema = z.object({
  id: SafeIdentifierSchema,
  sourceCollection: SafeIdentifierSchema.refine(
    (v) => (ALLOWED_SOURCE_COLLECTIONS as readonly string[]).includes(v),
    'Source collection is not in allowlist'
  ),
  targetSchema: SafeIdentifierSchema.refine(
    (v) => (ALLOWED_TARGET_SCHEMAS as readonly string[]).includes(v),
    'Target schema is not in allowlist'
  ).default('demo'),
  targetTable: SafeIdentifierSchema.refine(
    (v) => (ALLOWED_TARGET_TABLES as readonly string[]).includes(v),
    'Target table is not in allowlist'
  ),
  conflictPolicy: z.enum(['upsert', 'skip', 'error']).default('upsert'),
  naturalKeyColumns: z.array(SafeIdentifierSchema).default([]),
  fields: z.array(FieldMappingSchema).min(1),
  arrays: z.array(ArrayMappingSchema).default([]),
  sumCheckColumns: z.array(SafeIdentifierSchema).default([]),
  unmappedFieldPolicy: z.enum(['ignore', 'log', 'reject']).default('ignore')
});

export const MigrationMappingSchema = z.object({
  id: SafeIdentifierSchema,
  name: z.string().min(1).max(120),
  version: z.string().min(1).max(32),
  description: z.string().max(500).optional(),
  sourceSystem: SafeIdentifierSchema.default('mongodb_demo'),
  collections: z.array(CollectionMappingSchema).min(1)
});

export type DestinationType = z.infer<typeof DestinationTypeSchema>;
export type TransformOp = z.infer<typeof TransformOpSchema>;
export type FieldMapping = z.infer<typeof FieldMappingSchema>;
export type ArrayMapping = z.infer<typeof ArrayMappingSchema>;
export type CollectionMapping = z.infer<typeof CollectionMappingSchema>;
export type MigrationMapping = z.infer<typeof MigrationMappingSchema>;
