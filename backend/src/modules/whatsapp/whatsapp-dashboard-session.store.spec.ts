import type { DataSource, EntityManager, QueryRunner } from 'typeorm';
import { CoreService } from '../core/core.service';
import { WhatsAppDashboardSessionStore } from './whatsapp-dashboard-session.store';
import {
  dashboardSessionMs,
  dashboardEventStaleMs,
  type DashboardEventClaim,
  type DashboardContext,
  type DashboardIdentity,
  type DashboardTokenScope,
} from './dashboard-session';
import { CreateTmsBaseline1795055400036 } from '../../database/migration/1795055400036-CreateTmsBaseline';

jest.mock('../../database/data-source', () => ({
  ensureDataSourceInitialized: jest.fn(),
}));

describe('dashboard PostgreSQL session/event store SQL contract', () => {
  const who: DashboardIdentity = {
    key: 'a'.repeat(64),
    userId: '00000000-0000-4000-8000-000000000001',
    role: 'ADMIN',
    authVersion: 1,
  };
  const context: DashboardContext = {
    level: 'COMPANIES',
    date: '2026-12-02',
    status: 'ALL',
    page: 1,
    choicePage: 1,
    trail: [],
  };
  const claim: DashboardEventClaim = {
    token: '2026-12-01 12:00:00.123456+00',
    preparedVersion: null,
  };
  let query: jest.Mock;
  let service: WhatsAppDashboardSessionStore;
  let current:
    | {
        version: number;
        role: string;
        auth_version: number;
        active: boolean;
        tokenScope?: DashboardTokenScope;
      }
    | undefined;
  let eventExists: boolean;
  let eventOwned: boolean;
  beforeEach(() => {
    current = undefined;
    eventExists = false;
    eventOwned = true;
    query = jest.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('AS ready')) return [{ ready: true }];
      if (sql.includes('INSERT INTO public.whatsapp_dashboard_events')) {
        if (eventExists) return [];
        eventExists = true;
        return [claim];
      }
      if (sql.includes('SELECT session_version'))
        return eventOwned ? [{ session_version: claim.preparedVersion }] : [];
      if (sql.includes('FOR UPDATE')) return current ? [current] : [];
      if (sql.startsWith('SELECT expires_at > clock_timestamp()'))
        return [{ active: current?.active }];
      if (sql.includes('INSERT INTO public.whatsapp_dashboard_sessions'))
        return [{ version: params[4] }];
      if (sql.includes("SET state='SENDING'")) return [{ event_id: 'event' }];
      return [];
    });
    const core = new CoreService();
    const database = {
      query,
      transaction: async (read: (manager: EntityManager) => Promise<unknown>) =>
        read({ query } as unknown as EntityManager),
    } as unknown as DataSource;
    jest.spyOn(core, 'db').mockResolvedValue(database);
    service = new WhatsAppDashboardSessionStore(core);
  });
  afterEach(() => jest.restoreAllMocks());
  it('checks whether both public dashboard tables exist', async () => {
    await expect(service.available()).resolves.toBe(true);
    const [sql] = query.mock.calls[0];
    expect(sql).toContain('count(*) = 2 AS ready');
    expect(sql).toContain("n.nspname = 'public' AND c.relkind IN ('r', 'p')");
    expect(sql).toContain(
      "'whatsapp_dashboard_sessions', 'whatsapp_dashboard_events'",
    );
    expect(sql).not.toMatch(/\b(?:CREATE|ALTER)\b/);
  });
  it('is unavailable when either dashboard table is missing', async () => {
    query.mockResolvedValueOnce([{ ready: false }]);
    await expect(service.available()).resolves.toBe(false);
  });
  it('loads a session using explicit sender and account predicates', async () => {
    await service.load(who);
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain('WHERE sender_key=$1 AND user_id=$2');
    expect(sql).toContain('expires_at <= clock_timestamp() AS expired');
    expect(params).toEqual([who.key, who.userId]);
  });
  it('claims a provider event once using a durable unique key', async () => {
    expect(await service.claim(who, 'event')).toEqual(claim);
    expect(await service.claim(who, 'event')).toBeUndefined();
    const [sql, params] = query.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO'),
    );
    expect(sql).toContain('ON CONFLICT (sender_key,event_id) DO UPDATE');
    expect(sql).toContain('event.user_id=$3');
    expect(sql).toContain('event.submitted_parts=0');
    expect(sql).toContain(
      "event.state='PROCESSING' AND event.session_version IS NULL",
    );
    expect(sql).toContain(
      "event.state='PREPARED' AND event.session_version > 0",
    );
    expect(sql).toContain("event.updated_at + interval '1 microsecond'");
    expect(sql).toContain('updated_at::text AS token');
    expect(sql).not.toMatch(
      /state='(?:SENDING|SUBMITTED|UNCERTAIN|FAILED|REJECTED)'/,
    );
    expect(params).toEqual([
      who.key,
      'event',
      who.userId,
      dashboardEventStaleMs,
    ]);
  });
  it('serializes absent/existing session rows and commits state+event preparation in one transaction', async () => {
    expect(
      await service.commit(who, 'event', 0, context, [], true, claim),
    ).toBe(1);
    const sql = query.mock.calls.map(([statement]) => statement).join('\n');
    expect(sql).toContain('pg_advisory_xact_lock');
    expect(sql).toContain('FOR UPDATE');
    expect(sql).toContain("state='PREPARED'");
    const insert = query.mock.calls.find(([statement]) =>
      statement.includes('INSERT INTO public.whatsapp_dashboard_sessions'),
    );
    expect(insert[0]).toContain(
      'whatsapp_dashboard_sessions.user_id=EXCLUDED.user_id',
    );
    expect(insert[1]).toContain(dashboardSessionMs);
    expect(insert[1]).toContain(JSON.stringify(context));
    expect(insert[0]).toContain('ELSE whatsapp_dashboard_sessions.expires_at');
    expect(insert[0]).toContain(
      "statement_timestamp()+$8::int * interval '1 millisecond'",
    );
    expect(insert[0]).toContain(
      'expires_at=CASE WHEN $10 THEN EXCLUDED.expires_at',
    );
    expect(insert[1].slice(7)).toEqual([1_800_000, true, true]);
    const [prepare, prepareParams] = query.mock.calls.at(-1);
    expect(prepare).toContain('sender_key=$1 AND event_id=$2 AND user_id=$4');
    expect(prepareParams).toEqual([who.key, 'event', 1, who.userId]);
  });
  it.each([false, true])(
    'refreshes a normal navigation commit and preserves expiry on prepared replay=%s',
    async (prepared) => {
      current = { version: 1, role: 'ADMIN', auth_version: 1, active: true };
      const eventClaim = { ...claim, preparedVersion: prepared ? 1 : null };
      const original = query.getMockImplementation();
      query.mockImplementation((sql, params) =>
        sql.includes('SELECT session_version')
          ? [{ session_version: eventClaim.preparedVersion }]
          : original(sql, params),
      );
      await expect(
        service.commit(who, 'event', 1, context, [], false, eventClaim),
      ).resolves.toBe(2);
      const [sql, params] = query.mock.calls.find(([statement]) =>
        statement.includes('INSERT INTO public.whatsapp_dashboard_sessions'),
      );
      expect(sql).toContain(
        'expires_at=CASE WHEN $10 THEN EXCLUDED.expires_at',
      );
      expect(params.slice(7)).toEqual([1_800_000, false, !prepared]);
    },
  );

  it('allows a root to overtake navigation but fences a second root from the same predecessor', async () => {
    const tokenScope = { key: 'fixture', generation: 2 };
    current = {
      version: 4,
      role: 'ADMIN',
      auth_version: 1,
      active: true,
      tokenScope: { ...tokenScope, generation: 1 },
    };
    await expect(
      service.commit(who, 'event', 2, context, [], true, claim, tokenScope),
    ).resolves.toBe(5);
    current = { ...current, version: 5, tokenScope };
    await expect(
      service.commit(who, 'event', 2, context, [], true, claim, tokenScope),
    ).resolves.toBeUndefined();
  });
  it.each(['version', 'expired', 'role', 'authVersion'])(
    'rejects a stale/invalid %s without writing session context',
    async (kind) => {
      current = { version: 1, role: 'ADMIN', auth_version: 1, active: true };
      if (kind === 'version') current.version = 2;
      if (kind === 'expired') current.active = false;
      if (kind === 'role') current.role = 'EMPLOYEE';
      if (kind === 'authVersion') current.auth_version = 2;
      await expect(
        service.commit(who, 'event', 1, context, [], false, claim),
      ).resolves.toBeUndefined();
      expect(
        query.mock.calls.some(([sql]) =>
          sql.includes('INSERT INTO public.whatsapp_dashboard_sessions'),
        ),
      ).toBe(false);
    },
  );
  it('claims outbound submission atomically and never automatically retries SENDING/UNCERTAIN outcomes', async () => {
    await service.sending(who, 'event', claim);
    const sql = query.mock.calls.at(-1)[0];
    expect(sql).toContain("state IN ('PROCESSING','PREPARED','REJECTED')");
    // The installed TypeORM Postgres runner returns [rows, affected] for raw UPDATE.
    // A SELECT CTE gives the stable row-array result used by claim/sending.
    expect(sql).toContain('SELECT event_id FROM claimed');
    expect(sql).not.toContain("'UNCERTAIN'");
    expect(sql).toContain('updated_at=$3::timestamptz');
    expect(sql).toContain('user_id=$4');
    expect(query.mock.calls.at(-1)[1]).toEqual([
      who.key,
      'event',
      claim.token,
      who.userId,
    ]);
    await service.outcome(
      who,
      'event',
      'UNCERTAIN',
      1,
      claim,
      'META_TRANSPORT_ERROR',
    );
    expect(query.mock.calls.at(-1)[1]).toEqual([
      who.key,
      'event',
      'UNCERTAIN',
      1,
      'META_TRANSPORT_ERROR',
      claim.token,
      who.userId,
    ]);
  });
  it('binds offered reply tokens to the submitted provider message and current unexpired session version', async () => {
    await service.offered(who, 2, ['td_' + 'A'.repeat(32)], 'wamid.menu');
    const [sql, params] = query.mock.calls.at(-1);
    expect(sql).toContain('version=$2 AND expires_at>clock_timestamp()');
    expect(sql).toContain("jsonb_build_object('messageId',$4::text)");
    expect(sql).toContain('user_id=$5');
    expect(params).toEqual([
      who.key,
      2,
      ['td_' + 'A'.repeat(32)],
      'wamid.menu',
      who.userId,
    ]);
  });
  it('fences a reclaimed worker before any session mutation and guards late outcomes/progress', async () => {
    eventOwned = false;
    expect(
      await service.commit(who, 'event', 0, context, [], true, claim),
    ).toBeUndefined();
    expect(
      query.mock.calls.some(([sql]) =>
        sql.includes('INSERT INTO public.whatsapp_dashboard_sessions'),
      ),
    ).toBe(false);
    const eventLock = query.mock.calls.find(([sql]) =>
      sql.includes('SELECT session_version'),
    );
    expect(eventLock[0]).toContain('updated_at=$3::timestamptz');
    expect(eventLock[0]).toContain('user_id=$4');
    expect(eventLock[0]).toContain('FOR UPDATE');
    expect(eventLock[1]).toEqual([who.key, 'event', claim.token, who.userId]);
    await service.progress(who, 'event', 1, claim);
    expect(query.mock.calls.at(-1)[0]).toContain('updated_at=$4::timestamptz');
    expect(query.mock.calls.at(-1)[0]).toContain('user_id=$5');
    expect(query.mock.calls.at(-1)[1]).toEqual([
      who.key,
      'event',
      1,
      claim.token,
      who.userId,
    ]);
    expect(query.mock.calls.at(-1)[0]).not.toContain('updated_at=now()');
    await service.outcome(who, 'event', 'UNCERTAIN', 0, claim);
    expect(query.mock.calls.at(-1)[0]).toContain('updated_at=$6::timestamptz');
    expect(query.mock.calls.at(-1)[0]).toContain('user_id=$7');
  });
  it('preserves the session when a different account has the same sender key', async () => {
    const other = { ...who, userId: '00000000-0000-4000-8000-000000000002' };
    const original = query.getMockImplementation();
    query.mockImplementation(async (sql, params) => {
      if (sql.includes('INSERT INTO public.whatsapp_dashboard_sessions')) {
        expect(params.slice(0, 2)).toEqual([who.key, other.userId]);
        const restrictsOwner = sql.includes(
          'WHERE whatsapp_dashboard_sessions.user_id=EXCLUDED.user_id',
        );
        return restrictsOwner && params[1] !== who.userId
          ? []
          : [{ version: 1 }];
      }
      return original(sql, params);
    });
    await expect(
      service.commit(other, 'event', 0, context, [], true, claim),
    ).resolves.toBeUndefined();
    expect(
      query.mock.calls.some(([sql]) => sql.includes("SET state='PREPARED'")),
    ).toBe(false);
  });
  it('checks wall-clock expiry after advisory and row lock acquisition', async () => {
    current = { version: 1, role: 'ADMIN', auth_version: 1, active: true };
    await expect(
      service.commit(who, 'event', 1, context, [], false, claim),
    ).resolves.toBe(2);
    const sql = query.mock.calls.map(([statement]) => statement);
    const advisory = sql.findIndex((s) => s.includes('pg_advisory_xact_lock'));
    const rowLock = sql.findIndex(
      (s) => s.includes('SELECT version, role') && s.includes('FOR UPDATE'),
    );
    const expiry = sql.findIndex((s) =>
      s.includes('expires_at > clock_timestamp()'),
    );
    expect(advisory).toBeLessThan(rowLock);
    expect(rowLock).toBeLessThan(expiry);
    expect(sql[rowLock]).not.toContain(' AS active');
  });
  it('rejects a session that expires while its lock is awaited without preparing or changing the session', async () => {
    current = { version: 1, role: 'ADMIN', auth_version: 1, active: true };
    const original = query.getMockImplementation();
    query.mockImplementation(async (sql, params) => {
      const result = await original(sql, params);
      if (sql.includes('SELECT version, role') && sql.includes('FOR UPDATE'))
        current.active = false;
      return result;
    });
    await expect(
      service.commit(who, 'event', 1, context, [], false, claim),
    ).resolves.toBeUndefined();
    expect(
      query.mock.calls.some(
        ([sql]) =>
          sql.includes('INSERT INTO public.whatsapp_dashboard_sessions') ||
          sql.includes("SET state='PREPARED'"),
      ),
    ).toBe(false);
  });
  it('guards expiry again on the session write if time advances after the post-lock check', async () => {
    current = { version: 1, role: 'ADMIN', auth_version: 1, active: true };
    const original = query.getMockImplementation();
    query.mockImplementation(async (sql, params) => {
      if (sql.includes('INSERT INTO public.whatsapp_dashboard_sessions')) {
        expect(sql).toContain(
          'AND ($9 OR whatsapp_dashboard_sessions.expires_at > clock_timestamp())',
        );
        return [];
      }
      return original(sql, params);
    });
    await expect(
      service.commit(who, 'event', 1, context, [], false, claim),
    ).resolves.toBeUndefined();
    expect(
      query.mock.calls.some(([sql]) => sql.includes("SET state='PREPARED'")),
    ).toBe(false);
  });
});

describe('dashboard tables in the fresh TMS baseline', () => {
  it('creates durable dashboard tables with their keys and expiration checks', async () => {
    const query = jest.fn().mockResolvedValueOnce([{ populated: false }]);
    await new CreateTmsBaseline1795055400036().up({
      query,
      isTransactionActive: true,
    } as unknown as QueryRunner);
    const sql = query.mock.calls.map(([statement]) => statement).join('\n');
    for (const table of [
      'whatsapp_dashboard_sessions',
      'whatsapp_dashboard_events',
    ]) {
      expect(sql).toContain('CREATE TABLE public.' + table);
    }
    expect(sql).toContain('PRIMARY KEY (sender_key, event_id)');
    expect(sql).toContain('expires_at > created_at');
  });
});
