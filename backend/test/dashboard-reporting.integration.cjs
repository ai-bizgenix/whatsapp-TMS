'use strict';

const assert = require('node:assert/strict');
const {
  readAdminReporting,
  readSupervisorReporting,
} = require('../src/modules/dashboard/dashboard-reporting.ts');

async function seedDashboardReporting(db) {
  assert.equal(db.options.host, '127.0.0.1');
  assert.equal(db.options.database, 'tms_progress_app');
  const [{ empty }] = await db.query(
    'SELECT NOT EXISTS (SELECT FROM public.companies) AS empty',
  );
  assert.equal(
    empty,
    true,
    'Dashboard fixtures require a new, empty disposable database',
  );
  const [company, otherCompany] = await db.query(
    `INSERT INTO public.companies (name, whatsapp_prefix, timezone) VALUES
     ('Dashboard One', 'DASH ONE', 'Asia/Kolkata'), ('Dashboard Two', 'DASH TWO', 'Asia/Kolkata')
     RETURNING id, name`,
  );
  const [department, otherDepartment, foreignDepartment] = await db.query(
    `INSERT INTO public.departments (company_id, name) VALUES ($1,'Floor'), ($1,'Receiving'), ($2,'Office')
     RETURNING id,name`,
    [company.id, otherCompany.id],
  );
  const [{ date, today }] = await db.query(`SELECT
    ((now() AT TIME ZONE 'Asia/Kolkata')::date - 1)::text AS date,
    (now() AT TIME ZONE 'Asia/Kolkata')::date::text AS today`);
  const morning = date + 'T08:00:00+05:30';
  const midnight = today + 'T00:00:00+05:30';

  async function user(name, role) {
    const [actor] = await db.query(
      `INSERT INTO public.users (email, display_name, password_hash, role)
       VALUES ($1,$2,'unused',$3) RETURNING id, role, display_name, email, auth_version`,
      [name.toLowerCase() + '@dashboard.invalid', name, role],
    );
    return actor;
  }
  const admin = await user('Owner', 'ADMIN');
  await db.query(
    `INSERT INTO public.company_memberships (company_id, user_id, role)
     VALUES ($1,$3,'ADMIN'), ($2,$3,'ADMIN')`,
    [company.id, otherCompany.id, admin.id],
  );
  async function teamMember(
    name,
    role = 'EMPLOYEE',
    placement = department,
    tenant = company,
    joined = morning,
  ) {
    const actor = await user(name, role);
    const [employee] = await db.query(
      'INSERT INTO public.employees (company_id, name, created_at) VALUES ($1,$2,$3) RETURNING id, name',
      [tenant.id, name, joined],
    );
    await db.query(
      'INSERT INTO public.company_memberships (company_id,user_id,role,employee_id,created_at) VALUES ($1,$2,$3,$4,$5)',
      [tenant.id, actor.id, role, employee.id, joined],
    );
    await db.query(
      'INSERT INTO public.employee_departments (company_id,employee_id,department_id) VALUES ($1,$2,$3)',
      [tenant.id, employee.id, placement.id],
    );
    if (role === 'SUPERVISOR') {
      await db.query(
        "INSERT INTO public.supervisor_departments (company_id,supervisor_user_id,department_id,role) VALUES ($1,$2,$3,'SUPERVISOR')",
        [tenant.id, actor.id, placement.id],
      );
    }
    return { actor, employee };
  }
  const { actor: supervisor } = await teamMember('Lead', 'SUPERVISOR');
  await teamMember('Deputy', 'SUPERVISOR', otherDepartment);
  await teamMember(
    'ForeignLead',
    'SUPERVISOR',
    foreignDepartment,
    otherCompany,
  );
  await teamMember('NewLead', 'SUPERVISOR', department, company, midnight);
  await db.query(
    `INSERT INTO public.supervisor_task_reports (company_id,supervisor_user_id,local_date,request_key,submitted_at)
     VALUES ($1,$2,$3,gen_random_uuid(),$4)`,
    [company.id, supervisor.id, date, morning],
  );
  const submitted = await teamMember('Sent');
  const frozen = await teamMember('Frozen');
  const resumed = await teamMember('Resumed');
  const missing = await teamMember('Missing');
  const collector = await teamMember('Collector');
  await teamMember('Idle');
  const outsider = await teamMember('Outside', 'EMPLOYEE', otherDepartment);
  await teamMember('NewToday', 'EMPLOYEE', department, company, midnight);

  let serial = 0;
  async function assignment(
    personId,
    temporary = false,
    placement = department,
  ) {
    const [task] = await db.query(
      `INSERT INTO public.tasks
       (company_id,created_by_user_id,origin,title,reference_id,department_id,status,created_at,started_at)
       VALUES ($1,$2,'WEB',$3,$4,$5,'IN_PROGRESS',$6,$6) RETURNING id`,
      [
        company.id,
        admin.id,
        'Dashboard historical work',
        'TSK-' + String(++serial).padStart(6, '0'),
        placement.id,
        morning,
      ],
    );
    const [work] = await db.query(
      `INSERT INTO public.task_assignments
       (company_id,task_id,assigned_by_user_id,assignment_type,employee_id,temporary_employee_id,status,assigned_at,started_at)
       VALUES ($1,$2,$3,$4,$5,$6,'IN_PROGRESS',$7,$7) RETURNING id`,
      [
        company.id,
        task.id,
        admin.id,
        temporary ? 'TEMPORARY' : 'INTERNAL',
        temporary ? null : personId,
        temporary ? personId : null,
        morning,
      ],
    );
    return { taskId: task.id, assignmentId: work.id };
  }
  const sentWork = await assignment(submitted.employee.id);
  await db.query(
    `INSERT INTO public.employee_daily_task_submissions
     (company_id,employee_id,local_date,submitted_at,eligible_task_count,updated_task_count,eligible_task_ids)
     VALUES ($1,$2,$3,$4,1,1,ARRAY[$5::uuid])`,
    [
      company.id,
      submitted.employee.id,
      date,
      date + 'T23:59:59.999998+05:30',
      sentWork.taskId,
    ],
  );
  // The employee submitted before the last assignment was withdrawn that same day.
  await db.query(
    'UPDATE public.task_assignments SET unassigned_at = $3 WHERE company_id = $1 AND id = $2',
    [company.id, sentWork.assignmentId, date + 'T23:59:59.999999+05:30'],
  );
  await assignment(missing.employee.id);
  await assignment(outsider.employee.id, false, otherDepartment);
  const frozenWork = await assignment(frozen.employee.id);
  const resumedWork = await assignment(resumed.employee.id);
  for (const [member, work, approved] of [
    [frozen, frozenWork, false],
    [resumed, resumedWork, true],
  ]) {
    // Yesterday's approved date releases eligibility even if the reactivation worker has not run.
    await db.query(
      `INSERT INTO public.task_reschedule_requests
       (company_id,task_id,assignment_id,requester_user_id,department_id,routing_department_ids,requested_date,reason,
        create_key,frozen_at,stage,supervisor_user_id,supervisor_decided_at,supervisor_decision,
        admin_user_id,admin_decided_at,admin_decision,approved_date)
       VALUES ($1,$2,$3,$4,$5,ARRAY[$5::uuid],$6,'Moving date',gen_random_uuid(),$7,$8,$9,$10,$11,$12,$10,$11,$13)`,
      [
        company.id,
        work.taskId,
        work.assignmentId,
        member.actor.id,
        department.id,
        approved ? date : today,
        morning,
        approved ? 'APPROVED_FROZEN' : 'PENDING_SUPERVISOR',
        approved ? supervisor.id : null,
        approved ? date + 'T12:00:00+05:30' : null,
        approved ? 'APPROVE' : null,
        approved ? admin.id : null,
        approved ? date : null,
      ],
    );
  }
  const [temp] = await db.query(
    `INSERT INTO public.temporary_employees (company_id,department_id,name,created_by_user_id)
     VALUES ($1,$2,'Day Worker',$3) RETURNING id`,
    [company.id, department.id, supervisor.id],
  );
  const tempWork = await assignment(temp.id, true);
  await db.query(
    `INSERT INTO public.temporary_reporting_responsibilities
     (company_id,task_id,assignment_id,supervisor_user_id,admin_user_id,collector_employee_id,changed_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [
      company.id,
      tempWork.taskId,
      tempWork.assignmentId,
      supervisor.id,
      admin.id,
      collector.employee.id,
      morning,
    ],
  );
  return {
    db,
    admin,
    supervisor,
    company,
    otherCompany,
    department,
    otherDepartment,
    date,
  };
}

async function verifyDashboardReporting({
  db,
  company,
  otherCompany,
  department,
  date,
}) {
  const scope = {
    companyId: company.id,
    supervisorDepartmentIds: [department.id],
  };
  const reporting = await readSupervisorReporting(db.manager, scope, date);
  const names = (rows) => rows.map((row) => row.name);
  assert.deepEqual(names(reporting.submittedEmployees), ['Sent']);
  assert.deepEqual(names(reporting.missingEmployees), [
    'Collector',
    'Missing',
    'Resumed',
  ]);
  assert.deepEqual(names(reporting.noEligibleEmployees), ['Frozen', 'Idle']);
  const noTeam = await readSupervisorReporting(
    db.manager,
    { ...scope, supervisorDepartmentIds: [] },
    date,
  );
  assert.deepEqual(noTeam, {
    date,
    submittedEmployees: [],
    missingEmployees: [],
    noEligibleEmployees: [],
  });
  const overview = await readAdminReporting(db.manager, scope, date);
  assert.deepEqual(names(overview.submittedSupervisors), ['Lead']);
  assert.deepEqual(names(overview.missingSupervisors), ['Deputy']);
  assert.deepEqual(
    overview.missingDepartments.map((d) => [d.name, names(d.employees)]),
    [
      ['Floor', ['Collector', 'Missing', 'Resumed']],
      ['Receiving', ['Outside']],
    ],
  );
  const secondCompany = await readAdminReporting(
    db.manager,
    { companyId: otherCompany.id },
    date,
  );
  assert.deepEqual(names(secondCompany.missingSupervisors), ['ForeignLead']);
  assert.deepEqual(secondCompany.submittedSupervisors, []);
  assert.deepEqual(secondCompany.missingDepartments, []);
  console.log(
    'PASS: historical dashboard receipts, freeze/release, temporary collection, company and team scope.',
  );
}

module.exports = { seedDashboardReporting, verifyDashboardReporting };
