import { isWorkspaceRole, type Role } from './roles.mjs';

export const SESSION_KEY = 'ems-session-v2';
export type SessionMembership = { companyId: string; companyName: string; employeeId: string };
export type SessionUser = {
  id: string;
  name: string;
  email: string;
  roles: [Role];
  companyName?: string;
  companyId?: string;
  memberships?: SessionMembership[];
};
export type SessionSnapshot = { revision: string; token: string; user: SessionUser | null };
export const EMPTY_SESSION: SessionSnapshot = { revision: 'signed-out', token: '', user: null };

export function sessionIdentity({ revision, token }: SessionSnapshot) {
  return `${revision}\0${token}`;
}

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>;
// Clear older browser keys at sign-in and logout, including the retired fixed-company key.
const legacyKeys = [
  'ems-session-v1',
  'ems-token',
  'token',
  'ems-user',
  'roles',
  'email',
  'companyKey',
  'ems-dashboard-person-scope',
];
function json(raw: string | null): unknown {
  try {
    return raw && raw.length <= 32000 ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
export function parseSessionUser(value: unknown): SessionUser | null {
  if (!value || typeof value !== 'object') return null;
  const user = value as Record<string, unknown>;
  if (
    typeof user.id !== 'string' ||
    !user.id ||
    typeof user.name !== 'string' ||
    typeof user.email !== 'string'
  )
    return null;
  if (!Array.isArray(user.roles) || user.roles.length !== 1 || !isWorkspaceRole(user.roles[0]))
    return null;
  const role = user.roles[0];
  const companyName =
    role !== 'ADMIN' && typeof user.companyName === 'string' ? user.companyName.trim() : '';
  const memberships: SessionMembership[] = [];
  if (role !== 'ADMIN' && (user.memberships !== undefined || user.companyId !== undefined)) {
    if (!Array.isArray(user.memberships) || typeof user.companyId !== 'string') return null;
    const seen = new Set<string>();
    for (const value of user.memberships) {
      if (!value || typeof value !== 'object') return null;
      const { companyId, companyName, employeeId } = value as Partial<SessionMembership>;
      if (typeof companyId !== 'string' || !companyId || seen.has(companyId) ||
        typeof companyName !== 'string' || typeof employeeId !== 'string' || !employeeId) return null;
      seen.add(companyId);
      memberships.push({ companyId, companyName, employeeId });
    }
    if (!memberships.some(({ companyId, employeeId }) => companyId === user.companyId && employeeId === user.id)) return null;
  }
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    roles: [role],
    ...(companyName ? { companyName } : {}),
    ...(memberships.length ? { companyId: user.companyId as string, memberships } : {}),
  };
}
/** Atomic browser identity record; no server authorization decision is stored here. */
export function createSessionStore(storage: Storage, notify: () => void, revision: () => string) {
  let cachedKey: string | null | undefined;
  let cached: SessionSnapshot = EMPTY_SESSION;
  function read(): SessionSnapshot {
    const raw = storage.getItem(SESSION_KEY);
    if (raw === cachedKey) return cached;
    cachedKey = raw;
    if (raw !== null) {
      const record = json(raw) as Partial<SessionSnapshot> | null;
      if (
        record &&
        typeof record.revision === 'string' &&
        typeof record.token === 'string' &&
        record.token.length <= 8192
      ) {
        const user = parseSessionUser(record.user);
        cached = {
          revision: record.revision,
          token: user ? record.token : '',
          user: record.token ? user : null,
        };
      } else cached = { revision: 'invalid-record', token: '', user: null };
    } else {
      cached = EMPTY_SESSION;
    }
    return cached;
  }
  const identity = () => sessionIdentity(read());
  function commit(token: string, user: SessionUser | null, rotate = true) {
    const previousRevision = read().revision;
    for (const key of legacyKeys) storage.removeItem(key);
    storage.setItem(
      SESSION_KEY,
      JSON.stringify({ revision: rotate ? revision() : previousRevision, token, user }),
    );
    cachedKey = undefined;
    notify();
  }
  return {
    read,
    identity,
    save(token: string, user: SessionUser) {
      const parsed = parseSessionUser(user);
      if (!token || token.length > 8192 || !parsed) throw new Error('Invalid login response.');
      commit(token, parsed);
    },
    clear(expectedIdentity?: string) {
      if (expectedIdentity !== undefined && identity() !== expectedIdentity) return;
      if (read().token || legacyKeys.some((key) => storage.getItem(key) !== null)) commit('', null);
    },
    updateUser(value: unknown, expectedIdentity: string) {
      if (identity() !== expectedIdentity) return;
      const user = parseSessionUser(value);
      const current = read();
      if (!user || !current.token) return;
      const next = user;
      if (JSON.stringify(next) !== JSON.stringify(current.user)) {
        const roleChange =
          !current.user ||
          current.user.id !== next.id ||
          JSON.stringify(current.user.roles) !== JSON.stringify(next.roles);
        commit(current.token, next, roleChange);
      }
    },
  };
}
