import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canUpdateReport, employeeTaskInView, reportingInView, taskWorkflow } from '../src/app/tasks/task-presentation.ts';

const owner = { id: 'owner', roles: ['ADMIN'] };
const assignee = { id: 'assignee', roles: ['EMPLOYEE'] };
const supervisor = { id: 'supervisor', roles: ['SUPERVISOR'] };
const inProgress = { status: 'IN_PROGRESS', assignedEmployeeIds: [assignee.id] };

test('a freeze applies to the requested responsibility on mixed employee tasks and direct links', () => {
  const report = { status: 'IN_PROGRESS', hierarchyCompleted: false, assignmentId: 'temp' };
  const ownFrozen = { ...inProgress, ownAssignmentFrozen: true, reportingAssignments: [] };
  assert.equal(taskWorkflow(ownFrozen, assignee).canProgress, false);
  assert.equal(employeeTaskInView(ownFrozen, 'active'), false);
  assert.equal(employeeTaskInView({ ...ownFrozen, reportingAssignments: [report] }, 'active'), true);

  const reportFrozen = { ...report, frozen: true };
  assert.equal(reportingInView(reportFrozen, 'active'), false);
  assert.equal(canUpdateReport(reportFrozen, 'active', 'NOT_SUBMITTED'), false);
  assert.equal(employeeTaskInView({ ...inProgress, reportingAssignments: [reportFrozen] }, 'active'), true);
  assert.equal(taskWorkflow(inProgress, assignee).canProgress, true);
});

test('report actions use the exact reporting assignment after the daily receipt', () => {
  const first = { assignmentId: 'first', status: 'COMPLETED', awaitingDailySubmission: true, hierarchyCompleted: false };
  const second = { ...first, assignmentId: 'second', status: 'IN_PROGRESS', submitted: true };
  assert.equal(canUpdateReport(first, 'active', 'NOT_SUBMITTED'), true);
  assert.equal(canUpdateReport(first, 'active', 'SUBMITTED', [second.assignmentId]), false);
  assert.equal(canUpdateReport(second, 'active', 'SUBMITTED', [second.assignmentId]), true);
  assert.equal(canUpdateReport(second, 'active', 'NOT_SUBMITTED'), true);
  assert.equal(canUpdateReport(first, 'active', undefined), false);
  assert.equal(taskWorkflow({ ...inProgress, assignedEmployeeIds: [] }, assignee).canProgress, false);
});

test('mixed tasks follow both backend tab projections even when the two responsibilities have different statuses', () => {
  const work = { assignmentId: 'temp-a', status: 'IN_PROGRESS', awaitingDailySubmission: false, hierarchyCompleted: false };
  const mixed = { status: 'COMPLETED', ownAssignmentStatus: 'COMPLETED', ownAssignmentInTab: false, reportingAssignments: [work] };
  assert.equal(employeeTaskInView(mixed, 'active'), true);
  assert.equal(employeeTaskInView(mixed, 'done'), false);
  assert.equal(employeeTaskInView({ ...mixed, ownAssignmentInTab: true, reportingAssignments: [] }, 'done'), true);
  const done = { ...work, status: 'COMPLETED' };
  const reportOnly = { status: 'COMPLETED', ownAssignmentStatus: null, reportingAssignments: [done, work] };
  assert.equal(employeeTaskInView(reportOnly, 'done'), true);
  assert.equal(employeeTaskInView(reportOnly, 'active'), true);
  assert.equal(employeeTaskInView({ ...reportOnly, reportingAssignments: [{ ...done, hierarchyCompleted: true }] }, 'done'), false);
});

test('places submitted, waiting and released reports independently of the task status', () => {
  const done = { assignmentId: 'first', status: 'COMPLETED', awaitingDailySubmission: false, hierarchyCompleted: false };
  assert.equal(reportingInView(done, 'done'), true);
  assert.equal(reportingInView(done, 'active'), false);
  assert.equal(canUpdateReport(done, 'done', 'NOT_SUBMITTED'), false);
  assert.equal(reportingInView({ ...done, awaitingDailySubmission: true }, 'active'), true);
  assert.equal(reportingInView({ ...done, hierarchyCompleted: true }, 'done'), false);
});

test('filters the work type and selected temporary employee independently on each task tab', () => {
  const report = { temporaryEmployeeId: 'sam', status: 'IN_PROGRESS' };
  const mixed = { status: 'COMPLETED', ownAssignmentStatus: 'COMPLETED', reportingAssignments: [report] };
  assert.equal(employeeTaskInView(mixed, 'active', 'tasks'), false);
  assert.equal(employeeTaskInView(mixed, 'done', 'tasks'), true);
  assert.equal(employeeTaskInView(mixed, 'active', 'reports', 'sam'), true);
  assert.equal(employeeTaskInView(mixed, 'active', 'reports', 'nina'), false);
  assert.equal(employeeTaskInView(mixed, 'done', 'reports'), false);
});

test('an assigned employee can progress ongoing work immediately', () => {
  assert.deepEqual(taskWorkflow(inProgress, assignee), {
    canEdit: false,
    canProgress: true,
    canForward: false,
    showForwarded: false,
  });
  assert.equal(taskWorkflow({ ...inProgress, status: 'COMPLETED' }, assignee).canProgress, false);
  assert.equal(taskWorkflow(inProgress, { ...assignee, id: 'other' }).canProgress, false);
});

test('an Owner can edit open work without employee actions', () => {
  assert.deepEqual(taskWorkflow({ ...inProgress, assignedEmployeeIds: [owner.id] }, owner), {
    canEdit: true,
    canProgress: false,
    canForward: false,
    showForwarded: false,
  });
  assert.equal(taskWorkflow({ ...inProgress, status: 'COMPLETED' }, owner).canEdit, false);
});

test('a Supervisor can edit tasks in scope and progress only their own assignment', () => {
  assert.equal(taskWorkflow(inProgress, supervisor).canEdit, false);
  assert.equal(taskWorkflow({ ...inProgress, canManage: true }, supervisor).canEdit, true);
  assert.equal(taskWorkflow({ ...inProgress, canManage: true }, supervisor).canProgress, false);
  const own = { ...inProgress, canManage: false, assignedEmployeeIds: [supervisor.id] };
  assert.deepEqual(taskWorkflow(own, supervisor), {
    canEdit: false,
    canProgress: true,
    canForward: false,
    showForwarded: false,
  });
  assert.equal(taskWorkflow({ ...own, status: 'COMPLETED' }, supervisor).canProgress, false);
});

test('Supervisor forwarding uses backend capability until the task is forwarded', () => {
  const completed = { status: 'COMPLETED', assignedEmployeeIds: [supervisor.id] };
  assert.equal(taskWorkflow(completed, supervisor).canForward, false);
  assert.equal(taskWorkflow({ ...completed, canForward: false }, supervisor).canForward, false);
  assert.equal(taskWorkflow({ ...completed, canForward: true }, supervisor).canForward, true);
  assert.equal(taskWorkflow({ ...completed, canForward: true, forwardedByMe: true }, supervisor).canForward, false);
  assert.equal(taskWorkflow({ ...completed, canForward: true }, assignee).canForward, false);
  assert.equal(taskWorkflow({ ...completed, canForward: true }, owner).canForward, false);
});

test('Supervisor forwarding badge remains independent of progress state and other roles', () => {
  assert.equal(taskWorkflow(inProgress, supervisor).showForwarded, false);
  assert.equal(taskWorkflow({ ...inProgress, forwardedByMe: false }, supervisor).showForwarded, false);
  const forwarded = { ...inProgress, forwardedByMe: true };
  assert.equal(taskWorkflow(forwarded, supervisor).showForwarded, true);
  assert.equal(taskWorkflow(forwarded, supervisor).canProgress, false);
  assert.equal(taskWorkflow(forwarded, assignee).canProgress, true);
  assert.equal(taskWorkflow({ ...forwarded, status: 'COMPLETED' }, supervisor).showForwarded, true);
  assert.equal(taskWorkflow(forwarded, assignee).showForwarded, false);
  assert.equal(taskWorkflow(forwarded, owner).showForwarded, false);
});

test('the forwarded Supervisor has no write actions even with outdated assignee data', () => {
  const task = {
    ...inProgress,
    assignedEmployeeIds: [supervisor.id, assignee.id],
    forwardedByMe: true,
    canForward: true,
    canManage: true,
  };
  assert.deepEqual(taskWorkflow(task, supervisor), {
    canEdit: false,
    canProgress: false,
    canForward: false,
    showForwarded: true,
  });
  assert.equal(taskWorkflow(task, assignee).canProgress, true);
});
