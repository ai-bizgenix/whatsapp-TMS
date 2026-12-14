import { randomUUID } from 'node:crypto';
import {
  validDashboardInteractive,
  type DashboardInteractive,
} from './dashboard-interactive';
import { normalizeShortcutLookup } from './whatsapp-task-shortcut.normalizer';
import type {
  ShortcutActor,
  ShortcutPlacement,
  ShortcutRecipientRole,
  ShortcutResolution,
} from './whatsapp-task-shortcut.types';

export const shortcutCommandPurpose = 'TASK_SHORTCUT_COMMAND';
export const shortcutActionPurpose = 'TASK_SHORTCUT_ACTION';
export const shortcutRejectionPurpose = 'TASK_SHORTCUT_REJECTION';
export const shortcutListPurpose = 'TASK_SHORTCUT_LIST';
export const shortcutReplyPurpose = 'TASK_SHORTCUT_REPLY';
export const shortcutSelectionLifetime = 15 * 60_000;

export type ShortcutEvent = {
  channel: string;
  messageId: string;
  number: string;
  timestamp: number;
};

export type ShortcutSelection = ShortcutEvent & {
  replyId: string;
  contextId: string;
};
export type ShortcutDraft = Pick<
  ShortcutResolution,
  'title' | 'dueAt' | 'dueDisplay' | 'isImportant'
>;
export type ShortcutActorBinding = ShortcutActor & {
  employeeId: string | null;
};
export type ShortcutTarget = {
  employeeId: string;
  employeeRole: ShortcutRecipientRole;
  placement: ShortcutPlacement;
};
type ShortcutList = Extract<DashboardInteractive, { type: 'list' }>;
export type ShortcutOffer = ShortcutTarget & {
  id: string;
  title: string;
  description: string;
};

type ShortcutContext = {
  version: 1;
  purpose: typeof shortcutCommandPurpose;
  actor: ShortcutActorBinding;
  draft: ShortcutDraft;
  createdAt: number;
  expiresAt: number;
  status: 'PENDING' | 'CONSUMED' | 'SUPERSEDED';
  offers: ShortcutOffer[];
};

export type ShortcutPayload = { text: string } | { list: ShortcutList };

const maskedPhone = /^(?:\+91 )?XXXXX \d{5}$/u;

export function shortcutDisplayField(value: string) {
  return value
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069*_~`]+/gu, ' ')
    .replace(/\+?\p{Nd}(?:[\s().‐‑‒–—-]*\p{Nd}){6,}/gu, '[number hidden]')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function shortcutMenu(
  result: ShortcutResolution,
  maskedPhones: ReadonlyMap<string, string>,
): { offers: ShortcutOffer[]; list: ShortcutList } | undefined {
  if (
    result.candidates.length < 2 ||
    result.candidates.length > 10 ||
    new Set(result.candidates.map(({ employeeId }) => employeeId)).size !==
      result.candidates.length
  )
    return;

  const offers: ShortcutOffer[] = [];
  for (const {
    employeeId,
    employeeRole,
    employeeName,
    placements,
  } of result.candidates) {
    if (placements.length !== 1) return;
    const [placement] = placements;
    const title = shortcutDisplayField(employeeName);
    if (!title) return;
    let description: string;
    if (result.actor.role === 'ADMIN') {
      const department = shortcutDisplayField(placement.departmentName);
      if (!department) return;
      description = `${placement.code} · ${department}`;
    } else {
      const phone = maskedPhones.get(employeeId);
      if (!phone || !maskedPhone.test(phone)) return;
      description = phone;
    }
    offers.push({
      id: 'tsc_' + randomUUID(),
      employeeId,
      employeeRole,
      placement,
      title,
      description,
    });
  }

  const labels = offers.map(
    ({ title, description }) => `${title} · ${description}`,
  );
  if (new Set(labels.map(normalizeShortcutLookup)).size !== labels.length)
    return;
  const list: ShortcutList = {
    type: 'list',
    body: {
      text: [
        `Found ${offers.length} matches. Select the correct person.`,
        '',
        ...labels,
      ].join('\n'),
    },
    action: {
      button: 'Select person',
      sections: [
        {
          title: 'Matching people',
          rows: offers.map(({ id, title, description }) => ({
            id,
            title,
            description,
          })),
        },
      ],
    },
  };
  if (validDashboardInteractive(list)) return { offers, list };
}

export function pendingShortcutContext(
  actor: ShortcutActorBinding,
  draft: ShortcutDraft,
  offers: ShortcutOffer[],
  now: number,
): ShortcutContext {
  return {
    version: 1,
    purpose: shortcutCommandPurpose,
    actor,
    draft,
    createdAt: now,
    expiresAt: now + shortcutSelectionLifetime,
    status: 'PENDING',
    offers,
  };
}

function uuid(value: unknown) {
  return (
    typeof value === 'string' &&
    /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/iu.test(value)
  );
}

export function readShortcutContext(
  value: unknown,
): ShortcutContext | undefined {
  if (!value || typeof value !== 'object') return;
  const context = value as ShortcutContext;
  const { actor, draft, offers, createdAt, expiresAt } = context;
  if (
    context.version !== 1 ||
    context.purpose !== shortcutCommandPurpose ||
    !['PENDING', 'CONSUMED', 'SUPERSEDED'].includes(context.status) ||
    !actor ||
    !uuid(actor.userId) ||
    !Number.isSafeInteger(actor.authVersion) ||
    actor.authVersion < 1 ||
    !(
      (actor.role === 'ADMIN' && actor.employeeId === null) ||
      (actor.role === 'SUPERVISOR' && uuid(actor.employeeId))
    ) ||
    !draft ||
    typeof draft.title !== 'string' ||
    !draft.title.trim() ||
    draft.title.length > 255 ||
    !(
      draft.dueAt === null ||
      (typeof draft.dueAt === 'string' &&
        Number.isFinite(Date.parse(draft.dueAt)))
    ) ||
    !(draft.dueDisplay === null || typeof draft.dueDisplay === 'string') ||
    (draft.isImportant !== undefined &&
      typeof draft.isImportant !== 'boolean') ||
    !Number.isSafeInteger(createdAt) ||
    expiresAt !== createdAt + shortcutSelectionLifetime ||
    !Array.isArray(offers) ||
    offers.length < 2 ||
    offers.length > 10
  )
    return;
  if (
    offers.some((offer) => {
      const placement = offer?.placement;
      return (
        !offer ||
        typeof offer.id !== 'string' ||
        !/^tsc_[\da-f-]{36}$/iu.test(offer.id) ||
        !uuid(offer.employeeId) ||
        !['SUPERVISOR', 'EMPLOYEE'].includes(offer.employeeRole) ||
        (actor.role === 'SUPERVISOR' && offer.employeeRole !== 'EMPLOYEE') ||
        !placement ||
        !uuid(placement.companyId) ||
        !uuid(placement.departmentId) ||
        !(
          (placement.code === 'AN' &&
            placement.shopId === null &&
            placement.shopCode === null) ||
          (['PSA', 'PDC'].includes(placement.code) &&
            uuid(placement.shopId) &&
            placement.code === placement.shopCode)
        )
      );
    }) ||
    new Set(offers.map(({ id }) => id)).size !== offers.length ||
    new Set(offers.map(({ employeeId }) => employeeId)).size !== offers.length
  )
    return;
  return {
    ...context,
    draft: { ...draft, isImportant: draft.isImportant ?? false },
  };
}
