export interface Deadline {
  readonly totalMs: number;
  remainingMs(): number;
}

/**
 * A deadline measured on a monotonic clock, so wall-clock adjustments
 * cannot shorten or extend a turn.
 */
export function createDeadline(totalMs: number): Deadline {
  const endsAt = performance.now() + totalMs;

  return {
    totalMs,
    remainingMs: () => Math.max(0, endsAt - performance.now()),
  };
}
