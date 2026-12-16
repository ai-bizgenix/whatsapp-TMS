import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { isIsolatedTest } from '../../testing/isolation';
import { CoreService } from '../core/core.service';
import { currentDepartments } from '../task/task-reschedule-routing';
import { requesterJoins, requestAccess } from '../task/task-reschedule.service';
import {
  deliver,
  pushConfig,
  type BrowserSubscription,
} from './push-transport';

// Reuse committed task assignments and addressed inbox events. No push writes occur in business transactions.
const visibleEvents = `
  SELECT d.id AS device_id, event.* FROM public.web_push_devices d
  JOIN public.users u ON u.id=d.user_id AND u.is_active AND u.auth_version=d.auth_version
  JOIN public.company_memberships m ON m.user_id=u.id AND m.role=u.role AND m.is_active
  JOIN public.companies c ON c.id=m.company_id AND c.is_active
  LEFT JOIN public.employees member ON member.company_id=m.company_id AND member.id=m.employee_id AND member.is_active
  CROSS JOIN LATERAL (
    SELECT 'assignment' AS kind, a.id AS event_id, a.assigned_at AS created_at
      FROM public.task_assignments a JOIN public.tasks t ON t.company_id=a.company_id AND t.id=a.task_id
      WHERE a.company_id=m.company_id AND a.employee_id=member.id AND a.unassigned_at IS NULL AND t.deleted_at IS NULL
    UNION ALL SELECT 'deletion', n.id, n.created_at FROM public.task_deletion_notifications n
      WHERE n.company_id=m.company_id AND n.recipient_user_id=u.id AND n.read_at IS NULL
    UNION ALL SELECT 'reporting', n.id, n.created_at FROM public.task_reporting_notifications n
      WHERE n.company_id=m.company_id AND n.recipient_user_id=u.id AND m.role='EMPLOYEE' AND n.read_at IS NULL
    UNION ALL SELECT 'reschedule', n.id, n.created_at FROM public.task_reschedule_decisions n
      JOIN public.task_reschedule_requests r ON r.company_id=n.company_id AND r.id=n.request_id
      ${requesterJoins}
      WHERE n.company_id=m.company_id AND n.recipient_user_id=u.id AND n.read_at IS NULL
        AND (n.notice_kind <> 'ADMIN_RETURN' OR (m.role='SUPERVISOR' AND r.supervisor_user_id=m.user_id))
        AND (${requestAccess('m.user_id', 'm.role', 'm.employee_id', currentDepartments('m'))})
    UNION ALL SELECT 'admin-review', r.id, r.supervisor_decided_at FROM public.task_reschedule_requests r
      WHERE m.role='ADMIN' AND r.company_id=m.company_id AND r.stage='PENDING_ADMIN'
  ) event
  WHERE (m.role='ADMIN' OR member.id IS NOT NULL) AND d.expires_at>now()
    AND NOT EXISTS (SELECT 1 FROM public.revoked_web_sessions r WHERE r.fingerprint=d.session_fingerprint)
    AND event.created_at>=greatest(d.subscribed_at, now()-interval '1 day')`;

interface Delivery extends BrowserSubscription {
  device_id: string;
  event_id: string;
  kind: string;
  attempts: number;
}

export function failureAction(status?: number) {
  if (status === 404 || status === 410) return 'expire';
  // A gateway timeout or other server error can follow upstream acceptance.
  if (status === 429 || status === 503) return 'retry';
  return 'stop';
}

@Injectable()
export class PushWorker implements OnModuleDestroy, OnApplicationBootstrap {
  private readonly log = new Logger(PushWorker.name);
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;

  constructor(private readonly core: CoreService) {}

  onApplicationBootstrap() {
    if (isIsolatedTest() || process.env.WEB_PUSH_WORKER_ENABLED !== 'true')
      return;
    let config: ReturnType<typeof pushConfig>;
    try {
      config = pushConfig();
    } catch {
      config = null;
    }
    if (!config) {
      this.log.error('Web Push worker disabled. Check VAPID configuration.');
      return;
    }
    const tick = () => {
      if (!this.running)
        this.running = this.run(config)
          .catch(() =>
            this.log.error(
              'Web Push worker failed. Check push schema and database availability.',
            ),
          )
          .finally(() => {
            this.running = undefined;
          });
    };
    this.timer = setInterval(tick, 30000);
    this.timer.unref();
    tick();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
  }

  async run(config: NonNullable<ReturnType<typeof pushConfig>>) {
    const db = await this.core.db();
    await db.query(`DELETE FROM public.web_push_devices d WHERE expires_at<=now()
      OR EXISTS (SELECT 1 FROM public.revoked_web_sessions r WHERE r.fingerprint=d.session_fingerprint)
      OR NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id=d.user_id AND u.auth_version=d.auth_version AND u.is_active)`);
    await db.query(
      "DELETE FROM public.web_push_deliveries WHERE created_at < now()-interval '1 day'",
    );
    // Prevent a concurrent unsubscribe or 410 cleanup from removing the parent mid-insert.
    await db.query(`INSERT INTO public.web_push_deliveries(device_id,kind,event_id,created_at)
      SELECT device_id,kind,event_id,created_at FROM (${visibleEvents} FOR KEY SHARE OF d) events
      ON CONFLICT DO NOTHING`);

    // Commit the claim before contacting the provider. An ambiguous transport error stays terminal.
    const jobs: Delivery[] = await db.query(`WITH due AS (
      SELECT q.device_id,q.kind,q.event_id FROM public.web_push_deliveries q
      JOIN (${visibleEvents}) visible USING (device_id,kind,event_id)
      WHERE q.next_attempt<=now() ORDER BY q.next_attempt LIMIT 16 FOR UPDATE OF q SKIP LOCKED
    ), claimed AS (
      UPDATE public.web_push_deliveries q SET next_attempt=NULL,attempts=q.attempts+1 FROM due
      WHERE (q.device_id,q.kind,q.event_id)=(due.device_id,due.kind,due.event_id)
      RETURNING q.device_id,q.kind,q.event_id,q.attempts
    ) SELECT claimed.*,d.endpoint,json_build_object('p256dh',d.p256dh,'auth',d.auth_secret) AS keys
      FROM claimed JOIN public.web_push_devices d ON d.id=claimed.device_id`);
    await Promise.all(
      jobs.map(async (job) => {
        try {
          await deliver({ endpoint: job.endpoint, keys: job.keys }, config);
        } catch (error) {
          const status = (error as { statusCode?: number }).statusCode;
          const action = failureAction(status);
          if (action === 'expire')
            await db.query('DELETE FROM public.web_push_devices WHERE id=$1', [
              job.device_id,
            ]);
          else if (action === 'retry' && job.attempts < 4) {
            await db.query(
              `UPDATE public.web_push_deliveries SET next_attempt=now()+($4 * interval '1 minute')
            WHERE device_id=$1 AND kind=$2 AND event_id=$3`,
              [job.device_id, job.kind, job.event_id, 2 ** job.attempts],
            );
          } else
            this.log.warn(
              `Web Push stopped after provider status ${Number(status) || 'unknown'}.`,
            );
        }
      }),
    );
  }
}
