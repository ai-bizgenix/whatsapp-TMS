import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateCompany } from '../src/app/companies/company-types.ts';
import {
  getCompanyId,
  getCompanyRevision,
  setCompanyId,
} from '../src/app/lib/company-selection.ts';

test('company context belongs only to the active account and tracks switching', () => {
  setCompanyId('owner-a', 'garment');
  const garmentRevision = getCompanyRevision('owner-a');
  assert.equal(getCompanyId('owner-a'), 'garment');
  assert.equal(getCompanyId('owner-b'), '');
  setCompanyId('owner-a', 'real-estate');
  assert.equal(getCompanyId('owner-a'), 'real-estate');
  setCompanyId('owner-a', 'garment');
  assert.notEqual(getCompanyRevision('owner-a'), garmentRevision);
  setCompanyId('owner-a', '');
  assert.equal(getCompanyId('owner-a'), '');
});

test('department names are unique regardless of case or surrounding spaces', () => {
  const draft = { name: 'Garment', description: '', status: 'active', departments: ['Sales'] };
  assert.deepEqual(validateCompany(draft), {});
  assert.ok(validateCompany({ ...draft, departments: ['Sales', ' sales '] }).departments);
  assert.ok(validateCompany({ ...draft, name: '   ' }).name);
});
