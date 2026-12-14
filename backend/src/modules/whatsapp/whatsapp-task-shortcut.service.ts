import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { WhatsAppDashboardAccessService } from './whatsapp-dashboard-access.service';
import {
  matchExactShortcutAssignees,
  matchShortcutAssignees,
  type ShortcutMatchingConfig,
} from './whatsapp-task-shortcut.assignee-resolver';
import { parseTaskShortcut } from './whatsapp-task-shortcut.parser';
import {
  interpretShortcutRecipient,
  type ShortcutInterpretation,
} from './whatsapp-task-shortcut-qualifiers';
import { WhatsAppTaskShortcutScopeService } from './whatsapp-task-shortcut.scope.service';
import {
  shortcutPlacementKey,
  type ShortcutActor,
  type ShortcutFailure,
  type ShortcutMatchResolution,
  type ShortcutPlacement,
  type ShortcutResult,
  type ShortcutRosterRow,
} from './whatsapp-task-shortcut.types';

type ShortcutInput = { number: string; body: string; timestamp?: number };
type Match = {
  interpretation: ShortcutInterpretation;
  match: ShortcutMatchResolution;
};

const unauthorized = {
  kind: 'UNAUTHORIZED',
  reason: 'Shortcut scope is unavailable for this sender.',
} as const;

const ambiguousScope = {
  kind: 'AMBIGUOUS_SCOPE',
  reason: 'Specify one shop or department for this shortcut.',
} as const;

function uniquePlacements(interpretations: ShortcutInterpretation[]) {
  const byKey = new Map<string, ShortcutPlacement>();
  for (const { placements } of interpretations)
    for (const placement of placements)
      byKey.set(shortcutPlacementKey(placement), placement);
  return [...byKey.values()];
}

function eligibleRows(
  rows: readonly ShortcutRosterRow[],
  interpretation: ShortcutInterpretation,
) {
  const placements = new Set(
    interpretation.placements.map(shortcutPlacementKey),
  );
  return rows.filter(
    (row) =>
      placements.has(shortcutPlacementKey(row.placement)) &&
      (!interpretation.role || interpretation.role === row.employeeRole),
  );
}

function matchIdentity(match: ShortcutMatchResolution) {
  return JSON.stringify(
    match.candidates
      .map(({ employeeId, employeeRole, placements }) =>
        JSON.stringify([
          employeeId,
          employeeRole,
          placements.map(shortcutPlacementKey).sort(),
        ]),
      )
      .sort(),
  );
}

function resolveMatches(
  interpretations: ShortcutInterpretation[],
  invalidBareRole: boolean,
  rows: readonly ShortcutRosterRow[],
  matching?: ShortcutMatchingConfig,
): Match | ShortcutFailure {
  const mostQualified = Math.max(
    ...interpretations.map(({ qualifiers }) => qualifiers),
  );
  const plans = interpretations.map((interpretation) => ({
    interpretation,
    rows: eligibleRows(rows, interpretation),
  }));
  const matches: Match[] = [];
  for (const { interpretation, rows } of plans) {
    const match = matchExactShortcutAssignees(interpretation.person, rows);
    if (match) matches.push({ interpretation, match });
  }

  if (!matches.length) {
    if (invalidBareRole)
      return {
        kind: 'INVALID_ROLE',
        reason: 'Choose an eligible assignee role for this shortcut.',
      };
    for (const { interpretation, rows } of plans) {
      const match = matchShortcutAssignees(
        interpretation.person,
        rows,
        true,
        matching,
      );
      if ('candidates' in match) matches.push({ interpretation, match });
    }
  }

  if (!matches.length)
    return { kind: 'NO_MATCH', reason: 'No reliable person match was found.' };

  const selected = matches.find(
    ({ interpretation }) => interpretation.qualifiers === mostQualified,
  );
  // A literal reading may compete with a qualifier, but cannot silently discard it.
  if (
    !selected ||
    new Set(matches.map(({ match }) => matchIdentity(match))).size !== 1
  )
    return {
      kind: 'AMBIGUOUS_COMMAND',
      reason: 'Clarify the person, role, or department in the shortcut.',
    };
  return selected;
}

@Injectable()
export class WhatsAppTaskShortcutService {
  constructor(
    private readonly access: WhatsAppDashboardAccessService,
    private readonly scopeService: WhatsAppTaskShortcutScopeService,
  ) {}

  // Only accept the phone and timestamp from the authenticated webhook event.
  async resolve(
    input: ShortcutInput,
    matching?: ShortcutMatchingConfig,
  ): Promise<ShortcutResult> {
    const parsed = parseTaskShortcut(input.body, input.timestamp);
    if (parsed.kind !== 'PARSED') return parsed;

    try {
      const bindings = await this.access.allCompanies(
        input.number,
        async (manager, scope, actor) => ({
          actor,
          scope,
          locations:
            (actor.role === 'ADMIN' && parsed.code !== null) ||
            (actor.role === 'SUPERVISOR' && parsed.code === null)
              ? await this.scopeService.placements(manager, scope, parsed.code)
              : null,
        }),
      );

      const identity = bindings[0]?.actor;
      const role = identity?.role;
      if (role !== 'ADMIN' && role !== 'SUPERVISOR') return unauthorized;
      if ((role === 'ADMIN') !== (parsed.code !== null))
        return {
          kind: 'INVALID_COMMAND',
          reason:
            role === 'ADMIN'
              ? 'Start the shortcut with AN, PSA, or PDC.'
              : 'Start the Supervisor shortcut with the Employee’s name.',
        };

      const authorized = bindings.filter(
        ({ locations }) => locations?.available,
      );
      if (!authorized.length) return unauthorized;
      if (role === 'ADMIN' && authorized.length !== 1) return ambiguousScope;
      const placements = authorized.flatMap(
        ({ locations }) => locations.placements,
      );
      if (!placements.length && role === 'SUPERVISOR') return unauthorized;

      const plan = interpretShortcutRecipient(
        parsed.recipient,
        role,
        placements,
      );
      if (plan.kind !== 'INTERPRETED') return plan;
      const requested = uniquePlacements(plan.interpretations);
      if (role === 'SUPERVISOR' && requested.length !== 1)
        return ambiguousScope;
      const target =
        authorized.find(
          ({ scope }) => scope.companyId === requested[0]?.companyId,
        ) ?? authorized[0];

      return await this.access.scoped(
        input.number,
        target.scope.companyId,
        async (manager, scope, current) => {
          if (
            current.id !== identity.id ||
            current.role !== role ||
            current.auth_version !== identity.auth_version ||
            scope.employeeId !== target.scope.employeeId
          )
            return unauthorized;

          const currentScope = await this.scopeService.placements(
            manager,
            scope,
            parsed.code,
          );
          if (!currentScope.available) return unauthorized;

          // Keep other authorized placements in the grammar so a literal name cannot silently
          // change the scope when the second transaction revalidates the selected company.
          const revalidated = interpretShortcutRecipient(
            parsed.recipient,
            role,
            [
              ...placements.filter(
                ({ companyId }) => companyId !== scope.companyId,
              ),
              ...currentScope.placements,
            ],
          );
          if (revalidated.kind !== 'INTERPRETED') return revalidated;
          const selected = uniquePlacements(revalidated.interpretations);
          if (
            selected.some(({ companyId }) => companyId !== scope.companyId) ||
            (role === 'SUPERVISOR' &&
              (selected.length !== 1 ||
                shortcutPlacementKey(selected[0]) !==
                  shortcutPlacementKey(requested[0])))
          )
            return ambiguousScope;

          const roster = await this.scopeService.roster(
            manager,
            scope,
            selected,
          );
          if (!roster.complete)
            return {
              kind: 'INCOMPLETE_ROSTER',
              reason:
                'The roster could not be fully verified. Refine or retry the shortcut.',
            };

          const actor: ShortcutActor = {
            userId: current.id,
            role,
            authVersion: current.auth_version,
          };
          const activeRows =
            actor.role === 'SUPERVISOR'
              ? roster.rows.filter(
                  ({ employeeRole }) => employeeRole === 'EMPLOYEE',
                )
              : roster.rows;
          const resolution = resolveMatches(
            revalidated.interpretations,
            revalidated.invalidBareRole,
            activeRows,
            matching,
          );
          if (!('match' in resolution)) return resolution;
          return {
            ...resolution.match,
            actor,
            nameQuery: resolution.interpretation.person,
            title: parsed.title,
            dueAt: parsed.dueAt,
            dueDisplay: parsed.dueDisplay,
            isImportant: parsed.isImportant,
          };
        },
      );
    } catch (error) {
      if (
        error instanceof ForbiddenException ||
        error instanceof UnauthorizedException ||
        error instanceof BadRequestException
      )
        return unauthorized;
      throw error;
    }
  }
}
