import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeTemporaryAssignmentDraft, temporaryAssignmentChange } from '../src/app/tasks/temporary-assignment.ts';

test('ordinary and metadata-only saves omit unchanged temporary assignments', () => {
  assert.deepEqual(temporaryAssignmentChange([], []), {});
  assert.deepEqual(temporaryAssignmentChange(['archived', 'current'], ['current', 'archived']), {});
});

test('explicit assignment changes use the temporary field including removal of the last assignee', () => {
  assert.deepEqual(temporaryAssignmentChange([], ['temporary']), { temporaryEmployeeIds: ['temporary'] });
  assert.deepEqual(temporaryAssignmentChange(['temporary'], []), { temporaryEmployeeIds: [] });
});

test('refresh applies explicit draft additions and removals on top of the latest roster', () => {
  assert.deepEqual(
    mergeTemporaryAssignmentDraft(['removed-on-server', 'removed-in-draft'], ['removed-on-server', 'added-in-draft'],
      ['removed-in-draft', 'added-on-server', 'added-in-draft']),
    ['added-on-server', 'added-in-draft'],
  );
});
