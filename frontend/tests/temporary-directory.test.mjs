import assert from 'node:assert/strict';
import { test } from 'node:test';
import { archiveWarning, directoryTaskPath, displayedTemporaryAssignment } from '../src/app/employees/temporary-directory.ts';
import { canAccessWorkspacePath } from '../src/app/lib/workspace.ts';

test('the management route is available to Admins and Supervisors', () => {
  assert.equal(canAccessWorkspacePath('/employees/temporary', ['ADMIN']), true);
  assert.equal(canAccessWorkspacePath('/employees/temporary', ['SUPERVISOR']), true);
  assert.equal(canAccessWorkspacePath('/employees/temporary', ['EMPLOYEE']), false);
});

test('the archive warning distinguishes zero, one, and several unfinished tasks', () => {
  assert.equal(archiveWarning(0), null);
  assert.match(archiveWarning(1), /1 unfinished task\. Its assignment and progress will remain/);
  assert.match(archiveWarning(12), /12 unfinished tasks\. Their assignments and progress will remain/);
});

test('task history requests stay scoped to the temporary employee and encode each path segment', () => {
  assert.equal(directoryTaskPath('employee/one'), '/temporary-employees/employee%2Fone/tasks');
  assert.equal(directoryTaskPath('employee/one', 'task?two'), '/temporary-employees/employee%2Fone/tasks/task%3Ftwo/progress');
});

test('the summary card presents the active assignment or the last saved assignment for historical work', () => {
  const older = { id: 'older', unassignedAt: '2030-01-01' };
  const newest = { id: 'newest', unassignedAt: '2030-05-01' };
  const current = { id: 'current', unassignedAt: null };
  assert.equal(displayedTemporaryAssignment([older, newest]), newest);
  assert.equal(displayedTemporaryAssignment([older, current]), current);
  assert.equal(displayedTemporaryAssignment([]), undefined);
});
