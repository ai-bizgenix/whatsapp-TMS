import { normalizeShortcutLookup } from './whatsapp-task-shortcut.normalizer';
import {
  type ShortcutActor,
  type ShortcutCode,
  type ShortcutFailure,
  type ShortcutPlacement,
  type ShortcutRecipientRole,
} from './whatsapp-task-shortcut.types';

export type ShortcutInterpretation = {
  person: string;
  role: ShortcutRecipientRole | null;
  placements: readonly ShortcutPlacement[];
  qualifiers: number;
};

type ActorRole = ShortcutActor['role'];
type Label = 'role' | 'department' | 'shop';
type Draft = {
  start: number;
  end: number;
  role: ShortcutRecipientRole | null;
  department: string | null;
  qualifiers: number;
};

const invalidRole = {
  kind: 'INVALID_ROLE',
  reason: 'Choose an eligible assignee role for this shortcut.',
} as const;

const ambiguousDepartment = {
  kind: 'AMBIGUOUS_SCOPE',
  reason: 'More than one department has that name in the selected shop.',
} as const;

function hasDuplicateDepartment(placements: readonly ShortcutPlacement[]) {
  return new Set(placements.map(({ code }) => code)).size < placements.length;
}

function recipientRole(value: string, actorRole: ActorRole) {
  if (value === 'employee') return 'EMPLOYEE';
  if (value === 'supervisor' && actorRole === 'ADMIN') return 'SUPERVISOR';
}

function effectiveCode(value: string): ShortcutCode | undefined {
  if (value === 'an') return 'AN';
  if (value === 'psa') return 'PSA';
  if (value === 'pdc') return 'PDC';
}

function labelledQualifiers(recipient: string) {
  const qualifiers = new Map<Label, string>();
  let error: Label | undefined;
  // Quotes delimit multiword department names when an explicit qualifier is needed.
  const person = recipient.replace(
    /(?:^|[\s,;|])(role|department|shop)\s*=\s*(?:"([^"]*)"|([^\s",;|]+))(?=$|[\s,;|])/giu,
    (
      _part,
      label: string,
      quoted: string | undefined,
      bare: string | undefined,
    ) => {
      const key = label.toLowerCase() as Label;
      const value = normalizeShortcutLookup(quoted ?? bare ?? '');
      if (qualifiers.has(key) || !value) error ??= key;
      qualifiers.set(key, value);
      return ' ';
    },
  );
  const malformed = /(?:^|[\s,;|])(role|department|shop)\s*=/iu.exec(person);
  error ??= malformed?.[1].toLowerCase() as Label | undefined;
  return { person, qualifiers, error };
}

export function interpretShortcutRecipient(
  recipient: string,
  actorRole: ActorRole,
  authorized: readonly ShortcutPlacement[],
):
  | ShortcutFailure
  | {
      kind: 'INTERPRETED';
      interpretations: ShortcutInterpretation[];
      invalidBareRole: boolean;
    } {
  const { person, qualifiers, error } = labelledQualifiers(
    recipient.normalize('NFKC'),
  );
  if (error === 'role') return invalidRole;
  if (error === 'department')
    return { kind: 'INVALID_DEPARTMENT', reason: 'Specify one department.' };
  if (error === 'shop')
    return { kind: 'INVALID_COMMAND', reason: 'Specify one shop scope.' };

  const explicitRole = qualifiers.get('role');
  const role = explicitRole ? recipientRole(explicitRole, actorRole) : null;
  if (explicitRole && !role) return invalidRole;

  const explicitShop = qualifiers.get('shop');
  const code =
    explicitShop === undefined ? undefined : effectiveCode(explicitShop);
  if (explicitShop !== undefined && (actorRole !== 'SUPERVISOR' || !code))
    return {
      kind: 'INVALID_COMMAND',
      reason: 'Choose a valid shortcut scope.',
    };

  const scoped = code
    ? authorized.filter((placement) => placement.code === code)
    : authorized;
  if (code && !scoped.length)
    return { kind: 'UNAUTHORIZED', reason: 'Shortcut scope is unavailable.' };
  const departments = new Map<string, ShortcutPlacement[]>();
  for (const placement of scoped) {
    const key = normalizeShortcutLookup(placement.departmentName);
    const entries = departments.get(key) ?? [];
    entries.push(placement);
    departments.set(key, entries);
  }

  const explicitDepartment = qualifiers.get('department') ?? null;
  if (explicitDepartment && !departments.has(explicitDepartment))
    return {
      kind: 'INVALID_DEPARTMENT',
      reason: 'Choose an active department in your shortcut scope.',
    };

  const literalName = /^"([^"]+)"$/u.exec(person.trim())?.[1]?.trim();
  if (literalName) {
    const placements = explicitDepartment
      ? departments.get(explicitDepartment)
      : scoped;
    if (explicitDepartment && hasDuplicateDepartment(placements))
      return ambiguousDepartment;
    return {
      kind: 'INTERPRETED',
      invalidBareRole: false,
      interpretations: [
        {
          person: literalName,
          role,
          placements,
          qualifiers: 0,
        },
      ],
    };
  }

  const words = person
    .replace(/[,;:|–—]+/gu, ' ')
    .trim()
    .split(/\s+/u)
    .filter((word) => word && !/^[-–—]$/u.test(word));
  if (!words.length || !words.some((word) => /[\p{L}\p{N}]/u.test(word)))
    return { kind: 'INVALID_COMMAND', reason: 'Specify a person’s name.' };

  const keys = words.map(normalizeShortcutLookup);
  const departmentSizes = new Set(
    Array.from(departments.keys(), (name) => name.split(' ').length),
  );
  const drafts: Draft[] = [
    {
      start: 0,
      end: words.length,
      role,
      department: explicitDepartment,
      qualifiers: 0,
    },
  ];
  const seen = new Set<string>();
  const interpretations: ShortcutInterpretation[] = [];
  let invalidBareRole = false;
  for (const draft of drafts) {
    const { start, end, role, department, qualifiers } = draft;
    const key = JSON.stringify([start, end, role, department]);
    if (seen.has(key)) continue;
    seen.add(key);

    const placements = department ? departments.get(department) : scoped;
    if (department && hasDuplicateDepartment(placements))
      return ambiguousDepartment;
    interpretations.push({
      person: words.slice(start, end).join(' '),
      role,
      placements,
      qualifiers,
    });

    if (end - start < 2) continue;
    if (!role) {
      for (const [word, nextStart, nextEnd] of [
        [keys[start], start + 1, end],
        [keys[end - 1], start, end - 1],
      ] as const) {
        const parsedRole = recipientRole(word, actorRole);
        if (parsedRole)
          drafts.push({
            ...draft,
            start: nextStart,
            end: nextEnd,
            role: parsedRole,
            qualifiers: qualifiers + 1,
          });
        else if (word === 'admin' || word === 'supervisor')
          invalidBareRole = true;
      }
    }
    if (!department) {
      for (const size of departmentSizes) {
        if (size >= end - start) continue;
        const prefix = keys.slice(start, start + size).join(' ');
        const suffix = keys.slice(end - size, end).join(' ');
        if (departments.has(prefix))
          drafts.push({
            ...draft,
            start: start + size,
            department: prefix,
            qualifiers: qualifiers + 1,
          });
        if (departments.has(suffix))
          drafts.push({
            ...draft,
            end: end - size,
            department: suffix,
            qualifiers: qualifiers + 1,
          });
      }
    }
  }
  return { kind: 'INTERPRETED', interpretations, invalidBareRole };
}
