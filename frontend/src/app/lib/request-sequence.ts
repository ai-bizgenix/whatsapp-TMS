/** Component-local request ownership; no response or authorization cache. */
export function createRequestSequence(readIdentity: () => string) {
  let active: AbortController | undefined;
  return {
    begin() {
      active?.abort();
      const controller = new AbortController();
      const identity = readIdentity();
      active = controller;
      return {
        signal: controller.signal,
        isCurrent: () => active === controller && !controller.signal.aborted && readIdentity() === identity,
        cancel: () => controller.abort(),
      };
    },
    cancel() {
      active?.abort();
      active = undefined;
    },
  };
}
