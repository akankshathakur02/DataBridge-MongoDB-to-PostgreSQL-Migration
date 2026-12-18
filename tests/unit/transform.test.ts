import { describe, expect, it } from 'vitest';
import { Decimal128, ObjectId } from 'mongodb';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DocumentValidationError,
  transformDocument,
  validateAndNormalizeMapping,
  validateTransformedDocument
} from '@databridge/migration-core';

describe('transform & validate', () => {
  it('transforms BSON types losslessly without mutating input document', async () => {
    const raw = JSON.parse(
      await fs.readFile(path.resolve('configs/sample-mapping.json'), 'utf8')
    ) as unknown;
    const { orderedCollections } = validateAndNormalizeMapping(raw);
    const empMapping = orderedCollections.find((c) => c.sourceCollection === 'employees')!;

    const empId = new ObjectId('660300000000000000000001');
    const deptId = new ObjectId('660100000000000000000001');
    const awardId = new ObjectId('660200000000000000000001');
    const now = new Date('2025-02-01T12:00:00.000Z');

    const inputDoc = {
      _id: empId,
      employeeCode: '  EMP-000001 ',
      fullName: '  Ada Lovelace  ',
      email: 'ADA@DEMO-ORG.EXAMPLE',
      departmentId: deptId,
      salary: Decimal128.fromString('125000.75'),
      address: { city: 'Austin', country: 'USA' }, // postalCode omitted -> null
      skills: ['TypeScript', 'PostgreSQL'],
      awards: [
        { awardId, awardedAt: now, citation: 'Top Innovator' },
        { awardId, awardedAt: now, citation: 'Duplicate should be deduped' }
      ],
      hiredAt: now,
      createdAt: now,
      updatedAt: now
    };

    const snapshotBefore = JSON.stringify(inputDoc);
    const transformed = transformDocument(inputDoc, empMapping);
    validateTransformedDocument(transformed, empMapping);

    // Input must not be mutated
    expect(JSON.stringify(inputDoc)).toBe(snapshotBefore);
    expect(inputDoc._id).toBe(empId);

    expect(transformed.sourceId).toBe(empId.toHexString());
    expect(transformed.columns.employee_code).toBe('EMP-000001');
    expect(transformed.columns.full_name).toBe('Ada Lovelace');
    expect(transformed.columns.email).toBe('ada@demo-org.example');
    expect(transformed.columns.salary).toBe('125000.75');
    expect(transformed.columns.is_active).toBe(true); // defaultValue applied when undefined
    expect(transformed.columns.address_postal_code).toBeNull();
    expect(transformed.columns.skills).toBe('["TypeScript","PostgreSQL"]');
    expect(transformed.foreignKeyRefs[0]?.sourceFkId).toBe(deptId.toHexString());
    expect(transformed.joinLinks).toHaveLength(1);
    expect(transformed.joinLinks[0]?.relatedSourceId).toBe(awardId.toHexString());
  });

  it('rejects missing required fields and non-numeric Decimal values', async () => {
    const raw = JSON.parse(
      await fs.readFile(path.resolve('configs/sample-mapping.json'), 'utf8')
    ) as unknown;
    const { orderedCollections } = validateAndNormalizeMapping(raw);
    const empMapping = orderedCollections.find((c) => c.sourceCollection === 'employees')!;

    expect(() =>
      transformDocument(
        {
          _id: new ObjectId(),
          employeeCode: 'EMP-1',
          email: 'a@b.c',
          departmentId: new ObjectId(),
          salary: 'not-a-number',
          hiredAt: new Date(),
          createdAt: new Date(),
          updatedAt: new Date()
        },
        empMapping
      )
    ).toThrow(DocumentValidationError);
  });
});
