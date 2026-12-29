/**
 * Fixed-size ring buffer of the most recent samples. Once full, the oldest
 * sample is overwritten, so percentiles reflect recent traffic only.
 */
export class RollingStats {
  private readonly values: number[] = [];
  private next = 0;

  constructor(private readonly capacity = 2000) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new RangeError("capacity must be a positive integer");
    }
  }

  record(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) {
      return;
    }

    if (this.values.length < this.capacity) {
      this.values.push(ms);
    } else {
      this.values[this.next] = ms;
    }
    this.next = (this.next + 1) % this.capacity;
  }

  get count(): number {
    return this.values.length;
  }

  /** Nearest-rank percentile, p in (0, 1]. Undefined when there are no samples. */
  percentile(p: number): number | undefined {
    if (this.values.length === 0) {
      return undefined;
    }

    const sorted = [...this.values].sort((a, b) => a - b);
    const rank = Math.ceil(p * sorted.length) - 1;
    return sorted[Math.min(sorted.length - 1, Math.max(0, rank))];
  }
}
