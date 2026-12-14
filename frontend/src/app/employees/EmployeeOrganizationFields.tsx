'use client';

import { useState } from 'react';
import type { Company } from '../companies/company-types';
import { organizationPath, shopLabel, useOrganization, type Organization } from '../companies/organization-api';
import { api } from '../lib/api';

function departmentGroups(organization?: Organization) {
  if (!organization) return [];
  const groups = organization.allowsSubcategories
    ? organization.subcategories.map((shop) => ({ id: shop.id, name: shopLabel(shop), departments: shop.departments }))
    : [];
  if (organization.uncategorizedDepartments.length) {
    groups.push({ id: 'central', name: 'Company-level department', departments: organization.uncategorizedDepartments });
  }
  return groups.map(({ id, name, departments }) => ({
    id,
    name,
    departments: departments.map((department) => ({
      ...department,
      label: organization.allowsSubcategories ? name + ' · ' + department.name : department.name,
    })),
  }));
}

const field = 'workspace-field min-h-11 w-full min-w-0 rounded-lg border px-3 text-sm';

export function NewEmployeeDepartmentFields({
  companyId, departmentId, additional, disabled, onDepartment, onAdditional,
}: {
  companyId?: string;
  departmentId: string;
  additional: string[];
  disabled: boolean;
  onDepartment: (id: string) => void;
  onAdditional: (ids: string[]) => void;
}) {
  const { result, refresh } = useOrganization(companyId);
  const [groupId, setGroupId] = useState('');
  const showGroups = result?.value?.allowsSubcategories === true;
  const groups = departmentGroups(result?.value);
  const group = showGroups ? groups.find(({ id }) => id === groupId) : groups[0];
  const options = (group?.departments ?? []).filter(({ id, active }) => active && !additional.includes(id));
  const labels = new Map(groups.flatMap(({ departments }) => departments.map(({ id, label }) => [id, label] as const)));

  return (
    <div className="grid min-w-0 gap-3">
      <div className="grid min-w-0 gap-3 min-[30rem]:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
        {showGroups ? <label className="grid min-w-0 gap-1.5 text-sm font-medium">
          Department group
          <select className={field + ' max-sm:text-base'} value={groupId} disabled={disabled || !groups.length}
            onChange={(event) => { setGroupId(event.target.value); onDepartment(''); }}>
            <option value="">{groups.length ? 'Choose a department group' : 'No department groups available'}</option>
            {groups.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label> : null}
        <label className="grid min-w-0 gap-1.5 text-sm font-medium">
          Department
          <select className={field + ' max-sm:text-base'} value={departmentId} disabled={disabled || !options.length}
            onChange={(event) => onDepartment(event.target.value)}>
            <option value="">{!companyId ? 'Choose a company first' : !result ? 'Loading departments…' : result.error ? 'Departments unavailable' : showGroups && !group ? 'Choose a department group first' : !options.length ? 'No available departments' : 'Choose a department'}</option>
            {options.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
      </div>
      {result?.error ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="min-w-0 text-sm text-[var(--danger)] [overflow-wrap:anywhere]">{result.error}</p>
          <button type="button" className="overview-outline-action" onClick={refresh}>Try again</button>
        </div>
      ) : null}
      {additional.length ? (
        <ul className="grid gap-1.5" aria-label="Selected assignments">
          {additional.map((id) => (
            <li key={id} className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-[var(--line)] pl-3 text-sm">
              <span className="min-w-0 [overflow-wrap:anywhere]">{labels.get(id)}</span>
              <button type="button" className="overview-text-action shrink-0" disabled={disabled}
                aria-label={`Remove ${labels.get(id)}`} onClick={() => onAdditional(additional.filter((value) => value !== id))}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {departmentId ? (
        <button type="button" className="overview-outline-action justify-self-start" disabled={disabled} onClick={() => {
          onAdditional([...additional, departmentId]);
          onDepartment('');
        }}>
          Add another assignment
        </button>
      ) : null}
    </div>
  );
}

export function EmployeeOrganizationFields({ companyId, placements, managed, supervisor, disabled, onPlacements, onManaged }: {
  companyId: string;
  placements: string[];
  managed: string[];
  supervisor: boolean;
  disabled: boolean;
  onPlacements: (ids: string[]) => void;
  onManaged: (ids: string[]) => void;
}) {
  const { result, refresh } = useOrganization(companyId);
  const [groupId, setGroupId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  if (!result) return <p role="status" className="text-sm text-[var(--muted)]">Loading departments…</p>;
  if (result.error) return <div className="space-y-2">
    <p role="alert" className="text-sm text-[var(--danger)]">{result.error}</p>
    <button type="button" className="overview-outline-action" onClick={refresh}>Try again</button>
  </div>;
  const companyLevelOnly = result.value?.allowsSubcategories === false;
  const groups = departmentGroups(result.value);
  const group = companyLevelOnly ? groups[0] : groups.find(({ id }) => id === groupId);
  const departments = groups.flatMap(({ departments }) => departments);
  const departmentLabels = new Map(departments.map(({ id, label }) => [id, label]));
  const options = (group?.departments ?? []).filter(({ active, id }) => active && !placements.includes(id));
  const selected = options.find(({ id }) => id === departmentId);
  if (!departmentLabels.size && !placements.length) return null;

  return <fieldset disabled={disabled} className="space-y-3 rounded-xl border border-[var(--line)] p-3">
    <legend className="px-1 text-sm font-semibold">Organization assignment</legend>
    <h3 className="text-sm font-medium">Department assignments</h3>
    {placements.length ? <ul className="grid gap-2" aria-label="Selected assignments">
      {placements.map((id) => (
        <li key={id} className="flex items-center justify-between gap-2 rounded-lg border border-[var(--line)] pl-3 text-sm">
          <span className="min-w-0 [overflow-wrap:anywhere]">{departmentLabels.get(id) ?? 'Unavailable assignment'}</span>
          <button type="button" className="overview-text-action shrink-0"
            aria-label={`Remove ${departmentLabels.get(id) ?? 'assignment'}`} onClick={() => onPlacements(placements.filter((value) => value !== id))}>Remove</button>
        </li>
      ))}
    </ul> : null}
    <div className="grid gap-3 sm:grid-cols-2">
      {!companyLevelOnly ? <label className="grid min-w-0 gap-1 text-sm">Department group
        <select className={field} value={groupId} onChange={(event) => { setGroupId(event.target.value); setDepartmentId(''); }}>
          <option value="">Choose a department group</option>
          {groups.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label> : null}
      <label className="grid min-w-0 gap-1 text-sm">Assignment department
        <select className={field} value={selected?.id ?? ''} onChange={(event) => setDepartmentId(event.target.value)} disabled={!options.length}>
          <option value="">{!companyLevelOnly && !group ? 'Choose a department group first' : options.length ? 'Choose a department' : 'No available departments'}</option>
          {options.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
    </div>
    <button type="button" className="overview-outline-action disabled:opacity-50" disabled={!selected} onClick={() => {
      if (!selected) return;
      onPlacements([...placements, selected.id]);
      setDepartmentId('');
    }}>Add another assignment</button>
    {supervisor && departments.length ? <fieldset className="grid gap-1">
      <legend className="mb-1 text-sm font-medium">Supervised departments</legend>
      {departments.filter(({ active, id }) => active || managed.includes(id)).map(({ id, label }) => (
        <label key={id} className="flex min-h-9 items-center gap-2 text-sm">
          <input type="checkbox" checked={managed.includes(id)} onChange={(event) => {
            onManaged(event.target.checked ? [...managed, id] : managed.filter((selected) => selected !== id));
          }} />
          {label}
        </label>
      ))}
    </fieldset> : null}
  </fieldset>;
}

export function ShareEmployee({ companyId, employeeId, supervisor, targets, onShared }: {
  companyId: string; employeeId: string; supervisor: boolean; targets: readonly Company[]; onShared: () => void;
}) {
  const [target, setTarget] = useState('');
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean }>();
  const [scope, setScope] = useState<string[]>([]);
  const { result, refresh } = useOrganization(supervisor && target ? target : undefined);
  const options = departmentGroups(result?.value).flatMap(({ departments }) =>
    departments.filter(({ active }) => active),
  );
  if (!targets.length) return null;

  async function share() {
    const company = targets.find(({ id }) => id === target);
    if (!company || pending || (supervisor && (!scope.length || !scope.every((id) => options.some((option) => option.id === id))))) return;
    setPending(true);
    setFeedback(undefined);
    try {
      await api(organizationPath(companyId) + '/employees/' + encodeURIComponent(employeeId) + '/memberships', {
        method: 'POST', body: JSON.stringify({ companyId: company.id, ...(supervisor ? { supervisedDepartmentIds: scope } : {}) }),
      });
      setFeedback({ message: `Membership added for ${company.name}. Set that company’s department assignments in its Team directory.` });
      onShared();
      setTarget('');
      setScope([]);
    } catch (error) {
      setFeedback({ error: true, message: error instanceof Error ? error.message : 'Unable to share this employee.' });
    } finally {
      setPending(false);
    }
  }

  return <fieldset className="space-y-2 rounded-xl border border-[var(--line)] p-3">
    <legend className="px-1 text-sm font-semibold">Add company membership</legend>
    <label className="grid gap-1 text-sm">Additional company
      <select className={field} value={target} disabled={pending} onChange={(event) => { setTarget(event.target.value); setScope([]); setFeedback(undefined); }}>
        <option value="">Choose a company</option>
        {targets.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>
    {supervisor && target ? <fieldset className="space-y-1" disabled={pending}>
      <legend className="text-sm font-medium">Supervised departments in this company</legend>
      {!result ? <p role="status" className="text-sm">Loading departments…</p> : null}
      {result?.error ? <><p role="alert" className="text-sm text-[var(--danger)]">{result.error}</p><button type="button" className="overview-outline-action" onClick={refresh}>Try again</button></> : null}
      {result?.value && !options.length ? <p className="text-sm text-[var(--muted)]">This company has no active departments.</p> : null}
      {options.map(({ id, label }) => <label key={id} className="flex min-h-11 items-center gap-2 text-sm [overflow-wrap:anywhere]">
        <input type="checkbox" checked={scope.includes(id)} onChange={(event) => {
          setScope(event.target.checked ? [...scope, id] : scope.filter((value) => value !== id));
        }} /> {label}
      </label>)}
    </fieldset> : null}
    <button type="button" className="overview-outline-action workspace-compact-action" disabled={pending || !target || (supervisor && !scope.length)} onClick={() => void share()}>
      {pending ? 'Adding…' : 'Add membership'}
    </button>
    {feedback ? <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'text-sm text-[var(--danger)]' : 'text-sm text-[var(--workspace-primary)]'}>{feedback.message}</p> : null}
  </fieldset>;
}
