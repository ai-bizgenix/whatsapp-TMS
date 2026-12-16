'use client';

import { useEffect, useState } from 'react';
import { useCurrentUser } from '../../components/SessionBoundary';
import type { Task } from '../dashboard/types';
import { api } from '../lib/api';
import { useLatestRequest } from '../lib/useLatestRequest';
import type { FreezeRequest } from './freeze-requests';
import { readTaskAssignmentHistory } from './TaskUpdates';

type Lookup = { companyId: string; taskId: string; hasTask: boolean; actors: string[]; owners: string[] };
type Names = Map<string, string>;
type Owner = { id: string; name: string; companies: { id: string }[] };

function remember(names: Names, companyId: string, id?: string | null, name?: string | null) {
  if (id && name?.trim()) names.set(companyId + ':' + id, name.trim());
}

function rememberTask(names: Names, task: Task) {
  remember(names, task.companyId, task.creatorId, task.creatorName);
  remember(names, task.companyId, task.originalAssignerId, task.originalAssignerName);
  remember(names, task.companyId, task.currentAssignerId, task.currentAssignerName);
  for (const entry of task.temporaryEmployees ?? []) {
    remember(names, task.companyId, entry.assignedByUserId, entry.assignedByName);
    remember(names, task.companyId, entry.assignedSupervisorUserId, entry.assignedSupervisorName);
  }
}

export function useRescheduleNames(rows: readonly FreezeRequest[] | undefined, viewerId: string | undefined,
  management: boolean, knownTasks?: readonly Task[]) {
  const viewer = useCurrentUser();
  const owner = management && viewer?.id === viewerId && viewer?.roles[0] === 'ADMIN';
  const knownNames: Names = new Map();
  const knownIds = new Set<string>();
  for (const task of knownTasks ?? []) {
    knownIds.add(task.companyId + ':' + task.id);
    rememberTask(knownNames, task);
  }
  for (const row of rows ?? []) {
    if (owner && viewer.id === row.adminUserId) remember(knownNames, row.companyId, row.adminUserId, viewer.name);
    // Only the supervisor who approved this request receives the REPLY permission.
    if (management && viewer?.roles[0] === 'SUPERVISOR' && viewer.id === viewerId &&
      viewer.companyId === row.companyId && row.allowedActions.includes('REPLY')) {
      remember(knownNames, row.companyId, row.supervisorUserId, viewer.name);
    }
  }
  const missing = new Map<string, Lookup>();
  for (const row of rows ?? []) {
    const key = row.companyId + ':' + row.taskId;
    const senders = [row.supervisorMessage && row.supervisorUserId, management && row.adminMessage && row.adminUserId];
    for (const id of senders) {
      if (!id || knownNames.has(row.companyId + ':' + id)) continue;
      const lookup: Lookup = missing.get(key) ?? {
        companyId: row.companyId, taskId: row.taskId, hasTask: knownIds.has(key), actors: [], owners: [],
      };
      if (!lookup.actors.includes(id)) lookup.actors.push(id);
      if (owner && id === row.adminUserId && !lookup.owners.includes(id)) lookup.owners.push(id);
      missing.set(key, lookup);
    }
  }
  // Use values rather than render-time array identities so ordinary rerenders don't refetch history.
  const query = JSON.stringify([...missing.values()]);
  const scope = JSON.stringify([viewerId, management, query]);
  const requests = useLatestRequest();
  const [loaded, setLoaded] = useState<{ scope: string; names: Names }>();
  useEffect(() => {
    const lookups: Lookup[] = JSON.parse(query);
    if (!viewerId || !lookups.length) return;
    const request = requests.begin();
    const found: Names = new Map();
    const ownerReads = new Map<string, Promise<Owner>>();
    async function resolve(lookup: Lookup) {
      const { companyId, taskId, actors, hasTask } = lookup;
      const unresolved = () => actors.some((id) => !found.has(companyId + ':' + id));
      if (!unresolved()) return;
      if (!hasTask) {
        const task = await api<Task>('/tasks/' + encodeURIComponent(taskId), {
          headers: { 'x-company-id': companyId }, signal: request.signal,
        }).catch(() => undefined);
        if (!request.isCurrent()) return;
        if (task?.id === taskId && task.companyId === companyId) rememberTask(found, task);
      }
      if (unresolved()) {
        const events = await readTaskAssignmentHistory({ id: taskId, companyId }, request.signal).catch(() => []);
        for (const event of events) remember(found, companyId, event.actorId, event.actorName);
      }
      for (const id of lookup.owners) {
        if (!request.isCurrent() || found.has(companyId + ':' + id)) continue;
        const read = ownerReads.get(id) ?? api<Owner>('/owners/' + encodeURIComponent(id), { signal: request.signal });
        ownerReads.set(id, read);
        const account = await read;
        if (account.id === id && account.companies.some((entry) => entry.id === companyId)) {
          remember(found, companyId, id, account.name);
        }
      }
    }
    async function load() {
      for (let start = 0; start < lookups.length && request.isCurrent(); start += 4) {
        await Promise.allSettled(lookups.slice(start, start + 4).map(resolve));
        if (request.isCurrent()) setLoaded({ scope, names: new Map(found) });
      }
    }
    void load();
    return request.cancel;
  }, [query, requests, scope, viewerId]);

  return (row: FreezeRequest, sender: 'supervisor' | 'admin') => {
    const id = sender === 'supervisor' ? row.supervisorUserId : management && row.adminUserId;
    if (!viewerId || !id) return undefined;
    const key = row.companyId + ':' + id;
    return knownNames.get(key) ?? (loaded?.scope === scope ? loaded.names.get(key) : undefined);
  };
}

export function RescheduleMessage({ name, message }: { name?: string; message: string }) {
  return <p className="col-span-full mt-1 min-w-0 whitespace-pre-wrap rounded-md bg-sky-100 px-2 py-0.5 text-xs text-[var(--text)] [overflow-wrap:anywhere]">
    {name && <><strong>{name}:</strong>{' '}</>}{message}
  </p>;
}
