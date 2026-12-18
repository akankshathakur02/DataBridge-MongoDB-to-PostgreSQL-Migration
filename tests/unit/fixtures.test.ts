import { describe, expect, it } from 'vitest';
import { generateDemoDataset } from '../../fixtures/generate.js';

describe('deterministic fixture generator', () => {
  it('generates stable ObjectIds and expected counts across runs', () => {
    const run1 = generateDemoDataset({ employeeCount: 50, includeInvalid: false });
    const run2 = generateDemoDataset({ employeeCount: 50, includeInvalid: false });

    expect(run1.departments).toHaveLength(12);
    expect(run1.awards).toHaveLength(20);
    expect(run1.employees).toHaveLength(50);
    expect(run1.expectedInvalidCount).toBe(0);
    expect(String(run1.employees[0]!._id)).toBe(String(run2.employees[0]!._id));
  });

  it('includes 6 known invalid fixtures when includeInvalid is true', () => {
    const res = generateDemoDataset({ employeeCount: 100, includeInvalid: true });
    expect(res.employees).toHaveLength(106);
    expect(res.expectedInvalidCount).toBe(6);
  });
});
