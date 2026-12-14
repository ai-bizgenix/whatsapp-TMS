'use client';

import { useState } from 'react';
import { ClipboardDocumentIcon } from '@heroicons/react/24/outline';
import type { Task } from '../dashboard/types';
import { showSuccessToast } from '../lib/customToast';
import { formatDateTimeInIndia } from '../lib/date';
import { taskDetailsText } from './task-details-text';

export function CopyTaskDetails({ task, shop }: { task: Task; shop?: string }) {
  const [copying, setCopying] = useState(false);
  const [manualCopy, setManualCopy] = useState('');

  if (!task.temporaryEmployees?.length) return null;

  async function copyDetails() {
    const dueDate = task.dueDate ? formatDateTimeInIndia(task.dueDate) : undefined;
    const text = taskDetailsText(task, { dueDate, shop });
    setCopying(true);
    try {
      await navigator.clipboard.writeText(text);
      setManualCopy('');
      showSuccessToast('Task details copied', 'Ready to paste.');
    } catch {
      setManualCopy(text);
    } finally {
      setCopying(false);
    }
  }

  return (
    <div className="min-w-0 space-y-2">
      <button type="button" className="overview-outline-action min-h-11 max-w-full" disabled={copying}
        onClick={() => void copyDetails()}>
        <ClipboardDocumentIcon aria-hidden="true" className="size-4 shrink-0" />
        Copy Task Details
      </button>
      {manualCopy ? (
        <div className="space-y-1">
          <p role="alert" className="text-sm text-[var(--danger)]">Could not access the clipboard. Copy the task details manually below.</p>
          <textarea readOnly rows={4} aria-label="Task details to copy" className="workspace-field w-full rounded-lg border p-2 text-sm"
            onFocus={(event) => event.currentTarget.select()} value={manualCopy} />
        </div>
      ) : null}
    </div>
  );
}
