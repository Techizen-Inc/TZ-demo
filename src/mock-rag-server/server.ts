import express from "express";

type RagMode =
  | "normal"
  | "slow"
  | "flaky"
  | "timeout"
  | "bad_request"
  | "malformed";

interface RagQueryBody {
  query: string;
  mode?: RagMode;
}

const app = express();
const port = 3001;
const flakyAttempts = new Map<string, number>();

app.use(express.json());

function chunksFor(query: string) {
  return {
    chunks: [
      {
        id: "doc-1",
        text: `Relevant knowledge base context for: ${query}`,
        score: 0.94,
      },
    ],
  };
}

app.post("/api/rag/query", (req, res) => {
  const body = req.body as Partial<RagQueryBody> | null;
  const query = body?.query;
  const mode = body?.mode ?? "normal";
  const validModes: RagMode[] = [
    "normal",
    "slow",
    "flaky",
    "timeout",
    "bad_request",
    "malformed",
  ];

  if (typeof query !== "string" || !validModes.includes(mode)) {
    res.status(400).json({ error: "A query and valid mode are required" });
    return;
  }

  if (mode === "bad_request") {
    res.status(400).json({ error: "Invalid query embedding parameters" });
    return;
  }

  if (mode === "malformed") {
    res.status(200).type("application/json").send("{ bad_json: ");
    return;
  }

  if (mode === "flaky") {
    const attempt = (flakyAttempts.get(query) ?? 0) + 1;
    flakyAttempts.set(query, attempt);

    if (attempt <= 2) {
      res
        .status(503)
        .json({ error: "Upstream vector DB temporarily unavailable" });
      return;
    }
  }

  if (mode === "timeout") {
    const timer = setTimeout(() => {
      res.destroy();
    }, 30_000);
    res.on("close", () => clearTimeout(timer));
    return;
  }

  const delayMs = mode === "slow" ? 3_500 : 150;
  const timer = setTimeout(() => {
    if (!res.destroyed) {
      res.json(chunksFor(query));
    }
  }, delayMs);
  res.on("close", () => clearTimeout(timer));
});

app.get("/api/rag/stream", (_req, res) => {
  res.status(200);
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.flushHeaders();

  let chunkIndex = 0;
  const timer = setInterval(() => {
    chunkIndex += 1;
    res.write(
      `data: ${JSON.stringify({
        id: `doc-${chunkIndex}`,
        text: `Streaming knowledge chunk ${chunkIndex}`,
        score: 0.9 - chunkIndex * 0.02,
      })}\n\n`,
    );

    if (chunkIndex === 3) {
      clearInterval(timer);
      res.end();
    }
  }, 300);

  res.on("close", () => clearInterval(timer));
});

app.listen(port, () => {
  console.log(`[mock-rag] Listening on http://localhost:${port}`);
});
