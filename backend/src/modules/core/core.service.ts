import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { DataSource, EntityManager } from 'typeorm';
import { ensureDataSourceInitialized } from '../../database/data-source';
import {
  canUpgradePassword,
  hashPassword,
  issueSessionToken,
  validLoginPassword,
  verifyPassword,
  verifySessionToken,
} from '../auth/credentials';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type Role = 'ADMIN' | 'SUPERVISOR' | 'EMPLOYEE';
export type Actor = {
  id: string;
  role: Role;
  display_name: string;
  email: string;
  auth_version: number;
};
export type WorkScope = {
  companyId: string;
  companyName: string;
  employeeId: string | null;
  employeeName?: string | null;
  supervisorDepartmentIds?: string[];
};
type TeamMembership = {
  companyId: string;
  companyName: string;
  employeeId: string;
  employeeName?: string;
};
type ScopeOptions = {
  allowInactiveCompany?: boolean;
  lockCompany?: boolean;
  includeSupervisorDepartments?: boolean;
};

function isRole(value: unknown): value is Role {
  return value === 'ADMIN' || value === 'SUPERVISOR' || value === 'EMPLOYEE';
}

export function text(value: unknown, max: number, required = true) {
  if (
    typeof value !== 'string' ||
    value.trim().length > max ||
    (required && !value.trim())
  ) {
    throw new BadRequestException(
      'Check the required text fields and length limits.',
    );
  }
  return value.trim();
}
export function id(value: unknown) {
  if (typeof value !== 'string' || !uuid.test(value))
    throw new BadRequestException('Invalid identifier.');
  return value.toLowerCase();
}
export function listPagination(query: { page?: string; perPage?: string }) {
  if (!query.page && !query.perPage) return undefined;
  const size = Number(query.perPage ?? 25);
  const requested = Number(query.page ?? 1);
  if (
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > 100 ||
    !Number.isSafeInteger(requested) ||
    requested < 1
  ) {
    throw new BadRequestException('Invalid pagination.');
  }
  return { page: requested, perPage: size };
}

export function paginateList<T>(
  items: T[],
  pagination: ReturnType<typeof listPagination>,
) {
  if (!pagination) return items;
  const { page: requested, perPage: size } = pagination;
  const page = Math.min(requested, Math.max(1, Math.ceil(items.length / size)));
  return {
    items: items.slice((page - 1) * size, page * size),
    total: items.length,
    page,
    perPage: size,
  };
}

export function listResult<T>(
  items: T[],
  query: { page?: string; perPage?: string },
) {
  return paginateList(items, listPagination(query));
}
const actorFields = 'id, role, display_name, email, auth_version';

@Injectable()
export class CoreService {
  db(): Promise<Pick<DataSource, 'query' | 'transaction'>> {
    return ensureDataSourceInitialized();
  }

  async actor(authorization?: string): Promise<Actor> {
    const claims = verifySessionToken(authorization);
    const db = await this.db();
    const [actor]: Actor[] = await db.query(
      `SELECT ${actorFields} FROM public.users
       WHERE id = $1 AND auth_version = $2 AND is_active
         AND NOT EXISTS (SELECT 1 FROM public.revoked_web_sessions WHERE fingerprint = $3)`,
      [claims.id, claims.version, claims.fingerprint],
    );
    if (!actor || !isRole(actor.role)) throw new UnauthorizedException();
    return actor;
  }

  async taskScheduleActor(userId: string, manager?: EntityManager) {
    const database = manager ?? (await this.db());
    const [actor]: Actor[] = await database.query(
      `SELECT ${actorFields} FROM public.users WHERE id = $1 AND is_active`,
      [id(userId)],
    );
    if (!actor) throw new ForbiddenException('Schedule creator is inactive.');
    this.requireTaskManager(actor);
    return actor;
  }

  requireOwner(actor: Actor): void {
    if (actor.role !== 'ADMIN') throw new ForbiddenException();
  }

  requireTaskManager(actor: Actor): void {
    if (actor.role !== 'ADMIN' && actor.role !== 'SUPERVISOR')
      throw new ForbiddenException();
  }

  async membershipIds(manager: EntityManager, actor: Actor): Promise<string[]> {
    const rows: { company_id: string }[] = await manager.query(
      `SELECT m.company_id FROM public.company_memberships m
       JOIN public.users u ON u.id = m.user_id AND u.role = m.role
       WHERE m.user_id = $1 AND m.role = $2 AND m.is_active
         AND u.is_active AND u.auth_version = $3
       ORDER BY m.company_id`,
      [actor.id, actor.role, actor.auth_version],
    );
    return rows.map((row) => row.company_id);
  }

  async scoped<T>(
    actor: Actor,
    requested: string | undefined,
    ownerOnly: boolean,
    operation: (manager: EntityManager, scope: WorkScope) => Promise<T>,
    options: ScopeOptions = {},
  ) {
    const db = await this.db();
    return db.transaction(async (manager) => {
      const scope = await this.scopeInTransaction(
        manager,
        actor,
        requested,
        ownerOnly,
        options,
      );
      return operation(manager, scope);
    });
  }

  async scopeInTransaction(
    manager: EntityManager,
    actor: Actor,
    requested: string | undefined,
    ownerOnly = false,
    options: ScopeOptions = {},
  ) {
    if (!isRole(actor.role)) throw new UnauthorizedException();
    if (ownerOnly) this.requireOwner(actor);
    const selected = requested === undefined ? undefined : id(requested);
    const eligible = await this.membershipIds(manager, actor);
    const companyId =
      selected ?? (eligible.length === 1 ? eligible[0] : undefined);
    if (!companyId || !eligible.includes(companyId))
      throw new ForbiddenException('Select a company you manage or belong to.');
    const scope = await this.companyScope(
      manager,
      actor,
      companyId,
      ownerOnly,
      options,
    );
    if (!scope) throw new ForbiddenException('Company access is unavailable.');
    if (
      actor.role === 'SUPERVISOR' &&
      options.includeSupervisorDepartments !== false
    ) {
      const rows: { department_id: string }[] = await manager.query(
        `SELECT sd.department_id FROM public.supervisor_departments sd
           JOIN public.departments d ON d.company_id = sd.company_id AND d.id = sd.department_id

           WHERE sd.company_id = $1 AND sd.supervisor_user_id = $2 AND d.is_active`,
        [companyId, actor.id],
      );
      scope.supervisorDepartmentIds = rows.map((row) => row.department_id);
    }
    return scope;
  }

  private async companyScope(
    manager: EntityManager,
    actor: Actor,
    companyId: string,
    ownerOnly: boolean,
    options: ScopeOptions,
  ) {
    const [scope]: WorkScope[] = await manager.query(
      `SELECT c.id AS "companyId", c.name AS "companyName", m.employee_id AS "employeeId",
         CASE WHEN u.is_shared_team_account THEN e.name ELSE u.display_name END AS "employeeName"
         FROM public.companies c JOIN public.company_memberships m ON m.company_id = c.id
         JOIN public.users u ON u.id = m.user_id AND u.role = m.role
         LEFT JOIN public.employees e ON e.company_id = c.id AND e.id = m.employee_id
         WHERE c.id = $1 AND (c.is_active OR $5::boolean)
           AND m.user_id = $2 AND m.is_active AND u.is_active AND u.auth_version = $3
           AND m.role = $4 AND (m.role = 'ADMIN' OR e.is_active)
         ${ownerOnly && options.lockCompany ? 'FOR NO KEY UPDATE OF c' : actor.role === 'SUPERVISOR' ? 'FOR SHARE OF c' : ''}`,
      [
        companyId,
        actor.id,
        actor.auth_version,
        actor.role,
        ownerOnly && options.allowInactiveCompany === true,
      ],
    );
    if (
      !scope ||
      scope.companyId !== companyId ||
      (actor.role === 'ADMIN'
        ? scope.employeeId !== null
        : !uuid.test(scope.employeeId ?? ''))
    )
      return undefined;
    return scope;
  }

  async teamMemberships(actor: Actor): Promise<TeamMembership[]> {
    const db = await this.db();
    return db.transaction(async (manager) => {
      const memberships: TeamMembership[] = [];
      for (const company of await this.membershipIds(manager, actor)) {
        const scope = await this.companyScope(
          manager,
          actor,
          company,
          false,
          {},
        );
        if (scope?.employeeId) {
          memberships.push({
            companyId: scope.companyId,
            companyName: scope.companyName,
            employeeId: scope.employeeId,
            ...(scope.employeeName ? { employeeName: scope.employeeName } : {}),
          });
        }
      }
      return memberships;
    });
  }

  private async profile(actor: Actor, requested?: string) {
    const profile = {
      name: actor.display_name,
      email: actor.email,
      roles: [actor.role],
    };
    if (actor.role !== 'ADMIN') {
      const selected = requested === undefined ? undefined : id(requested);
      const memberships = await this.teamMemberships(actor);
      if (!memberships.length) throw new UnauthorizedException();
      const active = selected
        ? memberships.find(({ companyId }) => companyId === selected)
        : memberships[0];
      if (!active)
        throw new ForbiddenException('Select a company you belong to.');
      return {
        id: active.employeeId,
        ...profile,
        name: active.employeeName ?? profile.name,
        companyName: active.companyName,
        companyId: active.companyId,
        memberships: memberships.map(
          ({ companyId, companyName, employeeId }) => ({
            companyId,
            companyName,
            employeeId,
          }),
        ),
      };
    }
    return { id: actor.id, ...profile };
  }

  async login(email: unknown, password: unknown) {
    const address =
      typeof email === 'string' && email.length <= 254
        ? email.trim().toLowerCase()
        : '';
    if (
      address.includes('\0') ||
      !/^[^\s@]+@[^\s@]+$/.test(address) ||
      !validLoginPassword(password)
    ) {
      throw new UnauthorizedException('Invalid email or password.');
    }
    const db = await this.db();
    const [actor]: (Actor & { password_hash: string })[] = await db.query(
      `SELECT ${actorFields}, password_hash FROM public.users WHERE email = $1 AND is_active`,
      [address],
    );
    if (
      !(await verifyPassword(password, actor?.password_hash)) ||
      !actor ||
      !isRole(actor.role)
    )
      throw new UnauthorizedException('Invalid email or password.');
    const profile = await this.profile(actor);
    if (canUpgradePassword(password, actor.password_hash)) {
      const upgraded = await hashPassword(password);
      const rows = await db.query(
        `WITH upgraded AS (
          UPDATE public.users SET password_hash = $2, updated_at = now()
          WHERE id = $1 AND password_hash = $3 AND auth_version = $4 AND is_active
          RETURNING id
        ) SELECT id FROM upgraded`,
        [actor.id, upgraded, actor.password_hash, actor.auth_version],
      );
      if (!rows.length) throw new UnauthorizedException('Sign in again.');
    }
    return {
      message: 'Login successful',
      data: {
        access_token: issueSessionToken(actor.id, actor.auth_version),
        ...profile,
      },
    };
  }

  async getSession(authorization?: string, company?: string) {
    return this.profile(await this.actor(authorization), company);
  }

  async logout(authorization?: string): Promise<void> {
    const claims = verifySessionToken(authorization);
    const db = await this.db();
    await db.query(
      `WITH expired AS (
         DELETE FROM public.revoked_web_sessions WHERE expires_at <= now()
       )
       INSERT INTO public.revoked_web_sessions (fingerprint, expires_at)
       SELECT $3, $4 FROM public.users
       WHERE id = $1 AND auth_version = $2 AND is_active AND $4::timestamptz > now()
       ON CONFLICT (fingerprint) DO NOTHING`,
      [claims.id, claims.version, claims.fingerprint, claims.expiresAt],
    );
  }

  async changePassword(
    authorization: string | undefined,
    body: { currentPassword?: unknown; newPassword?: unknown },
  ) {
    const actor = await this.actor(authorization);
    await this.profile(actor);
    const db = await this.db();
    return db.transaction(async (manager) => {
      const [row] = await manager.query(
        'SELECT password_hash FROM public.users WHERE id = $1 AND auth_version = $2 AND is_active FOR UPDATE',
        [actor.id, actor.auth_version],
      );
      if (!row) throw new UnauthorizedException();
      if (!(await verifyPassword(body?.currentPassword, row.password_hash)))
        throw new BadRequestException('Current password is incorrect.');
      const passwordHash = await hashPassword(body.newPassword);
      await manager.query(
        'UPDATE public.users SET password_hash = $2, auth_version = auth_version + 1, updated_at = now() WHERE id = $1',
        [actor.id, passwordHash],
      );
      return { success: true };
    });
  }

  async getHealth() {
    try {
      const db = await this.db();
      await db.query(
        `SELECT u.id, r.fingerprint
         FROM public.users u CROSS JOIN public.revoked_web_sessions r
         LIMIT 0`,
      );
      return { status: 'ok' };
    } catch {
      throw new ServiceUnavailableException('Database is unavailable.');
    }
  }
  getMeta() {
    return {
      roles: ['ADMIN', 'SUPERVISOR', 'EMPLOYEE'],
      taskTypes: ['SIMPLE'],
    };
  }
}
