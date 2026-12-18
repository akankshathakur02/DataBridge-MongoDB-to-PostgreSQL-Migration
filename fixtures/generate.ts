import { Decimal128, ObjectId } from 'mongodb';

export function deterministicObjectId(prefixHex: string, index: number): ObjectId {
  const indexHex = index.toString(16).padStart(24 - prefixHex.length, '0');
  return new ObjectId(`${prefixHex}${indexHex}`);
}

const CITIES = ['Austin', 'Seattle', 'Chicago', 'Boston', 'Denver', 'Portland', 'Atlanta', 'San Diego'];
const COUNTRIES = ['USA', 'Canada', 'UK', 'Germany'];
const SKILLS_POOL = ['TypeScript', 'PostgreSQL', 'MongoDB', 'Docker', 'Node.js', 'React', 'Python', 'SQL', 'Go'];

export interface GeneratedDataset {
  departments: Array<Record<string, unknown>>;
  awards: Array<Record<string, unknown>>;
  employees: Array<Record<string, unknown>>;
  expectedInvalidCount: number;
}

export function generateDemoDataset(options: {
  employeeCount?: number;
  departmentCount?: number;
  awardCount?: number;
  includeInvalid?: boolean;
} = {}): GeneratedDataset {
  const employeeCount = options.employeeCount ?? 1000;
  const departmentCount = options.departmentCount ?? 12;
  const awardCount = options.awardCount ?? 20;
  const includeInvalid = options.includeInvalid ?? false;

  const baseTime = new Date('2025-01-15T08:00:00.000Z').getTime();

  const departments = Array.from({ length: departmentCount }, (_, i) => {
    const idx = i + 1;
    const _id = deterministicObjectId('66010000', idx);
    const createdAt = new Date(baseTime + idx * 60_000);
    return {
      _id,
      code: `DEPT-${String(idx).padStart(3, '0')}`,
      name: `Department ${idx}`,
      budget: Decimal128.fromString(`${150000 + idx * 25000}.50`),
      isActive: idx % 10 !== 0,
      createdAt,
      updatedAt: new Date(createdAt.getTime() + 3600_000)
    };
  });

  const awards = Array.from({ length: awardCount }, (_, i) => {
    const idx = i + 1;
    const _id = deterministicObjectId('66020000', idx);
    const createdAt = new Date(baseTime + idx * 60_000);
    return {
      _id,
      code: `AWD-${String(idx).padStart(3, '0')}`,
      title: `Excellence Award ${idx}`,
      category: idx % 2 === 0 ? 'Engineering' : 'Leadership',
      bonusAmount: Decimal128.fromString(`${500 + idx * 100}.00`),
      createdAt,
      updatedAt: new Date(createdAt.getTime() + 3600_000)
    };
  });

  const employees: Array<Record<string, unknown>> = Array.from({ length: employeeCount }, (_, i) => {
    const idx = i + 1;
    const _id = deterministicObjectId('66030000', idx);
    const dept = departments[i % departmentCount]!;
    const award1 = awards[i % awardCount]!;
    const award2 = awards[(i + 3) % awardCount]!;
    const createdAt = new Date(baseTime + idx * 10_000);
    const hiredAt = new Date(baseTime - (idx % 365) * 86_400_000);

    const empAwards: Array<Record<string, unknown>> = [];
    if (idx % 2 === 0) {
      empAwards.push({
        awardId: award1._id,
        awardedAt: new Date(baseTime + idx * 5000),
        citation: `Recognized for milestone #${idx}`
      });
    }
    if (idx % 5 === 0 && award2._id !== award1._id) {
      empAwards.push({
        awardId: award2._id,
        awardedAt: new Date(baseTime + idx * 6000),
        citation: `Peer nominated #${idx}`
      });
    }

    return {
      _id,
      employeeCode: `EMP-${String(idx).padStart(6, '0')}`,
      fullName: `Employee User ${idx}`,
      email: `employee.${idx}@demo-org.example`,
      departmentId: dept._id,
      salary: Decimal128.fromString(`${65000 + (idx % 50) * 1250}.${(idx % 99).toString().padStart(2, '0')}`),
      isActive: idx % 15 !== 0,
      address: {
        city: CITIES[idx % CITIES.length],
        country: COUNTRIES[idx % COUNTRIES.length],
        postalCode: idx % 4 === 0 ? undefined : `78${String(idx % 900 + 100)}`
      },
      skills: [
        SKILLS_POOL[idx % SKILLS_POOL.length],
        SKILLS_POOL[(idx + 2) % SKILLS_POOL.length]
      ],
      awards: empAwards,
      hiredAt,
      createdAt,
      updatedAt: new Date(createdAt.getTime() + 1800_000)
    };
  });

  let expectedInvalidCount = 0;
  if (includeInvalid) {
    const validDeptId = departments[0]!._id;
    const missingDeptId = deterministicObjectId('66990000', 1);
    const missingAwardId = deterministicObjectId('66990000', 2);

    const invalidFixtures: Array<Record<string, unknown>> = [
      // 1. Missing required fullName
      {
        _id: deterministicObjectId('6603ffff', 1),
        employeeCode: 'EMP-INV-001',
        email: 'inv1@demo-org.example',
        departmentId: validDeptId,
        salary: Decimal128.fromString('70000.00'),
        isActive: true,
        hiredAt: new Date(baseTime),
        createdAt: new Date(baseTime),
        updatedAt: new Date(baseTime)
      },
      // 2. Wrong type for salary
      {
        _id: deterministicObjectId('6603ffff', 2),
        employeeCode: 'EMP-INV-002',
        fullName: 'Invalid Salary User',
        email: 'inv2@demo-org.example',
        departmentId: validDeptId,
        salary: 'not-a-decimal',
        isActive: true,
        hiredAt: new Date(baseTime),
        createdAt: new Date(baseTime),
        updatedAt: new Date(baseTime)
      },
      // 3. Malformed departmentId
      {
        _id: deterministicObjectId('6603ffff', 3),
        employeeCode: 'EMP-INV-003',
        fullName: 'Malformed Dept User',
        email: 'inv3@demo-org.example',
        departmentId: 'bad-id-123',
        salary: Decimal128.fromString('71000.00'),
        isActive: true,
        hiredAt: new Date(baseTime),
        createdAt: new Date(baseTime),
        updatedAt: new Date(baseTime)
      },
      // 4. Absent department reference
      {
        _id: deterministicObjectId('6603ffff', 4),
        employeeCode: 'EMP-INV-004',
        fullName: 'Missing Dept User',
        email: 'inv4@demo-org.example',
        departmentId: missingDeptId,
        salary: Decimal128.fromString('72000.00'),
        isActive: true,
        hiredAt: new Date(baseTime),
        createdAt: new Date(baseTime),
        updatedAt: new Date(baseTime)
      },
      // 5. Absent award reference in awards array
      {
        _id: deterministicObjectId('6603ffff', 5),
        employeeCode: 'EMP-INV-005',
        fullName: 'Missing Award Ref User',
        email: 'inv5@demo-org.example',
        departmentId: validDeptId,
        salary: Decimal128.fromString('73000.00'),
        isActive: true,
        awards: [{ awardId: missingAwardId, awardedAt: new Date(baseTime), citation: 'Ghost award' }],
        hiredAt: new Date(baseTime),
        createdAt: new Date(baseTime),
        updatedAt: new Date(baseTime)
      },
      // 6. Duplicate natural key (matches employee #1 email)
      {
        _id: deterministicObjectId('6603ffff', 6),
        employeeCode: 'EMP-INV-006',
        fullName: 'Duplicate Email User',
        email: 'employee.1@demo-org.example',
        departmentId: validDeptId,
        salary: Decimal128.fromString('74000.00'),
        isActive: true,
        hiredAt: new Date(baseTime),
        createdAt: new Date(baseTime),
        updatedAt: new Date(baseTime)
      }
    ];
    employees.push(...invalidFixtures);
    expectedInvalidCount = invalidFixtures.length;
  }

  return { departments, awards, employees, expectedInvalidCount };
}
