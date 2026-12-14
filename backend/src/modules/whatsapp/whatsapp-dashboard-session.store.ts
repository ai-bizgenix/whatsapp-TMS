import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { CoreService } from '../core/core.service';
import {
  dashboardSessionMs,
  dashboardEventStaleMs,
  type DashboardEventClaim,
  type DashboardContext,
  type DashboardIdentity,
  type DashboardOffer,
  type DashboardSession,
  type DashboardTokenScope,
} from './dashboard-session';

@Injectable()
export class WhatsAppDashboardSessionStore {
  constructor(private readonly core: CoreService) {}

  async available(): Promise<boolean> {
    const source = await this.core.db();
    const [row] = await source.query(`SELECT count(*) = 2 AS ready
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
        AND c.relname IN ('whatsapp_dashboard_sessions', 'whatsapp_dashboard_events')`);
    return row?.ready === true;
  }

  private async transaction<T>(work: (manager: EntityManager) => Promise<T>) {
    return (await this.core.db()).transaction(work);
  }

  async claim(
    who: DashboardIdentity,
    eventId: string,
  ): Promise<DashboardEventClaim | undefined> {
    return this.transaction(async (manager) => {
      const rows = await manager.query(
        `INSERT INTO public.whatsapp_dashboard_events AS event (sender_key, event_id, user_id, state, updated_at)
        VALUES ($1,$2,$3,'PROCESSING',clock_timestamp())
        ON CONFLICT (sender_key,event_id) DO UPDATE
          SET updated_at=GREATEST(clock_timestamp(), event.updated_at + interval '1 microsecond')
        WHERE event.user_id=$3 AND event.submitted_parts=0
          AND event.updated_at <= clock_timestamp() - $4::int * interval '1 millisecond'
          AND ((event.state='PROCESSING' AND event.session_version IS NULL)
            OR (event.state='PREPARED' AND event.session_version > 0))
        RETURNING updated_at::text AS token, session_version AS "preparedVersion"`,
        [who.key, eventId, who.userId, dashboardEventStaleMs],
      );
      return rows[0];
    });
  }

  async load(who: DashboardIdentity): Promise<DashboardSession | undefined> {
    return this.transaction(async (manager) => {
      const [row] = await manager.query(
        `SELECT version, role, auth_version AS "authVersion", context - 'tokenScope' AS context,
          context->'tokenScope' AS "tokenScope", offers, expires_at AS "expiresAt", expires_at <= clock_timestamp() AS expired
        FROM public.whatsapp_dashboard_sessions WHERE sender_key=$1 AND user_id=$2`,
        [who.key, who.userId],
      );
      return row;
    });
  }

  async commit(
    who: DashboardIdentity,
    eventId: string,
    expectedVersion: number,
    context: DashboardContext,
    offers: DashboardOffer[],
    reset: boolean,
    claim: DashboardEventClaim,
    tokenScope?: DashboardTokenScope,
  ): Promise<number | undefined> {
    return this.transaction(async (manager) => {
      // Serialize the absent-row case too; query work is never done while holding this lock.
      await manager.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
        [who.key],
      );
      // Fence a paused worker after takeover before it can mutate session state.
      const [event] = await manager.query(
        `SELECT session_version FROM public.whatsapp_dashboard_events
        WHERE sender_key=$1 AND event_id=$2 AND updated_at=$3::timestamptz AND user_id=$4
          AND state IN ('PROCESSING','PREPARED') AND submitted_parts=0 FOR UPDATE`,
        [who.key, eventId, claim.token, who.userId],
      );
      if (!event || event.session_version !== claim.preparedVersion)
        return undefined;
      const [current] = await manager.query(
        `SELECT version, role, auth_version, context->'tokenScope' AS "tokenScope"
        FROM public.whatsapp_dashboard_sessions WHERE sender_key=$1 AND user_id=$2 FOR UPDATE`,
        [who.key, who.userId],
      );
      // A root may overtake navigation within its predecessor, but never another root.
      const samePredecessor =
        reset &&
        tokenScope &&
        current?.tokenScope?.key === tokenScope.key &&
        current.tokenScope.generation === tokenScope.generation - 1;
      if (
        ((current?.version ?? 0) !== expectedVersion && !samePredecessor) ||
        (!reset &&
          (!current ||
            current.role !== who.role ||
            current.auth_version !== who.authVersion))
      )
        return undefined;
      if (!reset) {
        // A SELECT projection may run before its row lock is acquired. Check in
        // a separate statement, after both the advisory and row locks are held.
        const [timing] = await manager.query(
          `SELECT expires_at > clock_timestamp() AS active
          FROM public.whatsapp_dashboard_sessions WHERE sender_key=$1 AND user_id=$2`,
          [who.key, who.userId],
        );
        if (!timing?.active) return undefined;
      }
      const [row] = await manager.query(
        `INSERT INTO public.whatsapp_dashboard_sessions
        (sender_key,user_id,role,auth_version,version,context,offers,created_at,expires_at)
        VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,statement_timestamp(),statement_timestamp()+$8::int * interval '1 millisecond')
        ON CONFLICT (sender_key) DO UPDATE SET role=EXCLUDED.role,auth_version=EXCLUDED.auth_version,
          version=EXCLUDED.version,context=EXCLUDED.context,offers=EXCLUDED.offers,
          created_at=CASE WHEN $9 THEN EXCLUDED.created_at ELSE whatsapp_dashboard_sessions.created_at END,
          expires_at=CASE WHEN $10 THEN EXCLUDED.expires_at ELSE whatsapp_dashboard_sessions.expires_at END
        WHERE whatsapp_dashboard_sessions.user_id=EXCLUDED.user_id
          AND ($9 OR whatsapp_dashboard_sessions.expires_at > clock_timestamp())
        RETURNING version`,
        [
          who.key,
          who.userId,
          who.role,
          who.authVersion,
          (current?.version ?? 0) + 1,
          JSON.stringify({ ...context, tokenScope }),
          JSON.stringify(offers),
          dashboardSessionMs,
          reset,
          claim.preparedVersion === null,
        ],
      );
      if (!row) return undefined;
      await manager.query(
        `UPDATE public.whatsapp_dashboard_events SET state='PREPARED',session_version=$3
        WHERE sender_key=$1 AND event_id=$2 AND user_id=$4 AND state IN ('PROCESSING','PREPARED')`,
        [who.key, eventId, row.version, who.userId],
      );
      return row.version;
    });
  }

  async sending(
    who: DashboardIdentity,
    eventId: string,
    claim: DashboardEventClaim,
  ): Promise<boolean> {
    return this.transaction(async (manager) => {
      const rows = await manager.query(
        `WITH claimed AS (UPDATE public.whatsapp_dashboard_events SET state='SENDING'
        WHERE sender_key=$1 AND event_id=$2 AND updated_at=$3::timestamptz AND user_id=$4
          AND state IN ('PROCESSING','PREPARED','REJECTED') RETURNING event_id)
        SELECT event_id FROM claimed`,
        [who.key, eventId, claim.token, who.userId],
      );
      return rows.length === 1;
    });
  }

  async offered(
    who: DashboardIdentity,
    version: number,
    tokens: string[],
    messageId: string,
  ): Promise<void> {
    await this.transaction(async (manager) => {
      await manager.query(
        `UPDATE public.whatsapp_dashboard_sessions SET offers=(SELECT jsonb_agg(
          CASE WHEN option->>'token'=ANY($3::text[]) THEN option || jsonb_build_object('messageId',$4::text) ELSE option END)
          FROM jsonb_array_elements(offers) AS option)
        WHERE sender_key=$1 AND version=$2 AND expires_at>clock_timestamp() AND user_id=$5`,
        [who.key, version, tokens, messageId, who.userId],
      );
    });
  }

  async outcome(
    who: DashboardIdentity,
    eventId: string,
    state: 'SUBMITTED' | 'FAILED' | 'UNCERTAIN' | 'REJECTED',
    parts: number,
    claim: DashboardEventClaim,
    code?: string,
  ): Promise<void> {
    await this.transaction(async (manager) => {
      await manager.query(
        `UPDATE public.whatsapp_dashboard_events SET state=$3,submitted_parts=GREATEST(submitted_parts,$4),last_error_code=$5,updated_at=clock_timestamp()
        WHERE sender_key=$1 AND event_id=$2 AND updated_at=$6::timestamptz AND user_id=$7
          AND state IN ('PROCESSING','PREPARED','SENDING','REJECTED')`,
        [who.key, eventId, state, parts, code ?? null, claim.token, who.userId],
      );
    });
  }

  async progress(
    who: DashboardIdentity,
    eventId: string,
    parts: number,
    claim: DashboardEventClaim,
  ): Promise<void> {
    await this.transaction(async (manager) => {
      await manager.query(
        // updated_at is the immutable claim generation until a terminal outcome.
        `UPDATE public.whatsapp_dashboard_events SET submitted_parts=GREATEST(submitted_parts,$3)
        WHERE sender_key=$1 AND event_id=$2 AND state='SENDING' AND updated_at=$4::timestamptz AND user_id=$5`,
        [who.key, eventId, parts, claim.token, who.userId],
      );
    });
  }
}
