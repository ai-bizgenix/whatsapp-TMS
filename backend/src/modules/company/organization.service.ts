import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { CoreService, id, text } from '../core/core.service';
import { organizationDepartments } from './organization-placements';

type NamedRecord = { name?: unknown; active?: unknown };
type DepartmentDraft = NamedRecord;

async function unique<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === '23505'
    ) {
      throw new ConflictException(
        'A record with this name or membership already exists.',
      );
    }
    throw error;
  }
}

function activeFlag(value: unknown) {
  if (value === undefined) return true;
  if (typeof value !== 'boolean')
    throw new BadRequestException('Choose an active or inactive status.');
  return value;
}

@Injectable()
export class OrganizationService {
  constructor(private readonly core: CoreService) {}

  private async allowsSubcategories(manager: EntityManager, companyId: string) {
    const [company]: { allows_subcategories: boolean }[] = await manager.query(
      'SELECT allows_subcategories FROM public.companies WHERE id = $1',
      [companyId],
    );
    return company?.allows_subcategories === true;
  }

  async read(auth: string, companyId: string, forTasks = false) {
    const actor = await this.core.actor(auth);
    const ownerBrowsing = actor.role === 'ADMIN' && !forTasks;
    return this.core.scoped(
      actor,
      companyId,
      ownerBrowsing,
      async (manager, scope) => {
        const allowsSubcategories = await this.allowsSubcategories(
          manager,
          scope.companyId,
        );
        const visible =
          actor.role === 'ADMIN' ? null : (scope.supervisorDepartmentIds ?? []);
        const employeeId =
          forTasks && actor.role === 'SUPERVISOR' ? null : scope.employeeId;
        const departmentVisibility =
          '($2::uuid[] IS NULL OR (d.is_active AND (d.id = ANY($2) OR EXISTS (SELECT 1 FROM public.employee_departments p WHERE p.company_id = d.company_id AND p.department_id = d.id AND p.employee_id = $3::uuid))))';
        const parameters = [scope.companyId, visible, employeeId];
        const subcategories = allowsSubcategories
          ? await manager.query(
              `SELECT s.id, s.name, s.code,
           COALESCE(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name, 'active', d.is_active)
             ORDER BY lower(d.name), d.id) FILTER (WHERE d.id IS NOT NULL), '[]'::jsonb) AS departments
         FROM public.subcategories s
         LEFT JOIN public.departments d ON d.company_id = s.company_id AND d.subcategory_id = s.id AND ${departmentVisibility}
         WHERE s.company_id = $1 GROUP BY s.id HAVING $2::uuid[] IS NULL OR count(d.id) > 0 ORDER BY lower(s.name), s.id`,
              parameters,
            )
          : [];
        const uncategorizedDepartments = await manager.query(
          `SELECT d.id, d.name, d.is_active AS active FROM public.departments d
         WHERE d.company_id = $1 AND d.subcategory_id IS NULL AND ${departmentVisibility} ORDER BY lower(d.name), d.id`,
          parameters,
        );
        return { allowsSubcategories, subcategories, uncategorizedDepartments };
      },
      { allowInactiveCompany: ownerBrowsing },
    );
  }

  async saveSubcategory(
    auth: string,
    companyId: string,
    body?: NamedRecord,
    subcategoryId?: string,
  ) {
    const actor = await this.core.actor(auth);
    const name = text(body?.name, 120);
    const subcategory = subcategoryId === undefined ? null : id(subcategoryId);
    return unique(() =>
      this.core.scoped(
        actor,
        companyId,
        true,
        async (manager, scope) => {
          if (!(await this.allowsSubcategories(manager, scope.companyId))) {
            throw new ForbiddenException('This company does not have shops.');
          }
          const [row] = subcategory
            ? await manager.query(
                `WITH changed AS (UPDATE public.subcategories SET name = $3
               WHERE company_id = $1 AND id = $2 RETURNING id, name, code) SELECT * FROM changed`,
                [scope.companyId, subcategory, name],
              )
            : await manager.query(
                'INSERT INTO public.subcategories (company_id, name) VALUES ($1, $2) RETURNING id, name, code',
                [scope.companyId, name],
              );
          if (!row) throw new NotFoundException('Subcategory not found.');
          return row;
        },
        { lockCompany: true },
      ),
    );
  }

  async saveDepartment(
    auth: string,
    companyId: string,
    body?: DepartmentDraft,
    departmentId?: string,
    subcategoryId?: string,
  ) {
    const actor = await this.core.actor(auth);
    const subcategory = subcategoryId === undefined ? null : id(subcategoryId);
    const department =
      departmentId === undefined ? undefined : id(departmentId);
    const name =
      department && body?.name === undefined ? null : text(body?.name, 80);
    const active =
      department && body?.active === undefined
        ? null
        : activeFlag(body?.active);
    return unique(() =>
      this.core.scoped(
        actor,
        companyId,
        true,
        async (manager, scope) => {
          if (subcategory) {
            if (!(await this.allowsSubcategories(manager, scope.companyId))) {
              throw new ForbiddenException('This company does not have shops.');
            }
            const [valid] = await manager.query(
              'SELECT id FROM public.subcategories WHERE company_id = $1 AND id = $2',
              [scope.companyId, subcategory],
            );
            if (!valid) throw new NotFoundException('Subcategory not found.');
          }
          if (department) {
            const [existing] = await manager.query(
              `SELECT id FROM public.departments WHERE company_id = $1 AND id = $2
               AND (subcategory_id IS NULL OR subcategory_id = $3::uuid)`,
              [scope.companyId, department, subcategory],
            );
            if (!existing)
              throw new NotFoundException(
                'Department not found in this shop or site.',
              );
            if (active === false)
              await this.requireUnused(manager, scope.companyId, department);
          }
          const [row] = department
            ? await manager.query(
                `WITH changed AS (UPDATE public.departments SET name = COALESCE($4, name), is_active = COALESCE($5, is_active), updated_at = now(),
                   subcategory_id = COALESCE($3, subcategory_id)
                 WHERE company_id = $1 AND id = $2 RETURNING id, name, is_active AS active) SELECT * FROM changed`,
                [scope.companyId, department, subcategory, name, active],
              )
            : await manager.query(
                `INSERT INTO public.departments (company_id, subcategory_id, name, is_active)
                 VALUES ($1, $2, $3, $4) RETURNING id, name, is_active AS active`,
                [scope.companyId, subcategory, name, active],
              );
          return row;
        },
        { lockCompany: true },
      ),
    );
  }

  private async requireUnused(
    manager: EntityManager,
    companyId: string,
    departmentId: string,
  ) {
    const [row] = await manager.query(
      `SELECT EXISTS (
         SELECT 1 FROM public.departments d
         WHERE d.company_id = $1 AND d.id = $2
           AND (EXISTS (SELECT 1 FROM public.employee_departments p
             WHERE p.company_id = d.company_id AND p.department_id = d.id)
             OR EXISTS (SELECT 1 FROM public.supervisor_departments sd
             WHERE sd.company_id = d.company_id AND sd.department_id = d.id)
           )
       ) AS assigned`,
      [companyId, departmentId],
    );
    if (row.assigned)
      throw new ConflictException(
        'Move employee and Supervisor assignments before deactivating this department.',
      );
  }

  async shareEmployee(
    auth: string,
    sourceCompany: string,
    employeeId: string,
    targetCompany: unknown,
    supervisedDepartmentIds?: unknown,
  ) {
    const actor = await this.core.actor(auth);
    this.core.requireOwner(actor);
    const source = id(sourceCompany);
    const target = id(targetCompany);
    const employee = id(employeeId);
    if (source === target)
      throw new BadRequestException('Choose a different company.');
    const db = await this.core.db();
    return unique(() =>
      db.transaction(async (manager) => {
        const eligible = await this.core.membershipIds(manager, actor);
        if (!eligible.includes(source) || !eligible.includes(target))
          throw new ForbiddenException('You must manage both companies.');
        // Keep the same lock order when two Admins link in opposite directions.
        for (const company of [source, target].sort()) {
          const [authorized] = await manager.query(
            `SELECT c.id FROM public.companies c
           JOIN public.company_memberships m ON m.company_id = c.id
           JOIN public.users u ON u.id = m.user_id AND u.role = m.role
           WHERE c.id = $1 AND c.is_active AND m.user_id = $2 AND m.role = 'ADMIN'
             AND m.is_active AND u.is_active AND u.auth_version = $3 FOR NO KEY UPDATE OF c`,
            [company, actor.id, actor.auth_version],
          );
          if (!authorized)
            throw new ForbiddenException(
              'You must manage both active companies.',
            );
        }
        const [account]: {
          id: string;
          name: string;
          role: 'EMPLOYEE' | 'SUPERVISOR';
        }[] = await manager.query(
          `SELECT u.id, e.name, m.role FROM public.employees e
         JOIN public.company_memberships m ON m.company_id = e.company_id AND m.employee_id = e.id
         JOIN public.users u ON u.id = m.user_id AND u.role = m.role
         WHERE e.company_id = $1 AND e.id = $2 AND e.is_active AND m.is_active AND u.is_active
           AND m.role IN ('EMPLOYEE', 'SUPERVISOR') FOR UPDATE OF m, u`,
          [source, employee],
        );
        if (!account)
          throw new NotFoundException(
            'An active Employee or Supervisor login is required for sharing.',
          );
        const [existing] = await manager.query(
          'SELECT employee_id FROM public.company_memberships WHERE company_id = $1 AND user_id = $2',
          [target, account.id],
        );
        if (existing)
          throw new ConflictException(
            'This account already has a membership in the selected company.',
          );
        const departments =
          supervisedDepartmentIds === undefined
            ? []
            : await organizationDepartments(
                manager,
                target,
                supervisedDepartmentIds,
              );
        if (account.role === 'SUPERVISOR' && !departments.length)
          throw new BadRequestException(
            'Choose at least one department to supervise in the target company.',
          );
        if (account.role === 'EMPLOYEE' && departments.length)
          throw new BadRequestException(
            'Assign supervised departments to Supervisors only.',
          );
        const [created] = await manager.query(
          `INSERT INTO public.employees (company_id, name) VALUES ($1, $2) RETURNING id`,
          [target, account.name],
        );
        await manager.query(
          `INSERT INTO public.company_memberships (company_id, user_id, role, employee_id)
        VALUES ($1, $2, $3, $4)`,
          [target, account.id, account.role, created.id],
        );
        if (departments.length)
          await manager.query(
            `INSERT INTO public.supervisor_departments (company_id, supervisor_user_id, department_id, role)
           SELECT $1::uuid, $2::uuid, department_id, 'SUPERVISOR'
           FROM unnest($3::uuid[]) AS department_id`,
            [target, account.id, departments.map(({ id }) => id)],
          );
        await manager.query(
          'UPDATE public.users SET is_shared_team_account = true WHERE id = $1',
          [account.id],
        );
        return { companyId: target, employeeId: created.id };
      }),
    );
  }
}
