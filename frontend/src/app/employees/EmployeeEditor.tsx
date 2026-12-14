'use client';

import {
  FormEvent,
  ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useRouter } from 'next/navigation';
import { CheckIcon, EyeIcon, EyeSlashIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { api, ApiError, getToken, isAuthenticationFailure } from '../lib/api';
import { useCompanies } from '../companies/company-workspace';
import { clearAuth } from '../lib/auth';
import { useCurrentUser } from '../../components/SessionBoundary';
import { useLatestRequest } from '../lib/useLatestRequest';
import { getWorkspaceNavItems, routeSection } from '../lib/workspace';
import {
  formatRoleName,
  getWorkspaceRoles,
  isAdminRole,
  isWorkspaceRole,
  type Role,
} from '../lib/roles.mjs';
import {
  DashboardSidebar,
  DashboardTopbar,
} from '../../components/DashboardShell';
import type { Employee, Meta, SectionKey } from '../dashboard/types';
import { EmployeeOrganizationFields, NewEmployeeDepartmentFields, ShareEmployee } from './EmployeeOrganizationFields';
import { teamDirectoryHref } from './team-directory';

type EmployeeEditorProps = {
  employeeId?: string;
  mode: 'create' | 'edit';
  initialRole?: 'EMPLOYEE' | 'SUPERVISOR';
  initialCompanyId?: string;
  teamCompany?: string;
};

type EmployeeEditorRecord = Employee & {
  isActive?: boolean;
};

type EmployeeFormState = {
  name: string;
  email: string;
  phone: string;
  password: string;
  role: Role | '';
  isActive: boolean;
  loginEnabled: boolean;
  loginEmail: string;
  loginPassword: string;
};

const indiaCountryCode = '+91';

function getInitialState(employee?: EmployeeEditorRecord): EmployeeFormState {
  const roles = employee
    ? getWorkspaceRoles(employee.roles)
    : (['EMPLOYEE'] as const);

  return {
    name: employee?.name || '',
    email: employee?.email || '',
    phone: employee?.phone || '',
    password: '',
    role: isAdminRole(roles) ? 'ADMIN' : (roles[0] ?? ''),
    isActive: employee?.isActive ?? employee?.active ?? true,
    loginEnabled: Boolean(employee?.hasLoginAccess),
    loginEmail: employee?.loginEmail || employee?.email || '',
    loginPassword: '',
  };
}

const fieldClassName =
  'workspace-field min-h-11 w-full rounded-lg border border-[var(--line)] px-3 py-2.5 text-sm placeholder:text-[var(--muted)]';
const primaryButtonClassName =
  'workspace-primary inline-flex min-h-11 items-center gap-2 rounded-lg px-4 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60';
const roleFallback: Role[] = ['EMPLOYEE'];


function Field({
  label,
  children,
  required = false,
}: {
  label: string;
  children: ReactNode;
  required?: boolean;
}) {
  return (
    <label className="block">
      <span className="mb-2 block text-sm font-medium">
        {label}
        {required ? <span className="text-[var(--danger)]"> *</span> : null}
      </span>
      {children}
    </label>
  );
}

export function EmployeeEditor({
  employeeId, mode, initialRole = 'EMPLOYEE', initialCompanyId, teamCompany,
}: EmployeeEditorProps) {
  const router = useRouter();
  const isCreating = mode === 'create';
  const formContent = useRef<HTMLDivElement>(null);
  const [meta, setMeta] = useState<Meta>({
    roles: roleFallback,
    taskTypes: ['SIMPLE'],
  });
  const [form, setForm] = useState<EmployeeFormState>(() => ({
    ...getInitialState(),
    role: initialRole,
    loginEnabled: initialRole === 'SUPERVISOR',
  }));
  const memberLabel = form.role === 'SUPERVISOR' ? 'Supervisor' : 'Employee';
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [error, setError] = useState('');
  const [editingEmployee, setEditingEmployee] =
    useState<EmployeeEditorRecord | null>(null);
  const { companies, selectedCompany, selectCompany } = useCompanies();
  const [companyId, setCompanyId] = useState(isCreating ? '' : initialCompanyId);
  const activeCompanies = companies.filter(
    (company) => company.status === 'active',
  );
  const company = activeCompanies.find(({ id }) =>
    id === (companyId ?? selectedCompany?.id),
  );
  const editCompanyId = mode === 'edit' ? company?.id : undefined;
  const [placements, setPlacements] = useState<string[]>([]);
  const [newDepartmentId, setNewDepartmentId] = useState('');
  const [managedPlacements, setManagedPlacements] = useState<string[]>([]);
  const [placementsChanged, setPlacementsChanged] = useState(false);
  const [managedChanged, setManagedChanged] = useState(false);

  const pageRequests = useLatestRequest();

  const loadData = useCallback(async () => {
    const request = pageRequests.begin();
    setError('');
    if (mode === 'edit' && !editCompanyId) {
      setError('This company is unavailable.');
      return;
    }

    try {
      const requests: Array<Promise<unknown>> = [
        api<Meta>('/meta', { signal: request.signal }),
      ];
      if (editCompanyId) {
        requests.push(
          api<Employee[]>('/employees', { signal: request.signal, headers: { 'x-company-id': editCompanyId } }),
        );
      }

      const [metaData, employeeData] = (await Promise.all(requests)) as [
        Meta,
        Employee[] | undefined,
      ];
      if (!request.isCurrent()) return;

      setMeta({
        ...metaData,
        roles: metaData.roles.length ? metaData.roles : roleFallback,
      });

      if (mode === 'edit') {
        const currentEmployee = employeeData?.find(
          (employee) => employee.id === employeeId,
        ) as EmployeeEditorRecord | undefined;
        if (!currentEmployee) {
          setError('Employee not found.');
          return;
        }

        setEditingEmployee(currentEmployee);
        setForm(getInitialState(currentEmployee));
        setPlacements(currentEmployee.organizationAssignments?.map(({ departmentId }) => departmentId) ?? []);
        setManagedPlacements(currentEmployee.supervisedDepartmentIds ?? []);
        setPlacementsChanged(false);
        setManagedChanged(false);
      }
    } catch (loadError) {
      if (!request.isCurrent()) return;
      const message =
        loadError instanceof Error
          ? loadError.message
          : 'Unable to load employee page.';
      setError(message);
      if (isAuthenticationFailure(loadError)) {
        clearAuth();
        router.replace('/auth/login');
      }
    }
  }, [editCompanyId, employeeId, mode, router, pageRequests]);

  useEffect(() => {
    if (!getToken()) {
      router.replace('/auth/login');
      return;
    }

    void loadData();
  }, [loadData, router]);

  useEffect(() => {
    if (error && formContent.current) formContent.current.scrollTop = 0;
  }, [error]);

  const me = useCurrentUser();
  const initials = me?.name?.trim()?.charAt(0)?.toUpperCase() || 'A';
  const isEditingSelf =
    mode === 'edit' && Boolean(employeeId && me?.id === employeeId);
  const canEditEmployee =
    isAdminRole(me?.roles) &&
    (mode === 'create' ||
      Boolean(editingEmployee && editingEmployee.id === employeeId));
  const navItems = getWorkspaceNavItems();
  const roleOptions: Role[] = getWorkspaceRoles(meta.roles).filter(
    (role) => role !== 'ADMIN',
  );
  const formError = error ? (
    <p
      role="alert"
      className={
        isCreating
          ? 'rounded-lg border border-[var(--line)] px-3 py-2 text-sm text-[var(--danger)]'
          : 'workspace-panel px-4 py-3 text-sm text-[var(--danger)]'
      }
    >
      {error}
    </p>
  ) : null;

  function handleSection(section: SectionKey) {
    setSidebarOpen(false);
    routeSection(router, section);
  }

  function updateField<K extends keyof EmployeeFormState>(
    field: K,
    value: EmployeeFormState[K],
  ) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  const nameField = (
    <Field label={`${memberLabel} Name`} required>
      <input
        className={fieldClassName}
        disabled={!canEditEmployee}
        onChange={(event) => updateField('name', event.target.value)}
        placeholder={`${memberLabel} name`}
        value={form.name}
      />
    </Field>
  );

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    if (!canEditEmployee) {
      setError(
        mode === 'edit'
          ? 'You do not have permission to edit this employee.'
          : 'You do not have permission to create employees.',
      );
      return;
    }
    const trimmedName = form.name.trim();
    if (!trimmedName) {
      setError(`${memberLabel} name is required.`);
      return;
    }
    if (!form.role) {
      setError('Select a role.');
      return;
    }

    if (!company) {
      setError('Choose an active company.');
      return;
    }
    const newAssignments = newDepartmentId ? [...placements, newDepartmentId] : placements;
    if (form.role === 'SUPERVISOR' && (isCreating ? !newAssignments.length : !managedPlacements.length)) {
      setError('Choose at least one supervised department.');
      return;
    }

    const enteredPhone = form.phone.replace(/[\s()-]/g, '');
    const isNationalNumber = /^\d{10}$/.test(enteredPhone);
    if (isCreating && enteredPhone && !isNationalNumber) {
      setError('Enter a 10-digit WhatsApp number. The country code is +91.');
      return;
    }
    const phone = isNationalNumber
      ? `${indiaCountryCode}${enteredPhone}`
      : enteredPhone;
    if (phone && !/^\+[1-9]\d{1,14}$/.test(phone)) {
      setError(
        'Enter a WhatsApp number with its country code, like +91 98765 43210.',
      );
      return;
    }

    setSaving(true);
    setError('');

    try {
      const primaryEmail =
        form.email.trim() || (form.loginEnabled ? form.loginEmail.trim() : '');
      const payload = {
        name: trimmedName,
        email: primaryEmail,
        phone,
        roles: [form.role],
        active: form.isActive,
        loginEnabled: form.loginEnabled,
        loginEmail: form.loginEnabled
          ? form.loginEmail.trim() || primaryEmail || undefined
          : undefined,
        ...(isCreating ? { organizationDepartmentIds: newAssignments } : placementsChanged ? { organizationDepartmentIds: placements } : {}),
        ...(form.role === 'SUPERVISOR' && (isCreating || managedChanged) ? { supervisorOrganizationDepartmentIds: isCreating ? newAssignments : managedPlacements } : {}),
      } as {
        name: string;
        email: string;
        phone: string;
        roles: Role[];
        active: boolean;
        loginEnabled: boolean;
        loginEmail?: string;
        organizationDepartmentIds?: string[];
        supervisorOrganizationDepartmentIds?: string[];
        password?: string;
      };

      const nextPassword = form.loginEnabled
        ? form.loginPassword.trim() || form.password.trim()
        : form.password.trim();
      if (nextPassword) {
        payload.password = nextPassword;
      }

      if (mode === 'edit' && employeeId) {
        await api(`/employees/${employeeId}`, {
          method: 'PATCH',
          headers: { 'x-company-id': company.id },
          body: JSON.stringify(payload),
        });

        if (isEditingSelf && !form.isActive) {
          clearAuth();
          router.replace('/auth/login');
          return;
        }
      } else {
        await api('/employees', {
          method: 'POST',
          headers: { 'x-company-id': company.id },
          body: JSON.stringify(payload),
        });
        selectCompany(company.id);
      }

      const returnCompany = teamCompany === 'all' ? 'all' : teamCompany ? company.id : undefined;
      router.push(teamDirectoryHref(returnCompany, isCreating ? form.role : undefined));
    } catch (submissionError) {
      if (
        submissionError instanceof ApiError &&
        [401, 403].includes(submissionError.status)
      ) {
        setError('The server did not allow this employee change.');
      } else {
        setError(
          submissionError instanceof Error
            ? submissionError.message
            : 'Unable to save employee.',
        );
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <main
      className={`workspace-shell lg:flex ${isCreating ? 'employee-create-viewport h-dvh overflow-hidden' : 'min-h-dvh'}`}
    >
      <DashboardSidebar
        activeSection="employees"
        navItems={navItems}
        onClose={() => setSidebarOpen(false)}
        onSelect={handleSection}
        open={sidebarOpen}
      />

      <div
        className={`flex min-w-0 flex-1 flex-col ${isCreating ? 'h-full min-h-0' : ''}`}
      >
        <DashboardTopbar title={(isCreating ? 'Create ' : 'Edit ') + memberLabel}
          initials={initials}
          userEmail={me?.email ?? ''}
          userName={me?.name ?? 'Account'}
          onMenuOpen={() => setSidebarOpen(true)}
          navigationOpen={sidebarOpen}
        />

        <div
          className={
            isCreating
              ? 'workspace-gutter flex min-h-0 flex-1 flex-col overflow-hidden py-3 sm:py-5'
              : 'workspace-content'
          }
        >
          <form
            className={
              isCreating
                ? 'mx-auto flex min-h-0 w-full max-w-5xl flex-col gap-3 lg:max-w-6xl'
                : 'space-y-5'
            }
            onSubmit={handleSubmit}
          >
            {!isCreating ? formError : null}

            <div
              className={
                isCreating
                  ? 'workspace-panel flex min-h-0 flex-col'
                  : 'workspace-panel'
              }
            >
              <div
                ref={isCreating ? formContent : undefined}
                className={
                  isCreating
                    ? 'min-h-0 space-y-4 overflow-y-auto overscroll-contain px-4 py-3 sm:px-5 sm:py-5'
                    : 'space-y-4 p-4 sm:p-5'
                }
              >
                {isCreating ? formError : null}
                <div
                  className={
                    isCreating
                      ? 'grid gap-4 lg:grid-cols-2 lg:gap-6'
                      : 'space-y-4'
                  }
                >
                  <div
                    className={isCreating ? 'min-w-0 space-y-3' : 'space-y-4'}
                  >
                    <div
                      className={isCreating ? undefined : 'grid gap-4 md:grid-cols-2'}
                    >
                      {!isCreating ? nameField : null}
                      {!isCreating ? (
                        <Field label="Assign Role" required>
                          <select
                            className={fieldClassName}
                            disabled={!canEditEmployee || editingEmployee?.sharedAccount}
                            name="role"
                            required
                            value={form.role}
                            onChange={(event) => {
                              const role = event.target.value;
                              updateField(
                                'role',
                                isWorkspaceRole(role) ? role : '',
                              );
                              if (
                                role === 'SUPERVISOR' &&
                                !editingEmployee?.roles.includes('SUPERVISOR')
                              )
                                updateField('loginEnabled', true);
                            }}
                          >
                            <option value="" disabled>
                              Select a role
                            </option>
                            {form.role && !roleOptions.includes(form.role) && (
                              <option value={form.role}>
                                {formatRoleName(form.role)}
                              </option>
                            )}
                            {roleOptions.map((role) => (
                              <option key={role} value={role}>
                                {formatRoleName(role)}
                              </option>
                            ))}
                          </select>
                        </Field>
                      ) : null}
                    </div>
                    {canEditEmployee ? (
                      <fieldset
                        className={
                          isCreating
                            ? 'min-w-0 rounded-xl border border-[var(--line)] bg-[var(--workspace-field-bg)] p-3 sm:p-4'
                            : 'rounded-xl border border-[var(--line)] p-4'
                        }
                      >
                        <legend className="px-1 text-sm font-semibold">
                          {isCreating ? 'Company and departments' : 'Company assignment'}
                        </legend>
                        <div
                          className={
                            isCreating
                              ? 'grid gap-3'
                              : 'grid gap-4 md:grid-cols-2'
                          }
                        >
                          <Field label="Company" required={mode === 'create'}>
                            {mode === 'create' ? (
                              <select
                                className={fieldClassName + ' max-sm:text-base'}
                                required
                                disabled={saving}
                                value={company?.id ?? ''}
                                onChange={(event) => {
                                  setCompanyId(event.target.value);
                                  setNewDepartmentId('');
                                  setError('');
                                  setPlacements([]);
                                  setManagedPlacements([]);
                                  setPlacementsChanged(false);
                                  setManagedChanged(false);
                                }}
                              >
                                <option value="" disabled>
                                  Choose a company
                                </option>
                                {activeCompanies.map((candidate) => (
                                  <option
                                    key={candidate.id}
                                    value={candidate.id}
                                  >
                                    {candidate.name}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <p className={fieldClassName}>{company?.name}</p>
                            )}
                          </Field>
                          {isCreating ? (
                            <NewEmployeeDepartmentFields
                              key={company?.id ?? 'unselected'} companyId={company?.id}
                              departmentId={newDepartmentId} additional={placements} disabled={saving}
                              onDepartment={setNewDepartmentId} onAdditional={setPlacements}
                            />
                          ) : null}

                        </div>
                      </fieldset>
                    ) : null}
                    {isCreating ? nameField : null}
                    {!isCreating && canEditEmployee && company ? (
                      <EmployeeOrganizationFields key={company.id} companyId={company.id} placements={placements}
                        managed={managedPlacements} supervisor={form.role === 'SUPERVISOR'} disabled={saving}
                        onPlacements={(ids) => { setPlacements(ids); setPlacementsChanged(true); }}
                        onManaged={(ids) => { setManagedPlacements(ids); setManagedChanged(true); }} />
                    ) : null}
                    {canEditEmployee && company && employeeId && editingEmployee?.hasLoginAccess ? (
                      <ShareEmployee companyId={company.id} employeeId={employeeId} supervisor={editingEmployee.roles.includes('SUPERVISOR')} targets={activeCompanies.filter(({ id }) => id !== company.id)}
                        onShared={() => setEditingEmployee((current) => current ? { ...current, sharedAccount: true } : current)} />
                    ) : null}
                  </div>
                  <div
                    className={
                      isCreating
                        ? 'min-w-0 space-y-3 lg:border-l lg:border-[var(--line)] lg:pl-6'
                        : 'space-y-4'
                    }
                  >
                    <div
                      className={
                        isCreating ? 'min-w-0' : 'grid gap-4 md:grid-cols-2'
                      }
                    >
                      <Field label="WhatsApp Number">
                        <div className="relative">
                          {isCreating && (
                            <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center border-r border-[var(--line)] pr-3 text-sm text-[var(--muted)]">
                              {indiaCountryCode}
                            </span>
                          )}
                          <input
                            className={`${fieldClassName}${isCreating ? ' pl-16' : ''}`}
                            disabled={!canEditEmployee}
                            type="tel"
                            inputMode={isCreating ? 'numeric' : 'tel'}
                            autoComplete={isCreating ? 'tel-national' : 'tel'}
                            maxLength={32}
                            onChange={(event) => {
                              const { value } = event.target;
                              updateField(
                                'phone',
                                isCreating
                                  ? value
                                      .replace(/^\s*\+91/, '')
                                      .replace(/\D/g, '')
                                      .slice(0, 10)
                                  : value,
                              );
                            }}
                            placeholder={
                              isCreating
                                ? '10-digit WhatsApp number'
                                : '+91 98765 43210'
                            }
                            value={form.phone}
                          />
                        </div>
                      </Field>
                    </div>
                    <label className="flex items-center gap-3 rounded-xl bg-[var(--workspace-field-bg)] px-4 py-3 text-sm">
                      <input
                        checked={form.isActive}
                        disabled={!canEditEmployee}
                        onChange={(event) =>
                          updateField('isActive', event.target.checked)
                        }
                        className="h-4 w-4 rounded border-slate-300"
                        type="checkbox"
                      />
                      Mark this {memberLabel.toLowerCase()} as active
                    </label>

                    <div
                      className={
                        isCreating
                          ? 'space-y-3 rounded-xl border border-[var(--line)] px-3 py-2.5'
                          : 'space-y-4 rounded-xl border border-[var(--line)] p-4'
                      }
                    >
                      <label
                        className={
                          isCreating
                            ? 'flex min-h-11 items-center gap-3 text-sm'
                            : 'flex items-center gap-3 text-sm'
                        }
                      >
                        <input
                          type="checkbox"
                          checked={form.loginEnabled}
                          disabled={
                            !canEditEmployee ||
                            (form.role === 'SUPERVISOR' &&
                              !editingEmployee?.roles.includes('SUPERVISOR'))
                          }
                          onChange={(event) => {
                            updateField('loginEnabled', event.target.checked);
                            if (!event.target.checked)
                              setShowLoginPassword(false);
                          }}
                          className="h-4 w-4 rounded border-slate-300"
                        />
                        Enable login access for this {memberLabel.toLowerCase()}
                      </label>

                      {form.loginEnabled ? (
                        <div
                          className={
                            isCreating
                              ? 'grid gap-3 min-[480px]:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2'
                              : 'grid gap-4 md:grid-cols-2'
                          }
                        >
                          <Field
                            label="Login Email"
                            required={form.loginEnabled}
                          >
                            <input
                              type="email"
                              value={form.loginEmail}
                              disabled={!canEditEmployee || editingEmployee?.sharedAccount}
                              onChange={(e) =>
                                updateField('loginEmail', e.target.value)
                              }
                              className={fieldClassName}
                              required={form.loginEnabled}
                              placeholder="Enter email"
                            />
                          </Field>
                          <div className="relative self-start">
                            <Field
                              label={
                                mode === 'create'
                                  ? 'Login Password'
                                  : 'Reset Password'
                              }
                              required={
                                mode === 'create' &&
                                form.loginEnabled &&
                                !form.password.trim()
                              }
                            >
                              <input
                                id="employee-login-password"
                                type={
                                  mode === 'create' && showLoginPassword
                                    ? 'text'
                                    : 'password'
                                }
                                autoComplete="new-password"
                                value={form.loginPassword}
                                disabled={!canEditEmployee || editingEmployee?.sharedAccount}
                                onChange={(e) =>
                                  updateField('loginPassword', e.target.value)
                                }
                                className={`${fieldClassName}${isCreating ? ' pr-14' : ''}`}
                                placeholder={
                                  mode === 'create'
                                    ? 'Enter password'
                                    : 'Leave blank to keep current password'
                                }
                                required={
                                  mode === 'create' &&
                                  form.loginEnabled &&
                                  !form.password.trim()
                                }
                              />
                            </Field>
                            {mode === 'create' ? (
                              <button
                                type="button"
                                disabled={!canEditEmployee}
                                onClick={() =>
                                  setShowLoginPassword((visible) => !visible)
                                }
                                aria-label={
                                  showLoginPassword
                                    ? 'Hide password'
                                    : 'Show password'
                                }
                                aria-controls="employee-login-password"
                                className="absolute right-0.5 bottom-0.5 grid size-11 place-items-center rounded-xl text-[var(--muted)] hover:bg-[var(--workspace-hover)] hover:text-[var(--workspace-primary)] disabled:opacity-50"
                              >
                                {showLoginPassword ? (
                                  <EyeSlashIcon
                                    aria-hidden="true"
                                    className="size-5"
                                  />
                                ) : (
                                  <EyeIcon
                                    aria-hidden="true"
                                    className="size-5"
                                  />
                                )}
                              </button>
                            ) : null}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>
              </div>
              <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-[var(--line)] px-4 py-2.5 sm:px-5">
                <button
                  type="button"
                  className="overview-outline-action workspace-compact-action"
                  title="Cancel"
                  onClick={() => router.push(teamDirectoryHref(teamCompany))}
                >
                  <XMarkIcon aria-hidden="true" className="size-4" />
                  <span className="sr-only lg:not-sr-only">Cancel</span>
                </button>
                {isCreating || canEditEmployee ? <button
                  type="submit"
                  className={primaryButtonClassName + ' workspace-compact-action'}
                  title={(isCreating ? 'Create ' : 'Update ') + memberLabel}
                  disabled={!canEditEmployee || saving}
                >
                  <CheckIcon aria-hidden="true" className="size-4" />
                  <span className="sr-only lg:not-sr-only">{saving ? 'Saving...' : (isCreating ? 'Create ' : 'Update ') + memberLabel}</span>
                </button> : null}
              </footer>
            </div>
          </form>
        </div>
      </div>
    </main>
  );
}
