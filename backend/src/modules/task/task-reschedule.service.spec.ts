import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { Actor, CoreService, Role } from '../core/core.service';
import { TaskRescheduleService } from './task-reschedule.service';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(() => {
    throw new Error('Unexpected database connection');
  }),
}));

const uuid = (number: number) =>
  'a0000000-0000-4000-8000-' + String(number).padStart(12, '0');
const company = uuid(1),
  task = uuid(2),
  assignment = uuid(3),
  department = uuid(4),
  request = uuid(5);
const requester = uuid(6),
  supervisor = uuid(7),
  admin = uuid(8);
const employeeId = uuid(9);
const createBody = {
  requestedDate: '2030-01-02',
  reason: 'Delivery postponed',
  idempotencyKey: uuid(10),
};

function setup(
  role: Role,
  actorId = role === 'ADMIN'
    ? admin
    : role === 'SUPERVISOR'
      ? supervisor
      : requester,
) {
  const actor = { id: actorId, role, auth_version: 1 } as Actor;
  const row = {
    id: request,
    taskId: task,
    assignmentId: assignment,
    requesterUserId: requester,
    supervisorUserId: supervisor,
    stage: 'PENDING_SUPERVISOR',
    revision: 1,
    actionable: true,
  };
  const state = {
    inserted: false,
    reviewer: true,
    reachable: true,
    authorized: true,
    future: true,
    createReplay: null as null | boolean,
    decisionReplay: null as null | boolean,
    markedRead: true,
    visible: true,
    accepted: true,
  };
  const query = jest.fn(async (sql: string, args: unknown[] = []) => {
    if (sql.includes('to_regclass(')) return [{ reschedules: true }];
    if (sql.includes('pg_advisory_xact_lock')) return [];
    if (sql.includes('FROM public.companies WHERE id'))
      return [{ id: company }];
    if (sql.includes('AS recipient FROM public.task_reschedule_requests'))
      return state.reachable ? [{ recipient: requester }] : [];
    if (sql.startsWith('SELECT id FROM public.tasks')) return [{ id: task }];
    if (sql.includes('AS future'))
      return state.authorized
        ? [
            {
              status: 'IN_PROGRESS',
              departments: [department],
              future: state.future,
              reviewable: state.reviewer,
            },
          ]
        : [];
    if (sql.includes('create_key = $3'))
      return state.createReplay === null
        ? []
        : [{ id: request, matches: state.createReplay }];
    if (sql.includes('WITH released AS')) return [];
    if (sql.includes('INSERT INTO public.task_reschedule_requests')) {
      if (state.inserted) return [];
      state.inserted = true;
      return [{ id: request }];
    }
    if (sql.includes('WITH visible AS') && sql.includes('ack AS ('))
      return state.markedRead ? [{ id: request }] : [];
    if (sql.startsWith('SELECT r.id,'))
      return state.visible ? [{ ...row }] : [];
    if (sql.includes('decision_key = $3'))
      return state.decisionReplay === null
        ? []
        : [{ matches: state.decisionReplay }];
    if (sql.startsWith('INSERT INTO public.task_reschedule_decisions'))
      return [];
    if (
      sql.includes('WITH changed AS (UPDATE public.task_reschedule_requests')
    ) {
      if (!state.accepted) return [];
      row.stage = String(args[3]);
      row.revision += 1;
      return [{ id: request }];
    }
    if (sql.includes('UPDATE public.task_assignments a SET rescheduled_due_at'))
      return [];
    throw new Error('Unexpected query: ' + sql);
  });
  const core = {
    actor: jest.fn().mockResolvedValue(actor),
    scoped: jest.fn((_actor, _company, _owner, run) =>
      run(
        { query },
        {
          companyId: company,
          employeeId,
          supervisorDepartmentIds: [department],
        },
      ),
    ),
    db: jest.fn().mockResolvedValue({ transaction: (run) => run({ query }) }),
  };
  return {
    svc: new TaskRescheduleService(core as unknown as CoreService),
    query,
    row,
    state,
    core,
  };
}
const decision = (action: string) => ({
  action,
  revision: 1,
  idempotencyKey: uuid(11),
  ...(action === 'APPROVE' ? {} : { message: 'Contact the supplier first.' }),
});

describe('assignment reschedule requests', () => {
  it('locks the exact assignment and routes a request independently of the daily receipt', async () => {
    const { svc, query } = setup('EMPLOYEE');
    await expect(
      svc.create('', company, task, assignment, createBody),
    ).resolves.toMatchObject({
      id: request,
      stage: 'PENDING_SUPERVISOR',
      allowedActions: [],
    });
    const [sql, args] = query.mock.calls.find(([s]) => s.includes('AS future'));
    expect(sql).toContain('a.id = $3 AND a.unassigned_at IS NULL');
    expect(sql).toContain('a.employee_id = $6');
    expect(sql).toContain('resp.collector_employee_id = $6');
    expect(sql).toContain('resp.collector_employee_id IS NULL');
    expect(args.slice(0, 4)).toEqual([company, task, assignment, requester]);
    const statements = query.mock.calls.map(([s]) => s).join('\n');
    expect(statements).not.toMatch(
      /INSERT INTO public.(task_assignments|task_progress_updates|employee_daily_task_submissions|task_assignment_history)/,
    );
    expect(statements).toContain('employee-daily-update:');
  });
  it.each([
    { ...createBody, requestedDate: '2026-02-30' },
    { ...createBody, requestedDate: undefined },
    { ...createBody, reason: ' \t' },
    { ...createBody, reason: undefined },
    { ...createBody, employeeId },
  ])(
    'rejects malformed or spoofed input before a transaction',
    async (body) => {
      const { svc, core } = setup('EMPLOYEE');
      await expect(
        svc.create('', company, task, assignment, body),
      ).rejects.toThrow(BadRequestException);
      expect(core.scoped).not.toHaveBeenCalled();
    },
  );
  it('requires a future Kolkata date and current assignment or collector identity', async () => {
    const { svc, state, query } = setup('EMPLOYEE');
    state.future = false;
    await expect(
      svc.create('', company, task, assignment, createBody),
    ).rejects.toThrow(BadRequestException);
    state.authorized = false;
    await expect(
      svc.create('', company, task, assignment, createBody),
    ).rejects.toThrow(NotFoundException);
    expect(
      query.mock.calls.some(([s]) =>
        s.includes('INSERT INTO public.task_reschedule_requests'),
      ),
    ).toBe(false);
  });
  it('prevents a second open request, permits identical retries and rejects a conflicting reuse', async () => {
    const { svc, state } = setup('EMPLOYEE');
    state.inserted = true;
    await expect(
      svc.create('', company, task, assignment, createBody),
    ).rejects.toThrow(ConflictException);
    state.createReplay = true;
    await expect(
      svc.create('', company, task, assignment, createBody),
    ).resolves.toMatchObject({ id: request });
    state.createReplay = false;
    await expect(
      svc.create('', company, task, assignment, createBody),
    ).rejects.toThrow(ConflictException);
  });
  it('leaves the assignment active when no authorized Supervisor can receive it', async () => {
    const { svc, state } = setup('EMPLOYEE');
    state.reviewer = false;
    await expect(
      svc.create('', company, task, assignment, createBody),
    ).rejects.toThrow('No active Supervisor');
    expect(state.inserted).toBe(false);
  });
  it('does not accept a request from an admin acting as the worker', async () => {
    const { svc } = setup('ADMIN');
    await expect(
      svc.create('', company, task, assignment, createBody),
    ).rejects.toThrow(ForbiddenException);
  });
  it.each([
    [
      'SUPERVISOR',
      'PENDING_SUPERVISOR',
      'APPROVE',
      'PENDING_ADMIN',
      null,
      null,
    ],
    [
      'SUPERVISOR',
      'PENDING_SUPERVISOR',
      'REJECT',
      'SUPERVISOR_REJECTED',
      'SUPERVISOR_MESSAGE',
      requester,
    ],
    ['ADMIN', 'PENDING_ADMIN', 'APPROVE', 'APPROVED_FROZEN', null, null],
    [
      'ADMIN',
      'PENDING_ADMIN',
      'REJECT',
      'AWAITING_SUPERVISOR_REPLY',
      'ADMIN_RETURN',
      supervisor,
    ],
    [
      'SUPERVISOR',
      'AWAITING_SUPERVISOR_REPLY',
      'REPLY',
      'RETURNED_TO_EMPLOYEE',
      'SUPERVISOR_MESSAGE',
      requester,
    ],
  ])(
    '%s %s %s moves to %s with an addressed decision receipt',
    async (role, stage, action, next, kind, recipient) => {
      const { svc, row, query } = setup(role as Role);
      row.stage = stage;
      await expect(
        svc.decide('', company, request, decision(action)),
      ).resolves.toMatchObject({ stage: next, revision: 2 });
      const calls = query.mock.calls;
      const notice = calls.findIndex(([s]) =>
        s.startsWith('INSERT INTO public.task_reschedule_decisions'),
      );
      const change = calls.findIndex(([s]) => s.includes('WITH changed AS'));
      expect(notice).toBeLessThan(change);
      expect(calls[notice][1].slice(7)).toEqual([kind, recipient]);
      expect(calls[change][0]).toContain('AND revision = $3 AND stage = $8');
      expect(
        calls.some(([s]) =>
          s.includes('UPDATE public.task_assignments a SET rescheduled_due_at'),
        ),
      ).toBe(next === 'APPROVED_FROZEN');
      expect(calls.some(([s]) => s.includes('UPDATE public.tasks SET'))).toBe(
        false,
      );
    },
  );
  it('leaves the request frozen when the approving supervisor can no longer receive a return notice', async () => {
    const { svc, state, row, query } = setup('ADMIN');
    state.reachable = false;
    row.stage = 'PENDING_ADMIN';
    await expect(
      svc.decide('', company, request, decision('REJECT')),
    ).rejects.toThrow('no longer authorized');
    expect(row.stage).toBe('PENDING_ADMIN');
    expect(
      query.mock.calls.some(([sql]) =>
        sql.includes('INSERT INTO public.task_reschedule_decisions'),
      ),
    ).toBe(false);
  });
  it.each(['REJECT', 'REPLY'])(
    'requires the actual author to supply their %s message',
    async (action) => {
      const { svc, core } = setup('SUPERVISOR');
      await expect(
        svc.decide('', company, request, {
          ...decision(action),
          message: '  ',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(core.scoped).not.toHaveBeenCalled();
    },
  );
  it('rejects stale revisions, out-of-scope requests, unauthorized replies and conflicting retries', async () => {
    const { svc, row, state, query } = setup('SUPERVISOR', uuid(12));
    row.stage = 'AWAITING_SUPERVISOR_REPLY';
    await expect(
      svc.decide('', company, request, decision('REPLY')),
    ).rejects.toThrow(ConflictException);
    row.stage = 'PENDING_SUPERVISOR';
    row.revision = 2;
    await expect(
      svc.decide('', company, request, decision('APPROVE')),
    ).rejects.toThrow(ConflictException);
    state.decisionReplay = false;
    await expect(
      svc.decide('', company, request, decision('APPROVE')),
    ).rejects.toThrow(ConflictException);
    state.decisionReplay = true;
    await expect(
      svc.decide('', company, request, decision('APPROVE')),
    ).resolves.toMatchObject({ revision: 2 });
    state.visible = false;
    await expect(
      svc.decide('', company, request, decision('APPROVE')),
    ).rejects.toThrow(NotFoundException);
    expect(
      query.mock.calls.some(([s]) =>
        s.startsWith('INSERT INTO public.task_reschedule_decisions'),
      ),
    ).toBe(false);
  });
  it('acknowledging the notice marks only that recipient notice and cannot unfreeze the assignment', async () => {
    const { svc, state, query } = setup('SUPERVISOR');
    await svc.markRead('', company, request);
    const ack = query.mock.calls.find(([s]) => s.includes('SET read_at'));
    expect(ack[0]).toContain('n.recipient_user_id = $1');
    expect(ack[0]).not.toContain('SET stage');
    state.markedRead = false;
    await expect(svc.markRead('', company, request)).rejects.toThrow(
      NotFoundException,
    );
  });
  it('drains elapsed approvals in locked batches and preserves the effective business-day boundary', async () => {
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('to_regclass')) return [{ reschedules: true }];
      if (sql.includes('SKIP LOCKED')) return selectBatches.shift();
      if (sql.includes('WITH released AS')) return [{ id: request }];
      throw new Error(sql);
    });
    const selectBatches = [[{ company, task }], []];
    const core = {
      db: async () => ({ transaction: (work) => work({ query }) }),
    };
    const svc = new TaskRescheduleService(core as unknown as CoreService);
    expect(await svc.runDue()).toBe(1);
    const statement = query.mock.calls.find(([s]) =>
      s.includes('WITH released AS'),
    )[0];
    expect(statement).toContain(
      "r.stage = 'APPROVED_FROZEN' AND r.approved_date <=",
    );
    expect(statement).toContain(
      "GREATEST(r.admin_decided_at, r.approved_date::timestamp AT TIME ZONE 'Asia/Kolkata')",
    );
    expect(statement).toContain("TIME '23:59:59'");
    expect(statement).not.toContain('INSERT INTO public.task_assignments');
  });
});
