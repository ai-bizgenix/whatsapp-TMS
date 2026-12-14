import { normalizeShortcutLookup } from './whatsapp-task-shortcut.normalizer';
import { shortcutPlacementKey } from './whatsapp-task-shortcut.types';
import type {
  ShortcutCandidate,
  ShortcutMatchResolution,
  ShortcutMatchResult,
  ShortcutPlacement,
  ShortcutRosterRow,
} from './whatsapp-task-shortcut.types';

export type ShortcutMatchingConfig = {
  threshold?: number;
  nearTieMargin?: number;
};

const defaultThreshold = 0.8;
const defaultNearTieMargin = 0.08;

function compareText(a: string, b: string) {
  return a === b ? 0 : a < b ? -1 : 1;
}

function compareCandidates(a: ShortcutCandidate, b: ShortcutCandidate) {
  return (
    compareText(
      normalizeShortcutLookup(a.employeeName),
      normalizeShortcutLookup(b.employeeName),
    ) || compareText(a.employeeId, b.employeeId)
  );
}

function comparePlacements(a: ShortcutPlacement, b: ShortcutPlacement) {
  return (
    compareText(a.code, b.code) ||
    compareText(a.departmentName, b.departmentName) ||
    compareText(a.companyId, b.companyId) ||
    compareText(a.shopId ?? '', b.shopId ?? '') ||
    compareText(a.departmentId, b.departmentId)
  );
}

function groupCandidates(rows: readonly ShortcutRosterRow[]) {
  const employees = new Map<
    string,
    Omit<ShortcutCandidate, 'placements' | 'score'> & {
      placements: Map<string, ShortcutPlacement>;
    }
  >();
  for (const { employeeId, employeeName, employeeRole, placement } of rows) {
    let employee = employees.get(employeeId);
    if (!employee) {
      employee = {
        employeeId,
        employeeName,
        employeeRole,
        placements: new Map(),
      };
      employees.set(employeeId, employee);
    }
    employee.placements.set(shortcutPlacementKey(placement), placement);
  }
  return Array.from(employees.values(), ({ placements, ...employee }) => ({
    ...employee,
    placements: [...placements.values()].sort(comparePlacements),
    score: null,
  }));
}

function finishMatch(
  matchMethod: 'EXACT' | 'FUZZY',
  candidates: ShortcutCandidate[],
): ShortcutMatchResolution {
  if (candidates.some(({ placements }) => placements.length > 1)) {
    return {
      kind: 'AMBIGUOUS_PLACEMENT',
      reason: 'Specify the shop or department for the assignee.',
      matchMethod,
      candidates,
    };
  }
  if (matchMethod === 'EXACT') {
    return {
      kind: candidates.length === 1 ? 'EXACT_SINGLE' : 'EXACT_MULTIPLE',
      matchMethod,
      candidates,
    };
  }
  return {
    kind: candidates.length === 1 ? 'FUZZY_SINGLE' : 'FUZZY_MULTIPLE',
    matchMethod,
    candidates,
  };
}

export function matchExactShortcutAssignees(
  person: string,
  rows: readonly ShortcutRosterRow[],
): ShortcutMatchResolution | undefined {
  const lookup = normalizeShortcutLookup(person);
  if (!lookup) return;
  const oneToken = !lookup.includes(' ');
  const exact = rows.filter(({ employeeName }) => {
    const name = normalizeShortcutLookup(employeeName);
    return name === lookup || (oneToken && name.split(' ', 1)[0] === lookup);
  });
  if (exact.length) {
    return finishMatch('EXACT', groupCandidates(exact).sort(compareCandidates));
  }
}

function hasEnoughNameCharacters(value: string) {
  return (value.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 4;
}

function nameSimilarity(left: string, right: string) {
  const query = Array.from(left);
  const name = Array.from(right);
  let previous = Array.from({ length: name.length + 1 }, (_, index) => index);
  let twoRowsBack = previous;

  // Adjoining transpositions count as one edit, like a single insertion or substitution.
  for (let i = 1; i <= query.length; i++) {
    const row = [i];
    for (let j = 1; j <= name.length; j++) {
      const substitution = query[i - 1] === name[j - 1] ? 0 : 1;
      row[j] = Math.min(
        previous[j] + 1,
        row[j - 1] + 1,
        previous[j - 1] + substitution,
      );
      if (
        i > 1 &&
        j > 1 &&
        query[i - 1] === name[j - 2] &&
        query[i - 2] === name[j - 1]
      ) {
        row[j] = Math.min(row[j], twoRowsBack[j - 2] + 1);
      }
    }
    twoRowsBack = previous;
    previous = row;
  }
  return 1 - previous[name.length] / Math.max(query.length, name.length);
}

export function matchShortcutAssignees(
  person: string,
  rows: readonly ShortcutRosterRow[],
  complete: boolean,
  config: ShortcutMatchingConfig = {},
): ShortcutMatchResult {
  if (!complete) {
    return {
      kind: 'INCOMPLETE_ROSTER',
      reason: 'Narrow the search before choosing an assignee.',
    };
  }

  const exact = matchExactShortcutAssignees(person, rows);
  if (exact) return exact;

  const lookup = normalizeShortcutLookup(person);
  if (!hasEnoughNameCharacters(lookup)) {
    return { kind: 'NO_MATCH', reason: 'No reliable assignee match found.' };
  }
  const { threshold = defaultThreshold, nearTieMargin = defaultNearTieMargin } =
    config;
  if (
    !(
      threshold >= 0.7 &&
      threshold <= 1 &&
      nearTieMargin > 0 &&
      nearTieMargin <= 1
    )
  ) {
    throw new RangeError(
      'Invalid WhatsApp task shortcut matching configuration.',
    );
  }

  const oneToken = !lookup.includes(' ');
  const ranked = groupCandidates(rows)
    .map((candidate) => {
      const name = normalizeShortcutLookup(candidate.employeeName);
      const target = oneToken ? name.split(' ', 1)[0] : name;
      return {
        candidate: { ...candidate, score: nameSimilarity(lookup, target) },
        target,
      };
    })
    .sort(
      (a, b) =>
        b.candidate.score - a.candidate.score ||
        compareCandidates(a.candidate, b.candidate),
    );
  const candidates = ranked
    .filter(
      ({ candidate, target }) =>
        candidate.score >= threshold && hasEnoughNameCharacters(target),
    )
    .map(({ candidate }) => candidate);

  if (!candidates.length) {
    return { kind: 'NO_MATCH', reason: 'No reliable assignee match found.' };
  }
  if (candidates.length === 1) {
    const [best] = candidates;
    const nearTie = ranked.find(
      ({ candidate }) =>
        candidate.employeeId !== best.employeeId &&
        best.score - candidate.score <= nearTieMargin,
    )?.candidate;
    if (nearTie) {
      return {
        kind: 'AMBIGUOUS_MATCH',
        reason:
          'The name is close to more than one assignee. Specify the full name.',
        matchMethod: 'FUZZY',
        candidates: [best, nearTie],
      };
    }
  }
  return finishMatch('FUZZY', candidates);
}
