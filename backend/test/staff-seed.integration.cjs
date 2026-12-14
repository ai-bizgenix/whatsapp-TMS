'use strict';

const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { getRounds } = require('bcrypt');
const { DataSource } = require('typeorm');
const {
  CreateTmsBaseline1795055400036,
} = require('../src/database/migration/1795055400036-CreateTmsBaseline.ts');
const {
  AddTaskShop1795055400037,
} = require('../src/database/migration/1795055400037-AddTaskShop.ts');
const {
  hashPassword,
  verifyPassword,
} = require('../src/modules/auth/credentials.ts');

const departmentsByScope = {
  AN: ['Accounts', 'Legals', 'Sales'],
  PSA: ['Accounts', 'Dispatch', 'Sales'],
  PDC: ['Accounts', 'Dispatch', 'Sales'],
};

async function createHierarchy(source) {
  const [an, saree] = await source.query(`
    INSERT INTO public.companies (name, whatsapp_prefix, timezone, allows_subcategories)
    VALUES ('Paras Real Estate', 'AN', 'Asia/Kolkata', false),
           ('Paras Saree Art', 'PARAS SAREE ART', 'Asia/Kolkata', true)
    RETURNING id`);
  const [psa, pdc] = await source.query(
    `
    INSERT INTO public.subcategories (company_id, name, code)
    VALUES ($1, 'PSA', 'PSA'), ($1, 'PDC', 'PDC') RETURNING id`,
    [saree.id],
  );

  const placements = {};
  for (const [code, companyId, shopId] of [
    ['AN', an.id, null],
    ['PSA', saree.id, psa.id],
    ['PDC', saree.id, pdc.id],
  ]) {
    for (const name of departmentsByScope[code]) {
      const [row] = await source.query(
        `
        INSERT INTO public.departments (company_id, subcategory_id, name)
        VALUES ($1, $2, $3) RETURNING id`,
        [companyId, shopId, name],
      );
      placements[`${code}/${name}`] = {
        companyId,
        shopId,
        departmentId: row.id,
      };
    }
  }
  return placements;
}

async function addExistingStaff(manager, placement, profile, verifier) {
  const { companyId, departmentId } = placement;
  const { name, email, role } = profile;
  const [employee] = await manager.query(
    `
    INSERT INTO public.employees (company_id, name)
    VALUES ($1, $2) RETURNING id`,
    [companyId, name],
  );
  const [user] = await manager.query(
    `
    INSERT INTO public.users (email, display_name, role, password_hash, auth_version)
    VALUES ($1, $2, $3, $4, 7) RETURNING id`,
    [email, name, role, verifier],
  );
  await manager.query(
    `
    INSERT INTO public.company_memberships (company_id, user_id, employee_id, role)
    VALUES ($1, $2, $3, $4)`,
    [companyId, user.id, employee.id, role],
  );
  await manager.query(
    `
    INSERT INTO public.employee_departments (company_id, employee_id, department_id)
    VALUES ($1, $2, $3)`,
    [companyId, employee.id, departmentId],
  );
  if (role === 'SUPERVISOR') {
    await manager.query(
      `
      INSERT INTO public.supervisor_departments (company_id, supervisor_user_id, department_id, role)
      VALUES ($1, $2, $3, 'SUPERVISOR')`,
      [companyId, user.id, departmentId],
    );
  }
}

async function snapshot(manager) {
  const [state] = await manager.query(`SELECT
    (SELECT jsonb_agg(c ORDER BY c.id) FROM public.companies c) AS companies,
    (SELECT jsonb_agg(s ORDER BY s.id) FROM public.subcategories s) AS subcategories,
    (SELECT jsonb_agg(d ORDER BY d.id) FROM public.departments d) AS departments,
    (SELECT jsonb_agg(u ORDER BY u.id) FROM public.users u) AS users,
    (SELECT jsonb_agg(e ORDER BY e.id) FROM public.employees e) AS employees,
    (SELECT jsonb_agg(m ORDER BY m.company_id, m.user_id) FROM public.company_memberships m) AS memberships,
    (SELECT jsonb_agg(r ORDER BY r.company_id, r.employee_id, r.department_id) FROM public.employee_departments r) AS roster,
    (SELECT jsonb_agg(s ORDER BY s.company_id, s.supervisor_user_id, s.department_id) FROM public.supervisor_departments s) AS supervision`);
  return state;
}

async function assertRejectedFixture(source, seed, addFixture, expectedError) {
  const rollbackFixture = new Error('Roll back disposable conflict fixture');
  await assert.rejects(
    source.transaction(async (manager) => {
      await addFixture(manager);
      const before = await snapshot(manager);
      await assert.rejects(manager.transaction(seed), expectedError);
      assert.ok(
        isDeepStrictEqual(await snapshot(manager), before),
        'Conflict altered existing rows',
      );
      throw rollbackFixture;
    }),
    (error) => error === rollbackFixture,
  );
}

async function assertRollback(source, seed, before) {
  await source.query(`
    CREATE FUNCTION public.fail_staff_test_after_placement() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      IF (SELECT count(*) FROM public.employee_departments) >= 4 THEN
        RAISE EXCEPTION 'Injected staff seed failure after roster inserts';
      END IF;
      RETURN NULL;
    END;
    $$;
    CREATE TRIGGER fail_staff_test_after_placement
      AFTER INSERT ON public.employee_departments
      FOR EACH ROW EXECUTE FUNCTION public.fail_staff_test_after_placement()`);
  await assert.rejects(
    source.transaction(seed),
    /injected staff seed failure after roster inserts/i,
  );
  assert.ok(
    isDeepStrictEqual(await snapshot(source), before),
    'Failed batch retained table changes',
  );
  await source.query(`
    DROP TRIGGER fail_staff_test_after_placement ON public.employee_departments;
    DROP FUNCTION public.fail_staff_test_after_placement()`);
}

function assertHeadcount(state, placements) {
  for (const [label, placement] of Object.entries(placements)) {
    const { companyId, shopId, departmentId } = placement;
    const department = state.departments.find(({ id }) => id === departmentId);
    const [code, name] = label.split('/');
    assert.equal(department.name, name);
    assert.equal(department.subcategory_id, shopId);
    assert.equal(department.company_id, companyId);
    if (shopId)
      assert.equal(
        state.subcategories.find(({ id }) => id === shopId).code,
        code,
      );

    const departmentMemberships = state.roster
      .filter(
        (row) =>
          row.company_id === companyId && row.department_id === departmentId,
      )
      .map((row) =>
        state.memberships.find(
          (membership) =>
            membership.company_id === companyId &&
            membership.employee_id === row.employee_id,
        ),
      );
    assert.equal(departmentMemberships.length, 4, label);
    assert.deepEqual(
      departmentMemberships.map(({ role }) => role).sort(),
      ['EMPLOYEE', 'EMPLOYEE', 'EMPLOYEE', 'SUPERVISOR'],
      label,
    );
    for (const membership of departmentMemberships) {
      const user = state.users.find(({ id }) => id === membership.user_id);
      const employee = state.employees.find(
        ({ id }) => id === membership.employee_id,
      );
      assert.equal(user.role, membership.role, label);
      assert.equal(
        user.is_active && employee.is_active && membership.is_active,
        true,
        label,
      );
      assert.equal(employee.company_id, companyId, label);
      const supervisorScopes = state.supervision.filter(
        ({ supervisor_user_id }) => supervisor_user_id === user.id,
      );
      assert.deepEqual(
        supervisorScopes,
        membership.role === 'SUPERVISOR'
          ? [
              {
                company_id: companyId,
                supervisor_user_id: user.id,
                department_id: departmentId,
                role: 'SUPERVISOR',
              },
            ]
          : [],
        label,
      );
    }
  }
}

function assertPreserved(before, after) {
  for (const [table, rows] of Object.entries(before)) {
    const currentRows = new Set(after[table].map((row) => JSON.stringify(row)));
    assert.ok(
      rows.every((row) => currentRows.has(JSON.stringify(row))),
      `Existing ${table} rows changed`,
    );
  }
  for (const table of ['companies', 'subcategories', 'departments']) {
    assert.deepEqual(after[table], before[table]);
  }
}

module.exports = async function testStaffSeed({ admin, options }) {
  assert.ok(
    process.argv.includes('--disposable') &&
      !admin.options.url &&
      !options.url &&
      !admin.options.ssl &&
      !options.ssl &&
      admin.options.host === '127.0.0.1' &&
      options.host === admin.options.host &&
      options.port === admin.options.port &&
      options.port >= 49152 &&
      options.database === 'tms_staff_seed',
    'Staff seeding tests require the disposable PostgreSQL cluster.',
  );
  const {
    seedStaff,
    staffSeedEmails,
    staffSeedFixtures,
  } = require('../src/database/staff-seed.ts');
  const initialPassword = randomBytes(16).toString('hex');
  const seed = (manager) => seedStaff(manager, initialPassword);
  await admin.query('CREATE DATABASE tms_staff_seed');
  const source = new DataSource({
    ...options,
    migrations: [CreateTmsBaseline1795055400036, AddTaskShop1795055400037],
  });
  try {
    await source.initialize();
    assert.deepEqual(await source.query('SELECT current_database() AS name'), [
      { name: 'tms_staff_seed' },
    ]);
    await source.runMigrations({ transaction: 'all' });
    const placements = await createHierarchy(source);
    const existingVerifier = await hashPassword(
      randomBytes(16).toString('hex'),
    );
    await source.transaction(async (manager) => {
      const [owner] = await manager.query(
        `
        INSERT INTO public.users (email, display_name, role, password_hash, auth_version)
        VALUES ('admin@tms.invalid', 'Existing Admin', 'ADMIN', $1, 9) RETURNING id`,
        [existingVerifier],
      );
      await manager.query(
        `
        INSERT INTO public.company_memberships (company_id, user_id, role)
        VALUES ($1, $3, 'ADMIN'), ($2, $3, 'ADMIN')`,
        [
          placements['AN/Accounts'].companyId,
          placements['PSA/Accounts'].companyId,
          owner.id,
        ],
      );
      const existing = placements['PDC/Accounts'];
      await addExistingStaff(
        manager,
        existing,
        {
          name: 'Existing PDC Lead',
          email: 'existing.lead@tms.invalid',
          role: 'SUPERVISOR',
        },
        existingVerifier,
      );
      await addExistingStaff(
        manager,
        existing,
        {
          name: 'Existing PDC Staff',
          email: 'existing.staff@tms.invalid',
          role: 'EMPLOYEE',
        },
        existingVerifier,
      );
    });
    const before = await snapshot(source);

    const duplicateNames = [
      'Amit Kumar Sharma',
      'Amit Sharma',
      'AMIT Vivek SHARMA',
    ];
    assert.deepEqual(staffSeedEmails(duplicateNames), [
      'amit.sharma@tms.com',
      'amit.sharma2@tms.com',
      'amit.sharma3@tms.com',
    ]);
    const plannedStaff = staffSeedFixtures.flatMap(({ code, departments }) =>
      departments.flatMap(({ name: department, supervisor, employees }) =>
        [
          ...(supervisor ? [{ name: supervisor, role: 'SUPERVISOR' }] : []),
          ...employees.map((name) => ({ name, role: 'EMPLOYEE' })),
        ].map((person) => ({
          ...person,
          placement: placements[`${code}/${department}`],
        })),
      ),
    );
    const expectedEmails = staffSeedEmails(
      plannedStaff.map(({ name }) => name),
    );
    assert.equal(plannedStaff.length, 34);
    assert.equal(new Set(expectedEmails).size, 34);
    assert.equal(new Set(plannedStaff.map(({ name }) => name)).size, 34);
    const collisionEmail = expectedEmails[0];
    await assertRejectedFixture(
      source,
      seed,
      (manager) =>
        manager.query(
          `
      INSERT INTO public.users (email, display_name, password_hash, role)
      VALUES ($1, 'Collision fixture', $2, 'ADMIN')`,
          [collisionEmail, existingVerifier],
        ),
      /email.*collision|collision.*email|unexpected existing/i,
    );
    const [matchingPerson] = plannedStaff;
    await assertRejectedFixture(
      source,
      seed,
      (manager) =>
        addExistingStaff(
          manager,
          matchingPerson.placement,
          { ...matchingPerson, email: collisionEmail },
          existingVerifier,
        ),
      /email.*collision|collision.*email|unexpected existing|not owned/i,
    );
    await assertRejectedFixture(
      source,
      seed,
      async (manager) => {
        for (const [index, name] of [
          'Pranav Joshi',
          'Omkar Kulkarni',
        ].entries()) {
          await addExistingStaff(
            manager,
            placements['AN/Sales'],
            {
              name,
              email: `quota${index}@tms.invalid`,
              role: 'SUPERVISOR',
            },
            existingVerifier,
          );
        }
      },
      /over quota|over-quota|exceeds/i,
    );
    await assertRollback(source, seed, before);

    const expectedScopes = [
      {
        code: 'AN',
        departments: 3,
        createdSupervisors: 3,
        createdEmployees: 9,
        activeSupervisors: 3,
        activeEmployees: 9,
      },
      {
        code: 'PDC',
        departments: 3,
        createdSupervisors: 2,
        createdEmployees: 8,
        activeSupervisors: 3,
        activeEmployees: 9,
      },
      {
        code: 'PSA',
        departments: 3,
        createdSupervisors: 3,
        createdEmployees: 9,
        activeSupervisors: 3,
        activeEmployees: 9,
      },
    ];
    const noNewStaff = expectedScopes.map((scope) => ({
      ...scope,
      createdSupervisors: 0,
      createdEmployees: 0,
    }));
    const orderedScopes = ({ scopes }) =>
      [...scopes].sort((a, b) => a.code.localeCompare(b.code));
    const combinedCreations = ({ scopes }) =>
      scopes.reduce(
        (total, scope) =>
          total + scope.createdSupervisors + scope.createdEmployees,
        0,
      );
    const concurrent = await Promise.all([
      source.transaction(seed),
      source.transaction(seed),
    ]);
    concurrent.sort((a, b) => combinedCreations(b) - combinedCreations(a));
    assert.deepEqual(concurrent.map(orderedScopes), [
      expectedScopes,
      noNewStaff,
    ]);
    const seeded = await snapshot(source);
    assertPreserved(before, seeded);
    assertHeadcount(seeded, placements);
    assert.equal(seeded.users.length, 37);
    assert.equal(seeded.employees.length, 36);
    assert.equal(seeded.memberships.length, 38);
    assert.equal(seeded.roster.length, 36);
    assert.equal(seeded.supervision.length, 9);

    const newUsers = seeded.users.filter(({ email }) =>
      expectedEmails.includes(email),
    );
    assert.equal(newUsers.length, 34);
    assert.equal(
      new Set(newUsers.map(({ password_hash }) => password_hash)).size,
      34,
    );
    for (const [index, person] of plannedStaff.entries()) {
      const user = newUsers.find(
        ({ email }) => email === expectedEmails[index],
      );
      assert.ok(user, 'Planned login was missing');
      assert.equal(user.display_name, person.name);
      assert.equal(user.role, person.role);
      assert.equal(user.auth_version, 1);
      assert.equal(user.is_shared_team_account, false);
      assert.equal(user.whatsapp_number, null);
      assert.equal(user.whatsapp_verified_at, null);
      assert.equal(getRounds(user.password_hash), 12);
      const membership = seeded.memberships.find(
        ({ user_id }) => user_id === user.id,
      );
      const employee = seeded.employees.find(
        ({ id }) => id === membership.employee_id,
      );
      assert.equal(employee.name, person.name);
      assert.equal(employee.whatsapp_number, null);
      assert.equal(employee.whatsapp_verified_at, null);
      assert.deepEqual(
        seeded.roster.filter(({ employee_id }) => employee_id === employee.id),
        [
          {
            company_id: person.placement.companyId,
            employee_id: employee.id,
            department_id: person.placement.departmentId,
          },
        ],
      );
    }
    const passwordsMatch = await Promise.all(
      newUsers.map(({ password_hash }) =>
        verifyPassword(initialPassword, password_hash),
      ),
    );
    assert.ok(
      passwordsMatch.every(Boolean),
      'A seeded bcrypt verifier rejected the initial password',
    );

    const rerun = await source.transaction(seed);
    assert.deepEqual(orderedScopes(rerun), noNewStaff);
    assert.ok(
      isDeepStrictEqual(await snapshot(source), seeded),
      'Rerun changed the committed state',
    );
    console.log(
      'PASS: 34 staff accounts, exact department quotas, Supervisor scopes, bcrypt passwords, safe reruns, and atomic conflict rollback.',
    );
  } finally {
    if (source.isInitialized) await source.destroy();
  }
};
