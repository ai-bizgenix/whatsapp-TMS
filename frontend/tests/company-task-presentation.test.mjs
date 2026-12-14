import assert from 'node:assert/strict';
import { test } from 'node:test';
import { taskWorkflow } from '../src/app/tasks/task-presentation.ts';

const owner = { id: 'owner', roles: ['ADMIN'] };
const assignee = { id: 'assignee', roles: ['EMPLOYEE'] };
const supervisor = { id: 'supervisor', roles: ['SUPERVISOR'] };
const inProgress = { status: 'IN_PROGRESS', assignedEmployeeIds: [assignee.id] };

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
