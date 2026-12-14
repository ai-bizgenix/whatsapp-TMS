import { createHash } from 'node:crypto';
import { DataSource, type EntityManager } from 'typeorm';
import { hashPassword, verifyPassword } from '../modules/auth/credentials';
import { readMigrationLedger } from './baseline-reconciliation';
import {
  connectionErrorMessage,
  retryDnsInitialization,
} from './connection-errors';
import { databaseOptions, DatabaseSafetyError } from './connection-options';
import { verifyNeonRuntime } from './connection-verification';
import { AddTaskShop1795055400037 } from './migration/1795055400037-AddTaskShop';

type ScopeCode = 'AN' | 'PSA' | 'PDC';
type TeamRole = 'SUPERVISOR' | 'EMPLOYEE';
type DepartmentFixture = {
  name: string;
  supervisor?: string;
  employees: readonly string[];
};

export const staffSeedFixtures: readonly {
  code: ScopeCode;
  departments: readonly DepartmentFixture[];
}[] = [
  {
    code: 'AN',
    departments: [
      {
        name: 'Accounts',
        supervisor: 'Nandita Srinivasan',
        employees: ['Harish Menon', 'Ritika Bansal', 'Pranav Kulkarni'],
      },
      {
        name: 'Legals',
        supervisor: 'Raghav Deshpande',
        employees: ['Ananya Iyer', 'Kabir Sethi', 'Meera Venkataraman'],
      },
      {
        name: 'Sales',
        supervisor: 'Faisal Qureshi',
        employees: ['Diya Chatterjee', 'Aditya Chauhan', 'Sonal Agarwal'],
      },
    ],
  },
  {
    code: 'PSA',
    departments: [
      {
        name: 'Accounts',
        supervisor: 'Shreya Mukherjee',
        employees: ['Kunal Parekh', 'Pallavi Nair', 'Arjun Bhat'],
      },
      {
        name: 'Dispatch',
        supervisor: 'Manoj Shetty',
        employees: ['Tanvi Gokhale', 'Vikram Saini', 'Farah Siddiqui'],
      },
      {
        name: 'Sales',
        supervisor: 'Aparna Krishnan',
        employees: ['Neel Shah', 'Ishita Roy', 'Rohan Chawla'],
      },
    ],
  },
  {
    code: 'PDC',
    departments: [
      {
        name: 'Accounts',
        employees: ['Swati Joshi', 'Devansh Mehta'],
      },
      {
        name: 'Dispatch',
        supervisor: 'Imran Shaikh',
        employees: ['Pooja Reddy', 'Nikhil Jadhav', 'Sana Merchant'],
      },
      {
        name: 'Sales',
        supervisor: 'Bhavana Trivedi',
        employees: ['Siddharth Rao', 'Aditi Saxena', 'Madhav Banerjee'],
      },
    ],
  },
];

const sareeCompanyCode = 'PARAS SAREE ART';
const devDatabase = '/tms_fresh';
const devProject = 'old-feather-68970890';
const devBranch = 'br-winter-mode-bibxx3xo';

type Department = {
  id: string;
  company_id: string;
  subcategory_id: string | null;
  name: string;
  is_active: boolean;
};
type SeedAccount = {
  name: string;
  email: string;
  role: TeamRole;
  employeeId: string;
  userId: string;
  department: Department;
};
type RosterProfile = {
  employee_id: string;
  company_id: string;
  employee_name: string;
  user_id: string | null;
  display_name: string | null;
  email: string | null;
  role: TeamRole | null;
  active: boolean;
  shared: boolean | null;
  has_contact: boolean;
  departments: string[];
  supervised: string[];
  membership_count: number;
  password_hash: string | null;
  fingerprint: string;
};

export function staffSeedEmails(names: readonly string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    const parts = name
      .normalize('NFKD')
      .toLowerCase()
      .replace(/\p{M}/gu, '')
      .trim()
      .split(/\s+/)
      .map((part) => part.replace(/[^a-z0-9]/g, ''))
      .filter(Boolean);
    if (parts.length < 2)
      throw new DatabaseSafetyError('Each staff fixture requires a full name.');
    const local = `${parts[0]}.${parts[parts.length - 1]}`;
    let email = `${local}@tms.com`;
    for (let suffix = 2; used.has(email); suffix++)
      email = `${local}${suffix}@tms.com`;
    used.add(email);
    return email;
  });
}

// Domain-separated UUIDv8 values identify the fixture rows on every run.
function fixtureId(key: string): string {
  const bytes = createHash('sha256')
    .update(`tms:staff-seed:v1:${key}`)
    .digest();
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

async function resolveDepartments(manager: EntityManager) {
  const companies: {
    id: string;
    whatsapp_prefix: string;
    is_active: boolean;
    allows_subcategories: boolean;
  }[] = await manager.query(
    `SELECT c.id, c.whatsapp_prefix, c.is_active, c.allows_subcategories
     FROM public.companies c WHERE c.whatsapp_prefix = ANY($1::varchar[])
     ORDER BY c.id FOR NO KEY UPDATE OF c`,
    [['AN', sareeCompanyCode]],
  );
  const realEstate = companies.find(
    (company) => company.whatsapp_prefix === 'AN',
  );
  const sareeArt = companies.find(
    (company) => company.whatsapp_prefix === sareeCompanyCode,
  );
  if (
    !realEstate?.is_active ||
    realEstate.allows_subcategories ||
    !sareeArt?.is_active ||
    !sareeArt.allows_subcategories
  )
    throw new DatabaseSafetyError(
      'The two approved active companies are required.',
    );

  const companyIds = companies.map(({ id }) => id);
  const shops: { id: string; company_id: string; code: string }[] =
    await manager.query(
      `SELECT s.id, s.company_id, s.code FROM public.subcategories s
       WHERE s.company_id = ANY($1::uuid[]) ORDER BY s.id FOR SHARE OF s`,
      [companyIds],
    );
  const psa = shops.find(({ code }) => code === 'PSA');
  const pdc = shops.find(({ code }) => code === 'PDC');
  if (
    shops.length !== 2 ||
    psa?.company_id !== sareeArt.id ||
    pdc?.company_id !== sareeArt.id
  )
    throw new DatabaseSafetyError(
      'The approved PSA and PDC shop hierarchy is required.',
    );

  const departments: Department[] = await manager.query(
    `SELECT d.id, d.company_id, d.subcategory_id, d.name, d.is_active
     FROM public.departments d WHERE d.company_id = ANY($1::uuid[])
     ORDER BY d.id FOR SHARE OF d`,
    [companyIds],
  );
  const shopIds = { AN: null, PSA: psa.id, PDC: pdc.id };
  const groups = staffSeedFixtures.map(({ code, departments: fixtures }) => ({
    code,
    departments: fixtures.map((fixture) => {
      const companyId = code === 'AN' ? realEstate.id : sareeArt.id;
      const department = departments.find(
        (row) =>
          row.company_id === companyId &&
          row.subcategory_id === shopIds[code] &&
          row.name === fixture.name,
      );
      if (!department?.is_active)
        throw new DatabaseSafetyError(
          `Missing active department ${code} / ${fixture.name}.`,
        );
      return { fixture, department };
    }),
  }));
  if (
    departments.length !==
    groups.reduce((total, group) => total + group.departments.length, 0)
  )
    throw new DatabaseSafetyError(
      'Unexpected departments in the approved companies.',
    );
  return { companyIds, groups };
}

function buildAccounts(
  groups: Awaited<ReturnType<typeof resolveDepartments>>['groups'],
) {
  const fixtures = groups.flatMap(({ code, departments }) =>
    departments.flatMap(({ fixture, department }) => {
      const people: { name: string; role: TeamRole }[] = fixture.employees.map(
        (name) => ({ name, role: 'EMPLOYEE' }),
      );
      if (fixture.supervisor)
        people.unshift({ name: fixture.supervisor, role: 'SUPERVISOR' });
      return people.map((person) => ({ ...person, code, department }));
    }),
  );
  const emails = staffSeedEmails(fixtures.map(({ name }) => name));
  return fixtures.map(
    ({ name, code, role, department }, index): SeedAccount => {
      const email = emails[index];
      const key = `${code}:${department.name}:${role}:${email}`;
      return {
        name,
        email,
        role,
        department,
        employeeId: fixtureId(`employee:${key}`),
        userId: fixtureId(`user:${key}`),
      };
    },
  );
}

async function readRoster(
  manager: EntityManager,
  companyIds: string[],
  accounts: SeedAccount[],
): Promise<RosterProfile[]> {
  return manager.query(
    `SELECT e.id AS employee_id, e.company_id, e.name AS employee_name,
       u.id AS user_id, u.display_name, u.email, m.role,
       COALESCE(e.is_active AND m.is_active AND u.is_active, false) AS active,
       u.is_shared_team_account AS shared,
       (e.whatsapp_number IS NOT NULL OR e.whatsapp_verified_at IS NOT NULL OR
        u.whatsapp_number IS NOT NULL OR u.whatsapp_verified_at IS NOT NULL) AS has_contact,
       ARRAY(SELECT ed.department_id FROM public.employee_departments ed
         WHERE ed.company_id = e.company_id AND ed.employee_id = e.id
         ORDER BY ed.department_id) AS departments,
       ARRAY(SELECT sd.department_id FROM public.supervisor_departments sd
         WHERE sd.company_id = e.company_id AND sd.supervisor_user_id = u.id
         ORDER BY sd.department_id) AS supervised,
       (SELECT count(*)::int FROM public.company_memberships member
         WHERE member.user_id = u.id) AS membership_count,
       CASE WHEN u.id = ANY($3::uuid[]) THEN u.password_hash END AS password_hash,
       md5(jsonb_build_array(to_jsonb(e), to_jsonb(m), to_jsonb(u))::text) AS fingerprint
     FROM public.employees e
     LEFT JOIN public.company_memberships m ON m.company_id = e.company_id AND m.employee_id = e.id
     LEFT JOIN public.users u ON u.id = m.user_id AND u.role = m.role
     WHERE e.company_id = ANY($1::uuid[]) OR e.id = ANY($2::uuid[])`,
    [
      companyIds,
      accounts.map(({ employeeId }) => employeeId),
      accounts.map(({ userId }) => userId),
    ],
  );
}

async function validateOwnership(
  manager: EntityManager,
  accounts: SeedAccount[],
  roster: RosterProfile[],
) {
  const users: { id: string; email: string }[] = await manager.query(
    `SELECT id, email FROM public.users
     WHERE id = ANY($1::uuid[]) OR email = ANY($2::varchar[])`,
    [accounts.map(({ userId }) => userId), accounts.map(({ email }) => email)],
  );
  const accountsByUser = new Map(
    accounts.map((account) => [account.userId, account]),
  );
  const rosterByUser = new Map(
    roster.map((profile) => [profile.user_id, profile]),
  );
  const rosterByEmployee = new Map(
    roster.map((profile) => [profile.employee_id, profile]),
  );
  for (const user of users) {
    const account = accountsByUser.get(user.id);
    if (!account || user.email !== account.email)
      throw new DatabaseSafetyError(
        'Staff seed email collision or account ID conflict.',
      );
    if (rosterByUser.get(user.id)?.employee_id !== account.employeeId)
      throw new DatabaseSafetyError(
        'Unexpected existing account with an incomplete staff seed profile.',
      );
  }
  const existing = new Set<string>();
  for (const account of accounts) {
    const profile = rosterByEmployee.get(account.employeeId);
    if (!profile) continue;
    const { department, role } = account;
    if (
      profile.user_id !== account.userId ||
      profile.role !== role ||
      profile.email !== account.email ||
      profile.company_id !== department.company_id ||
      profile.employee_name !== account.name ||
      profile.display_name !== account.name ||
      !profile.active ||
      profile.shared ||
      profile.has_contact ||
      profile.membership_count !== 1 ||
      profile.departments.length !== 1 ||
      profile.departments[0] !== department.id ||
      (role === 'SUPERVISOR'
        ? profile.supervised.length !== 1 ||
          profile.supervised[0] !== department.id
        : profile.supervised.length !== 0) ||
      !/^\$2[ab]\$12\$[./A-Za-z0-9]{53}$/.test(profile.password_hash ?? '')
    )
      throw new DatabaseSafetyError(
        'Unexpected existing staff seed account or profile configuration.',
      );
    existing.add(account.employeeId);
  }
  return existing;
}

function verifyStaffing(
  groups: Awaited<ReturnType<typeof resolveDepartments>>['groups'],
  roster: RosterProfile[],
  owned: Set<string>,
  complete: boolean,
) {
  for (const { code, departments } of groups) {
    for (const { department, fixture } of departments) {
      const label = `${code} / ${department.name}`;
      const placed = roster.filter(
        (profile) =>
          profile.active && profile.departments.includes(department.id),
      );
      const supervisors = placed.filter(({ role }) => role === 'SUPERVISOR');
      const employees = placed.filter(({ role }) => role === 'EMPLOYEE');
      const scoped = roster.filter(
        (profile) =>
          profile.active && profile.supervised.includes(department.id),
      );
      if (employees.length > 3 || supervisors.length > 1 || scoped.length > 1)
        throw new DatabaseSafetyError(
          `${label} is over quota. Expected at most 1 Supervisor and 3 Employees.`,
        );
      if (complete && (employees.length !== 3 || supervisors.length !== 1))
        throw new DatabaseSafetyError(
          `${label} did not reach the required staffing total.`,
        );
      const existingSupervisors = supervisors.filter(
        (profile) => !owned.has(profile.employee_id),
      );
      const existingEmployees = employees.filter(
        (profile) => !owned.has(profile.employee_id),
      );
      if (
        existingSupervisors.length !== (fixture.supervisor ? 0 : 1) ||
        existingEmployees.length !== 3 - fixture.employees.length
      )
        throw new DatabaseSafetyError(
          `Unexpected existing staff in ${label}. The roster differs from the audited baseline.`,
        );
    }
  }
  const scopedDepartments = new Set(
    groups.flatMap(({ departments }) =>
      departments.map(({ department }) => department.id),
    ),
  );
  for (const profile of roster) {
    if (
      !profile.active ||
      !profile.role ||
      profile.departments.length !== 1 ||
      !scopedDepartments.has(profile.departments[0]) ||
      (profile.role === 'SUPERVISOR'
        ? profile.supervised.length !== 1 ||
          profile.supervised[0] !== profile.departments[0]
        : profile.supervised.length !== 0)
    )
      throw new DatabaseSafetyError(
        'Unexpected existing staff with inactive or inconsistent department assignments.',
      );
  }
}

async function insertAccount(
  manager: EntityManager,
  account: SeedAccount,
  passwordHash: string,
) {
  const { department, employeeId, userId, name, email, role } = account;
  const companyId = department.company_id;
  await manager.query(
    'INSERT INTO public.employees (id, company_id, name) VALUES ($1, $2, $3)',
    [employeeId, companyId, name],
  );
  await manager.query(
    `INSERT INTO public.users (id, email, display_name, password_hash, role)
     VALUES ($1, $2, $3, $4, $5)`,
    [userId, email, name, passwordHash, role],
  );
  await manager.query(
    `INSERT INTO public.company_memberships (company_id, user_id, role, employee_id)
     VALUES ($1, $2, $3, $4)`,
    [companyId, userId, role, employeeId],
  );
  await manager.query(
    `INSERT INTO public.employee_departments (company_id, employee_id, department_id)
     VALUES ($1, $2, $3)`,
    [companyId, employeeId, department.id],
  );
  if (role === 'SUPERVISOR')
    await manager.query(
      `INSERT INTO public.supervisor_departments (company_id, supervisor_user_id, department_id, role)
       VALUES ($1, $2, $3, 'SUPERVISOR')`,
      [companyId, userId, department.id],
    );
}

export async function seedStaff(
  manager: EntityManager,
  initialPassword: string,
) {
  if (!manager.queryRunner?.isTransactionActive)
    throw new DatabaseSafetyError(
      'Staff seeding requires an active transaction.',
    );

  const { companyIds, groups } = await resolveDepartments(manager);
  const accounts = buildAccounts(groups);
  const before = await readRoster(manager, companyIds, accounts);
  const existing = await validateOwnership(manager, accounts, before);
  verifyStaffing(groups, before, existing, false);

  const pending = accounts.filter(
    ({ employeeId }) => !existing.has(employeeId),
  );
  const hashes = await Promise.all(
    pending.map(() => hashPassword(initialPassword)),
  );
  for (const [index, account] of pending.entries())
    await insertAccount(manager, account, hashes[index]);

  const after = await readRoster(manager, companyIds, accounts);
  const owned = await validateOwnership(manager, accounts, after);
  verifyStaffing(groups, after, owned, true);
  if (owned.size !== accounts.length)
    throw new DatabaseSafetyError(
      'The verified roster is missing seed accounts.',
    );

  const afterByEmployee = new Map(
    after.map((profile) => [profile.employee_id, profile]),
  );
  if (
    before.some((profile) => {
      const current = afterByEmployee.get(profile.employee_id);
      return current?.fingerprint !== profile.fingerprint;
    })
  )
    throw new DatabaseSafetyError(
      'An existing staff record changed during seeding.',
    );

  const verified = await Promise.all(
    pending.map(({ employeeId }) =>
      verifyPassword(
        initialPassword,
        afterByEmployee.get(employeeId)?.password_hash,
      ),
    ),
  );
  if (verified.some((matches) => !matches))
    throw new DatabaseSafetyError('A new staff password failed verification.');

  return {
    scopes: groups.map(({ code, departments }) => {
      const ids = new Set(departments.map(({ department }) => department.id));
      const created = pending.filter(({ department }) =>
        ids.has(department.id),
      );
      const active = after.filter(
        (profile) => profile.active && ids.has(profile.departments[0]),
      );
      return {
        code,
        departments: departments.length,
        createdSupervisors: created.filter(({ role }) => role === 'SUPERVISOR')
          .length,
        createdEmployees: created.filter(({ role }) => role === 'EMPLOYEE')
          .length,
        activeSupervisors: active.filter(({ role }) => role === 'SUPERVISOR')
          .length,
        activeEmployees: active.filter(({ role }) => role === 'EMPLOYEE')
          .length,
      };
    }),
  };
}

async function main() {
  await import('dotenv/config');
  const env = process.env;
  if (env.NODE_ENV !== 'development' || !env.NEON_EXPECTED_HOST)
    throw new DatabaseSafetyError(
      'Staff seeding requires the configured Neon development endpoint.',
    );
  if (!env.TMS_STAFF_INITIAL_PASSWORD)
    throw new DatabaseSafetyError(
      'Set TMS_STAFF_INITIAL_PASSWORD for the initial staff password.',
    );
  const options = databaseOptions(env);
  const target = options.url && new URL(options.url);
  if (!target || target.pathname !== devDatabase)
    throw new DatabaseSafetyError(
      'Staff seeding requires the approved Neon development database tms_fresh.',
    );

  const source = new DataSource(options);
  try {
    await retryDnsInitialization(() => source.initialize());
    const runner = source.createQueryRunner();
    try {
      await verifyNeonRuntime(runner, target);
      const [identity] = await runner.query(
        `SELECT current_setting('neon.project_id', true) AS project,
                current_setting('neon.branch_id', true) AS branch`,
      );
      if (identity?.project !== devProject || identity?.branch !== devBranch)
        throw new DatabaseSafetyError(
          'The connected branch is outside the approved development target.',
        );
      const history = await readMigrationLedger(runner.manager);
      if (!history.some(({ name }) => name === AddTaskShop1795055400037.name))
        throw new DatabaseSafetyError(
          'The approved development database schema is incomplete.',
        );
      const result = await runner.manager.transaction(
        'READ COMMITTED',
        (manager) => seedStaff(manager, env.TMS_STAFF_INITIAL_PASSWORD),
      );
      console.log(
        JSON.stringify({ database: 'tms_fresh', ...result }, null, 2),
      );
    } finally {
      await runner.release();
    }
  } finally {
    if (source.isInitialized) await source.destroy();
  }
}

if (require.main === module) {
  void main().catch((error) => {
    console.error(connectionErrorMessage(error));
    process.exitCode = 1;
  });
}
