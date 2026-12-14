'use client';

import { useEffect, useState } from 'react';
import { useLatestRequest } from '../lib/useLatestRequest';
import { readTaskAssignmentHistory } from './TaskUpdates';
import type { HierarchyReviewItem } from './task-hierarchy-data';

const concurrentHistoryReads = 4;

export function useAdminReviewSupervisorNames(
  companyId: string | undefined,
  sessionScope: string | undefined,
  items: readonly HierarchyReviewItem[] | undefined,
) {
  const taskIds = JSON.stringify([...new Set(items?.filter(({ supervisorUserId }) => supervisorUserId)
    .map(({ taskId }) => taskId))].sort());
  const scope = JSON.stringify([companyId, sessionScope, taskIds]);
  const requests = useLatestRequest();
  const [names, setNames] = useState<{ scope: string; values: ReadonlyMap<string, string> }>();

  useEffect(() => {
    if (!companyId || !sessionScope) return;
    const selectedCompany = companyId;
    const ids: string[] = JSON.parse(taskIds);
    if (!ids.length) return;
    const request = requests.begin();
    const values = new Map<string, string>();

    async function readNames() {
      for (let offset = 0; offset < ids.length && request.isCurrent(); offset += concurrentHistoryReads) {
        const group = ids.slice(offset, offset + concurrentHistoryReads);
        const histories = await Promise.allSettled(group.map(
          (id) => readTaskAssignmentHistory({ id, companyId: selectedCompany }, request.signal),
        ));
        if (!request.isCurrent()) return;
        histories.forEach((history, index) => {
          if (history.status !== 'fulfilled') return;
          for (const { actorId, actorName } of history.value) {
            if (actorId && actorName) values.set(`${group[index]}:${actorId}`, actorName);
          }
        });
        setNames({ scope, values: new Map(values) });
      }
    }

    void readNames();
    return request.cancel;
  }, [companyId, requests, scope, sessionScope, taskIds]);

  return names?.scope === scope ? names.values : undefined;
}
