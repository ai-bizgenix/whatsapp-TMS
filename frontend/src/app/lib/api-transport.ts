export class ApiError extends Error {
  status: number;
  authenticationFailure: boolean;
  constructor(status: number, message: string, authenticationFailure = false) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.authenticationFailure = authenticationFailure;
  }
}
export const isAuthenticationFailure = (error: unknown) =>
  error instanceof ApiError && error.authenticationFailure;
type Session = {
  token: () => string;
  identity: () => string;
  activeCompany?: () => string | undefined;
  clear: (identity: string) => void;
  observe: (data: unknown, identity: string) => void;
  validUser: (data: unknown) => boolean;
};

export async function logoutSession(
  request: (path: string, init: RequestInit) => Promise<unknown>,
  session: Pick<Session, 'identity' | 'clear'>,
) {
  const identity = session.identity();
  try {
    await request('/auth/logout', { method: 'POST', signal: AbortSignal.timeout(10000) });
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 401)) throw error;
  }
  session.clear(identity);
}

export function createApiTransport(base: string, session: Session, fetcher: typeof fetch = fetch) {
  const probes = new Map<string, Promise<boolean | null>>();
  async function probe(token: string, identity: string) {
    const existing = probes.get(identity);
    if (existing) return existing;
    const promise = (async () => {
      try {
        const headers = new Headers({ authorization: `Bearer ${token}` });
        const company = session.activeCompany?.();
        if (company) headers.set('x-company-id', company);
        const res = await fetcher(`${base}/auth/session`, {
          headers,
          cache: 'no-store',
          signal: AbortSignal.timeout(10000),
        });
        if (res.status === 401) return false;
        if (!res.ok) return null;
        const data = await res.json();
        if (!session.validUser(data)) return null;
        session.observe(data, identity);
        return true;
      } catch {
        return null;
      } // Unknown authentication on probe failure; never evidence for logout.
    })();
    probes.set(identity, promise);
    try {
      return await promise;
    } finally {
      if (probes.get(identity) === promise) probes.delete(identity);
    }
  }
  return async function request<T>(
    path: string,
    init: RequestInit = {},
    explicitToken?: string,
    responseType?: 'blob',
  ): Promise<T> {
    const token = explicitToken ?? session.token();
    const identity = session.identity();
    const current = () => identity === session.identity() && !init.signal?.aborted;
    const headers = new Headers(init.headers);
    if (!headers.has('content-type') && !(init.body instanceof FormData))
      headers.set('content-type', 'application/json');
    if (token && !headers.has('authorization')) headers.set('authorization', `Bearer ${token}`);
    const ownsSession =
      !!token && token === session.token() && headers.get('authorization') === `Bearer ${token}`;
    const res = await fetcher(`${base}${path}`, { ...init, headers, cache: 'no-store' });
    if (res.ok && responseType === 'blob') {
      const blob = await res.blob();
      if (!current()) throw new DOMException('Request belongs to an obsolete session.', 'AbortError');
      return blob as T;
    }
    const text = res.status === 204 ? '' : await res.text();
    if (!current()) throw new DOMException('Request belongs to an obsolete session.', 'AbortError');
    let data: unknown;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      if (res.ok) throw new ApiError(res.status, 'Invalid JSON response.');
      data = text;
    }
    if (!res.ok) {
      const message =
        data && typeof data === 'object' && 'message' in data
          ? String(data.message)
          : text || `API error ${res.status}`;
      let authenticationFailure = false;
      if (res.status === 401 && ownsSession && token === session.token()) {
        const valid =
          path === '/auth/session' || path === '/auth/logout'
            ? false
            : await probe(token, identity);
        if (!current())
          throw new DOMException('Request belongs to an obsolete session.', 'AbortError');
        authenticationFailure = valid === false;
        if (authenticationFailure) session.clear(identity);
      }
      throw new ApiError(res.status, message, authenticationFailure);
    }
    if (ownsSession && path === '/auth/session' && session.validUser(data))
      session.observe(data, identity);
    return data as T;
  };
}
