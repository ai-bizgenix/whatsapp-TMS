'use client';

import {
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from 'react';
import {
  BuildingOffice2Icon,
  MapPinIcon,
  PencilSquareIcon,
  PlusIcon,
  Square2StackIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { WorkspaceLoading } from '../../components/WorkspaceLoading';
import { DashboardPagination } from '../dashboard/DashboardPagination';
import { api } from '../lib/api';
import { CopyDepartments } from './CopyDepartments';
import {
  organizationPath,
  subcategoryLabel,
  useOrganization,
  type OrganizationDepartment,
  type OrganizationSubcategory,
} from './organization-api';

const field =
  'workspace-field min-h-11 w-full min-w-0 rounded-lg border px-3 text-base sm:text-sm';
const action =
  'overview-outline-action workspace-compact-action justify-center';
const primary = 'workspace-primary workspace-compact-action';
const shortViewport = '(max-height: 30rem)';
const compactAction = ' max-[23rem]:px-1.5! max-[23rem]:text-xs!';
const tabDefinitions = [
  { value: 'subcategories', label: 'Shops', icon: MapPinIcon },
  { value: 'company', label: 'Company-level departments', icon: BuildingOffice2Icon },
] as const;

type Section = (typeof tabDefinitions)[number]['value'];
type ActionPanel =
  | { kind: 'shop'; item?: OrganizationSubcategory }
  | {
      kind: 'department';
      path: string;
      parent: string;
      item?: OrganizationDepartment;
      canMove?: boolean;
    }
  | { kind: 'copy'; shop: OrganizationSubcategory }
  | { kind: 'move'; item: OrganizationDepartment };

type SaveData = { name: string; active: boolean };
type Write = (
  path: string,
  method: 'PATCH' | 'POST',
  body: unknown,
) => Promise<{ id: string }>;

function NameForm({
  label,
  limit,
  item,
  submitLabel,
  pending,
  onPending,
  onCancel,
  save,
}: {
  label: string;
  limit: number;
  item?: { name: string; active?: boolean };
  submitLabel: string;
  pending: boolean;
  onPending: (pending: boolean) => void;
  onCancel: () => void;
  save: (data: SaveData) => Promise<unknown>;
}) {
  const [name, setName] = useState(item?.name ?? '');
  const [active, setActive] = useState(item?.active ?? true);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !name.trim()) return;
    onPending(true);
    setError('');
    try {
      await save({
        name: name.trim(),
        active,
      });
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : 'Unable to save this change.',
      );
    } finally {
      onPending(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-3">
      <fieldset disabled={pending} className="grid min-w-0 gap-3">
        <label className="grid min-w-0 gap-1 text-sm font-medium">
          {label}
          <input
            className={field}
            value={name}
            maxLength={limit}
            required
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {item?.active !== undefined ? (
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={active}
              onChange={(event) => setActive(event.target.checked)}
            />
            Active
          </label>
        ) : null}
      </fieldset>
      {error ? (
        <p
          role="alert"
          className="text-sm text-[var(--danger)] [overflow-wrap:anywhere]"
        >
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <button
          type="button"
          className={action}
          disabled={pending}
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          className={primary}
          type="submit"
          disabled={
            pending ||
            !name.trim() ||
            (item?.name === name.trim() && active === (item.active ?? true))
          }
        >
          {pending ? 'Saving…' : submitLabel}
        </button>
      </div>
    </form>
  );
}

function MoveDepartment({
  department,
  shops,
  write,
  pending,
  onPending,
  onCancel,
  onMoved,
}: {
  department: OrganizationDepartment;
  shops: OrganizationSubcategory[];
  write: Write;
  pending: boolean;
  onPending: (pending: boolean) => void;
  onCancel: () => void;
  onMoved: () => void;
}) {
  const [target, setTarget] = useState('');
  const [error, setError] = useState('');
  const warningId = useId();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!target || pending) return;
    onPending(true);
    setError('');
    try {
      await write(
        '/subcategories/' + target + '/departments/' + department.id,
        'PATCH',
        {},
      );
      onMoved();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : 'Unable to move this department.',
      );
    } finally {
      onPending(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-3">
      <label className="grid min-w-0 gap-1 text-sm font-medium">
        Shop
        <select
          className={field}
          value={target}
          onChange={(event) => setTarget(event.target.value)}
          disabled={pending}
          required
        >
          <option value="">Choose a shop</option>
          {shops.map((shop) => (
            <option key={shop.id} value={shop.id}>
              {subcategoryLabel(shop)}
            </option>
          ))}
        </select>
      </label>
      <p id={warningId} className="rounded-lg border border-[var(--line)] bg-[var(--workspace-field-bg)] p-3 text-sm">
        Moving this company-level department changes its placement. Existing tasks keep their separately stored shop attribution.
      </p>
      {error ? (
        <p
          role="alert"
          className="text-sm text-[var(--danger)] [overflow-wrap:anywhere]"
        >
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <button
          type="button"
          className={action}
          disabled={pending}
          onClick={onCancel}
        >
          Cancel
        </button>
        <button type="submit" className={primary} disabled={!target || pending} aria-describedby={warningId}>
          {pending ? 'Moving…' : 'Move department'}
        </button>
      </div>
    </form>
  );
}

function GroupPicker({
  label,
  items,
  selected,
  select,
  addLabel,
  add,
  editLabel,
  edit,
}: {
  label: string;
  items: OrganizationSubcategory[];
  selected: string;
  select: (id: string) => void;
  addLabel: string;
  add: () => void;
  editLabel: string;
  edit: () => void;
}) {
  const showList = items.length <= 4;
  return (
    <div className="flex min-w-0 items-center gap-2 lg:flex-col lg:items-stretch lg:rounded-xl lg:border lg:border-[var(--line)] lg:bg-[var(--workspace-field-bg)] lg:p-2.5">
      <p className="hidden px-1 text-sm font-semibold lg:block">{label}</p>
      {items.length ? (
        <>
          <select
            aria-label={label}
            className={field + ' flex-1 ' + (showList ? 'lg:hidden' : '')}
            value={selected}
            onChange={(event) => select(event.target.value)}
          >
            {items.map((item) => (
              <option key={item.id} value={item.id}>
                {subcategoryLabel(item)}
              </option>
            ))}
          </select>
          {showList ? (
            <ul className="hidden min-w-0 gap-1 lg:grid" aria-label={label}>
              {items.map((item) => (
                <li key={item.id} className="min-w-0">
                  <button
                    type="button"
                    aria-pressed={selected === item.id}
                    className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm font-medium hover:bg-[var(--workspace-hover)] aria-pressed:bg-[var(--workspace-accent-soft)] aria-pressed:text-[var(--workspace-primary)]"
                    onClick={() => select(item.id)}
                  >
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      {subcategoryLabel(item)}
                    </span>
                    <span
                      className="shrink-0 text-xs tabular-nums text-[var(--muted)]"
                      aria-label={item.departments.length + ' departments'}
                    >
                      {item.departments.length}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
      <button
        type="button"
        className={action + ' bg-[var(--surface-strong)] lg:self-start'}
        onClick={add}
      >
        <PlusIcon aria-hidden="true" className="size-4" />
        {addLabel}
      </button>
      <button
        type="button"
        aria-label={editLabel}
        title={editLabel}
        className="hidden size-11 shrink-0 place-items-center self-start rounded-lg border border-[var(--line)] text-[var(--workspace-primary)] hover:bg-[var(--workspace-hover)] [@media(max-height:30rem)]:grid"
        onClick={edit}
      >
        <PencilSquareIcon aria-hidden="true" className="size-4" />
      </button>
    </div>
  );
}

function subscribeToViewport(onChange: () => void) {
  const viewport = window.matchMedia(shortViewport);
  viewport.addEventListener('change', onChange);
  return () => viewport.removeEventListener('change', onChange);
}

function DepartmentCards({
  departments,
  edit,
}: {
  departments: OrganizationDepartment[];
  edit: (department: OrganizationDepartment) => void;
}) {
  const short = useSyncExternalStore(
    subscribeToViewport,
    () => window.matchMedia(shortViewport).matches,
    () => false,
  );
  const pageSize = short ? 2 : 4;
  const [pageIndex, setPage] = useState(0);
  const count = Math.max(1, Math.ceil(departments.length / pageSize));
  const page = Math.min(pageIndex, count - 1);

  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">
          Departments ({departments.length})
        </h4>
        <DashboardPagination
          label="Departments"
          page={page}
          count={count}
          setPage={setPage}
        />
      </div>
      {departments.length ? (
        <ul
          aria-label="Department list"
          className="grid grid-cols-2 gap-1.5 sm:gap-2"
        >
          {departments
            .slice(page * pageSize, (page + 1) * pageSize)
            .map((department) => {
              return (
                <li key={department.id} className="min-w-0">
                  <button
                    type="button"
                    aria-label={'Edit ' + department.name}
                    className="flex min-h-11 w-full min-w-0 items-center gap-1.5 rounded-lg border border-[var(--line)] bg-[var(--workspace-field-bg)] px-2 py-1.5 text-left hover:bg-[var(--workspace-accent-soft)] sm:px-3"
                    onClick={() => edit(department)}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold [overflow-wrap:anywhere]">
                        {department.name}
                      </span>
                      {!department.active ? (
                        <span className="block text-xs text-[var(--muted)]">
                          Inactive
                        </span>
                      ) : null}
                    </span>
                    <PencilSquareIcon
                      aria-hidden="true"
                      className="size-4 shrink-0 text-[var(--workspace-primary)]"
                    />
                  </button>
                </li>
              );
            })}
        </ul>
      ) : (
        <p className="text-sm text-[var(--muted)]">No departments yet.</p>
      )}
    </div>
  );
}

export function OrganizationEditor({ companyId }: { companyId: string }) {
  const { result, refresh } = useOrganization(companyId);
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [section, setSection] = useState<Section>('subcategories');
  const [shopId, setShopId] = useState('');
  const [panel, setPanel] = useState<ActionPanel>();
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState('');
  const organization = result?.value;
  const allowsSubcategories = organization?.allowsSubcategories !== false;
  const shops = allowsSubcategories ? (organization?.subcategories ?? []) : [];
  const central = organization?.uncategorizedDepartments ?? [];
  const shop = shops.find((item) => item.id === shopId) ?? shops[0];
  const isCentral = !allowsSubcategories || section === 'company';
  const group = !isCentral ? shop : undefined;
  const departmentPath = group
    ? '/subcategories/' + group.id + '/departments'
    : '/departments';
  const base = organizationPath(companyId);

  const request: Write = (path, method, body) =>
    api<{ id: string }>(base + path, {
      method,
      body: JSON.stringify(body),
    });

  const write: Write = async (path, method, body) => {
    const saved = await request(path, method, body);
    setFeedback('Changes saved.');
    refresh();
    return saved;
  };

  function openPanel(next: ActionPanel) {
    setFeedback('');
    setPanel(next);
  }

  function closePanel() {
    dialog.current?.close();
  }

  const formActions = {
    pending,
    onPending: setPending,
    onCancel: closePanel,
  };

  function editDepartment(item: OrganizationDepartment) {
    openPanel({
      kind: 'department',
      item,
      parent: isCentral ? 'Company-level department' : (group?.name ?? ''),
      path: departmentPath + '/' + item.id,
      canMove: isCentral && shops.length > 0,
    });
  }

  let title = '';
  let context = '';
  if (panel?.kind === 'shop')
    title = panel.item ? 'Rename shop' : 'Add shop';
  if (panel?.kind === 'copy') {
    title = 'Copy departments';
    context = 'Copy to ' + panel.shop.name;
  }
  if (panel?.kind === 'department') {
    title = panel.item ? 'Edit department' : 'Add department';
    context = panel.parent;
  }
  if (panel?.kind === 'move') {
    title = 'Move to shop';
    context = panel.item.name;
  }

  return (
    <section
      id="organization"
      className="workspace-panel min-w-0 scroll-mt-16"
      aria-labelledby={id + '-title'}
    >
      <header className="grid gap-2 border-b border-[var(--line)] px-2.5 pt-2.5 sm:px-4 sm:pt-3 [@media(max-height:30rem)]:gap-1 [@media(max-height:30rem)]:pt-1">
        <h2
          id={id + '-title'}
          className="sr-only text-lg font-semibold tracking-tight lg:not-sr-only"
        >
          Organization structure
        </h2>
        {organization && allowsSubcategories ? (
          <div
            className="grid min-w-0 grid-cols-2 gap-1"
            role="group"
            aria-label="Organization sections"
          >
            {tabDefinitions.map(({ value, label, icon: Icon }) => (
              <button
                key={value}
                type="button"
                aria-pressed={section === value}
                className="flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-t-lg border-b-2 border-transparent px-0.5 py-1 text-center text-xs leading-tight font-semibold text-[var(--muted)] hover:bg-[var(--workspace-hover)] aria-pressed:border-[var(--workspace-primary)] aria-pressed:bg-[var(--workspace-accent-soft)] aria-pressed:text-[var(--workspace-primary)] sm:text-sm"
                onClick={() => {
                  setSection(value);
                  setFeedback('');
                }}
              >
                <Icon
                  aria-hidden="true"
                  className="hidden size-4 shrink-0 lg:block"
                />
                {label}
              </button>
            ))}
          </div>
        ) : null}
      </header>
      {!result ? <WorkspaceLoading message="Loading organization…" /> : null}
      {result?.error ? (
        <div className="space-y-2 p-3 sm:p-4">
          <p
            role="alert"
            className="text-sm text-[var(--danger)] [overflow-wrap:anywhere]"
          >
            {result.error}
          </p>
          <button type="button" className={action} onClick={refresh}>
            Try again
          </button>
        </div>
      ) : null}
      {organization ? (
        <div
          className={
            'grid min-w-0 items-start gap-2.5 p-2.5 sm:p-3.5 [@media(max-height:30rem)]:gap-1.5 [@media(max-height:30rem)]:p-2 ' +
            (!isCentral && group
              ? 'lg:grid-cols-[minmax(12rem,1fr)_minmax(0,2.5fr)] lg:gap-3.5'
              : '')
          }
        >
          {!isCentral && group ? (
            <GroupPicker
              label="Shops"
              items={shops}
              selected={group.id}
              select={(next) => {
                setShopId(next);
                setFeedback('');
              }}
              addLabel="Add shop"
              add={() => openPanel({ kind: 'shop' })}
              editLabel={'Rename ' + group.name}
              edit={() => openPanel({ kind: 'shop', item: group })}
            />
          ) : null}

          {isCentral || group ? (
            <div className="grid min-w-0 gap-2.5 rounded-xl border border-[var(--line)] p-2.5 sm:gap-3 sm:p-3.5 [@media(max-height:30rem)]:gap-1.5 [@media(max-height:30rem)]:p-2">
              <div
                className={
                  'flex min-w-0 items-center justify-between gap-1.5 ' +
                  (isCentral ? '' : '[@media(max-height:30rem)]:hidden')
                }
              >
                <div className="min-w-0">
                  <h3 className="text-base font-semibold leading-tight [overflow-wrap:anywhere] sm:text-lg">
                    {group ? subcategoryLabel(group) : 'Company-level departments'}
                  </h3>
                  {isCentral ? (
                    <p className="mt-0.5 text-sm text-[var(--muted)]">
                      Teams that serve the whole company.
                    </p>
                  ) : null}
                </div>
                {group ? (
                  <button
                    type="button"
                    className="overview-text-action px-1.5"
                    aria-label={'Rename ' + group.name}
                    onClick={() => openPanel({ kind: 'shop', item: group })}
                  >
                    <PencilSquareIcon aria-hidden="true" className="size-4" />
                    Rename
                  </button>
                ) : null}
              </div>
              <DepartmentCards
                key={isCentral ? 'central' : group?.id}
                departments={isCentral ? central : (group?.departments ?? [])}
                edit={editDepartment}
              />
              <div className="flex flex-wrap gap-1.5 sm:gap-2">
                <button
                  type="button"
                  className={primary + compactAction}
                  onClick={() =>
                    openPanel({
                      kind: 'department',
                      path: departmentPath,
                      parent: isCentral
                        ? 'Company-level department'
                        : (group?.name ?? ''),
                    })
                  }
                >
                  <PlusIcon
                    aria-hidden="true"
                    className="size-4 max-[23rem]:hidden"
                  />
                  Add department
                </button>
                {group &&
                shops.some((item) =>
                  item.departments.some(({ active }) => active),
                ) ? (
                  <button
                    type="button"
                    className={action + compactAction}
                    onClick={() => openPanel({ kind: 'copy', shop: group })}
                  >
                    <Square2StackIcon
                      aria-hidden="true"
                      className="size-4 max-[23rem]:hidden"
                    />
                    Copy departments
                  </button>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-[var(--line)] bg-[var(--workspace-field-bg)] p-3 sm:p-4">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold">No shops yet</h3>
                <p className="mt-0.5 text-sm text-[var(--muted)]">
                  Add a shop to organize its departments.
                </p>
              </div>
              <button
                type="button"
                className={primary}
                onClick={() => openPanel({ kind: 'shop' })}
              >
                <PlusIcon aria-hidden="true" className="size-4" />
                Add shop
              </button>
            </div>
          )}
          {feedback ? (
            <p
              role="status"
              className="col-span-full text-sm text-[var(--workspace-primary)]"
            >
              {feedback}
            </p>
          ) : null}
        </div>
      ) : null}

      {panel && (allowsSubcategories || panel.kind === 'department') ? (
        <dialog
          ref={(element) => {
            dialog.current = element;
            if (element && !element.open) {
              element.showModal();
              element.querySelector<HTMLElement>('input, select')?.focus();
            }
          }}
          onClose={() => setPanel(undefined)}
          onCancel={(event) => {
            if (pending) event.preventDefault();
          }}
          aria-labelledby={id + '-dialog-title'}
          className="workspace-popover fixed inset-0 m-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-lg overflow-y-auto overscroll-contain backdrop:bg-slate-950/40"
        >
          <header className="flex items-center justify-between gap-2 border-b border-[var(--line)] px-3 py-2 sm:px-4">
            <div className="min-w-0">
              <h3
                id={id + '-dialog-title'}
                className="text-base font-semibold tracking-tight"
              >
                {title}
              </h3>
              {context ? (
                <p className="text-sm text-[var(--muted)] [overflow-wrap:anywhere]">
                  {context}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              aria-label={'Close ' + title.toLowerCase()}
              className="workspace-icon-button"
              disabled={pending}
              onClick={closePanel}
            >
              <XMarkIcon aria-hidden="true" className="size-4" />
            </button>
          </header>
          <div className="p-3 sm:p-4">
            {panel.kind === 'shop' ? (
              <NameForm
                {...formActions}
                label="Shop name"
                limit={120}
                item={panel.item}
                submitLabel={panel.item ? 'Save changes' : 'Save shop'}
                save={async (data) => {
                  const saved = await write(
                    '/subcategories' + (panel.item ? '/' + panel.item.id : ''),
                    panel.item ? 'PATCH' : 'POST',
                    data,
                  );
                  setShopId(saved.id);
                  closePanel();
                }}
              />
            ) : null}
            {panel.kind === 'department' ? (
              <>
                <NameForm
                  {...formActions}
                  label="Department name"
                  limit={80}
                  item={panel.item}
                  submitLabel={panel.item ? 'Save changes' : 'Save department'}
                  save={async (data) => {
                    await write(
                      panel.path,
                      panel.item ? 'PATCH' : 'POST',
                      data,
                    );
                    closePanel();
                  }}
                />
                {panel.item && panel.canMove && allowsSubcategories ? (
                  <button
                    type="button"
                    disabled={pending}
                    className="overview-text-action mt-2"
                    onClick={() => {
                      if (panel.item)
                        setPanel({ kind: 'move', item: panel.item });
                    }}
                  >
                    Move to shop
                  </button>
                ) : null}
              </>
            ) : null}
            {panel.kind === 'move' ? (
              <MoveDepartment
                {...formActions}
                department={panel.item}
                shops={shops}
                write={write}
                onMoved={closePanel}
              />
            ) : null}
            {panel.kind === 'copy' && organization ? (
              <CopyDepartments
                organization={organization}
                destinationId={panel.shop.id}
                fieldClassName={field}
                refresh={refresh}
                onPending={setPending}
                create={(name) =>
                  request(
                    '/subcategories/' + panel.shop.id + '/departments',
                    'POST',
                    {
                      name,
                      active: true,
                    },
                  )
                }
              />
            ) : null}
          </div>
        </dialog>
      ) : null}
    </section>
  );
}
