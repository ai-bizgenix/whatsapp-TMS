import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assistanceTaskDescription } from '../src/app/assistance/task-description.ts';

const task = { companyName: 'Paras Saree Arts', subcategoryName: 'Store C', departmentName: 'Production' };
const prefix = 'Paras Saree Arts, Store C, Production.';

test('Assistance removes the repeated organizational prefix from seeded descriptions', () => {
  const instructions = 'Match cone returns with yarn issued.\nSend the count to Production.';
  assert.equal(assistanceTaskDescription({ ...task, taskDescription: `${prefix} ${instructions}` }), instructions);
  assert.equal(assistanceTaskDescription({ ...task, taskDescription: prefix }), '');
});

test('Assistance preserves organization names that are part of the instructions', () => {
  for (const description of [
    `Enter this address: ${prefix}`,
    'Paras Saree Arts, Store B, Production. Compare counts across both shops.',
    `${prefix}Check the label exactly as written.`,
  ]) {
    assert.equal(assistanceTaskDescription({ ...task, taskDescription: description }), description);
  }
  assert.equal(assistanceTaskDescription({ ...task, subcategoryName: null, taskDescription: prefix }), prefix);
});
