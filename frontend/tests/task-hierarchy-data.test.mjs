import assert from 'node:assert/strict';
import { test } from 'node:test';
import { employeeHierarchyByTask, employeeNeedsFreshUpdate, mergeHierarchyMutation, supervisorHasFollowUp, supervisorReviewRows } from '../src/app/tasks/task-hierarchy-data.ts';

function item(id, recordedAt, events = []) {
  return { id, taskId: 'task', active: true, recordedAt, revision: 1, events };
}

test('finds the latest employee progress and the last rejection returned to that employee', () => {
  const rejected = { type: 'SUPERVISOR_REJECTED', occurredAt: '2026-12-10T10:00:00Z', message: 'Please redo the checklist.' };
  const adminReturned = { type: 'ADMIN_REJECTED', stage: 'EMPLOYEE_REWORK', occurredAt: '2026-12-11T09:00:00Z', message: 'Provide updated evidence.' };
  const supervisorReturned = { type: 'ADMIN_REJECTED', stage: 'SUPERVISOR_REWORK', occurredAt: '2026-12-11T11:00:00Z', message: 'Supervisor follow-up.' };
  const older = item('original', '2026-12-10T08:00:00Z', [rejected]);
  const latest = item('revision', '2026-12-11T08:00:00Z', [adminReturned, supervisorReturned]);

  assert.deepEqual(employeeHierarchyByTask([older, latest]).get('task'), { latest, rejection: adminReturned });
  assert.equal(employeeNeedsFreshUpdate(adminReturned, latest.recordedAt), true);
  assert.equal(employeeNeedsFreshUpdate(adminReturned, '2026-12-11T10:00:00Z'), false);
  assert.equal(employeeHierarchyByTask([{ ...latest, active: false }, older]).get('task').rejection, rejected);
});

test('uses the confirmed report and decisions even when the next GET fails', () => {
  const original = item('review', '2026-12-10T08:00:00Z');
  const approved = { ...original, stage: 'ADMIN_REVIEW', revision: 2 };
  const report = { id: 'report', localDate: '2026-12-10', decisions: [] };
  const before = { items: [original], retainedTasks: [{ assignmentId: 'retained', message: 'Saved' }], report: null };
  const confirmed = mergeHierarchyMutation(before, { items: [approved], report }, report.localDate);

  assert.deepEqual(confirmed, { items: [approved], retainedTasks: [], report });
  assert.deepEqual(mergeHierarchyMutation(confirmed, { items: [original] }, report.localDate), confirmed);
  assert.deepEqual(mergeHierarchyMutation(before, { items: [approved], report }, '2026-12-11').retainedTasks, before.retainedTasks);

  const followUp = { ...before, report, reportFollowUpPending: true };
  const latestReport = { ...report, latestSubmittedAt: '2026-12-10T12:00:00Z' };
  assert.deepEqual(mergeHierarchyMutation(followUp, { items: [], report: latestReport }, report.localDate), {
    items: [original], retainedTasks: [], report: latestReport, reportFollowUpPending: false,
  });
});

test('keeps own evidence and two temporary reports from the same collector separate', () => {
  const own = { ...item('own', '2026-12-10T08:00:00Z'), employeeId: 'collector', assignmentId: 'ordinary' };
  const first = { ...own, id: 'first', assignmentId: 'temp-one', temporaryEmployeeId: 'worker-one' };
  const rejection = { type: 'SUPERVISOR_REJECTED', message: 'Check again', occurredAt: '2026-12-10T09:00:00Z' };
  const second = { ...first, id: 'second', assignmentId: 'temp-two', temporaryEmployeeId: 'worker-two', events: [rejection] };
  const revised = { ...first, id: 'corrected', recordedAt: '2026-12-11T09:00:00Z' };
  const items = [own, first, second, revised];
  const row = supervisorReviewRows(items).get('task');
  assert.deepEqual(row.evidence, [own, revised, second]);
  assert.deepEqual(row.actions, row.evidence);
  const branches = employeeHierarchyByTask(items, 'assignmentId');
  assert.deepEqual(branches.get('temp-two'), { latest: second, rejection });
  assert.deepEqual(branches.get('temp-one'), { latest: revised, rejection: undefined });
  assert.deepEqual(branches.get('ordinary'), { latest: own, rejection: undefined });
});

test('recognizes a returned Supervisor review follow-up with exact revisions or ordered legacy timestamps', () => {
  const returned = { type: 'ADMIN_REJECTED', actorRole: 'ADMIN', stage: 'SUPERVISOR_REWORK',
    revision: null, occurredAt: '2026-12-11T11:00:00.000100Z' };
  const followUp = { type: 'SUPERVISOR_UPDATE', actorRole: 'SUPERVISOR', stage: 'SUPERVISOR_REWORK',
    actorUserId: 'supervisor', message: 'Follow-up after the return.', revision: 5, occurredAt: '2026-12-11T11:00:00.000200Z' };
  const review = { active: true, stage: 'SUPERVISOR_REWORK', supervisorUserId: 'supervisor' };

  assert.equal(supervisorHasFollowUp({ ...review, events: [returned, followUp] }), true);
  assert.equal(supervisorHasFollowUp({ ...review, events: [followUp, returned] }), false);
  assert.equal(supervisorHasFollowUp({ ...review, events: [returned, { ...followUp, occurredAt: returned.occurredAt }] }), false);
  assert.equal(supervisorHasFollowUp({ ...review, events: [returned, { ...followUp, actorUserId: 'previous-supervisor' }] }), false);
  assert.equal(supervisorHasFollowUp({ ...review, events: [{ ...returned, revision: 5 }, followUp] }), false);
  assert.equal(supervisorHasFollowUp({ ...review, events: [{ ...returned, revision: 4 }, followUp] }), true);
});

test('groups Supervisor evidence by current Employee branch and retains earlier active Admin returns', () => {
  const adminRemark = { type: 'ADMIN_REJECTED', message: 'First review needs a follow-up.' };
  const retiredRemark = { type: 'SUPERVISOR_REJECTED', message: 'A previous assignment was returned.' };
  const firstEmployee = { employeeId: 'alice', assignmentId: 'alice-current', stage: 'SUPERVISOR_REVIEW' };
  const latest = { ...item('latest', '2026-12-12T10:00:00Z'), ...firstEmployee };
  const returned = { ...item('returned', '2026-12-11T10:00:00Z', [adminRemark]), ...firstEmployee, stage: 'SUPERVISOR_REWORK' };
  const older = { ...item('older', '2026-12-10T10:00:00Z'), ...firstEmployee, stage: 'ADMIN_REVIEW' };
  const retired = { ...item('retired', '2026-12-13T10:00:00Z', [retiredRemark]), ...firstEmployee, assignmentId: 'alice-retired', active: false };
  const independent = { ...item('independent', '2026-12-11T12:00:00Z'), employeeId: 'bob', assignmentId: 'bob-assignment', stage: 'SUPERVISOR_REVIEW' };
  const otherTask = { ...independent, id: 'another-task-review', taskId: 'another-task' };

  const rows = supervisorReviewRows([retired, returned, older, independent, latest, otherTask]);
  assert.deepEqual(rows.get('task').evidence, [latest, independent]);
  assert.deepEqual(rows.get('task').actions, [latest, independent, returned]);
  assert.deepEqual(rows.get('task').remarks.get(latest.assignmentId), [adminRemark]);
  assert.deepEqual(rows.get('task').remarks.get(retired.assignmentId), [retiredRemark]);
  assert.deepEqual(rows.get('another-task').evidence, [otherTask]);
});
