export function routeKey(href: string, current: string): string | null {
  try {
    const base = new URL(current);
    const url = new URL(href, base);
    return url.origin === base.origin ? url.pathname + url.search : null;
  } catch {
    return null;
  }
}
export function sectionForPath(path: string) {
  if (path === '/tasks/repeat' || path.startsWith('/tasks/repeat/')) return 'repeat-tasks' as const;
  const root = path.split('/')[1];
  if (root === 'dashboard') return 'overview' as const;
  if (root === 'my-account') return 'account' as const;
  if (root === 'owners') return 'employees' as const;
  if (root === 'assistance') return 'assistance' as const;
  if (['tasks', 'companies', 'employees', 'daily-reports', 'activity'].includes(root))
    return root as 'tasks' | 'companies' | 'employees' | 'daily-reports' | 'activity';
  return null;
}
/** Only completion of the latest destination may dismiss its overlay. */
export function createNavigationTracker(
  show: (loading: boolean) => void,
  schedule: (callback: () => void, delay: number) => unknown,
  cancel: (timer: unknown) => void,
) {
  let target: string | undefined;
  let generation = 0;
  let hide: unknown;
  let safety: unknown;
  function clearTimers() {
    if (hide !== undefined) cancel(hide);
    if (safety !== undefined) cancel(safety);
    hide = safety = undefined;
  }
  function reset() {
    generation++;
    target = undefined;
    clearTimers();
    show(false);
  }
  return {
    start(href: string, current: string) {
      const next = routeKey(href, current);
      if (!next || next === routeKey(current, current)) return;
      clearTimers();
      const owner = ++generation;
      target = next;
      show(true);
      safety = schedule(() => {
        if (owner === generation) reset();
      }, 8000);
    },
    complete(href: string) {
      if (!target || routeKey(href, href) !== target) return;
      const owner = generation;
      if (hide !== undefined) cancel(hide);
      hide = schedule(() => {
        if (owner === generation) reset();
      }, 280);
    },
    reset,
    dispose() {
      generation++;
      clearTimers();
      target = undefined;
    },
  };
}
