import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  generateDdlPreview,
  MappingValidationError,
  validateAndNormalizeMapping
} from '@databridge/migration-core';

describe('mapping validation & DDL preview', () => {
  it('validates sample-mapping.json and generates deterministic hash + DDL', async () => {
    const raw = JSON.parse(
      await fs.readFile(path.resolve('configs/sample-mapping.json'), 'utf8')
    ) as unknown;

    const first = validateAndNormalizeMapping(raw);
    const second = validateAndNormalizeMapping(raw);

    expect(first.mappingHash).toBe(second.mappingHash);
    expect(first.mappingHash).toHaveLength(64);

    const empCol = first.orderedCollections.find((c) => c.sourceCollection === 'employees')!;
    const ddl = generateDdlPreview(empCol);
    expect(ddl).toContain('CREATE TABLE IF NOT EXISTS demo.employees');
    expect(ddl).toContain('department_id BIGINT NOT NULL REFERENCES demo.departments(id)');
    expect(ddl).toContain('skills JSONB NOT NULL');
  });

  it('rejects sample-invalid-mapping.json (disallowed schema/table, prototype path, missing FK)', async () => {
    const raw = JSON.parse(
      await fs.readFile(path.resolve('configs/sample-invalid-mapping.json'), 'utf8')
    ) as unknown;

    expect(() => validateAndNormalizeMapping(raw)).toThrow(MappingValidationError);
  });
});
