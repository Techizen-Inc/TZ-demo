import { log } from "./logger";
import type { RollingStats } from "./latencyStats";

export interface StageStatsSet {
  endpointing: RollingStats;
  llmFirstToken: RollingStats;
  ttsFirstAudio: RollingStats;
}

export interface StageP95 {
  endpointing: number;
  llmFirstToken: number;
  ttsFirstAudio: number;
}

export interface BudgetConfig {
  /** Time from end of user speech to first audio, the product ceiling. */
  ceilingMs: number;
  minMs: number;
  maxMs: number;
  /** Used until every stage has enough samples. */
  defaultMs: number;
  minSamples: number;
  /** EMA weight given to the newest target, between 0 and 1. */
  smoothing: number;
  /** Largest change allowed per recompute. */
  maxStepMs: number;
  /** Log a warning when the raw target differs from the current budget by this much. */
  alertShiftMs: number;
}

export const defaultBudgetConfig: BudgetConfig = {
  ceilingMs: 1500,
  minMs: 200,
  maxMs: 1000,
  defaultMs: 500,
  minSamples: 200,
  smoothing: 0.2,
  maxStepMs: 100,
  alertShiftMs: 200,
};

export function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

/** clamp(ceiling - (p95 endpointing + p95 LLM first token + p95 TTS first audio), min, max) */
export function targetBudget(
  p95: StageP95,
  config: Pick<BudgetConfig, "ceilingMs" | "minMs" | "maxMs">,
): number {
  const fixedMs = p95.endpointing + p95.llmFirstToken + p95.ttsFirstAudio;
  return clamp(config.ceilingMs - fixedMs, config.minMs, config.maxMs);
}

export type RecomputeResult =
  | { kind: "insufficient_samples"; budgetMs: number }
  | { kind: "updated"; budgetMs: number; previousMs: number; targetMs: number };

export class AdaptiveBudget {
  private budgetMs: number;
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly stats: StageStatsSet,
    private readonly config: BudgetConfig = defaultBudgetConfig,
  ) {
    this.budgetMs = clamp(config.defaultMs, config.minMs, config.maxMs);
  }

  /** The RAG budget to use for a turn that starts now. */
  get current(): number {
    return this.budgetMs;
  }

  recompute(): RecomputeResult {
    const p95 = this.readP95();
    if (p95 === undefined) {
      return { kind: "insufficient_samples", budgetMs: this.budgetMs };
    }

    const previousMs = this.budgetMs;
    const targetMs = targetBudget(p95, this.config);

    const smoothed =
      this.config.smoothing * targetMs +
      (1 - this.config.smoothing) * previousMs;
    const step = clamp(
      smoothed - previousMs,
      -this.config.maxStepMs,
      this.config.maxStepMs,
    );
    this.budgetMs = clamp(
      previousMs + step,
      this.config.minMs,
      this.config.maxMs,
    );

    if (Math.abs(targetMs - previousMs) >= this.config.alertShiftMs) {
      log("warn", "budget.shift", {
        previousMs,
        targetMs,
        budgetMs: this.budgetMs,
        p95,
      });
    }
    log("info", "budget.recomputed", {
      previousMs,
      targetMs,
      budgetMs: this.budgetMs,
      p95,
    });

    return {
      kind: "updated",
      budgetMs: this.budgetMs,
      previousMs,
      targetMs,
    };
  }

  /** Recomputes on an interval. The timer is unref'd so it never keeps the process alive. */
  start(intervalMs = 15_000): void {
    this.stop();
    this.timer = setInterval(() => this.recompute(), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private readP95(): StageP95 | undefined {
    const { endpointing, llmFirstToken, ttsFirstAudio } = this.stats;
    const minSamples = Math.max(1, this.config.minSamples);

    if (
      endpointing.count < minSamples ||
      llmFirstToken.count < minSamples ||
      ttsFirstAudio.count < minSamples
    ) {
      return undefined;
    }

    const endpointingP95 = endpointing.percentile(0.95);
    const llmP95 = llmFirstToken.percentile(0.95);
    const ttsP95 = ttsFirstAudio.percentile(0.95);
    if (
      endpointingP95 === undefined ||
      llmP95 === undefined ||
      ttsP95 === undefined
    ) {
      return undefined;
    }

    return {
      endpointing: endpointingP95,
      llmFirstToken: llmP95,
      ttsFirstAudio: ttsP95,
    };
  }
}
