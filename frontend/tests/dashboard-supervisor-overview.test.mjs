import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitSupervisorTasks } from '../src/app/dashboard/supervisor-overview.ts';

test('separates personal and manageable employee work regardless of who assigned it', () => {
  const tasks = [
    { id: 'own', assignedEmployeeIds: ['supervisor'], canManage: false, assignedByName: 'Owner' },
    { id: 'shared', assignedEmployeeIds: ['supervisor', 'employee'], canManage: false },
    { id: 'forwarded', assignedEmployeeIds: ['employee'], forwardedByMe: true, canManage: false },
    { id: 'owner-to-team', assignedEmployeeIds: ['employee'], canManage: true, assignedByName: 'Owner' },
    { id: 'supervisor-to-team', assignedEmployeeIds: ['employee'], canManage: true, assignedByName: 'Supervisor' },
    { id: 'unmanageable', assignedEmployeeIds: ['other'], canManage: false },
  ];

  const { own, team } = splitSupervisorTasks(tasks, 'supervisor');
  assert.deepEqual(own.map(({ id }) => id), ['own', 'shared', 'forwarded']);
  assert.deepEqual(team.map(({ id }) => id), ['owner-to-team', 'supervisor-to-team']);
});
