import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Actor } from '../core/core.service';
import type { DashboardPagination } from './dashboard-cursor';
import type {
  DashboardFilter,
  DashboardView,
} from './whatsapp-dashboard.service';

export const dashboardSessionMs = 30 * 60_000;
// Only pre-submission events can be reclaimed. Replaying a prepared event does not extend expiry.
export const dashboardEventStaleMs = 5 * 60_000;
export const dashboardOptionPattern = /^td_[A-Za-z0-9_-]{32}$/;
export type DashboardLevel =
  | 'COMPANIES'
  | 'SUBCATEGORIES'
  | 'DEPARTMENTS'
  | 'SECTIONS'
  | 'STATUS'
  | 'TASKS'
  | 'DETAIL';
export type DashboardFrame = {
  level: DashboardLevel;
  date: string;
  status: DashboardFilter['status'];
  companyId?: string;
  subcategoryId?: string | null;
  departmentId?: string | null;
  view?: DashboardView;
  taskId?: string;
  page: number;
  choicePage: number;
  pagination?: DashboardPagination;
};
export type DashboardContext = DashboardFrame & { trail: DashboardFrame[] };
export type DashboardAction =
  | { type: 'COMPANY'; companyId: string }
  | { type: 'SUBCATEGORY'; subcategoryId: string | null }
  | { type: 'DEPARTMENT'; departmentId: string | null }
  | { type: 'SECTION'; view: DashboardView }
  | { type: 'STATUS'; status: DashboardFilter['status'] }
  | { type: 'TASK'; taskId: string; companyId?: string }
  | { type: 'NEXT' | 'PREVIOUS' | 'BACK' };
export type DashboardOffer = {
  token: string;
  action: DashboardAction;
  messageId?: string;
};
export type DashboardTokenScope = {
  key: string;
  generation: number;
  legacyOffers?: Pick<DashboardOffer, 'token' | 'messageId'>[];
};
export type DashboardIdentity = {
  key: string;
  userId: string;
  role: Actor['role'];
  authVersion: number;
};
export type DashboardEventClaim = {
  // Exact PostgreSQL timestamp text: do not lose microseconds through a JS Date.
  token: string;
  preparedVersion: number | null;
};
export type DashboardSession = {
  version: number;
  role: Actor['role'];
  authVersion: number;
  context: DashboardContext;
  offers: DashboardOffer[];
  tokenScope?: DashboardTokenScope;
  expiresAt: Date;
  expired: boolean;
};

export function nextDashboardTokenScope(
  session: DashboardSession | undefined,
  reset: boolean,
): DashboardTokenScope {
  const scope = session?.tokenScope ?? {
    key: randomBytes(32).toString('base64url'),
    generation: 0,
    legacyOffers: Array.isArray(session?.offers)
      ? session.offers
          .slice(0, 10)
          .filter(
            (offer) =>
              offer?.messageId && dashboardOptionPattern.test(offer.token),
          )
          .map(({ token, messageId }) => ({ token, messageId }))
      : [],
  };
  return { ...scope, generation: scope.generation + Number(reset) };
}

function dashboardTokenMac(key: string, body: Buffer): Buffer {
  return createHmac('sha256', Buffer.from(key, 'base64url'))
    .update(body)
    .digest()
    .subarray(0, 12);
}

export function dashboardOptionToken(scope: DashboardTokenScope): string {
  // Keep the existing token size and prefix. Only the store can verify its generation.
  const body = randomBytes(12);
  body.writeUInt32BE(scope.generation);
  return (
    'td_' +
    Buffer.concat([body, dashboardTokenMac(scope.key, body)]).toString(
      'base64url',
    )
  );
}

export function isReplacedDashboardOption(
  scope: DashboardTokenScope | undefined,
  token: string,
  messageId: string,
): boolean {
  if (!scope?.generation || !dashboardOptionPattern.test(token)) return false;
  if (
    scope.legacyOffers?.some(
      (offer) => offer.token === token && offer.messageId === messageId,
    )
  )
    return true;
  const bytes = Buffer.from(token.slice(3), 'base64url');
  return (
    bytes.readUInt32BE() < scope.generation &&
    timingSafeEqual(
      bytes.subarray(12),
      dashboardTokenMac(scope.key, bytes.subarray(0, 12)),
    )
  );
}
