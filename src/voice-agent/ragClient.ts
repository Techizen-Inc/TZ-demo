export interface RagResult {
  status: "success" | "fallback" | "aborted";
  chunks: string[];
  fallbackMessage?: string;
  attempts: number;
  latencyMs: number;
}

export interface RagClientOptions {
  timeoutMs?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  mode?: string;
}

const ragEndpoint = "http://localhost:3001/api/rag/query";

export async function fetchRagContext(
  query: string,
  signal?: AbortSignal,
  options: RagClientOptions = {},
): Promise<RagResult> {
  const startedAt = Date.now();

  // TODO: Add a per-request timeout and combine it with the caller's AbortSignal.
  // TODO: Classify transient errors and retry them with bounded exponential backoff and jitter.
  // TODO: Make caller cancellation immediate, including while a retry is sleeping.
  // TODO: Return a safe structured fallback for failures instead of propagating errors.
  // TODO: Emit structured logs for requests, retries, failures, fallbacks, and cancellation.
  const response = await fetch(ragEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, mode: options.mode ?? "normal" }),
    signal,
  });
  const payload = (await response.json()) as {
    chunks: Array<{ text: string }>;
  };

  return {
    status: "success",
    chunks: payload.chunks.map((chunk) => chunk.text),
    attempts: 1,
    latencyMs: Date.now() - startedAt,
  };
}
