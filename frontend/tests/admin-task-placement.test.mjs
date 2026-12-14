import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  adminAssigneeDepartmentIds,
  departmentMatchesShop,
  inferAdminTaskDepartment,
} from '../src/app/tasks/admin-task-placement.ts';

const psaProduction = { id: 'psa-production', name: 'Production', shopId: 'psa', active: true };
const pdcProduction = { id: 'pdc-production', name: 'Production', shopId: 'pdc', active: true };
const centralAccounts = { id: 'central-accounts', name: 'Accounts', shopId: null, active: true };
const archivedDispatch = { id: 'archived-dispatch', name: 'Dispatch', shopId: 'psa', active: false };
const departments = [psaProduction, pdcProduction, centralAccounts, archivedDispatch];

const placement = (department, active = department.active) => ({
  departmentId: department.id,
  departmentName: department.name,
  subcategoryName: department.shopId,
  active,
});
const employee = (...selectedDepartments) => ({
  roles: ['EMPLOYEE'],
  organizationAssignments: selectedDepartments.map((department) => placement(department)),
});

test('filters shop departments by ID while retaining company-level departments', () => {
  assert.equal(departmentMatchesShop(psaProduction, 'psa'), true);
  assert.equal(departmentMatchesShop(pdcProduction, 'psa'), false);
  assert.equal(departmentMatchesShop(centralAccounts, 'psa'), true);
  assert.equal(departmentMatchesShop(pdcProduction, null), true);
  assert.equal(departmentMatchesShop(pdcProduction, undefined), true);
});

test('infers a single active placement and keeps same-named shops distinct', () => {
  assert.equal(inferAdminTaskDepartment(departments, [employee(pdcProduction)], []), pdcProduction);
  const multiShopEmployee = employee(psaProduction, pdcProduction);
  assert.equal(inferAdminTaskDepartment(departments, [multiShopEmployee], []), undefined);
  assert.equal(inferAdminTaskDepartment(departments, [multiShopEmployee], [], 'psa'), psaProduction);
});

test('resolves only a unique common department across selected employees', () => {
  const multiShopEmployee = employee(psaProduction, pdcProduction);
  assert.equal(inferAdminTaskDepartment(departments, [multiShopEmployee, employee(psaProduction)], []), psaProduction);
  assert.equal(inferAdminTaskDepartment(departments, [employee(psaProduction), employee(pdcProduction)], []), undefined);
  assert.equal(inferAdminTaskDepartment(departments, [employee(pdcProduction)], [], 'psa'), undefined);
  assert.equal(inferAdminTaskDepartment([psaProduction], [], []), undefined);
});

test('skips archived departments, inactive placements, and legacy names without IDs', () => {
  const employeeWithInactivePlacement = {
    roles: ['EMPLOYEE'],
    organizationAssignments: [placement(psaProduction, false), placement(pdcProduction)],
  };
  assert.deepEqual([...adminAssigneeDepartmentIds(employeeWithInactivePlacement)], [pdcProduction.id]);
  assert.equal(inferAdminTaskDepartment(departments, [employeeWithInactivePlacement], []), pdcProduction);
  const staleEmployeePlacement = employee({ ...archivedDispatch, active: true });
  assert.equal(inferAdminTaskDepartment(departments, [staleEmployeePlacement], []), undefined);

  const legacyEmployee = { roles: ['EMPLOYEE'], department: 'Production' };
  assert.deepEqual([...adminAssigneeDepartmentIds(legacyEmployee)], []);
  assert.equal(inferAdminTaskDepartment([psaProduction], [legacyEmployee], [], 'psa'), undefined);
});

test('uses managed department IDs for Supervisors and employee placements for regular assignees', () => {
  const supervisor = {
    ...employee(psaProduction),
    roles: ['SUPERVISOR'],
    supervisedDepartmentIds: [pdcProduction.id],
  };
  assert.deepEqual([...adminAssigneeDepartmentIds(supervisor)], [pdcProduction.id]);
  assert.deepEqual([...adminAssigneeDepartmentIds({ ...supervisor, roles: ['EMPLOYEE'] })], [psaProduction.id]);
  assert.equal(inferAdminTaskDepartment(departments, [supervisor], []), pdcProduction);
  assert.equal(inferAdminTaskDepartment(departments, [{ ...supervisor, supervisedDepartmentIds: [] }], []), undefined);
});

test('respects each selected temporary employee’s exact department', () => {
  const multiShopEmployee = employee(psaProduction, pdcProduction);
  assert.equal(inferAdminTaskDepartment(departments, [multiShopEmployee], [pdcProduction.id]), pdcProduction);
  assert.equal(inferAdminTaskDepartment(departments, [multiShopEmployee], [pdcProduction.id, psaProduction.id]), undefined);
  assert.equal(inferAdminTaskDepartment(departments, [multiShopEmployee], [pdcProduction.id], 'psa'), undefined);
});

test('infers a company-level department with or without explicit shop attribution', () => {
  const accountsEmployee = employee(centralAccounts);
  assert.equal(inferAdminTaskDepartment([centralAccounts], [accountsEmployee], []), centralAccounts);
  assert.equal(inferAdminTaskDepartment(departments, [accountsEmployee], [], 'psa'), centralAccounts);
  assert.equal(inferAdminTaskDepartment(departments, [employee(psaProduction, centralAccounts)], [], 'psa'), undefined);
});

test('preserves an explicit No shop choice when inferring a department', () => {
  assert.equal(inferAdminTaskDepartment(departments, [employee(centralAccounts)], [], null), centralAccounts);
  assert.equal(inferAdminTaskDepartment(departments, [employee(psaProduction)], [], null), undefined);
});
