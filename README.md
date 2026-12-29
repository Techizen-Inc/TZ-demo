# Resilient Voice Agent & RAG Layer

## Interview prompt

We are building a voice assistant that answers user queries by pulling context from a REST-based RAG service. Your task is to design and implement the backend service layer responsible for connecting the voice agent to this RAG service. You must solve for two main issues:
1. Latency from the REST call: The RAG service is slow and blocking. How do you prevent it from holding up the LLM's response and the user's audio stream?
2. Resilience to failures: The RAG service frequently times out, returns 500 errors, or drops connections. How do you handle this without crashing the voice stream or leaving the user hanging?

## Getting started

Requires Node.js 20 or newer and npm.

```sh
npm install
```

Start the mock RAG service in a terminal:

```sh
npm run dev:rag
```

In another terminal, simulate a voice turn:

```sh
npm run simulate
```

Try a failure mode or interrupt an in-flight request:

```sh
npm run simulate -- --mode=flaky
npm run simulate -- --mode=timeout --barge-in-ms=400
```

With the mock service still running, execute the scenario suite:

```sh
npm run test:scenarios
```

The client is a deliberately naive baseline. The scenario suite describes behavior the candidate is expected to implement, so it will not pass until the client is made resilient.

## Candidate task

Implement `src/voice-agent/ragClient.ts`. The client should:

- Apply a per-request timeout.
- Retry transient errors only, with a bounded number of retries and exponential backoff plus jitter.
- Cancel immediately when the caller's `AbortSignal` fires, including during backoff sleeps.
- Return a structured, graceful fallback without throwing unhandled errors.
- Emit structured logs for requests, retries, failures, fallbacks, and cancellations.

The mock service offers normal, slow, flaky, timeout, bad-request, and malformed-response modes. The SSE endpoint is available at `GET /api/rag/stream` for candidates exploring streaming retrieval.
