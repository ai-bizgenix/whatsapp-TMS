'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeftIcon, CheckIcon, PlusIcon } from '@heroicons/react/24/outline';
import { CompanyPicker } from '../../components/CompanyPicker';
import { useCompanies } from '../companies/company-workspace';
import { organizationDepartments, shopLabel, taskShopLabel, useOrganization } from '../companies/organization-api';
import { DashboardSidebar, DashboardTopbar } from '../../components/DashboardShell';
import { useCurrentUser } from '../../components/SessionBoundary';
import { WorkspaceLoading } from '../../components/WorkspaceLoading';
import type { Employee, Task, TaskEdit, TaskWrite } from '../dashboard/types';
import { api, ApiError } from '../lib/api';
import { showSuccessToast } from '../lib/customToast';
import { formatDateTimeInIndia, INDIA_TIME_ZONE } from '../lib/date';
import { employeeDepartmentNames, employeeDepartmentOptions } from '../lib/employee-departments.mjs';
import { canManageTasks, isSupervisorRole } from '../lib/roles.mjs';
import { useLatestRequest } from '../lib/useLatestRequest';
import { getWorkspaceNavItems, routeSection } from '../lib/workspace';
import { adminAssigneeDepartmentIds, departmentMatchesShop, inferAdminTaskDepartment } from './admin-task-placement';
import { CopyTaskDetails } from './CopyTaskDetails';
import { TaskAssigneeNames } from './TaskAssigneeNames';
import { taskListView, taskStatusLabels, taskWorkflow } from './task-presentation';
import { TaskConversation } from './TaskConversation';
import { TaskForwardedBadge } from './TaskForwardedBadge';
import { TaskAssignmentHistory, TaskProvenance, TaskUpdates } from './TaskUpdates';
import { TaskDepartmentField, taskDepartmentLabel } from './TaskDepartmentField';
import { TaskRepeatFields } from './TaskRepeatFields';
import { newRepeatRequestId, parseTaskRepeat, taskRepeatDraft, type RepeatTaskSchedule } from './task-repeat';
import { mergeTemporaryAssignmentDraft, temporaryAssignmentChange } from './temporary-assignment';
import { TemporaryEmployeePicker } from './TemporaryEmployeePicker';
import { TemporaryTaskProgress } from './TemporaryTaskProgress';
import styles from './tasks.module.css';

const field = 'workspace-field mt-1 block min-h-11 w-full rounded-lg border px-3 py-2.5 text-sm';
const assignmentDepartmentField = 'workspace-field min-h-11 w-full min-w-0 rounded-lg border px-3 py-2.5 text-base sm:text-sm lg:w-60 lg:max-w-full';
const noShop = 'no-shop';
const blank = {
  title: '',
  description: '',
  dueDate: '',
  isImportant: false,
  assignedEmployeeIds: [] as string[],
  temporaryEmployeeIds: [] as string[],
  departmentId: '',
  departmentInferred: false,
};
type Assignee = Pick<Employee, 'id' | 'name' | 'roles' | 'active' | 'department' | 'organizationAssignments'>;

function TaskImportanceField({ checked, onChange, disabled, compact = false }: {
  checked: boolean;
  onChange: (isImportant: boolean) => void;
  disabled: boolean;
  compact?: boolean;
}) {
  return (
    <label className={`flex min-w-0 items-center gap-2 text-sm font-medium ${compact ? 'w-fit' : 'min-h-11 self-end'}`}>
      <input type="checkbox" className="size-4 shrink-0 accent-[var(--workspace-primary)]"
        checked={checked} disabled={disabled} onChange={(event) => onChange(event.currentTarget.checked)} />
      Important
    </label>
  );
}

function OptionalDescription({ value, onChange, initiallyOpen, placeholder, rows }: {
  value: string;
  onChange: (value: string) => void;
  initiallyOpen?: boolean;
  placeholder?: string;
  rows?: number;
}) {
  return (
    <details open={initiallyOpen}>
      <summary className="w-fit cursor-pointer py-1 text-sm font-medium">
        Description <span className="font-normal text-[var(--muted)]">(optional)</span>
      </summary>
      <textarea aria-label="Description" maxLength={10000} rows={rows} placeholder={placeholder}
        className={rows ? `${field} resize-none` : field}
        value={value} onChange={(event) => onChange(event.currentTarget.value)} />
    </details>
  );
}

function dateInput(value: string | null) {
  return value
    ? new Intl.DateTimeFormat('en-CA', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        timeZone: INDIA_TIME_ZONE,
      }).format(new Date(value))
    : '';
}

export function TaskEditor({ taskId, mode, initialCompanyId, returnCompanyId, initialRepeat, returnToRepeatTasks, repeatSchedule }: {
  taskId?: string; mode: 'create' | 'edit'; initialCompanyId?: string; returnCompanyId?: string;
  initialRepeat?: boolean; returnToRepeatTasks?: boolean; repeatSchedule?: RepeatTaskSchedule;
}) {
  const router = useRouter();
  const viewer = useCurrentUser();
  const { companies, selectedCompany, selectCompany, loading } = useCompanies();
  const admin = viewer?.roles[0] === 'ADMIN';
  const requestedCompany = admin ? initialCompanyId : undefined;
  const intendedCompany = companies.find(({ id, status }) => id === requestedCompany && status === 'active')?.id;
  const listCompany = admin ? companies.find(({ id, status }) => id === returnCompanyId && status === 'active')?.id : undefined;
  const companyId = selectedCompany?.id ?? viewer?.companyId;
  const listHref = returnToRepeatTasks || repeatSchedule ? '/tasks/repeat' :
    listCompany ? '/tasks?company=' + encodeURIComponent(listCompany) : '/tasks';

  useEffect(() => {
    if (!intendedCompany) return;
    if (companyId !== intendedCompany) {
      selectCompany(intendedCompany);
    } else if (mode === 'create') {
      // The route sets the initial company. The existing picker takes over after that.
      const query = new URLSearchParams();
      if (listCompany) query.set('list', listCompany);
      if (initialRepeat) query.set('repeat', '1');
      if (returnToRepeatTasks) query.set('back', 'repeat');
      router.replace(query.size ? `/tasks/new?${query}` : '/tasks/new', { scroll: false });
    }
  }, [companyId, initialRepeat, intendedCompany, listCompany, mode, returnToRepeatTasks, router, selectCompany]);

  if (requestedCompany && !loading && !intendedCompany) {
    return <main className="workspace-content">
      <div className="workspace-panel space-y-2 p-4">
        <p role="alert" className="text-[var(--danger)]">This company is unavailable in the current workspace.</p>
        <Link href={listHref} className="overview-text-action">Back to Tasks</Link>
      </div>
    </main>;
  }
  if (requestedCompany && (!intendedCompany || companyId !== intendedCompany || mode === 'create')) {
    return <main className="workspace-content"><WorkspaceLoading message="Loading company tasks…" /></main>;
  }
  return <ScopedTaskEditor key={JSON.stringify([admin && mode === 'create' ? undefined : companyId, taskId, mode, initialRepeat, repeatSchedule?.id])}
    companyId={companyId} taskId={taskId} mode={mode} viewer={viewer} listHref={listHref}
    initialRepeat={initialRepeat} repeatSchedule={repeatSchedule} />;
}

function ScopedTaskEditor({ taskId, mode, companyId, viewer, listHref, initialRepeat, repeatSchedule }: {
  taskId?: string;
  mode: 'create' | 'edit';
  companyId?: string;
  viewer: ReturnType<typeof useCurrentUser>;
  listHref: string;
  initialRepeat?: boolean;
  repeatSchedule?: RepeatTaskSchedule;
}) {
  const router = useRouter();
  const titleId = useId();
  const taskManager = canManageTasks(viewer?.roles);
  const creating = mode === 'create';
  const supervisor = isSupervisorRole(viewer?.roles);
  const supervisorAssigning = creating && supervisor;
  const admin = viewer?.roles[0] === 'ADMIN';
  const adminCreating = admin && creating;
  const editingRepeat = Boolean(repeatSchedule);
  const adminNewAssignment = adminCreating && !editingRepeat;
  const organization = useOrganization(companyId, true);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [task, setTask] = useState<Task | null>(null);
  const [form, setForm] = useState(() => repeatSchedule ? {
    ...blank,
    title: repeatSchedule.title,
    description: repeatSchedule.description,
    isImportant: repeatSchedule.isImportant,
    departmentId: repeatSchedule.departmentId ?? '',
    assignedEmployeeIds: repeatSchedule.assignedEmployeeIds,
    temporaryEmployeeIds: repeatSchedule.temporaryEmployeeIds,
  } : blank);
  const [shopChoice, setShopChoice] = useState<string | null | undefined>(() => adminCreating ? repeatSchedule?.shopId ?? undefined : undefined);
  const [repeatMode, setRepeatMode] = useState(Boolean(initialRepeat));
  const [repeatDraft, setRepeatDraft] = useState(() => taskRepeatDraft(repeatSchedule?.repeat));
  const repeatSubmission = useRef<{ fingerprint: string; id: string }>(null);
  const repeating = creating && (repeatMode || editingRepeat);
  const [stagedRemovals, setStagedRemovals] = useState<string[]>([]);
  const [reassignments, setReassignments] = useState<string[]>([]);
  const [additional, setAdditional] = useState<
    { key: string; title: string; description: string; isImportant: boolean; dueDate: string }[]
  >([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [progressRevision, setProgressRevision] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [assigneeSearch, setAssigneeSearch] = useState('');
  const [assigneeRole, setAssigneeRole] = useState('');
  const [assigneeDepartment, setAssigneeDepartment] = useState('');
  const [assigneePage, setAssigneePage] = useState(1);
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [departmentRoster, setDepartmentRoster] = useState<{ key: string; people?: Assignee[]; error?: string }>();
  const [rosterAttempt, setRosterAttempt] = useState(0);
  const [lastCompanyId, setLastCompanyId] = useState(companyId);
  const saveRequests = useLatestRequest();

  if (adminCreating && companyId !== lastCompanyId) {
    setLastCompanyId(companyId);
    setForm((current) => ({
      ...current,
      assignedEmployeeIds: blank.assignedEmployeeIds,
      temporaryEmployeeIds: blank.temporaryEmployeeIds,
      departmentId: blank.departmentId,
      departmentInferred: blank.departmentInferred,
    }));
    setShopChoice(undefined);
    setEmployees([]);
    setDepartmentRoster(undefined);
    setAssigneeSearch('');
    setAssigneeRole('');
    setAssigneeDepartment('');
    setAssigneePage(1);
    setError('');
    setLoading(true);
  }

  useEffect(() => () => saveRequests.cancel(), [saveRequests, companyId, taskId]);

  useEffect(() => {
    const abort = new AbortController();
    void Promise.all([
      taskId
        ? api<Task>('/tasks/' + encodeURIComponent(taskId), { signal: abort.signal })
        : Promise.resolve(null),
      taskManager ? api<Employee[]>('/employees', {
        signal: abort.signal,
        headers: adminCreating && companyId ? { 'x-company-id': companyId } : undefined,
      }) : Promise.resolve([]),
    ]).then(
      ([current, people]) => {
        if (abort.signal.aborted) return;
        setEmployees(people);
        setTask(current);
        setStagedRemovals([]);
        setReassignments([]);
        setSaving(false);
        if (current)
          setForm({
            title: current.title,
            description: current.description,
            dueDate: dateInput(current.dueDate),
            isImportant: current.isImportant === true,
            assignedEmployeeIds: current.assignedEmployeeIds.filter((employeeId) =>
              !admin || !current.forwardedAssignments?.some((row) => row.employeeId === employeeId)),
            temporaryEmployeeIds: current.temporaryEmployeeIds ?? [],
            departmentId: current.departmentId ?? '',
            departmentInferred: false,
          });
        setLoading(false);
      },
      (failure: unknown) => {
        if (abort.signal.aborted) return;
        setError(failure instanceof Error ? failure.message : 'Unable to load the task.');
        setSaving(false);
        setLoading(false);
      },
    );
    return () => abort.abort();
  }, [admin, adminCreating, attempt, companyId, taskManager, taskId]);

  const workflow = task ? taskWorkflow(task, viewer) : null;
  const forwardedByViewer = workflow?.showForwarded === true;
  const canEdit = creating ? taskManager : workflow?.canEdit;
  const taskPath = '/tasks/' + encodeURIComponent(taskId ?? '');
  const ownTask = !!task && !!viewer && task.assignedEmployeeIds.includes(viewer.id) && !canEdit && !forwardedByViewer;
  const structure = organization.result?.value;
  const loadingCompanyAssignees = adminCreating && (loading || Boolean(companyId && !organization.result));
  const shops = structure?.allowsSubcategories ? structure.subcategories : [];
  const placements = organizationDepartments(structure);
  const activeDepartments = placements.filter(({ active }) => active);
  const soleDepartment = supervisorAssigning && activeDepartments.length === 1 ? activeDepartments[0] : undefined;
  const departmentId = supervisorAssigning
    ? (soleDepartment ?? activeDepartments.find(({ id }) => id === form.departmentId))?.id ?? ''
    : form.departmentId;
  const needsDepartment = supervisorAssigning && !departmentId;
  const selectedDepartment = placements.find(({ id }) => id === departmentId);
  const effectiveShopId = adminCreating ? selectedDepartment?.shopId ?? shopChoice ?? undefined : undefined;
  const compatibleDepartments = activeDepartments.filter((department) => departmentMatchesShop(department, effectiveShopId));
  const compatibleDepartmentIds = new Set(compatibleDepartments.map(({ id }) => id));
  const savedShop = task ? taskShopLabel(structure, task.shopId) : undefined;
  const canChooseShop = !supervisorAssigning && !!structure?.allowsSubcategories &&
    (adminCreating || (departmentId ? selectedDepartment?.shopId === null : admin));
  const shopChoiceUnavailable = shopChoice !== undefined &&
    (!canChooseShop || (shopChoice !== null && !shops.some(({ id }) => id === shopChoice)));
  const selectorValue = effectiveShopId ?? (shopChoice === undefined
    ? task || repeatSchedule ? (task?.shopId ?? repeatSchedule?.shopId ?? noShop) : ''
    : shopChoice ?? noShop);
  const savedShopUnavailable = !!task?.shopId && !shops.some(({ id }) => id === task.shopId);
  const rosterKey = companyId && departmentId ? `${companyId}:${departmentId}` : '';
  useEffect(() => {
    if (!canEdit || !rosterKey || !companyId) return;
    const request = new AbortController();
    const query = new URLSearchParams({ departmentId });
    if (taskId) query.set('taskId', taskId);
    void api<Assignee[]>('/tasks/assignees?' + query, { signal: request.signal, headers: { 'x-company-id': companyId } }).then((people) => {
      if (!request.signal.aborted) setDepartmentRoster({ key: rosterKey, people });
    }, (failure) => {
      if (!request.signal.aborted) setDepartmentRoster({ key: rosterKey, error: failure instanceof Error ? failure.message : 'Unable to load eligible assignees.' });
    });
    return () => request.abort();
  }, [canEdit, companyId, departmentId, rosterAttempt, rosterKey, taskId]);

  const placementRoster = rosterKey && departmentRoster?.key === rosterKey ? departmentRoster : undefined;
  const rosterLoading = !!rosterKey && !placementRoster;
  const selectedWhileLoading = adminCreating && rosterLoading ? employees.filter((person) =>
    form.assignedEmployeeIds.includes(person.id) && adminAssigneeDepartmentIds(person).includes(departmentId),
  ) : [];
  const shopAssignees = effectiveShopId ? employees.filter((person) =>
    adminAssigneeDepartmentIds(person).some((id) => compatibleDepartmentIds.has(id)),
  ) : employees;
  const available = supervisorAssigning || departmentId ? placementRoster?.people ?? selectedWhileLoading : shopAssignees;
  const forwardedAssignments = admin && !creating ? task?.forwardedAssignments ?? [] : [];
  const forwardedEmployeeIds = new Set(forwardedAssignments.map(({ employeeId }) => employeeId));
  const ordinaryAssigneeIds = form.assignedEmployeeIds.filter((employeeId) => !forwardedEmployeeIds.has(employeeId));
  const removalIds = forwardedAssignments.filter(({ assignmentId }) => stagedRemovals.includes(assignmentId))
    .map(({ assignmentId }) => assignmentId);
  const savedTemporaryIds = task?.temporaryEmployeeIds ?? [];
  const { temporaryEmployeeIds } = form;
  const hasTemporaryAssignees = temporaryEmployeeIds.length > 0;
  const temporaryMoveBlocked = !!task && task.departmentId !== departmentId &&
    temporaryEmployeeIds.some((id) => savedTemporaryIds.includes(id));
  const hasAssignees = ordinaryAssigneeIds.length + temporaryEmployeeIds.length + forwardedAssignments.length - removalIds.length > 0;
  const eligibilityLoaded = departmentId ? Boolean(placementRoster?.people) : editingRepeat && !loading;
  const unavailable = eligibilityLoaded && ordinaryAssigneeIds.some((person) => !available.some(({ id }) => id === person));
  const needsRegularRoster = !hasTemporaryAssignees || ordinaryAssigneeIds.length > 0;
  const assignmentUnavailable = needsDepartment || !hasAssignees || shopChoiceUnavailable || unavailable ||
    (hasTemporaryAssignees && (!departmentId || temporaryMoveBlocked)) ||
    (!!departmentId && needsRegularRoster && !placementRoster?.people);
  function rosterDepartmentOptions(person: Assignee) {
    if (adminCreating && person.roles.includes('SUPERVISOR')) {
      const ids = adminAssigneeDepartmentIds(person);
      return compatibleDepartments.filter(({ id }) => ids.includes(id)).map((department) => ({
        id: department.id, label: taskDepartmentLabel(department, structure),
      }));
    }
    return employeeDepartmentOptions(person).filter(({ id }) => !effectiveShopId || compatibleDepartmentIds.has(id));
  }

  const departments = [...new Map(shopAssignees.flatMap(rosterDepartmentOptions).map((option) => [option.id, option])).values()]
    .sort((a, b) => a.label.localeCompare(b.label));
  const selectedIds = new Set(ordinaryAssigneeIds);
  const eligibleAssignees = loadingCompanyAssignees ? [] : available.filter((person) =>
    !forwardedEmployeeIds.has(person.id) && (person.active || selectedIds.has(person.id)),
  );
  const filteredAssignees = eligibleAssignees.filter((person) =>
    (!selectedOnly || selectedIds.has(person.id)) &&
    (person.name.toLocaleLowerCase().includes(assigneeSearch.trim().toLocaleLowerCase())) &&
    (departmentId || !assigneeDepartment || rosterDepartmentOptions(person).some(({ id }) => id === assigneeDepartment)) &&
    (!assigneeRole || person.roles.includes(assigneeRole)),
  );
  const peoplePerPage = 6;
  const assigneePages = Math.max(1, Math.ceil(filteredAssignees.length / peoplePerPage));
  const peoplePage = Math.min(assigneePage, assigneePages);
  const firstPerson = (peoplePage - 1) * peoplePerPage;
  const visibleAssignees = filteredAssignees.slice(firstPerson, firstPerson + peoplePerPage);
  const selectedCount = selectedIds.size + temporaryEmployeeIds.length;
  const rosterClassName = supervisorAssigning ? styles.supervisorRoster : creating ? 'grid gap-2 sm:grid-cols-2' : styles.editRoster;

  function changeAdminPlacement(nextDepartmentId: string, nextShopChoice?: string | null, preserveRegularAssignees = false) {
    const nextShop = activeDepartments.find(({ id }) => id === nextDepartmentId)?.shopId ?? nextShopChoice;
    const nextDepartmentIds = new Set(activeDepartments.filter((department) =>
      nextDepartmentId ? department.id === nextDepartmentId : departmentMatchesShop(department, nextShop),
    ).map(({ id }) => id));
    const departmentChanged = nextDepartmentId !== departmentId;
    const keepRegularAssignees = preserveRegularAssignees || (!departmentChanged && !!nextDepartmentId) || (!nextDepartmentId && !nextShop);

    setForm((current) => ({
      ...current,
      departmentId: nextDepartmentId,
      departmentInferred: !departmentChanged && current.departmentInferred,
      assignedEmployeeIds: keepRegularAssignees ? current.assignedEmployeeIds : current.assignedEmployeeIds.filter((id) => {
        const person = employees.find((employee) => employee.id === id);
        return person && adminAssigneeDepartmentIds(person).some((department) => nextDepartmentIds.has(department));
      }),
      temporaryEmployeeIds: departmentChanged ? [] : current.temporaryEmployeeIds,
    }));
    setShopChoice(nextShopChoice);
    if (departmentChanged) setDepartmentRoster(undefined);
    if (nextShop && assigneeDepartment && !activeDepartments.some((department) =>
      department.id === assigneeDepartment && departmentMatchesShop(department, nextShop),
    )) setAssigneeDepartment('');
    setAssigneePage(1);
  }

  function changeShop(value: string) {
    const choice = value === noShop ? null : value;
    if (!adminCreating) {
      setShopChoice(choice);
      return;
    }
    const nextDepartmentId = selectedDepartment?.shopId && selectedDepartment.shopId !== choice ? '' : departmentId;
    changeAdminPlacement(nextDepartmentId, choice);
  }

  function changeDepartment(id: string, preserveRegularAssignees = false) {
    if (id === departmentId) return;
    if (adminCreating) {
      const parentShop = placements.find((department) => department.id === id)?.shopId;
      changeAdminPlacement(id, parentShop && parentShop !== shopChoice ? undefined : shopChoice, preserveRegularAssignees);
      return;
    }
    setForm((current) => ({
      ...current,
      departmentId: id,
      assignedEmployeeIds: preserveRegularAssignees ? current.assignedEmployeeIds : [],
      temporaryEmployeeIds: current.temporaryEmployeeIds.filter((person) => savedTemporaryIds.includes(person)),
    }));
    if ((!id && !admin) || placements.find((department) => department.id === id)?.shopId) {
      setShopChoice(undefined);
    }
    if (!preserveRegularAssignees) setReassignments([]);
    setDepartmentRoster(undefined);
    setAssigneePage(1);
    setSelectedOnly(false);
  }

  function toggleAssignee(assigneeField: 'assignedEmployeeIds' | 'temporaryEmployeeIds', employeeId: string, checked: boolean) {
    setForm((current) => {
      const selected = current[assigneeField];
      const ids = checked ? [...new Set([...selected, employeeId])] : selected.filter((id) => id !== employeeId);
      const next = { ...current, [assigneeField]: ids };
      if (next.departmentInferred && !next.assignedEmployeeIds.length && !next.temporaryEmployeeIds.length) {
        return { ...next, departmentId: '', departmentInferred: false };
      }
      return next;
    });
  }

  function selectTemporaryAssignee(employeeId: string, checked: boolean) {
    toggleAssignee('temporaryEmployeeIds', employeeId, checked);
  }

  function selectAssignee(employeeId: string, checked: boolean) {
    if (adminCreating && checked && !departmentId) {
      const assignedEmployeeIds = [...new Set([...form.assignedEmployeeIds, employeeId])];
      const people = employees.filter(({ id }) => assignedEmployeeIds.includes(id));
      // The existing picker allows a Temporary selection only in the current task department.
      const temporaryDepartments = temporaryEmployeeIds.length ? [departmentId] : [];
      const inferredDepartment = people.length === assignedEmployeeIds.length
        ? inferAdminTaskDepartment(activeDepartments, people, temporaryDepartments, shopChoice)
        : undefined;
      if (inferredDepartment) {
        setForm((current) => ({ ...current, departmentId: inferredDepartment.id, departmentInferred: true, assignedEmployeeIds }));
        setDepartmentRoster(undefined);
        setAssigneePage(1);
        return;
      }
    }
    toggleAssignee('assignedEmployeeIds', employeeId, checked);
    if (admin && !creating && task && !task.assignedEmployeeIds.includes(employeeId)) {
      setReassignments((current) => checked
        ? [...new Set([...current, employeeId])]
        : current.filter((id) => id !== employeeId));
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canEdit || saving || assignmentUnavailable) return;
    const request = saveRequests.begin();
    setSaving(true);
    setError('');
    const savedDate = dateInput(task?.dueDate ?? null);
    try {
      const { title, description, isImportant, dueDate } = form;
      const explicitShop = !(adminCreating && selectedDepartment?.shopId) && shopChoice !== undefined && shopChoice !== task?.shopId
        ? { shopId: shopChoice } : {};
      const assignment = {
        assignedEmployeeIds: ordinaryAssigneeIds,
        ...temporaryAssignmentChange(savedTemporaryIds, temporaryEmployeeIds),
        departmentId: departmentId || null,
        ...explicitShop,
      };
      const draft: TaskWrite = {
        ...assignment,
        title,
        description,
        isImportant,
        ...(!repeating && dueDate !== savedDate ? { dueDate: dueDate || null } : {}),
      };
      if (repeating) {
        const repeat = parseTaskRepeat(repeatDraft);
        const scheduleDraft = { ...draft, temporaryEmployeeIds, repeat };
        const path = repeatSchedule ? `/task-recurrences/${encodeURIComponent(repeatSchedule.id)}` : '/tasks';
        let body: string;
        if (repeatSchedule) {
          body = JSON.stringify({
            ...scheduleDraft,
            ...(adminCreating ? { shopId: effectiveShopId ?? shopChoice ?? null } : {}),
            targetQuantity: repeatSchedule.targetQuantity,
            quantityUnit: repeatSchedule.quantityUnit,
          });
        } else {
          const fingerprint = JSON.stringify([companyId, scheduleDraft]);
          if (repeatSubmission.current?.fingerprint !== fingerprint) {
            repeatSubmission.current = { fingerprint, id: newRepeatRequestId() };
          }
          body = JSON.stringify({ ...scheduleDraft, requestId: repeatSubmission.current.id });
        }
        await api(path, {
          method: editingRepeat ? 'PATCH' : 'POST',
          body,
          headers: companyId ? { 'x-company-id': companyId } : undefined,
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
        });
        if (request.isCurrent()) {
          showSuccessToast(editingRepeat ? 'Repeat task updated' : 'Repeat task scheduled', 'Future assignments follow the saved schedule.');
          router.push('/tasks/repeat');
        }
        return;
      }
      const reassignEmployeeIds = admin && !creating
        ? reassignments.filter((id) => selectedIds.has(id))
        : [];
      const edit: TaskEdit = {
        ...draft,
        ...(removalIds.length ? { removeForwardedAssignmentIds: removalIds } : {}),
        ...(reassignEmployeeIds.length ? { reassignEmployeeIds } : {}),
      };
      const payload = additional.length
        ? {
            items: [
              draft,
              ...additional.map(({ title, description, isImportant, dueDate }) => ({
                ...assignment,
                title,
                description,
                isImportant,
                ...(dueDate ? { dueDate } : {}),
              })),
            ],
          }
        : edit;
      await api(taskId ? taskPath : '/tasks', {
        method: taskId ? 'PATCH' : 'POST',
        body: JSON.stringify(payload),
        signal: request.signal,
      });
      if (request.isCurrent()) router.push(listHref);
    } catch (failure) {
      if (!request.isCurrent() || (failure instanceof DOMException && failure.name === 'AbortError')) return;
      const message = failure instanceof Error ? failure.message : 'Unable to save the task.';
      setError(message);
      if (admin && taskId && failure instanceof ApiError && failure.status === 409) {
        try {
          const [latest, people] = await Promise.all([
            api<Task>(taskPath, { signal: request.signal }),
            api<Employee[]>('/employees', { signal: request.signal }),
          ]);
          if (!request.isCurrent()) return;
          const protectedRows = latest.forwardedAssignments ?? [];
          const protectedEmployeeIds = new Set(protectedRows.map(({ employeeId }) => employeeId));
          const activeAssignmentIds = new Set(protectedRows.map(({ assignmentId }) => assignmentId));
          const latestDate = dateInput(latest.dueDate);
          setTask(latest);
          setEmployees(people);
          setStagedRemovals((current) => current.filter((id) => activeAssignmentIds.has(id)));
          setReassignments((current) => current.filter((id) => !protectedEmployeeIds.has(id)));
          setForm((current) => ({
            ...current,
            dueDate: current.dueDate === savedDate ? latestDate : current.dueDate,
            assignedEmployeeIds: current.assignedEmployeeIds.filter((id) => !protectedEmployeeIds.has(id)),
            temporaryEmployeeIds: mergeTemporaryAssignmentDraft(
              savedTemporaryIds, current.temporaryEmployeeIds, latest.temporaryEmployeeIds ?? [],
            ),
          }));
        } catch {
          // Keep the original save error and the editable draft if refresh fails.
        }
      }
    } finally {
      if (request.isCurrent()) setSaving(false);
    }
  }

  const title = editingRepeat ? 'Edit repeat task' : mode === 'create' ? 'Assign task' : canEdit ? 'Edit task' : 'Task details';
  const tasksHref = task && taskListView(task, viewer?.roles[0] === 'EMPLOYEE') === 'done'
    ? listHref + (listHref.includes('?') ? '&' : '?') + 'view=done'
    : listHref;
  const backLabel = tasksHref === '/tasks/repeat' ? 'Back to Repeat Tasks' : 'Back to Tasks';
  const backRowDisplay = adminNewAssignment ? 'hidden sm:flex' : supervisorAssigning && !loading ? 'hidden lg:flex' : 'flex';
  const backToTasks = (
    <Link className="overview-text-action workspace-compact-action" href={tasksHref} title={backLabel}>
      <ArrowLeftIcon aria-hidden="true" className="size-4" />
      <span className={creating ? 'sr-only lg:not-sr-only' : undefined}>{backLabel}</span>
    </Link>
  );
  const assignmentDetails = task && !ownTask ? (
    <section className={`workspace-panel ${styles.assignmentDetails}`} aria-label="Assignment details">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold">Assignment details</h2>
        <TaskForwardedBadge visible={forwardedByViewer || (admin && (task.isForwarded === true || forwardedAssignments.length > 0))} />
      </div>
      <dl className={styles.assignmentFacts}>
        {!canEdit ? <div className="col-span-full"><dt className="font-semibold">Task</dt><dd>{task.title}</dd></div> : null}
        <div>
          <dt className="font-semibold">Reference ID</dt>
          <dd className="[overflow-wrap:anywhere]">{task.referenceId}</dd>
        </div>
        <div>
          <dt className="font-semibold">Company</dt>
          <dd>{task.companyName}</dd>
        </div>
        {task.departmentId ? (
          <div><dt className="font-semibold">Department</dt><dd>{task.departmentName ?? 'Not set'}</dd></div>
        ) : null}
        {savedShop ? <div><dt className="font-semibold">Shop</dt><dd>{savedShop}</dd></div> : null}
        <div>
          <dt className="font-semibold">Currently assigned to</dt>
          <dd>
            {task.assignedEmployees.length > 2 ? (
              <details>
                <summary className="cursor-pointer text-[var(--workspace-primary)]">{task.assignedEmployees.length} people</summary>
                <ul className="mt-1 space-y-1">
                  {task.assignedEmployees.map(({ id, name }) => <li key={id}>{name}</li>)}
                </ul>
              </details>
            ) : task.assignedEmployees.map(({ name }) => name).join(', ') ||
              (taskManager && task.temporaryEmployees?.length ? null : 'Unassigned')}
            {taskManager && !!task.temporaryEmployees?.length ? (
              <div className="[overflow-wrap:anywhere]">
                <TaskAssigneeNames employees={[]} temporaryEmployees={task.temporaryEmployees} />
              </div>
            ) : null}
          </dd>
        </div>
        <div>
          <dt className="font-semibold">Status</dt>
          <dd className="mt-1"><span className={styles.status} data-status={task.status}>{taskStatusLabels[task.status]}</span></dd>
        </div>
        <div>
          <dt className="font-semibold">Deadline</dt>
          <dd>{task.dueDate ? formatDateTimeInIndia(task.dueDate) : 'No deadline'}</dd>
        </div>
      </dl>
      {taskManager ? <CopyTaskDetails task={task} shop={savedShop} /> : null}
      <details className="border-t border-[var(--line)] pt-2">
        <summary className="min-h-11 cursor-pointer content-center text-sm font-medium text-[var(--workspace-primary)]">Assignment information</summary>
        <dl className="grid grid-cols-2 gap-3 pb-1 text-sm [overflow-wrap:anywhere]"><TaskProvenance task={task} /></dl>
      </details>
    </section>
  ) : null;
  const forwardedRoster = forwardedAssignments.length ? (
    <section aria-labelledby="forwarded-assignees" className="space-y-2">
      <h3 id="forwarded-assignees" className="text-sm font-semibold">Forwarded assignees</h3>
      <ul className="space-y-2">
        {forwardedAssignments.map(({ assignmentId, employeeId, name }) => {
          const removing = stagedRemovals.includes(assignmentId);
          const placements = employees.find(({ id }) => id === employeeId)?.organizationAssignments;
          const departmentConflict = canEdit && departmentId && departmentId !== task?.departmentId
            && placements && !placements.some((placement) => placement.departmentId === departmentId);
          return (
            <li key={assignmentId} className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 rounded-lg border border-[var(--line)] bg-[var(--workspace-field-bg)] px-3 py-1.5 text-sm">
              <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <p className="font-medium">{name}</p>
                <p className="text-xs text-[var(--muted)]">Forwarded</p>
                <p role="status" className={`text-xs ${removing ? 'text-[var(--muted)]' : 'text-[var(--danger)]'}`}>
                  {removing ? 'Removal pending. Save to apply.' : departmentConflict ? 'Department conflict. Remove this assignment or choose its department.' : null}
                </p>
              </div>
              {canEdit ? <button
                type="button"
                className="overview-text-action min-h-11 min-w-11 shrink-0"
                aria-label={removing ? `Undo removal of ${name}` : `Remove ${name}`}
                disabled={saving}
                onClick={() => setStagedRemovals((current) => current.includes(assignmentId)
                  ? current.filter((id) => id !== assignmentId)
                  : [...current, assignmentId])}
              >
                {removing ? 'Undo' : 'Remove'}
              </button> : null}
            </li>
          );
        })}
      </ul>
    </section>
  ) : null;
  const editError = !creating && canEdit && !!task && error;
  const departmentField = soleDepartment ? (
    <p className={`${assignmentDepartmentField} flex items-center [overflow-wrap:anywhere]`}>
      {taskDepartmentLabel(soleDepartment, structure)}
    </p>
  ) : (
    <TaskDepartmentField organization={structure}
      departmentId={departmentId} existing={task} field={supervisorAssigning ? assignmentDepartmentField : field}
      disabled={saving} required={supervisorAssigning} compact={supervisorAssigning}
      shopId={effectiveShopId} label={adminCreating ? 'Task department' : undefined}
      onDepartment={changeDepartment} />
  );
  const shopField = !adminCreating && !supervisorAssigning && selectedDepartment?.shopId ? (
    <div className="text-sm [overflow-wrap:anywhere]">
      <p className="font-medium">Shop for this department</p>
      <p>{selectedDepartment.shopName}</p>
      {task && departmentId === task.departmentId && task.shopId !== selectedDepartment.shopId ? (
        <p className="text-[var(--muted)]">This task keeps its saved shop attribution when you edit other fields.</p>
      ) : null}
    </div>
  ) : canChooseShop ? (
    <label className="block min-w-0 text-sm font-medium">
      Shop
      <select className={field} value={selectorValue} disabled={saving}
        onChange={(event) => changeShop(event.target.value)}>
        {!task ? <option value="" disabled>Choose a shop (optional)</option> : null}
        <option value={noShop}>No shop</option>
        {savedShopUnavailable ? <option value={task?.shopId ?? ''} disabled>Saved shop details unavailable</option> : null}
        {shopChoiceUnavailable && shopChoice && shopChoice !== task?.shopId ? (
          <option value={shopChoice} disabled>Selected shop unavailable</option>
        ) : null}
        {shops.map((shop) => <option key={shop.id} value={shop.id}>{shopLabel(shop)}</option>)}
      </select>
    </label>
  ) : null;
  const titleField = (
    <input
      id={creating ? titleId : undefined}
      required
      maxLength={255}
      className={field}
      placeholder={creating ? 'Enter a task title' : undefined}
      value={form.title}
      onChange={(event) => setForm({ ...form, title: event.target.value })}
    />
  );
  const importanceField = (
    <TaskImportanceField checked={form.isImportant} disabled={saving} compact={creating}
      onChange={(isImportant) => setForm((current) => ({ ...current, isImportant }))} />
  );
  const submitLabel = editingRepeat ? 'Save changes' : repeating ? 'Schedule repeat task' : creating ? 'Assign task' : 'Save changes';
  const submit = (
    <button
      type="submit"
      className="workspace-primary workspace-compact-action"
      title={submitLabel}
      disabled={saving || assignmentUnavailable}
    >
      <CheckIcon aria-hidden="true" className="size-4" />
      <span className={creating && !supervisorAssigning && !repeating ? 'sr-only lg:not-sr-only' : undefined}>{saving ? 'Saving…' : submitLabel}</span>
    </button>
  );
  return (
    <main className={`workspace-shell min-h-dvh lg:flex${creating && !supervisorAssigning ? ' ' + styles.assignWorkspace : ''}`}>
      <DashboardSidebar
        activeSection={editingRepeat ? 'repeat-tasks' : 'tasks'}
        navItems={getWorkspaceNavItems()}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        onSelect={(section) => {
          setSidebarOpen(false);
          routeSection(router, section);
        }}
      />
      <div className={`min-w-0 flex-1${creating ? ' ' + styles.assignColumn : ''}`}>
        <DashboardTopbar title={title}
          initials={viewer?.name.charAt(0) ?? 'A'}
          navigationOpen={sidebarOpen}
          onMenuOpen={() => setSidebarOpen(true)}
        />
        <div className={`workspace-content ${creating ? styles.assignContent : styles.editContent}`}>
          {!ownTask ? <div className={`shrink-0 flex-wrap items-center justify-end gap-2 ${backRowDisplay}`}>{backToTasks}</div> : null}
          {!loading ? assignmentDetails : null}
          {!loading && taskManager && task ? <TemporaryTaskProgress task={task} supervisor={supervisor}
            onSaved={(updated) => { setTask(updated); setProgressRevision((value) => value + 1); }} /> : null}
          {!loading && !canEdit && forwardedRoster ? <div className="workspace-panel p-4">{forwardedRoster}</div> : null}
          {error && !editError ? (
            <div className="workspace-panel space-y-2 p-4">
              <p role="alert" className="text-[var(--danger)]">
                {error}
              </p>
              {!loading && !saving && (creating ? !employees.length : !task) ? (
                <button
                  type="button"
                  className="overview-outline-action"
                  onClick={() => {
                    setLoading(true);
                    setError('');
                    setAttempt((n) => n + 1);
                  }}
                >
                  Try again
                </button>
              ) : null}
            </div>
          ) : null}
          {loading && !adminCreating ? (
            <div className="workspace-panel flex items-center gap-2 p-4">
              <p role="status">Loading task…</p>
            </div>
          ) : null}
          {(!loading || adminCreating) && canEdit ? (
            <form
              className={supervisorAssigning ? `${styles.assignForm} ${styles.supervisorAssignForm}` : styles.assignForm}
              onSubmit={save}
            >
              <div className={creating ? styles.assignGrid : styles.editGrid}>
                <section
                  className={`workspace-panel ${styles.assignPanel}`}
                  aria-label="Task details"
                >
                  <header className={`${styles.assignPanelHeading}${adminCreating ? ` ${styles.assignCompanyHeading}` : ''}${adminNewAssignment ? ` ${styles.newAssignmentHeading}` : ''}`}>
                    {creating && !editingRepeat ? (
                      <div className={styles.assignmentModeHeading}>
                        <h2>Task details</h2>
                        {adminNewAssignment ? <div className="justify-self-end sm:hidden">{backToTasks}</div> : null}
                        <fieldset disabled={saving} className={styles.assignmentMode}>
                          <legend className="sr-only">Assignment mode</legend>
                          <label>
                            <input className="sr-only" type="radio" name="assignment-mode" checked={!repeatMode}
                              onChange={() => setRepeatMode(false)} />
                            <span>One Time</span>
                          </label>
                          <label>
                            <input className="sr-only" type="radio" name="assignment-mode" checked={repeatMode}
                              disabled={Boolean(additional.length)} onChange={() => setRepeatMode(true)} />
                            <span>Repeat</span>
                          </label>
                        </fieldset>
                      </div>
                    ) : <h2>Task details</h2>}
                    {supervisorAssigning ? <div className="ml-auto lg:hidden">{backToTasks}</div> : null}
                    {supervisorAssigning ? departmentField : creating ? <div className={styles.assignmentCompanyPicker}>
                      <CompanyPicker compact disabled={saving || editingRepeat} />
                    </div> : null}
                  </header>
                  <div className={`${styles.assignPanelBody} space-y-3`}>
                    <div className={creating ? styles.assignFields : styles.editFieldGrid}>
                      {creating ? (
                        <div className="min-w-0 sm:col-span-2">
                          <div className="flex items-center justify-between gap-2">
                            <label htmlFor={titleId} className="text-sm font-medium">Task title</label>
                            {importanceField}
                          </div>
                          {titleField}
                        </div>
                      ) : (
                        <label className="block text-sm font-medium sm:col-span-2">
                          Task title
                          {titleField}
                        </label>
                      )}
                      {!repeating ? <label className="block text-sm font-medium">
                        Due date
                        <input
                          type="date"
                          className={field}
                          value={form.dueDate}
                          onChange={(event) => setForm({ ...form, dueDate: event.target.value })}
                        />
                      </label> : null}
                      {!creating ? importanceField : null}
                    </div>
                    {adminCreating ? (
                      <div className="flex gap-3 empty:hidden [&>*]:flex-1 [&_select]:text-ellipsis">
                        {shopField}
                        {departmentField}
                      </div>
                    ) : (
                      <>
                        {!supervisorAssigning ? departmentField : null}
                        {shopField}
                      </>
                    )}
                    {shopChoiceUnavailable ? <p role="alert" className="text-sm text-[var(--danger)]">
                      The selected shop is unavailable.{' '}
                      <button type="button" className="overview-text-action" onClick={() => setShopChoice(undefined)}>Undo shop selection</button>
                    </p> : null}
                    {organization.result?.error ? <p role="status" className="text-sm text-[var(--muted)]">{organization.result.error}{' '}
                      <button type="button" className="overview-text-action" onClick={organization.refresh}>Retry departments</button>
                    </p> : null}
                    {creating ? (
                      <OptionalDescription value={form.description} rows={3}
                        initiallyOpen={Boolean(repeatSchedule?.description)}
                        placeholder="Add instructions for the people doing the work"
                        onChange={(description) => setForm({ ...form, description })} />
                    ) : (
                      <label className="block text-sm font-medium">
                        Description
                        <textarea maxLength={10000} rows={3} className={`${field} ${styles.editDescription}`}
                          value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} />
                      </label>
                    )}
                    {repeating ? (
                      <TaskRepeatFields disabled={saving} draft={repeatDraft}
                        minimumStartDate={editingRepeat ? undefined : dateInput(new Date().toISOString())} onChange={setRepeatDraft} />
                    ) : null}
                    {repeating && supervisorAssigning && !editingRepeat && listHref !== '/tasks/repeat' ? (
                      <Link href="/tasks/repeat" className="overview-text-action">Manage repeat tasks</Link>
                    ) : null}
                    {creating && !repeating ? (
                      <div className="space-y-3">
                        {additional.map((item, index) => (
                          <fieldset
                            key={item.key}
                            className="space-y-2 rounded-lg border border-[var(--line)] p-3"
                          >
                            <legend className="px-1 text-sm font-semibold">Task {index + 2}</legend>
                            <label className="block text-sm font-medium">
                              Title
                              <input
                                required
                                maxLength={255}
                                className={field}
                                value={item.title}
                                onChange={(event) =>
                                  setAdditional((rows) =>
                                    rows.map((row) =>
                                      row.key === item.key
                                        ? { ...row, title: event.target.value }
                                        : row,
                                    ),
                                  )
                                }
                              />
                            </label>
                            <OptionalDescription value={item.description}
                              onChange={(description) => setAdditional((rows) => rows.map((row) =>
                                row.key === item.key ? { ...row, description } : row,
                              ))} />
                            <label className="block text-sm font-medium">
                              Due date
                              <input
                                type="date"
                                className={field}
                                value={item.dueDate}
                                onChange={(event) => {
                                  const dueDate = event.currentTarget.value;
                                  setAdditional((rows) => rows.map((row) =>
                                    row.key === item.key ? { ...row, dueDate } : row,
                                  ));
                                }}
                              />
                            </label>
                            <TaskImportanceField checked={item.isImportant} disabled={saving}
                              onChange={(isImportant) => setAdditional((rows) =>
                                rows.map((row) => row.key === item.key ? { ...row, isImportant } : row),
                              )} />
                            <button
                              type="button"
                              className="overview-text-action"
                              onClick={() =>
                                setAdditional((rows) => rows.filter((row) => row.key !== item.key))
                              }
                            >
                              Remove task {index + 2}
                            </button>
                          </fieldset>
                        ))}
                        <button
                          type="button"
                          className="overview-outline-action"
                          disabled={saving || additional.length >= 19}
                          onClick={() =>
                            setAdditional((rows) => [
                              ...rows,
                              { key: crypto.randomUUID(), title: '', description: '', isImportant: false, dueDate: '' },
                            ])
                          }
                        >
                          <PlusIcon aria-hidden="true" className="size-4" /> Add another task
                        </button>
                        {additional.length ? (
                          <p className="text-sm text-[var(--muted)]">
                            {structure?.allowsSubcategories
                              ? 'These tasks share the company, assignees, department, and shop.'
                              : 'These tasks share the company, assignees, and selected department.'}{' '}
                            Remove additional tasks to switch to Repeat.
                          </p>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </section>
                <section
                  aria-labelledby="task-assignees"
                  className={`workspace-panel ${styles.assignPanel}`}
                >
                  <header
                    className={styles.assignPanelHeading}
                  >
                    <h2 id="task-assignees" className="font-semibold">
                      Assign to
                    </h2>
                    {creating ? <span
                      aria-live="polite"
                      className="rounded-full bg-[var(--workspace-accent-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--workspace-primary)]"
                    >
                      {selectedCount} selected
                    </span> : (
                      <button
                        type="button"
                        className={styles.selectedFilter}
                        aria-pressed={selectedOnly}
                        onClick={() => { setSelectedOnly(!selectedOnly); setAssigneePage(1); }}
                      >
                        Show selected ({selectedCount})
                      </button>
                    )}
                  </header>
                  <div className={`${styles.assignPanelBody} space-y-3`}>
                    {forwardedRoster}
                    {!needsDepartment ? <div className={supervisorAssigning ? undefined : creating ? styles.assignSearch : styles.editSearch}>
                      <label className={styles.filter}>
                        Find a person
                        <input
                          type="search"
                          className={field}
                          value={assigneeSearch}
                          placeholder="Search by name"
                          onChange={(event) => {
                            setAssigneeSearch(event.target.value);
                            setAssigneePage(1);
                          }}
                        />
                      </label>
                      {!supervisorAssigning && !departmentId && departments.length ? (
                        <label className={styles.filter}>
                          {adminCreating ? 'Filter by department' : 'Department'}
                          <select
                            className={field}
                            value={assigneeDepartment}
                            onChange={(event) => {
                              setAssigneeDepartment(event.target.value);
                              setAssigneePage(1);
                            }}
                          >
                            <option value="">All departments</option>
                            {departments.map(({ id, label }) => (
                              <option key={id} value={id}>{label}</option>
                            ))}
                          </select>
                        </label>
                      ) : null}
                      {admin ? (
                        <label className={styles.filter}>
                          Role
                          <select
                            className={field}
                            value={assigneeRole}
                            onChange={(event) => {
                              setAssigneeRole(event.target.value);
                              setAssigneePage(1);
                            }}
                          >
                            <option value="">Everyone</option>
                            <option value="SUPERVISOR">Supervisors</option>
                            <option value="EMPLOYEE">Employees</option>
                          </select>
                        </label>
                      ) : null}
                    </div> : null}
                    <h3 className="text-sm font-semibold">Regular employees</h3>
                    <div className={rosterClassName}>
                      {visibleAssignees.map((person) => (
                        <label
                          key={person.id}
                          className="flex min-h-11 items-center gap-3 rounded-lg bg-[var(--workspace-field-bg)] px-3 py-2 text-sm"
                        >
                          <input
                            type="checkbox"
                            checked={selectedIds.has(person.id)}
                            onChange={(event) => selectAssignee(person.id, event.target.checked)}
                          />
                          <span className="min-w-0 [overflow-wrap:anywhere]">
                            <span className="block font-medium">
                              {person.name}
                              {person.active ? '' : ' (Inactive)'}
                            </span>
                            <span className="text-xs text-[var(--muted)]">
                              {[
                                person.roles.includes('SUPERVISOR') ? 'Supervisor' : 'Employee',
                                employeeDepartmentNames(person).join(', '),
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </span>
                          </span>
                        </label>
                      ))}
                    </div>
                    {assigneePages > 1 ? (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p role="status" className="text-sm text-[var(--muted)]">
                          {firstPerson + 1}–{firstPerson + visibleAssignees.length} of {filteredAssignees.length}
                        </p>
                        <div className="flex flex-wrap gap-1">
                          <button type="button" className="overview-outline-action disabled:opacity-40" disabled={peoplePage === 1} onClick={() => setAssigneePage(peoplePage - 1)}>Previous</button>
                          <button type="button" className="overview-outline-action disabled:opacity-40" disabled={peoplePage === assigneePages} onClick={() => setAssigneePage(peoplePage + 1)}>Next</button>
                        </div>
                      </div>
                    ) : null}
                    {placementRoster?.error ? <p role="alert" className="text-sm text-[var(--danger)]">{placementRoster.error}{' '}
                      <button type="button" className="overview-text-action" onClick={() => { setDepartmentRoster(undefined); setRosterAttempt((value) => value + 1); }}>Retry assignees</button>
                    </p> : rosterLoading || loadingCompanyAssignees ? <p role="status" className="text-sm text-[var(--muted)]">Loading eligible assignees…</p>
                      : needsDepartment ? <p role="status" className="text-sm text-[var(--muted)]">
                        {activeDepartments.length ? 'Choose a department to see eligible employees.'
                          : structure ? 'No departments are available for assignment.'
                          : organization.result?.error ? 'The department list is unavailable.' : 'Loading departments…'}
                      </p> : !eligibleAssignees.length ? (
                      <p className="text-sm text-[var(--muted)]">
                        No active people are available to assign in this workspace.
                      </p>
                    ) : !filteredAssignees.length ? (
                      <p className="text-sm text-[var(--muted)]">
                          {selectedOnly && !selectedIds.size ? 'No regular assignees selected.' : 'No people match your filters.'}
                      </p>
                    ) : null}
                    {unavailable ? <p role="alert" className="text-sm text-[var(--danger)]">Some selected assignees are no longer eligible.{' '}
                      <button type="button" className="overview-text-action" onClick={() => setForm((current) => ({ ...current,
                        assignedEmployeeIds: current.assignedEmployeeIds.filter((person) => available.some(({ id }) => id === person)),
                      }))}>Remove unavailable assignees</button>
                    </p> : null}
                    <TemporaryEmployeePicker
                      key={companyId}
                      companyId={companyId}
                      departmentId={departmentId}
                      departments={compatibleDepartments.map((department) => ({ id: department.id, label: taskDepartmentLabel(department, structure) }))}
                      supervisor={supervisor}
                      selectedIds={temporaryEmployeeIds}
                      savedEmployees={task?.temporaryEmployees ?? repeatSchedule?.assignees.filter(({ temporary }) => temporary)}
                      savedDepartmentId={task?.departmentId ?? repeatSchedule?.departmentId}
                      search={assigneeSearch}
                      selectedOnly={selectedOnly}
                      disabled={saving || loadingCompanyAssignees}
                      rosterClassName={rosterClassName}
                      onSelect={selectTemporaryAssignee}
                      onDepartmentChange={(id) => changeDepartment(id, true)}
                      onCreated={() => { setAssigneeSearch(''); setAssigneePage(1); setSelectedOnly(false); }}
                    />
                    {temporaryMoveBlocked ? <p role="alert" className="text-sm text-[var(--danger)]">
                      Remove the task’s current temporary assignees before moving it to another department.
                    </p> : null}
                  </div>
                  {creating ? <footer className={styles.assignFooter}>
                    {additional.length ? (
                      <p className="text-sm text-[var(--muted)]">{additional.length + 1} tasks</p>
                    ) : null}
                    {submit}
                  </footer> : null}
                </section>
                {!creating ? (
                  <footer className={`workspace-panel ${styles.editFooter}`}>
                    {editError ? <p role="alert" className="text-sm text-[var(--danger)]">{editError}</p> : null}
                    {submit}
                  </footer>
                ) : null}
              </div>
            </form>
          ) : null}
          {!loading && task && ownTask ? (
            <TaskConversation key={task.id} task={task} shop={savedShop} viewer={viewer} backLink={backToTasks} revision={progressRevision} />
          ) : null}
          {!loading && task && !ownTask ? (
            <div className={styles.editHistory}>
              <div className="workspace-panel min-w-0 space-y-3 p-4 sm:p-5">
                {!canEdit && task.description ? <p className="whitespace-pre-wrap">{task.description}</p> : null}
                <TaskUpdates path={taskPath} revision={progressRevision} />
              </div>
              <div className="workspace-panel min-w-0 p-4 sm:p-5">
                <TaskAssignmentHistory path={taskPath} />
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </main>
  );
}
