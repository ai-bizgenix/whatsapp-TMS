import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { QueryFailedError, type EntityManager } from 'typeorm';
import {
  CoreService,
  id,
  type Actor,
  type WorkScope,
} from '../core/core.service';
import {
  kolkataDate,
  nextCalendarDate,
  nextRepeatDate,
  parseTaskRepeat,
  repeatDueDate,
  type TaskRepeat,
} from './task-recurrence-dates';
import { TaskService } from './task.service';
import { requireTaskBody } from './task-validation';

type TaskDraft = Parameters<TaskService['createInCompany']>[3];
type RecurrenceCreation = Parameters<TaskService['create']>[2] & {
  repeat?: unknown;
  requestId?: unknown;
};
type StoredRecurrence = {
  id: string;
  companyId: string;
  createdByUserId: string;
  title: string;
  description: string;
  departmentId: string | null;
  shopId: string | null;
  assignedEmployeeIds: string[];
  temporaryEmployeeIds: string[];
  targetQuantity: number | null;
  quantityUnit: string | null;
  isImportant: boolean;
  repeat: TaskRepeat;
  isActive: boolean;
  nextExecutionDate: string | null;
};
type Recurrence = StoredRecurrence & {
  assignees: { id: string; name: string; temporary: boolean }[];
};
type DueSchedule = Pick<
  StoredRecurrence,
  'id' | 'companyId' | 'createdByUserId'
> & { scheduledDate: string };

const fields = `r.id, r.company_id AS "companyId", r.created_by_user_id AS "createdByUserId",
  r.title, r.description, r.department_id AS "departmentId", r.shop_id AS "shopId",
  r.assigned_employee_ids AS "assignedEmployeeIds", r.temporary_employee_ids AS "temporaryEmployeeIds",
  r.target_quantity::double precision AS "targetQuantity", r.quantity_unit AS "quantityUnit",
  r.is_important AS "isImportant", r.is_active AS "isActive",
  to_char(r.next_execution_date, 'YYYY-MM-DD') AS "nextExecutionDate",
  jsonb_build_object(
    'frequency', r.frequency, 'weekdays', r.weekdays, 'monthDays', r.month_days,
    'monthDay', CASE WHEN cardinality(r.month_days) = 1 THEN r.month_days[1] END,
    'missingDatePolicy', r.missing_date_policy, 'startDate', to_char(r.start_date, 'YYYY-MM-DD'),
    'endDate', to_char(r.end_date, 'YYYY-MM-DD'), 'dueAfterDays', r.due_after_days,
    'dueTime', left(r.due_time::text, 5)
  ) AS repeat`;

const assigneeFields = `COALESCE((
  SELECT jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'temporary', a.temporary)
    ORDER BY a.temporary, lower(a.name), a.id)
  FROM (
    SELECT e.id, e.name, false AS temporary FROM public.employees e
    WHERE e.company_id = r.company_id AND e.id = ANY(r.assigned_employee_ids)
    UNION ALL
    SELECT e.id, e.name, true AS temporary FROM public.temporary_employees e
    WHERE e.company_id = r.company_id AND e.id = ANY(r.temporary_employee_ids)
  ) a
), '[]'::jsonb) AS assignees`;

const scopeFilter = `r.company_id = $1 AND ($2::uuid IS NULL OR (
  r.created_by_user_id = $2 AND r.department_id = ANY($3::uuid[])
))`;

const draftColumns = `title, description, department_id, shop_id, assigned_employee_ids,
  temporary_employee_ids, target_quantity, quantity_unit, is_important,
  frequency, weekdays, month_days, missing_date_policy, start_date, end_date,
  due_after_days, due_time, next_execution_date`;
const draftParameters = `$4, $5, $6, $7, $8, $9, $10, $11, $12,
  $13, $14, $15, $16, $17, $18, $19, $20, $21`;
const dueBatchSize = 25;

function scopeArguments(actor: Actor, scope: WorkScope) {
  return [
    scope.companyId,
    actor.role === 'SUPERVISOR' ? actor.id : null,
    scope.supervisorDepartmentIds ?? [],
  ];
}

function recurrenceDraft(value: unknown) {
  requireTaskBody(value);
  const draft = value as RecurrenceCreation;
  if (draft.items !== undefined)
    throw new BadRequestException('Assign one task at a time when it repeats.');
  if (draft.dueDate != null)
    throw new BadRequestException('Set the due date in the repeat schedule.');
  return draft;
}

function sameTiming(previous: TaskRepeat, next: TaskRepeat) {
  return (
    previous.frequency === next.frequency &&
    previous.weekdays.join(',') === next.weekdays.join(',') &&
    previous.monthDays.join(',') === next.monthDays.join(',') &&
    previous.missingDatePolicy === next.missingDatePolicy &&
    previous.startDate === next.startDate &&
    previous.endDate === next.endDate
  );
}

@Injectable()
export class TaskRecurrenceService {
  private readonly logger = new Logger(TaskRecurrenceService.name);
  private dueCursor: string | null = null;

  constructor(
    private readonly core: CoreService,
    private readonly tasks: TaskService,
  ) {}

  async create(
    authorization: string,
    company: string,
    body: RecurrenceCreation,
  ) {
    return this.scoped(
      authorization,
      company,
      async (manager, actor, scope) => {
        const draft = recurrenceDraft(body);
        const requestId =
          draft.requestId === undefined ? null : id(draft.requestId);
        if (requestId !== null) {
          const prior = await this.read(
            manager,
            actor,
            scope,
            requestId,
            'request',
          );
          if (prior) return prior;
        }
        const today = kolkataDate();
        const repeat = parseTaskRepeat(draft.repeat, today);
        if (repeat.startDate < today)
          throw new BadRequestException(
            'Choose today or a future repeat start date.',
          );
        const nextDate = nextRepeatDate(repeat, repeat.startDate);
        if (nextDate === null)
          throw new BadRequestException(
            'The repeat schedule has no dates in this range.',
          );
        const values = await this.draftValues(
          manager,
          actor,
          scope,
          draft,
          repeat,
          nextDate,
        );
        const [created] = await manager.query<{ id: string }[]>(
          `INSERT INTO public.task_recurrences (company_id, created_by_user_id, request_id, ${draftColumns})
         VALUES ($1, $2, $3, ${draftParameters})
         ON CONFLICT (company_id, created_by_user_id, request_id) WHERE request_id IS NOT NULL DO NOTHING
         RETURNING id`,
          [scope.companyId, actor.id, requestId, ...values],
        );
        if (created)
          return this.requireRecurrence(
            await this.read(manager, actor, scope, created.id),
          );
        if (requestId === null)
          throw new ServiceUnavailableException(
            'Could not save this repeat task.',
          );
        return this.requireRecurrence(
          await this.read(manager, actor, scope, requestId, 'request'),
        );
      },
    );
  }

  list(authorization: string, company: string) {
    return this.scoped(authorization, company, (manager, actor, scope) =>
      manager.query<Recurrence[]>(
        `SELECT ${fields}, ${assigneeFields} FROM public.task_recurrences r
         WHERE ${scopeFilter}
         ORDER BY r.is_active DESC, r.next_execution_date, r.created_at DESC, r.id`,
        scopeArguments(actor, scope),
      ),
    );
  }

  get(authorization: string, company: string, key: string) {
    return this.scoped(authorization, company, async (manager, actor, scope) =>
      this.requireRecurrence(await this.read(manager, actor, scope, id(key))),
    );
  }

  update(authorization: string, company: string, key: string, body: unknown) {
    return this.scoped(
      authorization,
      company,
      async (manager, actor, scope) => {
        await this.lockCompanyForAdmin(manager, actor, scope);
        const recurrence = this.requireRecurrence(
          await this.read(manager, actor, scope, id(key), 'locked'),
        );
        const draft = recurrenceDraft(body);
        const today = kolkataDate();
        const repeat = parseTaskRepeat(draft.repeat, today);
        const nextDate = sameTiming(recurrence.repeat, repeat)
          ? recurrence.nextExecutionDate
          : await this.nextEditedDate(manager, recurrence, repeat, today);
        if (nextDate !== null) repeatDueDate(repeat, nextDate);
        const { creator, creatorScope } = await this.getCreator(
          manager,
          actor,
          scope,
          recurrence,
        );
        const values = await this.draftValues(
          manager,
          creator,
          creatorScope,
          draft,
          repeat,
          nextDate,
        );
        await manager.query(
          `UPDATE public.task_recurrences SET (${draftColumns}) = (${draftParameters}),
            updated_at = clock_timestamp()
         WHERE company_id = $1 AND id = $2 AND created_by_user_id = $3`,
          [
            scope.companyId,
            recurrence.id,
            recurrence.createdByUserId,
            ...values,
          ],
        );
        return this.requireRecurrence(
          await this.read(manager, actor, scope, recurrence.id),
        );
      },
    );
  }

  setActive(
    authorization: string,
    company: string,
    key: string,
    active: boolean,
  ) {
    return this.scoped(
      authorization,
      company,
      async (manager, actor, scope) => {
        await this.lockCompanyForAdmin(manager, actor, scope);
        const recurrence = this.requireRecurrence(
          await this.read(manager, actor, scope, id(key), 'locked'),
        );
        if (active && recurrence.nextExecutionDate === null)
          throw new ConflictException(
            'Set new repeat dates before resuming this task.',
          );
        if (recurrence.isActive === active) return recurrence;
        if (active) {
          const { creator, creatorScope } = await this.getCreator(
            manager,
            actor,
            scope,
            recurrence,
          );
          await this.validateDraft(manager, creator, creatorScope, recurrence);
        }
        await manager.query(
          `UPDATE public.task_recurrences SET is_active = $3, updated_at = clock_timestamp()
         WHERE company_id = $1 AND id = $2`,
          [scope.companyId, recurrence.id, active],
        );
        return this.requireRecurrence(
          await this.read(manager, actor, scope, recurrence.id),
        );
      },
    );
  }

  async runDue(now = new Date()) {
    const today = kolkataDate(now);
    const db = await this.core.db();
    let due = await db.query<DueSchedule[]>(
      `SELECT id, company_id AS "companyId", created_by_user_id AS "createdByUserId",
              to_char(next_execution_date, 'YYYY-MM-DD') AS "scheduledDate"
       FROM public.task_recurrences WHERE is_active AND next_execution_date <= $1
         AND ($2::uuid IS NULL OR id > $2)
       ORDER BY id LIMIT $3`,
      [today, this.dueCursor, dueBatchSize],
    );
    // Rotate beyond failing schedules, so every due schedule gets a turn.
    this.dueCursor =
      due.length === dueBatchSize ? due[due.length - 1].id : null;
    let remaining = dueBatchSize;
    while (due.length && remaining > 0) {
      const following: DueSchedule[] = [];
      for (const candidate of due.slice(0, remaining)) {
        remaining--;
        try {
          const nextDate = await this.generate(candidate);
          if (nextDate && nextDate <= today)
            following.push({ ...candidate, scheduledDate: nextDate });
        } catch (error) {
          const detail = error instanceof Error ? error.name : 'UnknownError';
          this.logger.warn(
            `Repeat task ${candidate.id} for ${candidate.scheduledDate} failed (${detail}).`,
          );
        }
      }
      due = following;
    }
  }

  private async generate(candidate: DueSchedule) {
    const actor = await this.core.taskScheduleActor(candidate.createdByUserId);
    return this.tasks.writeWithAssignmentNotifications(
      actor,
      candidate.companyId,
      async (manager, scope, enqueue) => {
        await this.lockCompanyForAdmin(manager, actor, scope);
        const [recurrence] = await manager.query<StoredRecurrence[]>(
          `SELECT ${fields} FROM public.task_recurrences r
         WHERE r.company_id = $1 AND r.id = $2 AND r.is_active AND r.next_execution_date = $3
         FOR UPDATE OF r SKIP LOCKED`,
          [scope.companyId, candidate.id, candidate.scheduledDate],
        );
        if (!recurrence) return;
        const scheduledDate = candidate.scheduledDate;
        // A saved Daily cursor from before Sunday skipping can still point to a Sunday.
        let nextDate = nextRepeatDate(recurrence.repeat, scheduledDate);
        if (nextDate === scheduledDate) {
          const identity = [scope.companyId, recurrence.id, scheduledDate];
          const [existing] = await manager.query<{ task_id: string }[]>(
            `SELECT task_id FROM public.task_recurrence_executions
         WHERE company_id = $1 AND recurrence_id = $2 AND scheduled_date = $3`,
            identity,
          );
          if (!existing) {
            this.requireSupervisorDepartment(scope, recurrence.departmentId);
            const task = await this.tasks.createInCompany(
              manager,
              actor,
              scope,
              {
                ...recurrence,
                dueDate: repeatDueDate(recurrence.repeat, scheduledDate),
              },
              undefined,
              enqueue,
            );
            await manager.query(
              `INSERT INTO public.task_recurrence_executions (company_id, recurrence_id, scheduled_date, task_id)
           VALUES ($1, $2, $3, $4)`,
              [...identity, task.id],
            );
          }
          nextDate = nextRepeatDate(
            recurrence.repeat,
            nextCalendarDate(scheduledDate),
          );
        }
        await manager.query(
          `UPDATE public.task_recurrences SET next_execution_date = $3, updated_at = clock_timestamp()
         WHERE company_id = $1 AND id = $2`,
          [scope.companyId, recurrence.id, nextDate],
        );
        return nextDate;
      },
    );
  }

  private async scoped<T>(
    authorization: string,
    company: string,
    operation: (
      manager: EntityManager,
      actor: Actor,
      scope: WorkScope,
    ) => Promise<T>,
  ) {
    const actor = await this.core.actor(authorization);
    this.core.requireTaskManager(actor);
    try {
      return await this.core.scoped(actor, company, false, (manager, scope) =>
        operation(manager, actor, scope),
      );
    } catch (error) {
      if (
        error instanceof QueryFailedError &&
        (error.driverError as { code?: string }).code === '42P01'
      )
        throw new ServiceUnavailableException(
          'Repeat tasks are unavailable until the database is updated.',
        );
      throw error;
    }
  }

  private async read(
    manager: EntityManager,
    actor: Actor,
    scope: WorkScope,
    key: string,
    match: 'id' | 'request' | 'locked' = 'id',
  ) {
    const [recurrence] = await manager.query<Recurrence[]>(
      `SELECT ${fields}, ${assigneeFields} FROM public.task_recurrences r
       WHERE ${scopeFilter} AND ${match === 'request' ? 'r.request_id = $4 AND r.created_by_user_id = $5' : 'r.id = $4'}
       ${match === 'locked' ? 'FOR UPDATE OF r' : ''}`,
      [
        ...scopeArguments(actor, scope),
        key,
        ...(match === 'request' ? [actor.id] : []),
      ],
    );
    return recurrence;
  }

  private requireRecurrence(recurrence: Recurrence | undefined) {
    if (!recurrence) throw new NotFoundException('Repeat task not found.');
    return recurrence;
  }

  private async lockCompanyForAdmin(
    manager: EntityManager,
    actor: Actor,
    scope: WorkScope,
  ) {
    if (actor.role === 'ADMIN')
      await manager.query(
        'SELECT id FROM public.companies WHERE id = $1 FOR SHARE',
        [scope.companyId],
      );
  }

  private async getCreator(
    manager: EntityManager,
    actor: Actor,
    scope: WorkScope,
    recurrence: Recurrence,
  ) {
    if (recurrence.createdByUserId === actor.id)
      return { creator: actor, creatorScope: scope };
    try {
      const creator = await this.core.taskScheduleActor(
        recurrence.createdByUserId,
        manager,
      );
      const creatorScope = await this.core.scopeInTransaction(
        manager,
        creator,
        scope.companyId,
      );
      return { creator, creatorScope };
    } catch (error) {
      if (
        error instanceof UnauthorizedException ||
        error instanceof ForbiddenException
      )
        throw new ConflictException(
          'The schedule creator no longer has access to assign tasks in this company.',
        );
      throw error;
    }
  }

  private requireSupervisorDepartment(
    scope: WorkScope,
    departmentId: string | null,
  ) {
    if (scope.supervisorDepartmentIds && departmentId === null)
      throw new BadRequestException(
        'Choose a supervised department for this repeat task.',
      );
  }

  private async validateDraft(
    manager: EntityManager,
    actor: Actor,
    scope: WorkScope,
    draft: TaskDraft,
  ) {
    const validated = await this.tasks.validateCreationDraft(
      manager,
      actor,
      scope,
      draft,
    );
    this.requireSupervisorDepartment(
      scope,
      validated.placement?.departmentId ?? null,
    );
    return validated;
  }

  private async draftValues(
    manager: EntityManager,
    actor: Actor,
    scope: WorkScope,
    draft: TaskDraft,
    repeat: TaskRepeat,
    nextDate: string | null,
  ) {
    const {
      title,
      description,
      placement,
      shop,
      employeeIds,
      temporaryIds,
      target,
      unit,
      isImportant,
    } = await this.validateDraft(manager, actor, scope, draft);
    const departmentId = placement?.departmentId ?? null;
    const [department] =
      shop === undefined && departmentId !== null
        ? await manager.query<{ shop_id: string | null }[]>(
            `SELECT subcategory_id AS shop_id FROM public.departments WHERE company_id = $1 AND id = $2`,
            [scope.companyId, departmentId],
          )
        : [];
    return [
      title,
      description,
      departmentId,
      shop ?? department?.shop_id ?? null,
      employeeIds,
      temporaryIds,
      target,
      unit,
      isImportant ?? false,
      repeat.frequency,
      repeat.weekdays,
      repeat.monthDays,
      repeat.missingDatePolicy,
      repeat.startDate,
      repeat.endDate,
      repeat.dueAfterDays,
      repeat.dueTime,
      nextDate,
    ];
  }

  private async nextEditedDate(
    manager: EntityManager,
    recurrence: Recurrence,
    repeat: TaskRepeat,
    today: string,
  ) {
    const [{ lastDate }] = await manager.query<{ lastDate: string | null }[]>(
      `SELECT to_char(max(scheduled_date), 'YYYY-MM-DD') AS "lastDate"
       FROM public.task_recurrence_executions WHERE company_id = $1 AND recurrence_id = $2`,
      [recurrence.companyId, recurrence.id],
    );
    const firstDate =
      lastDate && lastDate >= today ? nextCalendarDate(lastDate) : today;
    return nextRepeatDate(repeat, firstDate);
  }
}
