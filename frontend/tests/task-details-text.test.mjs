import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatDateTimeInIndia } from '../src/app/lib/date.ts';
import { taskDetailsText } from '../src/app/tasks/task-details-text.ts';

test('copied task details preserve instructions and use the TMS India deadline format', () => {
  const deadline = formatDateTimeInIndia('2026-12-15T18:31:00.000Z');
  assert.match(deadline, /16 Dec 2026.*12:01 am/i);
  assert.equal(taskDetailsText({
    title: ' Prepare legal documents ',
    description: ' Review the property documents.\nConfirm all signatures. ',
    referenceId: 'TSK-AB1234',
    departmentName: 'Legal',
  }, { dueDate: deadline, shop: '  Main Office ' }), [
    'Task: Prepare legal documents',
    '',
    'Description:',
    'Review the property documents.',
    'Confirm all signatures.',
    '',
    `Due date: ${deadline}`,
    'Reference ID: TSK-AB1234',
    'Shop: Main Office',
    'Department: Legal',
  ].join('\n'));
});

test('copied task details omit blank optional fields', () => {
  assert.equal(taskDetailsText({
    title: 'Check the register',
    description: ' ',
    referenceId: '',
    departmentName: null,
  }, { shop: ' ' }), 'Task: Check the register');
});
