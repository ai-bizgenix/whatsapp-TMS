'use client';

import { PlusIcon } from '@heroicons/react/24/outline';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import type { TaskTemporaryEmployee, TemporaryEmployee } from '../dashboard/types';
import { api, ApiError } from '../lib/api';
import { showSuccessToast } from '../lib/customToast';
import { useLatestRequest } from '../lib/useLatestRequest';
import { TemporaryEmployeeBadge } from './TaskAssigneeNames';

type Department = { id: string; label: string };
type Directory = {
  companyId: string;
  departmentId: string;
  attempt: number;
  people?: TemporaryEmployee[];
  error?: string;
};

type PickerProps = {
  companyId?: string;
  departmentId: string;
  departments: readonly Department[];
  supervisor: boolean;
  selectedIds: readonly string[];
  savedEmployees?: readonly (Pick<TaskTemporaryEmployee, 'id' | 'name'> & { active?: boolean })[];
  savedDepartmentId?: string | null;
  search: string;
  selectedOnly: boolean;
  disabled: boolean;
  rosterClassName?: string;
  onSelect: (id: string, checked: boolean) => void;
  onDepartmentChange: (id: string) => void;
  onCreated?: () => void;
};

const path = '/temporary-employees';
const maxNameLength = 120;
const dialogFocus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--workspace-focus)]';
const field = `workspace-field mt-1 block min-h-11 w-full min-w-0 rounded-lg border border-[var(--line)] px-3 py-2.5 text-base sm:text-sm ${dialogFocus}`;

function AddTemporaryEmployeeDialog({ id, companyId, departments, fixedDepartment, inferDepartment, onClose, onCreated }: {
  id: string;
  companyId: string;
  departments: readonly Department[];
  fixedDepartment?: Department;
  inferDepartment: boolean;
  onClose: () => void;
  onCreated: (employee: TemporaryEmployee) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const departmentField = useRef<HTMLSelectElement>(null);
  const pending = useRef(false);
  const requests = useLatestRequest();
  const [name, setName] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ field?: 'name' | 'department'; message: string }>();
  const titleId = `${id}-title`;
  const errorId = `${id}-error`;

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    nameField.current?.focus({ preventScroll: true });
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (pending.current) return;
    const cleanName = name.trim();
    const department = fixedDepartment ?? departments.find(({ id }) => id === departmentId);
    if (!cleanName || cleanName.length > maxNameLength || cleanName.includes('\u0000')) {
      setError({ field: 'name', message: `Enter an employee name of up to ${maxNameLength} characters.` });
      nameField.current?.focus();
      return;
    }
    if (!department) {
      setError({ field: 'department', message: 'Choose a department.' });
      departmentField.current?.focus();
      return;
    }
    const request = requests.begin();
    pending.current = true;
    setSaving(true);
    setError(undefined);
    try {
      const employee = await api<TemporaryEmployee>(path, {
        method: 'POST',
        headers: { 'x-company-id': companyId },
        body: JSON.stringify({ name: cleanName, departmentId: inferDepartment ? undefined : department.id }),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
      });
      if (!request.isCurrent()) return;
      dialog.current?.close();
      onCreated(employee);
    } catch (failure) {
      if (!request.isCurrent()) return;
      setError({ message: failure instanceof ApiError ? failure.message : 'Unable to add the temporary employee. Try again.' });
    } finally {
      pending.current = false;
      if (request.isCurrent()) setSaving(false);
    }
  }

  return createPortal(
    <dialog ref={dialog} id={id} aria-labelledby={titleId} onClose={onClose}
      onCancel={(event) => { if (pending.current) event.preventDefault(); }}
      className="workspace-panel fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[min(26rem,calc(100%-2rem))] overflow-y-auto overscroll-contain rounded-xl p-4 text-[var(--text)] backdrop:bg-black/30 sm:p-5">
      <h2 id={titleId} className="mb-4 text-lg font-semibold">Add Temporary Employee</h2>
      <form onSubmit={(event) => void submit(event)} className="grid gap-3" noValidate>
        <label className="text-sm font-medium">
          Employee Name
          <input ref={nameField} required maxLength={maxNameLength} autoComplete="off" className={field}
            value={name} disabled={saving} aria-invalid={error?.field === 'name' || undefined}
            aria-describedby={error?.field === 'name' ? errorId : undefined}
            onChange={(event) => { setName(event.currentTarget.value); setError(undefined); }} />
        </label>
        {fixedDepartment ? (
          <div className="min-w-0 text-sm [overflow-wrap:anywhere]">
            <p className="font-medium">Department</p>
            <p className="text-[var(--muted)]">{fixedDepartment.label}</p>
          </div>
        ) : (
          <label className="text-sm font-medium">
            Department
            <select ref={departmentField} required className={field} value={departmentId} disabled={saving}
              aria-invalid={error?.field === 'department' || undefined}
              aria-describedby={error?.field === 'department' ? errorId : undefined}
              onChange={(event) => { setDepartmentId(event.currentTarget.value); setError(undefined); }}>
              <option value="">Choose a department</option>
              {departments.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
        )}
        {error ? <p id={errorId} role="alert" className="text-sm text-[var(--danger)] [overflow-wrap:anywhere]">{error.message}</p> : null}
        <div className="mt-1 flex flex-wrap justify-end gap-2">
          <button type="button" className={`overview-outline-action min-h-11 disabled:opacity-60 ${dialogFocus}`} disabled={saving}
            onClick={() => { if (!pending.current) dialog.current?.close(); }}>Cancel</button>
          <button type="submit" className={`workspace-primary min-h-11 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-60 ${dialogFocus}`}
            disabled={saving}>{saving ? 'Adding…' : 'Add employee'}</button>
        </div>
      </form>
    </dialog>,
    document.body,
  );
}

function TemporaryEmployeeOption({ name, note, checked, disabled, onChange }: {
  name: string;
  note?: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex min-h-11 min-w-0 items-center gap-3 rounded-lg bg-[var(--workspace-field-bg)] px-3 py-2 text-sm has-checked:bg-[var(--workspace-accent-soft)]">
      <input type="checkbox" className="shrink-0" checked={checked} disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.checked)} />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <span className="block font-medium">{name}</span>
        <TemporaryEmployeeBadge />
        {note ? <span className="ml-1.5 text-xs text-[var(--muted)]">{note}</span> : null}
      </span>
    </label>
  );
}

export function TemporaryEmployeePicker({ companyId, departmentId, departments, supervisor, selectedIds, savedEmployees = [], savedDepartmentId, search, selectedOnly, disabled, rosterClassName, onSelect, onDepartmentChange, onCreated }: PickerProps) {
  const headingId = useId();
  const dialogId = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  const directoryRequests = useLatestRequest();
  const [showDialog, setShowDialog] = useState(false);
  const [directory, setDirectory] = useState<Directory>();
  const [attempt, setAttempt] = useState(0);
  const currentDepartment = departments.find(({ id }) => id === departmentId);
  const inferDepartment = supervisor && departments.length === 1;
  const fixedDepartment = currentDepartment ?? (inferDepartment ? departments[0] : undefined);
  const scopedDepartmentId = currentDepartment?.id;
  const canAdd = !!companyId && departments.length > 0 && (!departmentId || !!currentDepartment);
  const current = companyId === directory?.companyId && scopedDepartmentId === directory?.departmentId ? directory : undefined;
  const loading = !!companyId && !!scopedDepartmentId && current?.attempt !== attempt;
  const loadError = !loading ? current?.error : undefined;

  useEffect(() => {
    if (!companyId || !scopedDepartmentId) return;
    const request = directoryRequests.begin();
    const query = new URLSearchParams({ departmentId: scopedDepartmentId, status: 'active' });
    const scope = { companyId, departmentId: scopedDepartmentId, attempt };
    void api<TemporaryEmployee[]>(`${path}?${query}`, {
      headers: { 'x-company-id': companyId },
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
    }).then((people) => {
      if (!request.isCurrent()) return;
      if (!Array.isArray(people)) throw new Error('Invalid temporary employee directory.');
      setDirectory({ ...scope, people: people.filter((person) =>
        person.isActive && person.companyId === companyId && person.departmentId === scopedDepartmentId,
      ) });
    }).catch((failure: unknown) => {
      if (!request.isCurrent() || (failure instanceof DOMException && failure.name === 'AbortError')) return;
      const error = failure instanceof ApiError ? failure.message : 'Unable to load temporary employees.';
      const scopeUnavailable = failure instanceof ApiError && [401, 403, 404].includes(failure.status);
      setDirectory((previous) => ({
        ...scope,
        people: !scopeUnavailable && previous?.companyId === companyId && previous.departmentId === scopedDepartmentId
          ? previous.people : undefined,
        error,
      }));
    });
    return request.cancel;
  }, [attempt, companyId, directoryRequests, scopedDepartmentId]);

  const selected = new Set(selectedIds);
  const activeOptions = current?.people ?? [];
  const listed = new Set(activeOptions.map(({ id }) => id));
  const movedDepartment = !!savedDepartmentId && savedDepartmentId !== departmentId;
  const searchName = search.trim().toLocaleLowerCase();
  const matches = ({ id, name }: { id: string; name: string }) =>
    (!selectedOnly || selected.has(id)) && name.toLocaleLowerCase().includes(searchName);
  const visible = activeOptions.filter(matches);
  const retained = savedEmployees.filter(({ id }) => !listed.has(id));
  const gridClass = rosterClassName ?? 'grid gap-2 sm:grid-cols-2';

  function handleCreated(employee: TemporaryEmployee) {
    directoryRequests.cancel();
    setDirectory((previous) => ({
      companyId: employee.companyId,
      departmentId: employee.departmentId,
      attempt,
      people: [
        ...(previous?.companyId === employee.companyId && previous.departmentId === employee.departmentId
          ? previous.people?.filter(({ id }) => id !== employee.id) ?? [] : []),
        employee,
      ].sort((left, right) => left.name.localeCompare(right.name)),
    }));
    setAttempt((value) => value + 1);
    if (employee.departmentId !== departmentId) onDepartmentChange(employee.departmentId);
    onCreated?.();
    showSuccessToast('Temporary employee added', employee.name);
  }

  return (
    <section className="space-y-2 border-t border-[var(--line)] pt-3" aria-labelledby={headingId}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h3 id={headingId} className="text-sm font-semibold">Temporary Employees</h3>
        <button ref={addButton} type="button" className="overview-outline-action min-h-11 max-w-full whitespace-normal text-left"
          disabled={disabled || !canAdd} aria-haspopup="dialog" aria-controls={showDialog ? dialogId : undefined}
          onClick={() => setShowDialog(true)}>
          <PlusIcon aria-hidden="true" className="size-4 shrink-0" /> Add Temporary Employee
        </button>
      </div>
      {loading ? <p role="status" className="text-sm text-[var(--muted)]">Loading temporary employees…</p> : null}
      {loadError ? <div className="space-y-1">
        <p role="alert" className="text-sm text-[var(--danger)] [overflow-wrap:anywhere]">{loadError}</p>
        <button type="button" className="overview-text-action min-h-11" onClick={() => setAttempt((value) => value + 1)}>Retry temporary employees</button>
      </div> : null}
      {visible.length ? (
        <div className={`${gridClass} max-h-[min(18rem,42dvh)] overflow-y-auto overscroll-contain rounded-lg p-px`}>
          {visible.map(({ id, name }) => <TemporaryEmployeeOption key={id} name={name} checked={selected.has(id)}
            disabled={disabled} onChange={(checked) => onSelect(id, checked)} />)}
        </div>
      ) : null}
      {!loading && !loadError && !visible.length && !retained.length ? (
        <p role="status" className="text-sm text-[var(--muted)]">
          {!scopedDepartmentId ? 'Choose a department to see temporary employees.'
            : searchName ? 'No matching temporary employees.'
            : selectedOnly ? 'No temporary employees selected.' : 'No active temporary employees in this department.'}
        </p>
      ) : null}
      {retained.length ? <div className="space-y-2">
        <h4 className="text-sm font-medium">Saved temporary assignments</h4>
        <div className={gridClass}>
          {retained.map(({ id, name, active }) => <TemporaryEmployeeOption key={id} name={name} checked={selected.has(id)}
            note={[active === false ? 'Archived' : '', movedDepartment ? 'Assigned in the saved department' : ''].filter(Boolean).join(' · ')}
            disabled={disabled || (movedDepartment && !selected.has(id))} onChange={(checked) => onSelect(id, checked)} />)}
        </div>
      </div> : null}
      {showDialog && companyId && canAdd ? (
        <AddTemporaryEmployeeDialog id={dialogId} companyId={companyId} departments={departments}
          fixedDepartment={fixedDepartment} inferDepartment={inferDepartment} onCreated={handleCreated}
          onClose={() => { setShowDialog(false); addButton.current?.focus({ preventScroll: true }); }} />
      ) : null}
    </section>
  );
}
