'use client';

import type { ReactNode } from 'react';
import { WorkspaceIcon } from '../../components/WorkspaceIcon';
import type { Task } from '../dashboard/types';
import { formatDateTimeInIndia } from '../lib/date';
import { canManageTasks } from '../lib/roles.mjs';
import { CopyTaskDetails } from './CopyTaskDetails';
import { TaskAssigneeNames } from './TaskAssigneeNames';
import { taskWorkflow } from './task-presentation';
import { TaskAssignmentHistory, TaskProvenance, TaskUpdates } from './TaskUpdates';
import { TaskForwardedBadge } from './TaskForwardedBadge';
import styles from './tasks.module.css';

export function TaskConversation({ task, shop, viewer, backLink, revision = 0 }: {
  task: Task;
  shop?: string;
  viewer: Parameters<typeof taskWorkflow>[1];
  backLink?: ReactNode;
  revision?: number;
}) {
  const workflow = taskWorkflow(task, viewer);
  const taskPath = '/tasks/' + encodeURIComponent(task.id);
  const deadline = task.dueDate ? `Due ${formatDateTimeInIndia(task.dueDate)}` : 'No deadline';
  const location = [task.companyName, shop, task.departmentName].filter(Boolean).join(' · ');
  const temporaryEmployees = canManageTasks(viewer?.roles) ? task.temporaryEmployees : undefined;

  return (
    <section className={`workspace-panel ${styles.chat}`} aria-label="Task conversation">
      {backLink ? <div className="px-4 py-2">{backLink}</div> : null}
      <header className={styles.chatHeader}>
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 items-start gap-3">
            <WorkspaceIcon name="messages-square" className="mt-1 size-5 shrink-0 text-emerald-200" />
            <div className="min-w-0">
              <h2 className="text-lg font-semibold [overflow-wrap:anywhere]">{task.title}</h2>
              <TaskForwardedBadge visible={workflow.showForwarded} />
              <p className="mt-0.5 text-xs text-emerald-100 [overflow-wrap:anywhere]">Reference ID: {task.referenceId}</p>
            </div>
          </div>
          <span className={styles.status} data-status={task.status}>
            {{ IN_PROGRESS: 'In Progress', COMPLETED: 'Done' }[task.status]}
          </span>
        </div>
        <p className="mt-2 text-sm text-emerald-100">{deadline}</p>
      </header>
      <div className={styles.conversation}>
        <div className={styles.bubble}>
          <h2 className="text-sm font-semibold">Task instructions</h2>
          {location ? <p className="mt-1 text-sm text-[var(--muted)] [overflow-wrap:anywhere]">{location}</p> : null}
          {task.assignedEmployees.length || temporaryEmployees?.length ? <p className="mt-1 text-sm text-[var(--muted)] [overflow-wrap:anywhere]">
            Assigned to <TaskAssigneeNames employees={task.assignedEmployees} temporaryEmployees={temporaryEmployees} />
          </p> : null}
          {!task.originalAssignerName && task.assignedByName ? (
            <p className="mt-1 text-sm text-[var(--muted)]">Task assigner: {task.assignedByName}</p>
          ) : null}
          <dl className={styles.taskProvenance}><TaskProvenance task={task} /></dl>
          {task.description ? <p className="mt-1 whitespace-pre-wrap text-sm leading-6">{task.description}</p> : null}
          {!task.description ? <p className="mt-1 text-sm text-[var(--muted)]">See the task title for what to do.</p> : null}
          {temporaryEmployees?.length ? <div className="mt-3"><CopyTaskDetails task={task} shop={shop} /></div> : null}
        </div>
        <TaskUpdates path={taskPath} revision={revision} chat />
      </div>
      <div className="border-t border-[var(--line)] p-4 sm:p-5">
        <TaskAssignmentHistory path={taskPath} />
      </div>
    </section>
  );
}
