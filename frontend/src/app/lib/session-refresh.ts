/** Reuse a recent server-verified rendering profile for this browser session. */
export function createSessionRefresher<T>(readIdentity: () => string, readToken: () => string,
  readUser: () => T | null, load: () => Promise<T>, now: () => number = Date.now) {
  let lastIdentity = '';
  let lastSuccess = -Infinity;
  let pending: { identity: string; promise: Promise<T> } | undefined;
  function markVerified(identity: string) {
    if (identity === readIdentity()) {
      lastIdentity = identity;
      lastSuccess = now();
    }
  }
  function refresh(force = false): Promise<T | null> {
    if (!readToken()) return Promise.resolve(null);
    const identity = readIdentity();
    if (pending?.identity === identity) return pending.promise;
    if (!force && identity === lastIdentity && now() - lastSuccess < 30000) return Promise.resolve(readUser());
    const promise = load().then(
      (user) => {
        markVerified(identity);
        return user;
      },
      (error: unknown) => {
        if (identity === lastIdentity) lastSuccess = -Infinity;
        throw error;
      },
    );
    pending = { identity, promise };
    void promise.finally(() => { if (pending?.promise === promise) pending = undefined; }).catch(() => {});
    return promise;
  }
  return Object.assign(refresh, { markVerified });
}
