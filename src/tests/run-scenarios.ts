import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fetchRagContext } from "../voice-agent/ragClient";

const scenarios = [
  async () => {
    const result = await fetchRagContext("scenario-normal", undefined, {
      mode: "normal",
    });
    assert.equal(result.status, "success");
    assert.ok(result.chunks.length > 0);
    assert.ok(result.latencyMs < 1_000, "normal response should be quick");
  },
  async () => {
    const result = await fetchRagContext(
      `scenario-flaky-${randomUUID()}`,
      undefined,
      {
        mode: "flaky",
        maxRetries: 2,
        baseDelayMs: 25,
      },
    );
    assert.equal(result.status, "success");
    assert.equal(result.attempts, 3);
  },
  async () => {
    const result = await fetchRagContext("scenario-bad-request", undefined, {
      mode: "bad_request",
      maxRetries: 3,
    });
    assert.equal(result.status, "fallback");
    assert.equal(result.attempts, 1);
  },
  async () => {
    const controller = new AbortController();
    const safetyAbort = setTimeout(() => controller.abort(), 2_000);

    try {
      const result = await fetchRagContext(
        "scenario-timeout",
        controller.signal,
        {
          mode: "timeout",
          timeoutMs: 250,
          maxRetries: 2,
          baseDelayMs: 25,
        },
      );
      assert.equal(result.status, "fallback");
      assert.equal(result.attempts, 3);
      assert.ok(result.fallbackMessage);
      assert.ok(result.latencyMs < 2_000, "timeout retries should be bounded");
    } finally {
      clearTimeout(safetyAbort);
    }
  },
  async () => {
    const controller = new AbortController();
    const startedAt = Date.now();
    const request = fetchRagContext(
      "scenario-barge-in",
      controller.signal,
      {
        mode: "timeout",
        timeoutMs: 100,
        maxRetries: 4,
        baseDelayMs: 1_000,
      },
    );
    const interruption = setTimeout(() => controller.abort(), 350);

    try {
      const result = await request;
      assert.equal(result.status, "aborted");
      assert.ok(Date.now() - startedAt < 1_000, "barge-in should exit promptly");
    } finally {
      clearTimeout(interruption);
      controller.abort();
    }
  },
];

const names = [
  "Happy Path (normal)",
  "Transient Failure Recovery (flaky)",
  "Permanent Error Fast-Fail (bad_request)",
  "Timeout & Fallback (timeout)",
  "Mid-Retry Barge-In (timeout)",
];

async function runScenario(name: string, scenario: () => Promise<void>) {
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;

  try {
    await Promise.race([
      scenario(),
      new Promise<never>((_resolve, reject) => {
        deadlineTimer = setTimeout(
          () => reject(new Error("Scenario exceeded its 10-second limit")),
          10_000,
        );
        deadlineTimer.unref();
      }),
    ]);
    console.log(`PASS ${name}`);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`FAIL ${name}: ${message}`);
    return false;
  } finally {
    if (deadlineTimer !== undefined) {
      clearTimeout(deadlineTimer);
    }
  }
}

async function main() {
  let passed = 0;
  for (let index = 0; index < scenarios.length; index += 1) {
    if (await runScenario(names[index], scenarios[index])) {
      passed += 1;
    }
  }

  console.log(`\n${passed}/${scenarios.length} scenarios passed.`);
  if (passed !== scenarios.length) {
    process.exitCode = 1;
  }
}

void main();
