import { describe, expect, it } from 'vitest';
import {
  centsToDecimalString,
  decimalStringToCents,
  isRetryableDbError,
  normalizeReturnedId
} from '@databridge/migration-core';

describe('reconcile & load helpers', () => {
  it('performs exact fixed-point decimal arithmetic without float drift', () => {
    const a = decimalStringToCents('0.10');
    const b = decimalStringToCents('0.20');
    const c = decimalStringToCents('125000.75');
    expect(centsToDecimalString(a + b + c)).toBe('125001.05');
  });

  it('normalizes PostgreSQL RETURNING id shapes and rejects invalid IDs', () => {
    expect(normalizeReturnedId({ id: 42 })).toBe(42);
    expect(normalizeReturnedId({ id: '1001' })).toBe(1001);
    expect(() => normalizeReturnedId(undefined)).toThrow();
    expect(() => normalizeReturnedId({ id: 'abc' })).toThrow();
  });

  it('classifies retryable PostgreSQL and network errors', () => {
    expect(isRetryableDbError({ code: '40P01' })).toBe(true); // deadlock_detected
    expect(isRetryableDbError({ code: 'ECONNRESET' })).toBe(true);
    expect(isRetryableDbError({ code: '23505' })).toBe(false); // unique_violation is not transient
  });
});
