import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  CoreService,
  id,
  type Actor,
  type WorkScope,
} from '../core/core.service';

export type DashboardMembership = {
  companyId: string;
  companyName: string;
  employeeId: string | null;
};

@Injectable()
export class WhatsAppDashboardAccessService {
  constructor(private readonly core: CoreService) {}

  private async binding(
    manager: EntityManager,
    actor: Actor,
    company: string,
    number: string,
    lock = false,
  ) {
    const [match]: DashboardMembership[] = await manager.query(
      `SELECT c.id AS "companyId", c.name AS "companyName", m.employee_id AS "employeeId"
       FROM public.companies c
       JOIN public.company_memberships m ON m.company_id = c.id
       JOIN public.users u ON u.id = m.user_id AND u.role = m.role
       LEFT JOIN public.employees e ON e.company_id = m.company_id AND e.id = m.employee_id
       WHERE c.id = $1 AND c.is_active AND m.user_id = $2 AND m.role = $3 AND m.is_active
         AND u.is_active AND u.auth_version = $4
         AND CASE WHEN m.role = 'ADMIN' THEN u.whatsapp_number = $5
           ELSE e.is_active AND e.whatsapp_number = $5 END
       ${lock ? 'FOR SHARE OF m, u' : ''}`,
      [company, actor.id, actor.role, actor.auth_version, number],
    );
    return match;
  }

  async requireLockedBinding(
    manager: EntityManager,
    scope: WorkScope,
    actor: Actor,
    number: string,
  ): Promise<void> {
    // Organization writes take the company lock before changing member or placement rows.
    const [company] = await manager.query(
      'SELECT id FROM public.companies WHERE id = $1 AND is_active FOR SHARE',
      [scope.companyId],
    );
    if (!company) throw new ForbiddenException('WhatsApp sender unavailable.');
    // Admin account edits lock the user before their memberships.
    const [user] = await manager.query(
      `SELECT id FROM public.users WHERE id = $1 AND role = $2
       AND is_active AND auth_version = $3 FOR SHARE`,
      [actor.id, actor.role, actor.auth_version],
    );
    const binding =
      user &&
      (await this.binding(manager, actor, scope.companyId, number, true));
    if (!binding || binding.employeeId !== scope.employeeId)
      throw new ForbiddenException('WhatsApp sender unavailable.');
    if (scope.employeeId) {
      const [employee] = await manager.query(
        `SELECT id FROM public.employees WHERE company_id = $1 AND id = $2
         AND is_active AND whatsapp_number = $3 FOR SHARE`,
        [scope.companyId, scope.employeeId, number],
      );
      if (!employee)
        throw new ForbiddenException('WhatsApp sender unavailable.');
    }
  }

  // Called only for a sender number obtained from the authenticated Meta webhook.
  // A company-less dashboard command must discover every binding, never select the first.
  async resolve(
    number: string,
  ): Promise<{ actor: Actor; memberships: DashboardMembership[] }> {
    if (typeof number !== 'string' || !/^\+[1-9]\d{1,14}$/.test(number))
      throw new ForbiddenException('WhatsApp sender unavailable.');
    let team: string[];
    try {
      team = (process.env.WHATSAPP_TEAM_USER_IDS ?? '')
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean)
        .map(id);
    } catch {
      throw new ServiceUnavailableException(
        'WhatsApp sender configuration is invalid.',
      );
    }
    return (await this.core.db()).transaction(async (manager) => {
      const actors: Actor[] = await manager.query(
        `SELECT id, role, display_name, email, auth_version FROM public.users
         WHERE is_active AND ((role = 'ADMIN' AND whatsapp_number = $1)
           OR (role IN ('EMPLOYEE', 'SUPERVISOR') AND id = ANY($2::uuid[]))) ORDER BY id`,
        [number, team],
      );
      const matches: { actor: Actor; memberships: DashboardMembership[] }[] =
        [];
      for (const actor of actors) {
        const memberships: DashboardMembership[] = [];
        for (const company of await this.core.membershipIds(manager, actor)) {
          const binding = await this.binding(manager, actor, company, number);
          if (binding) memberships.push(binding);
        }
        if (memberships.length) matches.push({ actor, memberships });
      }
      if (matches.length > 1)
        throw new BadRequestException(
          'WhatsApp sender is ambiguous. Ask an Admin to check the registration.',
        );
      if (!matches[0])
        throw new ForbiddenException('WhatsApp sender unavailable.');
      return matches[0];
    });
  }

  async scoped<T>(
    number: string,
    companyId: string,
    read: (
      manager: EntityManager,
      scope: WorkScope,
      actor: Actor,
    ) => Promise<T>,
  ) {
    const company = id(companyId);
    const identity = await this.resolve(number);
    return this.inCompany(number, company, identity, read);
  }

  async allCompanies<T>(
    number: string,
    read: (
      manager: EntityManager,
      scope: WorkScope,
      actor: Actor,
    ) => Promise<T>,
  ) {
    const identity = await this.resolve(number);
    const result: T[] = [];
    for (const membership of identity.memberships) {
      result.push(
        await this.inCompany(number, membership.companyId, identity, read),
      );
    }
    return result;
  }

  private async inCompany<T>(
    number: string,
    company: string,
    {
      actor,
      memberships,
    }: Awaited<ReturnType<WhatsAppDashboardAccessService['resolve']>>,
    read: (
      manager: EntityManager,
      scope: WorkScope,
      actor: Actor,
    ) => Promise<T>,
  ) {
    if (!memberships.some((m) => m.companyId === company))
      throw new ForbiddenException('Company access unavailable.');
    return this.core.scoped(actor, company, false, async (manager, scope) => {
      // Recheck phone binding as well as CoreService's active user/company/membership checks.
      const binding = await this.binding(manager, actor, company, number);
      if (!binding || binding.employeeId !== scope.employeeId)
        throw new ForbiddenException('WhatsApp sender unavailable.');
      return read(manager, scope, actor);
    });
  }
}
