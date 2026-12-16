/* Run through the disposable dashboard fixture in run-task-progress.integration.cjs. */
'use strict';

const assert = require('node:assert/strict');
const { CoreService } = require('../src/modules/core/core.service.ts');
const {
  DashboardService,
} = require('../src/modules/dashboard/dashboard.service.ts');

module.exports = async function verifyDashboardOverview({
  db,
  admin,
  supervisor,
  company,
  otherCompany,
  department,
  otherDepartment,
}) {
  // The harness owns this new local database. Keep company membership and department
  // authorization real; only resolve fixture identities in place of a web login.
  assert.equal(db.options.host, '127.0.0.1');
  assert.equal(db.options.database, 'tms_progress_app');
  const [employee] = await db.query(
    `SELECT u.id,u.role,u.display_name,u.email,u.auth_version,
    m.employee_id FROM public.company_memberships m JOIN public.users u ON u.id=m.user_id
    JOIN public.employee_departments p ON p.company_id=m.company_id AND p.employee_id=m.employee_id
    WHERE m.company_id=$1 AND m.role='EMPLOYEE' AND p.department_id=$2 LIMIT 1`,
    [company.id, department.id],
  );
  const actors = new Map([admin, supervisor, employee].map((a) => [a.id, a]));
  class FixtureCore extends CoreService {
    async db() {
      return db;
    }
    async actor(id) {
      return actors.get(id);
    }
  }
  const dashboard = new DashboardService(new FixtureCore());
  const overview = (who, tenant = company) =>
    dashboard.getOverview(who.id, tenant.id);
  await assert.rejects(overview(employee), { status: 403 });
  await assert.rejects(overview(supervisor, otherCompany), { status: 403 });
  const before = await overview(admin);
  const teamBefore = await overview(supervisor);
  const second = await overview(admin, otherCompany);
  assert.equal(second.companyId, otherCompany.id);
  assert.deepEqual(second.tasks, { inProgress: 0, completed: 0, overdue: 0 });
  assert.equal(teamBefore.report.submittedAt, null);

  let serial = 0;
  async function task(
    title,
    placement = department,
    temporary = false,
    completed = false,
  ) {
    const [t] = await db.query(
      `INSERT INTO public.tasks(company_id,created_by_user_id,origin,title,reference_id,department_id,
      status,started_at,completed_at,due_at) VALUES ($1,$2,'WEB',$3,$4,$5,$6,now(),CASE WHEN $7 THEN now() END,
      now()-interval '1 day') RETURNING id,title`,
      [
        company.id,
        supervisor.id,
        title,
        'TSK-OV' + String(++serial).padStart(4, '0'),
        placement.id,
        completed ? 'COMPLETED' : 'IN_PROGRESS',
        completed,
      ],
    );
    let temporaryId = null;
    if (temporary) {
      const [worker] = await db.query(
        `INSERT INTO public.temporary_employees (company_id,department_id,name,created_by_user_id)
        VALUES ($1,$2,'Overview temporary worker',$3) RETURNING id`,
        [company.id, placement.id, supervisor.id],
      );
      temporaryId = worker.id;
    }
    const [assignment] = await db.query(
      `INSERT INTO public.task_assignments(company_id,task_id,assignment_type,employee_id,
      temporary_employee_id,assigned_by_user_id,status,started_at,completed_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,now(),CASE WHEN $8 THEN now() END) RETURNING id`,
      [
        company.id,
        t.id,
        temporary ? 'TEMPORARY' : 'INTERNAL',
        temporary ? null : employee.employee_id,
        temporaryId,
        supervisor.id,
        completed ? 'COMPLETED' : 'IN_PROGRESS',
        completed,
      ],
    );
    return { ...t, assignmentId: assignment.id };
  }
  const returned = await task('Returned item');
  const awaitingAdmin = await task('Awaiting admin decision');
  const resubmitted = await task('Revised submission');
  const rejected = await task('Employee rework');
  const awaiting = await task('Awaiting supervisor');
  const frozen = await task('Awaiting reschedule decision');
  await task('Outside allowed department', otherDepartment);
  await task('Completed task', department, false, true);
  await task('Temporary assignment', department, true);
  const [request] = await db.query(
    `INSERT INTO public.task_reschedule_requests (company_id,task_id,assignment_id,
    requester_user_id,department_id,routing_department_ids,requested_date,reason,create_key,stage,
    supervisor_user_id,supervisor_decided_at,supervisor_decision) VALUES
    ($1,$2,$3,$4,$5,ARRAY[$5::uuid],current_date+2,'Fixture',gen_random_uuid(),'PENDING_ADMIN',$6,now(),'APPROVE')
    RETURNING id`,
    [
      company.id,
      frozen.id,
      frozen.assignmentId,
      employee.id,
      department.id,
      supervisor.id,
    ],
  );
  await db.query(
    `INSERT INTO public.task_recurrences(company_id,created_by_user_id,title,assigned_employee_ids,
    temporary_employee_ids,frequency,start_date,next_execution_date,is_active)
    SELECT $1,$2,'Fixture repeat',ARRAY[$3::uuid],'{}','DAILY',current_date,next_day,enabled
    FROM (VALUES (current_date,true),(current_date,false),(NULL::date,true)) s(next_day,enabled)`,
    [company.id, admin.id, employee.employee_id],
  );
  const [report] = await db.query(
    `INSERT INTO public.supervisor_task_reports(company_id,supervisor_user_id,local_date,request_key)
    VALUES ($1,$2,(now() AT TIME ZONE 'Asia/Kolkata')::date,gen_random_uuid()) RETURNING id`,
    [company.id, supervisor.id],
  );

  async function evidence(work, stage, reportId = null, older = false) {
    const [item] = await db.query(
      `WITH p AS (INSERT INTO public.task_progress_updates(company_id,assignment_id,kind,source,
      recorded_by_user_id,note,occurred_at,recorded_at,department_id) VALUES ($1,$2,'PROGRESS','WEB',$3,'Evidence',
      now(),now()-CASE WHEN $4 THEN interval '1 hour' ELSE interval '0' END,$5) RETURNING id)
      INSERT INTO public.task_hierarchy_items(company_id,task_id,assignment_id,employee_user_id,local_date,progress_update_id,
        supervisor_user_id,admin_user_id,supervisor_report_id,stage)
      SELECT $1,$6,$2,$3,(now() AT TIME ZONE 'Asia/Kolkata')::date,p.id,$7,$8,$9,$10 FROM p RETURNING id`,
      [
        company.id,
        work.assignmentId,
        employee.id,
        older,
        department.id,
        work.id,
        supervisor.id,
        admin.id,
        reportId,
        stage,
      ],
    );
    return item;
  }
  await evidence(returned, 'SUPERVISOR_REWORK', report.id);
  await evidence(awaitingAdmin, 'ADMIN_REVIEW', report.id);
  await evidence(awaiting, 'SUPERVISOR_REVIEW');
  await evidence(rejected, 'EMPLOYEE_REWORK');
  const prior = await evidence(resubmitted, 'EMPLOYEE_REWORK', null, true);
  await db.query(
    `INSERT INTO public.task_hierarchy_events(company_id,task_id,assignment_id,item_id,actor_user_id,actor_role,
    event_type,stage,recipient_user_id,message,item_revision,local_date,occurred_at)
    VALUES ($1,$2,$3,$4,$5,'SUPERVISOR','SUPERVISOR_REJECTED','EMPLOYEE_REWORK',$6,'Revise this update',1,current_date,
      now()-interval '30 minutes')`,
    [
      company.id,
      resubmitted.id,
      resubmitted.assignmentId,
      prior.id,
      supervisor.id,
      employee.id,
    ],
  );
  await evidence(resubmitted, 'SUPERVISOR_REVIEW');
  const owner = await overview(admin);
  const team = await overview(supervisor);
  assert.equal(owner.tasks.inProgress, before.tasks.inProgress + 7);
  assert.equal(owner.tasks.overdue, before.tasks.overdue + 7);
  assert.equal(owner.tasks.completed, before.tasks.completed + 1);
  assert.equal(team.tasks.inProgress, teamBefore.tasks.inProgress + 6);
  assert.equal(team.tasks.overdue, teamBefore.tasks.overdue + 6);
  assert.equal(team.tasks.completed, teamBefore.tasks.completed + 1);
  assert.equal(
    team.tasks.temporaryAssignments,
    teamBefore.tasks.temporaryAssignments + 1,
  );
  assert.deepEqual(owner.repeat, { active: 1, paused: 1 });
  assert.deepEqual(owner.pending.reschedules, [
    { id: request.id, taskId: frozen.id, title: frozen.title },
  ]);
  assert.deepEqual(
    owner.pending.returned.map((r) => r.taskId),
    [returned.id],
  );
  assert.deepEqual(
    owner.pending.awaitingReview.map((r) => r.taskId),
    [awaitingAdmin.id],
  );
  assert.deepEqual(team.report.returned, owner.pending.returned);
  assert.deepEqual(team.report.pendingDecisions, owner.pending.awaitingReview);
  assert.ok(team.report.submittedAt);
  assert.deepEqual(
    team.reviews.rejected.map((r) => r.taskId),
    [rejected.id],
  );
  assert.deepEqual(
    team.reviews.resubmitted.map((r) => r.taskId),
    [resubmitted.id],
  );
  assert.deepEqual(
    team.reviews.awaiting.map((r) => r.taskId),
    [awaiting.id],
  );
  assert.deepEqual(await overview(admin, otherCompany), second);
  console.log(
    'PASS: dashboard metrics, real company and department scopes, resubmissions, returns, and schedule status.',
  );
};
