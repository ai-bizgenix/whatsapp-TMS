'use client';

import { useState, type FormEvent } from 'react';
import { ApiError, isAuthenticationFailure } from '../lib/api';
import { getSessionIdentity } from '../lib/auth';
import {
  DashboardPagination,
  useDashboardPage,
} from '../dashboard/DashboardPagination';
import type { Organization } from './organization-api';

const nameKey = (name: string) => name.trim().toLowerCase();

export function CopyDepartments({
  organization,
  destinationId,
  fieldClassName,
  create,
  refresh,
  onPending,
}: {
  organization: Organization;
  destinationId: string;
  fieldClassName: string;
  create: (name: string) => Promise<unknown>;
  refresh: () => void;
  onPending: (pending: boolean) => void;
}) {
  const [sourceId, setSourceId] = useState('');
  const [excluded, setExcluded] = useState<string[]>([]);
  const [completed, setCompleted] = useState<{
    snapshot: Organization;
    names: string[];
  }>();
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const [result, setResult] = useState<{
    copied: number;
    skipped: number;
    failed: string[];
  }>();
  const sources = (organization.subcategories ?? []).filter(({ departments }) =>
    departments.some(({ active }) => active),
  );
  const source = sources.find(({ id }) => id === sourceId);
  const destination = organization.subcategories?.find(
    ({ id }) => id === destinationId,
  );
  const occupied = new Set([
    ...(destination?.departments ?? [])

      .map(({ name }) => nameKey(name)),
    ...(completed?.snapshot === organization ? completed.names : []),
  ]);
  const names = new Map<string, string>();
  for (const department of source?.departments ?? []) {
    const key = nameKey(department.name);
    if (department.active && !names.has(key)) names.set(key, department.name);
  }
  const selected = [...names].filter(
    ([key]) => !occupied.has(key) && !excluded.includes(key),
  );
  const preview = useDashboardPage([...names], 2);

  async function copy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (progress || !selected.length) return;

    const identity = getSessionIdentity();
    const done: string[] = [];
    const failed: string[] = [];
    let copied = 0;
    let skipped = 0;
    let interrupted = false;
    setResult(undefined);
    setProgress({ done: 0, total: selected.length });
    onPending(true);

    for (const [key, name] of selected) {
      if (interrupted || identity !== getSessionIdentity()) {
        failed.push(name);
        continue;
      }
      try {
        await create(name);
        done.push(key);
        copied++;
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) {
          done.push(key);
          skipped++;
        } else {
          failed.push(name);
          interrupted =
            isAuthenticationFailure(error) ||
            (error instanceof ApiError && error.status === 403);
        }
      }
      setProgress({
        done: copied + skipped + failed.length,
        total: selected.length,
      });
    }

    if (done.length) {
      setCompleted((previous) => {
        const names = previous?.snapshot === organization ? previous.names : [];
        return { snapshot: organization, names: [...names, ...done] };
      });
    }
    // Refresh once to reconcile names added by another tab or a timed-out request.
    if (identity === getSessionIdentity()) refresh();
    setResult({ copied, skipped, failed });
    setProgress(undefined);
    onPending(false);
  }

  if (!sources.length)
    return (
      <p className="text-sm text-[var(--muted)]">
        Add a department to a shop to start copying names.
      </p>
    );

  return (
    <form
      className="grid gap-2 [@media(max-height:30rem)]:grid-cols-[minmax(0,1fr)_auto] [@media(max-height:30rem)]:gap-1.5"
      onSubmit={copy}
      aria-label="Copy departments"
    >
      <fieldset
        className="col-span-full grid min-w-0 gap-2"
        disabled={Boolean(progress)}
      >
        <label className="grid min-w-0 gap-1 text-sm font-medium">
          Copy from
          <select
            className={fieldClassName}
            value={sourceId}
            onChange={(event) => {
              setSourceId(event.target.value);
              setExcluded([]);
              setResult(undefined);
              preview.setPage(0);
            }}
            required
          >
            <option value="">Choose a shop</option>
            {sources.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </fieldset>
      {source ? (
        <fieldset
          className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 rounded-lg border border-[var(--line)] px-2"
          disabled={Boolean(progress)}
        >
          <legend className="sr-only">Department names to copy</legend>
          <div className="min-w-0 divide-y divide-[var(--line)]">
            {preview.items.map(([key, name]) =>
              occupied.has(key) ? (
                <div
                  key={key}
                  className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-0.5 py-2 text-sm"
                >
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {name}
                  </span>
                  <span className="text-xs text-[var(--muted)]">
                    Name already in use here
                  </span>
                </div>
              ) : (
                <label
                  key={key}
                  className="flex min-h-11 items-center gap-2 py-2 text-sm"
                >
                  <input
                    type="checkbox"
                    checked={!excluded.includes(key)}
                    onChange={(event) => {
                      setExcluded((previous) =>
                        event.target.checked
                          ? previous.filter((value) => value !== key)
                          : [...previous, key],
                      );
                    }}
                  />
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {name}
                  </span>
                </label>
              ),
            )}
          </div>
          <DashboardPagination label="Department names" {...preview} />
        </fieldset>
      ) : null}
      {source && !selected.length && !result ? (
        <p className="col-span-full text-sm text-[var(--muted)] [@media(max-height:30rem)]:row-start-3">
          {[...names.keys()].every((key) => occupied.has(key))
            ? 'These department names are already in use here.'
            : 'Select at least one department to copy.'}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3 [@media(max-height:30rem)]:col-start-2 [@media(max-height:30rem)]:row-start-2 [@media(max-height:30rem)]:self-start [@media(max-height:30rem)]:gap-1.5">
        <button
          type="submit"
          className="workspace-primary workspace-compact-action disabled:opacity-50"
          disabled={Boolean(progress) || !selected.length}
        >
          {progress
            ? 'Copying…'
            : selected.length
              ? `Copy ${selected.length} ${selected.length === 1 ? 'department' : 'departments'}`
              : 'Copy departments'}
        </button>
        {progress ? (
          <p role="status" className="text-sm text-[var(--muted)]">
            {progress.done} of {progress.total} checked
          </p>
        ) : null}
        {result && (result.copied > 0 || result.skipped > 0) ? (
          <p role="status" className="text-sm text-[var(--workspace-primary)]">
            {result.copied} copied
            {result.skipped ? ` · ${result.skipped} already existed` : ''}.
          </p>
        ) : null}
      </div>
      {result?.failed.length ? (
        <p
          role="alert"
          className="col-span-full text-sm text-[var(--danger)] [overflow-wrap:anywhere]"
        >
          Couldn’t copy {result.failed[0]}
          {result.failed.length > 1
            ? ` and ${result.failed.length - 1} more`
            : ''}
          . Try again.
        </p>
      ) : null}
    </form>
  );
}
