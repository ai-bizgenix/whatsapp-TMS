import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CoreService, id, text, type WorkScope } from '../core/core.service';
import { supervisedEmployee } from '../core/supervisor-scope';
import { databasePage, readPagination } from '../core/database-page';
import { hashPassword } from '../auth/credentials';
import {
  organizationDepartments,
  replaceEmployeePlacements,
} from '../company/organization-placements';

type Draft = {
  name?: unknown;
  phone?: unknown;
  email?: unknown;
  loginEmail?: unknown;
  loginEnabled?: unknown;
  password?: unknown;
  department?: unknown;
  active?: unknown;
  roles?: unknown;
  supervisorDepartments?: unknown;
  organizationDepartmentIds?: unknown;
  supervisorOrganizationDepartmentIds?: unknown;
};
type Filter = {
  page?: string;
  perPage?: string;
  search?: string;
  departmentId?: string;
};
@Injectable()
export class EmployeeService {
  constructor(private readonly core: CoreService) {}

  private readQuery(
    scope: WorkScope,
    employeeId: string | null,
    search = '',
    departmentId?: string,
  ) {
    const departments = scope.supervisorDepartmentIds;
    const sql = `SELECT e.id, e.name, ${departments ? "''" : "COALESCE(e.whatsapp_number, '')"} AS phone, e.is_active AS active,
        ${departments ? 'NULL::boolean' : '(e.whatsapp_verified_at IS NOT NULL)'} AS "whatsappVerified",
        ARRAY[COALESCE(m.role::text, 'EMPLOYEE')] AS roles, e.company_id AS "companyId", c.name AS "companyName", COALESCE(roster.department, '') AS department,
        ${departments ? "'' AS email, '' AS \"loginEmail\", false" : "COALESCE(u.email, '') AS email, COALESCE(u.email, '') AS \"loginEmail\", COALESCE(m.is_active AND u.is_active, false)"} AS "hasLoginAccess",
        COALESCE(roster.assignments, '[]'::jsonb) AS "organizationAssignments"
        ${
          departments
            ? ''
            : `, ARRAY(
          SELECT managed.name FROM public.supervisor_departments sd
          JOIN public.departments managed ON managed.company_id = sd.company_id AND managed.id = sd.department_id
          WHERE sd.company_id = e.company_id AND sd.supervisor_user_id = m.user_id
          ORDER BY managed.name
        ) AS "supervisorDepartments", ARRAY(
          SELECT sd.department_id FROM public.supervisor_departments sd
          WHERE sd.company_id = e.company_id AND sd.supervisor_user_id = m.user_id
          ORDER BY sd.department_id
        ) AS "supervisedDepartmentIds", COALESCE(u.is_shared_team_account, false) AS "sharedAccount"`
        }
      FROM public.employees e JOIN public.companies c ON c.id = e.company_id
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object('departmentId', p.department_id, 'subcategoryName', sub.name, 'departmentName', ld.name, 'active', ld.is_active)
          ORDER BY sub.name, ld.name, p.department_id) AS assignments,
          CASE WHEN count(*) = 1 THEN min(ld.name) END AS department
        FROM public.employee_departments p

        JOIN public.departments ld ON ld.company_id = p.company_id AND ld.id = p.department_id
        LEFT JOIN public.subcategories sub ON sub.company_id = ld.company_id AND sub.id = ld.subcategory_id
        WHERE p.company_id = e.company_id AND p.employee_id = e.id ${departments ? 'AND p.department_id = ANY($4::uuid[])' : ''}
      ) roster ON TRUE
      LEFT JOIN public.company_memberships m ON m.company_id = e.company_id AND m.employee_id = e.id
      LEFT JOIN public.users u ON u.id = m.user_id
      WHERE e.company_id = $1 AND ($2::uuid IS NULL OR e.id = $2)
        AND ($3 = '' OR strpos(${departments ? 'lower(e.name)' : "lower(concat_ws(' ', e.name, e.whatsapp_number, u.email))"}, lower($3)) > 0)
        ${departments ? 'AND ' + supervisedEmployee('e', '$4') : ''}
        ${
          departmentId
            ? `AND EXISTS (SELECT 1 FROM public.employee_departments p
          WHERE p.company_id = e.company_id AND p.employee_id = e.id AND p.department_id = $${departments ? 5 : 4}
            ${departments ? 'AND p.department_id = ANY($4::uuid[])' : ''})`
            : ''
        }`;
    const parameters = [
      scope.companyId,
      employeeId,
      search.slice(0, 254),
      ...(departments ? [departments] : []),
      ...(departmentId ? [departmentId] : []),
    ];
    return { sql, parameters };
  }

  async list(
    auth: string,
    company: string,
    query: Filter,
    employeeId?: string,
  ) {
    const actor = await this.core.actor(auth);
    this.core.requireTaskManager(actor);
    return this.core.scoped(actor, company, false, async (manager, scope) => {
      const pagination = employeeId ? undefined : readPagination(query);
      if (
        query.search !== undefined &&
        (typeof query.search !== 'string' || query.search.includes('\u0000'))
      ) {
        throw new BadRequestException('search must be a single text value.');
      }
      const { sql, parameters } = this.readQuery(
        scope,
        employeeId ? id(employeeId) : null,
        query.search,
        query.departmentId === undefined ? undefined : id(query.departmentId),
      );
      if (pagination)
        return databasePage(
          manager,
          sql,
          parameters,
          'lower(name), id',
          pagination,
        );
      const rows = await manager.query(
        sql + ' ORDER BY lower(e.name), e.id',
        parameters,
      );
      if (employeeId) {
        if (!rows.length) throw new NotFoundException('Employee not found.');
        return rows[0];
      }
      return rows;
    });
  }

  async save(auth: string, company: string, body: Draft, employeeId?: string) {
    const actor = await this.core.actor(auth);
    this.core.requireOwner(actor);
    if (
      body?.roles !== undefined &&
      (!Array.isArray(body.roles) ||
        body.roles.length !== 1 ||
        (body.roles[0] !== 'EMPLOYEE' && body.roles[0] !== 'SUPERVISOR'))
    )
      throw new BadRequestException('Choose the Employee or Supervisor role.');
    const requestedRole = (
      body?.roles as ['EMPLOYEE' | 'SUPERVISOR'] | undefined
    )?.[0];
    if (
      body?.supervisorDepartments !== undefined &&
      (!Array.isArray(body.supervisorDepartments) ||
        body.supervisorDepartments.length > 100)
    )
      throw new BadRequestException('Choose valid supervisor departments.');
    const departmentNames = (
      body?.supervisorDepartments as unknown[] | undefined
    )?.map((name) => text(name, 80));
    const name = text(body?.name, 120);
    const phone = body.phone
      ? text(body.phone, 32).replace(/[\s()-]/g, '')
      : null;
    if (phone && !/^\+[1-9]\d{1,14}$/.test(phone))
      throw new BadRequestException(
        'Enter the WhatsApp number with its international country code.',
      );
    if (typeof body.loginEnabled !== 'boolean')
      throw new BadRequestException('Choose whether login is enabled.');
    if (body.active !== undefined && typeof body.active !== 'boolean')
      throw new BadRequestException('Invalid employee status.');
    const loginEnabled = body.loginEnabled;
    const email = loginEnabled
      ? text(body.loginEmail ?? body.email, 254).toLowerCase()
      : null;
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      throw new BadRequestException('Enter a valid login email.');
    const verifier =
      loginEnabled && body.password ? await hashPassword(body.password) : null;
    const department = body.department ? text(body.department, 80) : null;
    try {
      return await this.core.scoped(
        actor,
        company,
        true,
        async (manager, scope) => {
          const companyId = scope.companyId;
          let placements =
            body.organizationDepartmentIds === undefined
              ? undefined
              : await organizationDepartments(
                  manager,
                  companyId,
                  body.organizationDepartmentIds,
                );
          const departmentScopes =
            body.supervisorOrganizationDepartmentIds === undefined
              ? undefined
              : await organizationDepartments(
                  manager,
                  companyId,
                  body.supervisorOrganizationDepartmentIds,
                );
          if (department && placements === undefined) {
            const rows: {
              id: string;
              current: boolean;
              uncategorized: boolean;
            }[] = await manager.query(
              `SELECT d.id, d.subcategory_id IS NULL AS uncategorized,
                p.employee_id IS NOT NULL AS current
                FROM public.departments d LEFT JOIN public.employee_departments p
                  ON p.company_id = d.company_id AND p.department_id = d.id AND p.employee_id = $3
            WHERE d.company_id = $1 AND lower(btrim(d.name)) = lower($2)
              AND (d.is_active OR p.employee_id IS NOT NULL)
            FOR SHARE OF d`,
              [companyId, department, employeeId ? id(employeeId) : null],
            );
            const current = rows.filter((candidate) => candidate.current);
            const row =
              current.length === 1
                ? current[0]
                : current.length
                  ? undefined
                  : (rows.find((candidate) => candidate.uncategorized) ??
                    (rows.length === 1 ? rows[0] : undefined));
            if (!row)
              throw new BadRequestException(
                'Choose an active department in this company.',
              );
            const existing: { id: string }[] = await manager.query(
              `SELECT department_id AS id
                 FROM public.employee_departments WHERE company_id = $1 AND employee_id = $2`,
              [companyId, employeeId ? id(employeeId) : null],
            );
            if (!existing.some((placement) => placement.id === row.id)) {
              if (existing.length > 1)
                throw new BadRequestException(
                  'Choose departments by ID when updating multiple assignments.',
                );
              placements = [{ id: row.id }];
            }
          }
          let employee: string;
          if (employeeId) {
            employee = id(employeeId);
            const [existing] = await manager.query(
              'SELECT id FROM public.employees WHERE company_id = $1 AND id = $2 FOR UPDATE',
              [companyId, employee],
            );
            if (!existing) throw new NotFoundException('Employee not found.');
            await manager.query(
              `UPDATE public.employees SET name = $3, whatsapp_number = $4::varchar, is_active = COALESCE($5, is_active),
             whatsapp_verified_at = CASE WHEN whatsapp_number IS DISTINCT FROM $4::varchar THEN NULL ELSE whatsapp_verified_at END, updated_at = now()
             WHERE company_id = $1 AND id = $2`,
              [companyId, employee, name, phone, body.active ?? null],
            );
          } else {
            const [row] = await manager.query(
              'INSERT INTO public.employees (company_id, name, whatsapp_number, is_active) VALUES ($1, $2, $3, $4) RETURNING id',
              [companyId, name, phone, body.active ?? true],
            );
            employee = row.id;
          }
          const [membership]: {
            user_id: string;
            role: 'EMPLOYEE' | 'SUPERVISOR';
            shared: boolean;
            email: string;
          }[] = await manager.query(
            `SELECT m.user_id, m.role, u.email, u.is_shared_team_account AS shared
             FROM public.company_memberships m JOIN public.users u ON u.id = m.user_id
             WHERE m.company_id = $1 AND m.employee_id = $2 FOR UPDATE OF m, u`,
            [companyId, employee],
          );
          const role = requestedRole ?? membership?.role ?? 'EMPLOYEE';
          const changingRole = !!membership && membership.role !== role;
          if (
            membership?.shared &&
            (changingRole || verifier || (email && email !== membership.email))
          ) {
            throw new BadRequestException(
              'A shared account’s role, login email and password cannot be changed from a company employee record.',
            );
          }
          if (
            role === 'SUPERVISOR' &&
            !loginEnabled &&
            membership?.role !== 'SUPERVISOR'
          )
            throw new BadRequestException(
              'Enable login when setting up a Supervisor.',
            );
          if (
            role === 'EMPLOYEE' &&
            (departmentNames?.length || departmentScopes?.length)
          )
            throw new BadRequestException(
              'Assign supervised departments to Supervisors only.',
            );
          let managedDepartmentIds: string[] | undefined;
          if (
            role === 'SUPERVISOR' &&
            (departmentNames !== undefined ||
              departmentScopes !== undefined ||
              membership?.role !== 'SUPERVISOR')
          ) {
            const previous: {
              department_id: string;
            }[] =
              membership?.role === 'SUPERVISOR'
                ? await manager.query(
                    `SELECT sd.department_id FROM public.supervisor_departments sd
                     WHERE sd.company_id = $1 AND sd.supervisor_user_id = $2`,
                    [companyId, membership.user_id],
                  )
                : [];
            const previousIds = new Set(
              previous.map(({ department_id }) => department_id),
            );
            const names = [
              ...new Set(departmentNames?.map((name) => name.toLowerCase())),
            ];
            const rows: { id: string }[] =
              departmentNames === undefined
                ? (departmentScopes ??
                  previous.map(({ department_id }) => ({ id: department_id })))
                : names.length
                  ? await manager.query(
                      `WITH ranked AS (
                         SELECT id, lower(btrim(name)) AS name,
                           dense_rank() OVER (PARTITION BY lower(btrim(name))
                             ORDER BY (id = ANY($3::uuid[])) DESC, (subcategory_id IS NULL) DESC) AS rank
                         FROM public.departments WHERE company_id = $1
                           AND lower(btrim(name)) = ANY($2::text[])
                           AND (is_active OR id = ANY($3::uuid[]))
                       ), unambiguous AS (
                         SELECT name FROM ranked WHERE rank = 1 GROUP BY name HAVING count(*) = 1
                       )
                       SELECT ranked.id FROM ranked JOIN unambiguous USING (name) WHERE rank = 1`,
                      [companyId, names, [...previousIds]],
                    )
                  : [];
            if (departmentNames !== undefined && rows.length !== names.length)
              throw new BadRequestException(
                'Choose active departments in this company.',
              );
            const wanted = [
              ...new Set(
                [...rows, ...(departmentScopes ?? [])].map(({ id }) => id),
              ),
            ];
            if (!wanted.length)
              throw new BadRequestException(
                'Choose at least one supervised department.',
              );
            if (
              wanted.length !== previousIds.size ||
              wanted.some((department) => !previousIds.has(department))
            ) {
              managedDepartmentIds = wanted;
            }
          }
          let userId = membership?.user_id;
          if (loginEnabled && !membership) {
            if (!verifier)
              throw new BadRequestException(
                'Enter a password to enable login.',
              );
            const [user] = await manager.query(
              'INSERT INTO public.users (email, display_name, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id',
              [email, name, verifier, role],
            );
            userId = user.id;
            await manager.query(
              'INSERT INTO public.company_memberships (company_id, user_id, role, employee_id) VALUES ($1, $2, $3, $4)',
              [companyId, user.id, role, employee],
            );
          } else if (membership) {
            if (changingRole) {
              if (membership.role === 'SUPERVISOR')
                await manager.query(
                  'DELETE FROM public.supervisor_departments WHERE company_id = $1 AND supervisor_user_id = $2',
                  [companyId, userId],
                );
              await manager.query(
                'SET CONSTRAINTS public.fk_memberships_user_role DEFERRED',
              );
            }
            if (!membership.shared)
              await manager.query(
                `UPDATE public.users SET display_name = $2, email = COALESCE($3, email), password_hash = COALESCE($4, password_hash),
            auth_version = auth_version + CASE WHEN $4::text IS NOT NULL OR email IS DISTINCT FROM COALESCE($3, email)
              OR NOT $5 OR role <> $6 OR $7::boolean IS FALSE OR $8::boolean THEN 1 ELSE 0 END,
            role = $6, updated_at = now()
            WHERE id = $1 AND role <> 'ADMIN'`,
                [
                  userId,
                  name,
                  email,
                  verifier,
                  loginEnabled,
                  role,
                  body.active ?? null,
                  managedDepartmentIds !== undefined,
                ],
              );
            await manager.query(
              'UPDATE public.company_memberships SET is_active = $3, role = $4, updated_at = now() WHERE company_id = $1 AND user_id = $2',
              [companyId, userId, loginEnabled, role],
            );
          }
          if (managedDepartmentIds) {
            await manager.query(
              'DELETE FROM public.supervisor_departments WHERE company_id = $1 AND supervisor_user_id = $2',
              [companyId, userId],
            );
            await manager.query(
              `INSERT INTO public.supervisor_departments (company_id, supervisor_user_id, department_id, role)
               SELECT $1::uuid, $2::uuid, department, 'SUPERVISOR'
               FROM unnest($3::uuid[]) AS department`,
              [companyId, userId, managedDepartmentIds],
            );
          }
          if (placements !== undefined)
            await replaceEmployeePlacements(
              manager,
              companyId,
              employee,
              placements,
            );
          const { sql, parameters } = this.readQuery(scope, employee);
          return (await manager.query(sql, parameters))[0];
        },
        { lockCompany: true },
      );
    } catch (error) {
      if (
        typeof error === 'object' &&
        error &&
        'code' in error &&
        error.code === '23505'
      )
        throw new ConflictException(
          'This login email or WhatsApp number is already in use.',
        );
      throw error;
    }
  }
}
