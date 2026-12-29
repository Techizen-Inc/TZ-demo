import { sleep } from "./abort";

export interface StageProfile {
  baseMs: number;
  jitterMs: number;
  /** Probability that a sample lands in the slow tail. */
  tailChance: number;
  tailMultiplier: number;
}

/**
 * Stand-ins for the endpointing, LLM, and TTS stages, which are not in this
 * repo. Each sample is mostly near `baseMs`, with an occasional slow tail,
 * so the p95 values behave like real ones.
 */
export const mockProfiles = {
  endpointing: {
    baseMs: 250,
    jitterMs: 60,
    tailChance: 0.05,
    tailMultiplier: 2,
  },
  llmFirstToken: {
    baseMs: 320,
    jitterMs: 80,
    tailChance: 0.05,
    tailMultiplier: 2.2,
  },
  ttsFirstAudio: {
    baseMs: 120,
    jitterMs: 40,
    tailChance: 0.03,
    tailMultiplier: 2,
  },
} satisfies Record<string, StageProfile>;

export function sampleStageMs(profile: StageProfile): number {
  const base = profile.baseMs + (Math.random() * 2 - 1) * profile.jitterMs;
  const tail = Math.random() < profile.tailChance ? profile.tailMultiplier : 1;
  return Math.max(10, base * tail);
}

/**
 * Waits out one simulated stage and returns the measured duration, or
 * undefined if the signal aborted first.
 */
export async function runMockStage(
  profile: StageProfile,
  signal?: AbortSignal,
): Promise<number | undefined> {
  const plannedMs = sampleStageMs(profile);
  const startedAt = performance.now();
  const finished = await sleep(plannedMs, signal);
  return finished ? performance.now() - startedAt : undefined;
}
