import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  CoreService,
  id,
  type Actor,
  type WorkScope,
} from '../core/core.service';
import {
  databasePage,
  readPagination,
  type PageQuery,
} from '../core/database-page';
import { TaskService } from '../task/task.service';
import { temporaryEmployeeTaskProgress } from '../task/task-temporary-history';
import {
  temporaryEmployeeDraft,
  temporaryEmployeeListStatus,
  temporaryEmployeeNameUpdate,
  type TemporaryEmployeeListQuery,
} from './temporary-employees.dto';

export type TemporaryEmployee = {
  id: string;
  name: string;
  companyId: string;
  departmentId: string;
  createdByUserId: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  archivedAt: Date | null;
  archivedByUserId: string | null;
  companyName?: string;
  departmentName?: string;
  creatorName?: string;
};

const employeeFields = `id, name, company_id AS "companyId",
  department_id AS "departmentId", created_by_user_id AS "createdByUserId",
  is_active AS "isActive", created_at AS "createdAt", updated_at AS "updatedAt",
  archived_at AS "archivedAt", archived_by_user_id AS "archivedByUserId"`;

const directoryFields = `${employeeFields},
  (SELECT name FROM public.companies c WHERE c.id = temporary_employees.company_id) AS "companyName",
  (SELECT name FROM public.departments d WHERE d.company_id = temporary_employees.company_id
     AND d.id = temporary_employees.department_id) AS "departmentName",
  (SELECT u.display_name FROM public.users u WHERE u.id = temporary_employees.created_by_user_id) AS "creatorName"`;

const directoryScope = `company_id = $1
  AND ($2::uuid[] IS NULL OR department_id = ANY($2))`;

function directoryParameters(actor: Actor, scope: WorkScope) {
  return [
    scope.companyId,
    actor.role === 'SUPERVISOR' ? (scope.supervisorDepartmentIds ?? []) : null,
  ];
}

function requireEmployee(employee?: TemporaryEmployee) {
  if (!employee) throw new NotFoundException('Temporary employee not found.');
  return employee;
}

@Injectable()
export class TemporaryEmployeesService {
  constructor(
    private readonly core: CoreService,
    private readonly tasks: TaskService,
  ) {}

  async create(auth: string, company: string | undefined, body: unknown) {
    const actor = await this.core.actor(auth);
    this.core.requireTaskManager(actor);
    const draft = temporaryEmployeeDraft(body);
    if (
      company !== undefined &&
      draft.companyId &&
      id(company) !== draft.companyId
    ) {
      throw new ForbiddenException('Choose a single authorized company.');
    }
    return this.core.scoped(
      actor,
      company ?? draft.companyId,
      false,
      async (manager, scope) => {
        const authorized = scope.supervisorDepartmentIds ?? [];
        const department =
          draft.departmentId ??
          (actor.role === 'SUPERVISOR' && authorized.length === 1
            ? authorized[0]
            : undefined);
        if (actor.role === 'SUPERVISOR' && !authorized.length) {
          throw new ForbiddenException(
            'You do not supervise a department in this company.',
          );
        }
        if (!department) throw new BadRequestException('Choose a department.');
        if (actor.role === 'SUPERVISOR' && !authorized.includes(department)) {
          throw new ForbiddenException('Choose a department you supervise.');
        }
        const [available]: { id: string }[] = await manager.query(
          `SELECT id FROM public.departments
           WHERE company_id = $1 AND id = $2 AND is_active FOR SHARE`,
          [scope.companyId, department],
        );
        if (!available)
          throw new NotFoundException('Active department not found.');
        const [employee]: TemporaryEmployee[] = await manager.query(
          `INSERT INTO public.temporary_employees (company_id, department_id, name, created_by_user_id)
           VALUES ($1, $2, $3, $4) RETURNING ${employeeFields}`,
          [scope.companyId, department, draft.name, actor.id],
        );
        return employee;
      },
    );
  }

  list(
    auth: string,
    company: string | undefined,
    query: TemporaryEmployeeListQuery,
  ) {
    return this.scoped(auth, company, async (manager, scope, actor) => {
      const isActive = temporaryEmployeeListStatus(query.status);
      const department =
        query.departmentId === undefined ? null : id(query.departmentId);
      const pagination = readPagination(query);
      const sql = `SELECT ${directoryFields} FROM public.temporary_employees
        WHERE ${directoryScope}
          AND ($3::boolean IS NULL OR is_active = $3)
          AND ($4::uuid IS NULL OR department_id = $4)`;
      const parameters = [
        ...directoryParameters(actor, scope),
        isActive,
        department,
      ];
      if (pagination) {
        return databasePage<TemporaryEmployee>(
          manager,
          sql,
          parameters,
          'lower(name), id',
          pagination,
        );
      }
      const rows: TemporaryEmployee[] = await manager.query(
        sql + ' ORDER BY lower(name), id',
        parameters,
      );
      return rows;
    });
  }

  get(auth: string, company: string | undefined, employeeId: string) {
    return this.scoped(auth, company, (manager, scope, actor) =>
      this.read(manager, [
        ...directoryParameters(actor, scope),
        id(employeeId),
      ]),
    );
  }

  update(
    auth: string,
    company: string | undefined,
    employeeId: string,
    body: unknown,
  ) {
    return this.scoped(auth, company, async (manager, scope, actor) => {
      const name = temporaryEmployeeNameUpdate(body);
      const [employee]: TemporaryEmployee[] = await manager.query(
        `WITH changed AS (
           UPDATE public.temporary_employees SET name = $4, updated_at = now()
           WHERE ${directoryScope} AND id = $3 RETURNING ${employeeFields}
         ) SELECT * FROM changed`,
        [...directoryParameters(actor, scope), id(employeeId), name],
      );
      return requireEmployee(employee);
    });
  }

  setActive(
    auth: string,
    company: string | undefined,
    employeeId: string,
    isActive: boolean,
  ) {
    return this.scoped(auth, company, async (manager, scope, actor) => {
      const parameters = [...directoryParameters(actor, scope), id(employeeId)];
      const employee = await this.read(manager, parameters, true);
      if (employee.isActive === isActive) return employee;
      const [changed]: TemporaryEmployee[] = await manager.query(
        `WITH changed AS (
           UPDATE public.temporary_employees
           SET is_active = $4, archived_at = CASE WHEN $4 THEN NULL ELSE now() END,
               archived_by_user_id = CASE WHEN $4 THEN NULL ELSE $5::uuid END,
               updated_at = now()
           WHERE ${directoryScope} AND id = $3 RETURNING ${employeeFields}
         ) SELECT * FROM changed`,
        [...parameters, isActive, actor.id],
      );
      return requireEmployee(changed);
    });
  }

  taskHistory(
    auth: string,
    company: string | undefined,
    employeeId: string,
    query: PageQuery,
  ) {
    return this.scoped(auth, company, async (manager, scope, actor) => {
      const temporaryId = id(employeeId);
      await this.read(manager, [
        ...directoryParameters(actor, scope),
        temporaryId,
      ]);
      return this.tasks.readTemporaryEmployeeTasks(
        manager,
        scope,
        temporaryId,
        query,
      );
    });
  }

  taskProgress(
    auth: string,
    company: string | undefined,
    employeeId: string,
    taskId: string,
    query: PageQuery,
  ) {
    return this.scoped(auth, company, async (manager, scope, actor) => {
      const temporaryId = id(employeeId);
      await this.read(manager, [
        ...directoryParameters(actor, scope),
        temporaryId,
      ]);
      return temporaryEmployeeTaskProgress(
        manager,
        scope,
        temporaryId,
        id(taskId),
        query,
      );
    });
  }

  private async scoped<T>(
    auth: string,
    company: string | undefined,
    operation: (
      manager: EntityManager,
      scope: WorkScope,
      actor: Actor,
    ) => Promise<T>,
  ) {
    const actor = await this.core.actor(auth);
    this.core.requireTaskManager(actor);
    return this.core.scoped(actor, company, false, (manager, scope) =>
      operation(manager, scope, actor),
    );
  }

  private async read(
    manager: EntityManager,
    parameters: unknown[],
    forUpdate = false,
  ) {
    const [employee]: TemporaryEmployee[] = await manager.query(
      `SELECT ${forUpdate ? employeeFields : directoryFields} FROM public.temporary_employees
       WHERE ${directoryScope} AND id = $3 ${forUpdate ? 'FOR UPDATE' : ''}`,
      parameters,
    );
    return requireEmployee(employee);
  }
}
