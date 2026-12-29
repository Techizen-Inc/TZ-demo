import assert from "node:assert/strict";
import {
  AdaptiveBudget,
  clamp,
  defaultBudgetConfig,
  targetBudget,
  type BudgetConfig,
  type StageStatsSet,
} from "../voice-agent/adaptiveBudget";
import { RollingStats } from "../voice-agent/latencyStats";

const tests: Array<[string, () => void]> = [];
const test = (name: string, fn: () => void) => tests.push([name, fn]);

function statsWith(endpoint: number, llm: number, tts: number, samples: number): StageStatsSet {
  const set: StageStatsSet = {
    endpointing: new RollingStats(),
    llmFirstToken: new RollingStats(),
    ttsFirstAudio: new RollingStats(),
  };
  for (let i = 0; i < samples; i += 1) {
    set.endpointing.record(endpoint);
    set.llmFirstToken.record(llm);
    set.ttsFirstAudio.record(tts);
  }
  return set;
}

const testConfig: BudgetConfig = { ...defaultBudgetConfig, minSamples: 5 };

test("clamp keeps values inside the range", () => {
  assert.equal(clamp(50, 200, 1000), 200);
  assert.equal(clamp(1500, 200, 1000), 1000);
  assert.equal(clamp(600, 200, 1000), 600);
});

test("targetBudget applies ceiling minus the summed p95 stages", () => {
  const target = targetBudget(
    { endpointing: 300, llmFirstToken: 350, ttsFirstAudio: 150 },
    { ceilingMs: 1500, minMs: 200, maxMs: 1000 },
  );
  assert.equal(target, 700);
});

test("targetBudget clamps to the floor and the ceiling", () => {
  const bounds = { ceilingMs: 1500, minMs: 200, maxMs: 1000 };
  assert.equal(
    targetBudget({ endpointing: 500, llmFirstToken: 500, ttsFirstAudio: 500 }, bounds),
    200,
  );
  assert.equal(
    targetBudget({ endpointing: 0, llmFirstToken: 0, ttsFirstAudio: 0 }, bounds),
    1000,
  );
});

test("starts at the default and keeps it until every stage has enough samples", () => {
  const stats = statsWith(300, 350, 150, 3);
  const budget = new AdaptiveBudget(stats, testConfig);

  assert.equal(budget.current, defaultBudgetConfig.defaultMs);
  const result = budget.recompute();
  assert.equal(result.kind, "insufficient_samples");
  assert.equal(budget.current, defaultBudgetConfig.defaultMs);
});

test("smooths toward the target with EMA and respects the step limit", () => {
  // Target is 1500 - 800 = 700. Smoothed: 0.2 * 700 + 0.8 * 500 = 540.
  // The step from 500 is 40, which is inside the 100 ms limit.
  const stats = statsWith(300, 350, 150, 5);
  const budget = new AdaptiveBudget(stats, testConfig);

  const result = budget.recompute();
  assert.equal(result.kind, "updated");
  assert.equal(budget.current, 540);
});

test("a large target change is limited to one step per recompute", () => {
  // Target is clamped to the 200 floor. Smoothed: 0.2 * 200 + 0.8 * 1000 = 840,
  // which is a -160 move from 1000. The 100 ms step limit caps it at 900.
  const stats = statsWith(500, 500, 500, 5);
  const config: BudgetConfig = { ...testConfig, defaultMs: 1000 };
  const budget = new AdaptiveBudget(stats, config);

  budget.recompute();
  assert.equal(budget.current, 900);
});

test("never leaves the configured bounds", () => {
  const stats = statsWith(2000, 2000, 2000, 5);
  const budget = new AdaptiveBudget(stats, testConfig);

  // EMA approaches the floor asymptotically, so check bounds and convergence.
  for (let i = 0; i < 50; i += 1) {
    budget.recompute();
    assert.ok(budget.current >= testConfig.minMs, "must not drop below the floor");
    assert.ok(budget.current <= testConfig.maxMs, "must not exceed the ceiling");
  }
  assert.ok(budget.current - testConfig.minMs < 1, `should converge to the floor, got ${budget.current}`);
});

test("rolling stats drop the oldest samples once full", () => {
  const stats = new RollingStats(3);
  [100, 100, 100, 900, 900, 900].forEach((ms) => stats.record(ms));

  assert.equal(stats.count, 3);
  assert.equal(stats.percentile(0.95), 900);
});

test("rolling stats ignore invalid samples", () => {
  const stats = new RollingStats();
  stats.record(Number.NaN);
  stats.record(-5);
  assert.equal(stats.count, 0);
  assert.equal(stats.percentile(0.95), undefined);
});

let failed = 0;
for (const [name, fn] of tests) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (error) {
    failed += 1;
    const message = error instanceof Error ? error.message : String(error);
    console.error(`FAIL ${name}: ${message}`);
  }
}

console.log(`\n${tests.length - failed}/${tests.length} unit tests passed.`);
if (failed > 0) {
  process.exitCode = 1;
}
