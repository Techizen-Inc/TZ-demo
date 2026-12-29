export interface Attempt {
  signal: AbortSignal;
  /** True only if this attempt's own timer fired (not the caller aborting). */
  timedOut(): boolean;
  dispose(): void;
}

/**
 * One attempt with its own timeout that also follows the parent signal.
 * Callers can tell a caller abort (parent.aborted) apart from an attempt
 * timeout (timedOut()).
 */
export function createAttempt(
  parent: AbortSignal | undefined,
  timeoutMs: number,
): Attempt {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException("Attempt timed out", "TimeoutError"));
  }, timeoutMs);

  const onParentAbort = () => controller.abort(parent?.reason);
  if (parent) {
    if (parent.aborted) {
      onParentAbort();
    } else {
      parent.addEventListener("abort", onParentAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose() {
      clearTimeout(timer);
      parent?.removeEventListener("abort", onParentAbort);
    },
  };
}

/**
 * Sleeps for `ms`. Resolves true when the full time passed and false when the
 * signal aborted first, so callers can stop immediately.
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
