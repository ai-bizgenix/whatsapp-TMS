'use strict';

const assert = require('node:assert/strict');
const {
  StartPendingTaskAssignments1795055400033,
} = require('../archive/migrations/1795055400033-StartPendingTaskAssignments.ts');
const { dailySummary } = require('../src/modules/report/daily-summary.ts');

module.exports = async function verifyTaskAutoStartMigration({
  fullSchema,
  runtime,
  company,
  otherCompany,
  admin,
  legacyTask,
}) {
  const migration = new StartPendingTaskAssignments1795055400033();
  await assert.rejects(
    runtime.transaction(async (manager) => {
      await migration.up(manager.queryRunner);
    }),
    /backfill with access to all company rows/,
  );

  // Seed additional legacy states, exercise the backfill, then discard these
  // test-only rows before the harness applies the normal migration ledger.
  const runner = fullSchema.createQueryRunner();
  try {
    await runner.startTransaction();
    await runner.query(
      "INSERT INTO public.company_memberships (company_id, user_id, role) VALUES ($1, $2, 'ADMIN')",
      [otherCompany.id, admin.id],
    );
    const [employee, colleague, activeColleague] = await runner.query(
      `INSERT INTO public.employees (company_id, name)
       VALUES ($1, 'Migration recipient'), ($1, 'Completed colleague'), ($1, 'Ongoing colleague') RETURNING id`,
      [otherCompany.id],
    );
    const [department] = await runner.query(
      `INSERT INTO public.departments (company_id, name)
       VALUES ($1, 'Auto-start history fixture') RETURNING id`,
      [otherCompany.id],
    );
    const otherTasks = await runner.query(
      `INSERT INTO public.tasks (
         company_id, created_by_user_id, origin, title, due_at, reference_id,
         status, started_at, completed_at, created_at, updated_at, department_id
       )
       SELECT $1, $2, 'WEB', fixture.title, '2099-01-01', fixture.reference_id,
              fixture.status::public.work_status, fixture.started_at::timestamptz,
              fixture.completed_at::timestamptz, '2001-01-02', '2001-01-05',
              CASE WHEN fixture.status = 'PENDING' THEN $3::uuid END
       FROM (VALUES
         ('Backfill pending', 'TSK-AST001', 'PENDING', NULL, NULL),
         ('Backfill ongoing', 'TSK-AST002', 'IN_PROGRESS', '2001-01-02', NULL),
         ('Backfill completed', 'TSK-AST003', 'COMPLETED', '2001-01-02', '2001-01-05')
       ) AS fixture(title, reference_id, status, started_at, completed_at)
       RETURNING id, status`,
      [otherCompany.id, admin.id, department.id],
    );
    const pending = otherTasks.find(({ status }) => status === 'PENDING');
    const ongoing = otherTasks.find(({ status }) => status === 'IN_PROGRESS');
    const completed = otherTasks.find(({ status }) => status === 'COMPLETED');
    await runner.query(
      `INSERT INTO public.task_assignments (
         company_id, task_id, employee_id, assigned_by_user_id, status,
         assigned_at, started_at, completed_at, updated_at
       ) VALUES
         ($1, $2, $5, $7, 'PENDING', '2001-01-01', NULL, NULL, '2001-01-01'),
         ($1, $3, $5, $7, 'PENDING', '2001-01-04', NULL, NULL, '2001-01-04'),
         ($1, $3, $6, $7, 'COMPLETED', '2001-01-02', '2001-01-02', '2001-01-05', '2001-01-05'),
         ($1, $3, $8, $7, 'IN_PROGRESS', '2001-01-02', '2001-01-03', NULL, '2001-01-04'),
         ($1, $4, $6, $7, 'COMPLETED', '2001-01-02', '2001-01-02', '2001-01-05', '2001-01-05')`,
      [
        otherCompany.id,
        pending.id,
        ongoing.id,
        completed.id,
        employee.id,
        colleague.id,
        admin.id,
        activeColleague.id,
      ],
    );
    const taskIds = [legacyTask.id, ...otherTasks.map(({ id }) => id)];
    const snapshot = async () => ({
      tasks: await runner.query(
        'SELECT * FROM public.tasks WHERE id = ANY($1::uuid[]) ORDER BY id',
        [taskIds],
      ),
      assignments: await runner.query(
        'SELECT * FROM public.task_assignments WHERE task_id = ANY($1::uuid[]) ORDER BY id',
        [taskIds],
      ),
      progress: await runner.query(
        `SELECT p.* FROM public.task_progress_updates p
         JOIN public.task_assignments a ON a.company_id = p.company_id AND a.id = p.assignment_id
         WHERE a.task_id = ANY($1::uuid[]) ORDER BY p.id`,
        [taskIds],
      ),
      history: await runner.query(
        'SELECT * FROM public.task_assignment_history WHERE task_id = ANY($1::uuid[]) ORDER BY id',
        [taskIds],
      ),
    });
    const before = await snapshot();
    assert.ok(before.progress.length > 0);
    assert.ok(before.history.length > 0);
    assert.ok(before.assignments.some(({ unassigned_at }) => unassigned_at));
    const departmentSummary = () =>
      dailySummary(runner.manager, otherCompany.id, {
        startDate: '2001-01-01',
        endDate: '2001-01-06',
        departmentId: department.id,
      });
    const historicalReport = await departmentSummary();
    assert.equal(historicalReport.totalPendingTasks, 1);
    assert.deepEqual(historicalReport.employeeTaskBreakdown, [
      {
        employeeId: employee.id,
        employeeName: 'Migration recipient',
        pending: 1,
        completed: 0,
      },
    ]);
    await migration.up(runner);
    assert.deepEqual(await departmentSummary(), historicalReport);
    const after = await snapshot();
    assert.equal(after.assignments.length, before.assignments.length);
    assert.equal(after.tasks.length, before.tasks.length);
    assert.deepEqual(after.progress, before.progress);
    assert.deepEqual(after.history, before.history);
    const cutover = after.assignments.find(
      ({ task_id }) => task_id === pending.id,
    ).updated_at;
    for (const initial of before.assignments) {
      const saved = after.assignments.find(({ id }) => id === initial.id);
      if (initial.status === 'PENDING' && initial.unassigned_at === null) {
        assert.ok(saved.updated_at > initial.updated_at);
        assert.deepEqual(saved, {
          ...initial,
          status: 'IN_PROGRESS',
          started_at: initial.assigned_at,
          updated_at: cutover,
        });
      } else {
        assert.deepEqual(saved, initial);
      }
    }
    for (const initial of before.tasks) {
      const saved = after.tasks.find(({ id }) => id === initial.id);
      if (initial.status === 'PENDING') {
        assert.deepEqual(saved, {
          ...initial,
          status: 'IN_PROGRESS',
          started_at: initial.created_at,
        });
      } else {
        assert.deepEqual(saved, initial);
      }
    }
    await migration.up(runner);
    assert.deepEqual(await snapshot(), after);
    await assert.rejects(migration.down(), /could overwrite legitimate work/);
  } finally {
    if (runner.isTransactionActive) await runner.rollbackTransaction();
    await runner.release();
  }
};
