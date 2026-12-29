import { AdaptiveBudget, defaultBudgetConfig, type StageStatsSet } from "./adaptiveBudget";
import { log } from "./logger";
import { RollingStats } from "./latencyStats";
import { mockProfiles, runMockStage } from "./mockStages";
import { fetchRagContext } from "./ragClient";

function getOption(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv
    .slice(2)
    .find((argument) => argument.startsWith(prefix))
    ?.slice(prefix.length);
}

function parseNonNegative(name: string, value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`--${name} must be a non-negative number`);
  }
  return parsed;
}

async function runTurn(
  turn: number,
  query: string,
  mode: string,
  bargeInMs: number | undefined,
  budget: AdaptiveBudget,
  stats: StageStatsSet,
): Promise<void> {
  const controller = new AbortController();
  const interruption =
    bargeInMs === undefined
      ? undefined
      : setTimeout(() => {
          console.log(`[USER] Barge-in after ${bargeInMs}ms`);
          controller.abort();
        }, bargeInMs);

  const turnStartedAt = performance.now();
  console.log(`[STT] Transcribed user query: "${query}"`);

  try {
    const endpointing = await runMockStage(mockProfiles.endpointing, controller.signal);
    if (endpointing === undefined) {
      console.log(`[TURN ${turn}] Cancelled during endpointing`);
      return;
    }
    stats.endpointing.record(endpointing);

    const ragBudgetMs = budget.current;
    const rag = await fetchRagContext(query, controller.signal, {
      mode,
      budgetMs: ragBudgetMs,
    });
    console.log(
      `[RAG] ${rag.status} in ${rag.latencyMs}ms (${rag.attempts} attempt(s), budget ${ragBudgetMs}ms)`,
    );
    if (rag.status === "aborted") {
      return;
    }

    const llm = await runMockStage(mockProfiles.llmFirstToken, controller.signal);
    if (llm === undefined) {
      console.log(`[TURN ${turn}] Cancelled during LLM`);
      return;
    }
    stats.llmFirstToken.record(llm);
    console.log(`[LLM] First token after ${Math.round(llm)}ms`);

    const tts = await runMockStage(mockProfiles.ttsFirstAudio, controller.signal);
    if (tts === undefined) {
      console.log(`[TURN ${turn}] Cancelled during TTS`);
      return;
    }
    stats.ttsFirstAudio.record(tts);

    const timeToFirstAudioMs = Math.round(performance.now() - turnStartedAt);
    console.log(`[TTS] Playing audio at +${timeToFirstAudioMs}ms`);
    log("info", "turn.complete", {
      turn,
      ragStatus: rag.status,
      ragBudgetMs,
      ragLatencyMs: rag.latencyMs,
      timeToFirstAudioMs,
    });
  } finally {
    if (interruption !== undefined) {
      clearTimeout(interruption);
    }
  }
}

async function main() {
  const mode = getOption("mode") ?? "normal";
  const turns = parseNonNegative("turns", getOption("turns")) ?? 1;
  const bargeInMs = parseNonNegative("barge-in-ms", getOption("barge-in-ms"));
  const minSamples =
    parseNonNegative("min-samples", getOption("min-samples")) ??
    defaultBudgetConfig.minSamples;

  const stats: StageStatsSet = {
    endpointing: new RollingStats(),
    llmFirstToken: new RollingStats(),
    ttsFirstAudio: new RollingStats(),
  };
  const budget = new AdaptiveBudget(stats, { ...defaultBudgetConfig, minSamples });
  const query = "What is the return policy?";

  console.log(`[BUDGET] Starting RAG budget ${budget.current}ms`);
  for (let turn = 1; turn <= turns; turn += 1) {
    await runTurn(turn, query, mode, bargeInMs, budget, stats);
  }

  const result = budget.recompute();
  if (result.kind === "updated") {
    console.log(
      `[BUDGET] Recomputed ${result.previousMs}ms -> ${result.budgetMs}ms (target ${Math.round(result.targetMs)}ms)`,
    );
  } else {
    console.log(
      `[BUDGET] Kept ${result.budgetMs}ms (not enough samples yet, need ${minSamples} per stage)`,
    );
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Usage error: ${message}`);
  process.exitCode = 1;
});
