import { randomUUID } from "node:crypto";
import { createAttempt, sleep } from "./abort";
import { log } from "./logger";
import { createDeadline } from "./turnBudget";

export type RagFailureReason =
  | "cancelled"
  | "attempt_timeout"
  | "network_error"
  | "http_server_error"
  | "http_client_error"
  | "malformed_response"
  | "empty_results"
  | "retries_exhausted"
  | "budget_exhausted"
  | "unexpected_error";

export interface RagResult {
  status: "success" | "fallback" | "aborted";
  chunks: string[];
  fallbackMessage?: string;
  reason?: RagFailureReason;
  attempts: number;
  latencyMs: number;
  requestId: string;
}

export interface RagClientOptions {
  /** Timeout for one attempt. Default 300 ms. */
  timeoutMs?: number;
  /** Retries after the first attempt. Default 2. */
  maxRetries?: number;
  /** Backoff base. Default 100 ms. */
  baseDelayMs?: number;
  /** Backoff cap. Default 400 ms. */
  maxDelayMs?: number;
  /**
   * Total time this call may take, from the turn's RAG budget. Optional: when
   * omitted, only the attempt count and timeouts limit the call.
   */
  budgetMs?: number;
  mode?: string;
  requestId?: string;
}

const ragEndpoint = "http://localhost:3001/api/rag/query";

export const ragFallbackMessage =
  "I couldn't look that up right now. Let me answer from general knowledge.";

type AttemptOutcome =
  | { kind: "ok"; chunks: string[] }
  | { kind: "cancelled" }
  | { kind: "retryable"; reason: RagFailureReason }
  | { kind: "permanent"; reason: RagFailureReason };

export async function fetchRagContext(
  query: string,
  signal?: AbortSignal,
  options: RagClientOptions = {},
): Promise<RagResult> {
  const requestId = options.requestId ?? randomUUID();
  const startedAt = performance.now();
  const timeoutMs = options.timeoutMs ?? 300;
  const maxRetries = Math.max(0, options.maxRetries ?? 2);
  const baseDelayMs = options.baseDelayMs ?? 100;
  const maxDelayMs = options.maxDelayMs ?? 400;
  const mode = options.mode ?? "normal";
  const deadline =
    options.budgetMs === undefined ? undefined : createDeadline(options.budgetMs);

  let attempts = 0;
  const latencyMs = () => Math.round(performance.now() - startedAt);

  const finish = (
    status: RagResult["status"],
    chunks: string[],
    reason?: RagFailureReason,
  ): RagResult => ({
    status,
    chunks,
    fallbackMessage: status === "fallback" ? ragFallbackMessage : undefined,
    reason,
    attempts,
    latencyMs: latencyMs(),
    requestId,
  });

  const cancelled = (): RagResult => {
    log("warn", "rag.cancelled", { requestId, attempts, latencyMs: latencyMs() });
    return finish("aborted", [], "cancelled");
  };

  const fallback = (reason: RagFailureReason): RagResult => {
    log("warn", "rag.fallback", {
      requestId,
      reason,
      attempts,
      latencyMs: latencyMs(),
    });
    return finish("fallback", [], reason);
  };

  log("info", "rag.request", {
    requestId,
    mode,
    budgetMs: options.budgetMs,
    timeoutMs,
    maxRetries,
  });

  try {
    for (let attempt = 1; attempt <= maxRetries + 1; attempt += 1) {
      if (signal?.aborted) {
        return cancelled();
      }

      const remainingMs = deadline?.remainingMs() ?? Number.POSITIVE_INFINITY;
      if (remainingMs <= 0) {
        return fallback("budget_exhausted");
      }

      attempts = attempt;
      const outcome = await attemptOnce(
        query,
        mode,
        signal,
        Math.min(timeoutMs, remainingMs),
      );

      if (outcome.kind === "ok") {
        log("info", "rag.success", {
          requestId,
          attempts,
          chunks: outcome.chunks.length,
          latencyMs: latencyMs(),
        });
        return finish("success", outcome.chunks);
      }

      if (outcome.kind === "cancelled") {
        return cancelled();
      }

      if (outcome.kind === "permanent") {
        return fallback(outcome.reason);
      }

      log("warn", "rag.attempt_failed", {
        requestId,
        attempt,
        reason: outcome.reason,
        latencyMs: latencyMs(),
      });

      if (attempt > maxRetries) {
        return fallback("retries_exhausted");
      }

      const delayMs = backoffDelay(attempt, baseDelayMs, maxDelayMs);
      if (delayMs >= remainingMs) {
        return fallback("budget_exhausted");
      }

      log("info", "rag.retry", {
        requestId,
        nextAttempt: attempt + 1,
        delayMs: Math.round(delayMs),
        reason: outcome.reason,
      });

      const slept = await sleep(delayMs, signal);
      if (!slept) {
        return cancelled();
      }
    }

    return fallback("retries_exhausted");
  } catch (error) {
    // Anything not handled above must not reach the voice pipeline as a throw.
    log("error", "rag.unexpected_error", {
      requestId,
      attempts,
      message: error instanceof Error ? error.message : String(error),
    });
    return fallback("unexpected_error");
  }
}

async function attemptOnce(
  query: string,
  mode: string,
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<AttemptOutcome> {
  const attempt = createAttempt(callerSignal, timeoutMs);

  try {
    const response = await fetch(ragEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, mode }),
      signal: attempt.signal,
    });

    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return isRetryableStatus(response.status)
        ? { kind: "retryable", reason: "http_server_error" }
        : { kind: "permanent", reason: "http_client_error" };
    }

    // Read as text first: a dropped connection here is transient, while a
    // body that fails to parse is a permanent upstream fault.
    const text = await response.text();

    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      return { kind: "permanent", reason: "malformed_response" };
    }

    const chunks = parseChunks(payload);
    if (chunks === undefined) {
      return { kind: "permanent", reason: "malformed_response" };
    }
    if (chunks.length === 0) {
      return { kind: "permanent", reason: "empty_results" };
    }

    return { kind: "ok", chunks };
  } catch {
    if (callerSignal?.aborted) {
      return { kind: "cancelled" };
    }
    if (attempt.timedOut()) {
      return { kind: "retryable", reason: "attempt_timeout" };
    }
    return { kind: "retryable", reason: "network_error" };
  } finally {
    attempt.dispose();
  }
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

function parseChunks(payload: unknown): string[] | undefined {
  if (typeof payload !== "object" || payload === null) {
    return undefined;
  }

  const chunks = (payload as { chunks?: unknown }).chunks;
  if (!Array.isArray(chunks)) {
    return undefined;
  }

  const texts: string[] = [];
  for (const chunk of chunks) {
    const text =
      typeof chunk === "object" && chunk !== null
        ? (chunk as { text?: unknown }).text
        : undefined;
    if (typeof text !== "string") {
      return undefined;
    }
    texts.push(text);
  }
  return texts;
}

/** Exponential backoff with full jitter: uniform in [0, min(cap, base * 2^(attempt-1))). */
function backoffDelay(attempt: number, baseMs: number, maxMs: number): number {
  const cap = Math.min(maxMs, baseMs * 2 ** (attempt - 1));
  return Math.random() * cap;
}
