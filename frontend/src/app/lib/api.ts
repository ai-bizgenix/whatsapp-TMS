import { clearAuth, getSessionIdentity, getToken, getUser, sessionStore } from './auth';
import { createApiTransport, logoutSession } from './api-transport';
import { getCompanyId, getCompanyRevision } from './company-selection';
import { parseSessionUser } from './session-store';
export { getToken } from './auth';
export { ApiError, isAuthenticationFailure } from './api-transport';
const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? (process.env.NEXT_PUBLIC_API_URL || '/api');
const codeScopedReport = /^\/reports\/daily-task-report\/[^/?]+(?:\?|$)/;

const session = {
  token: getToken,
  identity: sessionStore.identity,
  activeCompany: () => getUser()?.companyId,
  observe: sessionStore.updateUser,
  validUser: (data: unknown) => !!parseSessionUser(data),
  clear: (identity: string) => {
    if (sessionStore.identity() === identity) clearAuth();
  },
};
const transport = createApiTransport(API_BASE, session);

export function requestSession(companyId?: string) {
  return transport<unknown>('/auth/session', {
    headers: companyId ? { 'x-company-id': companyId } : undefined,
    signal: AbortSignal.timeout(10000),
  });
}

export function requestLogin(credentials: { email: string; password: string }) {
  return transport<{ data?: unknown }>(
    '/auth/login',
    { method: 'POST', body: JSON.stringify(credentials), signal: AbortSignal.timeout(30000) },
    '',
  );
}

export const logout = () => logoutSession(transport, session);

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  return request<T>(path, init);
}

export function apiBlob(path: string, init?: RequestInit) {
  return request<Blob>(path, init, 'blob');
}

async function request<T>(path: string, init?: RequestInit, responseType?: 'blob'): Promise<T> {
  const memberCompany = getUser()?.companyId;
  if (path === '/auth/session' && memberCompany) {
    const headers = new Headers(init?.headers);
    if (!headers.has('x-company-id')) headers.set('x-company-id', memberCompany);
    return transport<T>(path, { ...init, headers }, undefined, responseType);
  }
  // The fixed report code determines company membership on the server.
  if (codeScopedReport.test(path) || !/^\/(tasks|task-recurrences|employees|temporary-employees|dashboard|reports)(?:[/?]|$)/.test(path)) {
    return transport<T>(path, init, undefined, responseType);
  }
  const session = getSessionIdentity();
  const companyId = memberCompany ?? getCompanyId(session);
  const revision = getCompanyRevision(session);
  const headers = new Headers(init?.headers);
  if (companyId && !headers.has('x-company-id')) headers.set('x-company-id', companyId);
  const data = await transport<T>(path, { ...init, headers }, undefined, responseType);
  if (session !== getSessionIdentity() || getCompanyRevision(session) !== revision) {
    throw new DOMException('The selected company changed.', 'AbortError');
  }
  return data;
}
