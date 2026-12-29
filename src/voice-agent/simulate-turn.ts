import { fetchRagContext, type RagClientOptions } from "./ragClient";

function getOption(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv
    .slice(2)
    .find((argument) => argument.startsWith(prefix))
    ?.slice(prefix.length);
}

async function main() {
  const mode = getOption("mode") ?? "normal";
  const bargeInValue = getOption("barge-in-ms");
  const bargeInMs =
    bargeInValue === undefined ? undefined : Number(bargeInValue);

  if (
    bargeInMs !== undefined &&
    (!Number.isFinite(bargeInMs) || bargeInMs < 0)
  ) {
    console.error("Usage: --barge-in-ms must be a non-negative number");
    process.exitCode = 1;
    return;
  }

  const query = "What is the return policy?";
  const startedAt = Date.now();
  const controller = new AbortController();
  const options: RagClientOptions = { mode };
  const interruption =
    bargeInMs === undefined
      ? undefined
      : setTimeout(() => {
          console.log(`[USER] Barge-in after ${bargeInMs}ms`);
          controller.abort();
        }, bargeInMs);

  console.log(`[STT] Transcribed user query: "${query}"`);

  try {
    const result = await fetchRagContext(query, controller.signal, options);
    console.log(
      `[RAG] ${result.status} in ${result.latencyMs}ms (${result.attempts} attempt(s))`,
    );
    console.log(`[LLM] Generating response at +${Date.now() - startedAt}ms`);
    console.log(`[TTS] Playing audio at +${Date.now() - startedAt}ms`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[RAG] Request failed: ${message}`);
    process.exitCode = 1;
  } finally {
    if (interruption !== undefined) {
      clearTimeout(interruption);
    }
  }
}

void main();
