export type ShortcutCode = 'AN' | 'PSA' | 'PDC';
export type ShortcutRecipientRole = 'SUPERVISOR' | 'EMPLOYEE';

export type ShortcutPlacement = {
  companyId: string;
  companyCode: string;
  code: ShortcutCode;
  shopId: string | null;
  shopCode: 'PSA' | 'PDC' | null;
  departmentId: string;
  departmentName: string;
};

export type ShortcutRosterRow = {
  employeeId: string;
  employeeName: string;
  employeeRole: ShortcutRecipientRole;
  placement: ShortcutPlacement;
};

export type ShortcutRoster = {
  placements: ShortcutPlacement[];
  available: boolean;
  rows: ShortcutRosterRow[];
  complete: boolean;
};

export type ShortcutCandidate = {
  employeeId: string;
  employeeName: string;
  employeeRole: ShortcutRecipientRole;
  placements: ShortcutPlacement[];
  score: number | null;
};

export type ShortcutMatchResolution = (
  | { kind: 'EXACT_SINGLE' | 'EXACT_MULTIPLE'; matchMethod: 'EXACT' }
  | { kind: 'FUZZY_SINGLE' | 'FUZZY_MULTIPLE'; matchMethod: 'FUZZY' }
  | { kind: 'AMBIGUOUS_MATCH'; matchMethod: 'FUZZY' }
  | { kind: 'AMBIGUOUS_PLACEMENT'; matchMethod: 'EXACT' | 'FUZZY' }
) & { candidates: ShortcutCandidate[]; reason?: string };

export type ShortcutMatchFailure = {
  kind: 'NO_MATCH' | 'INCOMPLETE_ROSTER';
  reason: string;
};

export type ShortcutMatchResult =
  | ShortcutMatchResolution
  | ShortcutMatchFailure;

export type ShortcutFailure =
  | ShortcutMatchFailure
  | {
      kind:
        | 'INVALID_COMMAND'
        | 'MISSING_TASK_TEXT'
        | 'INVALID_DEADLINE'
        | 'INVALID_ROLE'
        | 'INVALID_DEPARTMENT'
        | 'UNAUTHORIZED'
        | 'AMBIGUOUS_COMMAND'
        | 'AMBIGUOUS_SCOPE';
      reason: string;
    };

export type ShortcutActor = {
  userId: string;
  role: 'ADMIN' | 'SUPERVISOR';
  authVersion: number;
};

export type ShortcutResolution = ShortcutMatchResolution & {
  actor: ShortcutActor;
  nameQuery: string;
  title: string;
  dueAt: string | null;
  dueDisplay: string | null;
  isImportant: boolean;
};

export type ShortcutResult = ShortcutResolution | ShortcutFailure;

export function shortcutPlacementKey(placement: ShortcutPlacement) {
  return JSON.stringify([
    placement.companyId,
    placement.shopId,
    placement.departmentId,
  ]);
}
