import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  MappingValidationError,
  resolveDependencyOrder,
  validateAndNormalizeMapping
} from '@databridge/migration-core';
import type { MigrationMapping } from '@databridge/shared';

describe('dependency-graph', () => {
  it('topologically sorts shuffled sample-mapping.json so parents precede employees', async () => {
    const raw = JSON.parse(
      await fs.readFile(path.resolve('configs/sample-mapping.json'), 'utf8')
    ) as unknown;

    const { orderedCollections } = validateAndNormalizeMapping(raw);
    const names = orderedCollections.map((c) => c.sourceCollection);
    expect(names.indexOf('departments')).toBeLessThan(names.indexOf('employees'));
    expect(names.indexOf('awards')).toBeLessThan(names.indexOf('employees'));
    expect(names).toHaveLength(3);
  });

  it('rejects dependency cycles', () => {
    const cyclic: MigrationMapping = {
      id: 'cycle_test',
      name: 'Cycle Test',
      version: '1.0.0',
      sourceSystem: 'mongodb_demo',
      collections: [
        {
          id: 'departments',
          sourceCollection: 'departments',
          targetSchema: 'demo',
          targetTable: 'departments',
          conflictPolicy: 'upsert',
          naturalKeyColumns: [],
          sumCheckColumns: [],
          unmappedFieldPolicy: 'ignore',
          arrays: [],
          fields: [
            {
              sourcePath: 'empId',
              targetColumn: 'emp_id',
              targetType: 'bigint',
              nullable: false,
              transform: 'none',
              isNaturalKey: false,
              foreignKey: { targetCollection: 'employees', targetTable: 'employees', required: true }
            }
          ]
        },
        {
          id: 'employees',
          sourceCollection: 'employees',
          targetSchema: 'demo',
          targetTable: 'employees',
          conflictPolicy: 'upsert',
          naturalKeyColumns: [],
          sumCheckColumns: [],
          unmappedFieldPolicy: 'ignore',
          arrays: [],
          fields: [
            {
              sourcePath: 'deptId',
              targetColumn: 'department_id',
              targetType: 'bigint',
              nullable: false,
              transform: 'none',
              isNaturalKey: false,
              foreignKey: { targetCollection: 'departments', targetTable: 'departments', required: true }
            }
          ]
        }
      ]
    };

    expect(() => resolveDependencyOrder(cyclic)).toThrow(MappingValidationError);
  });
});
