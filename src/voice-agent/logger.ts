export type LogLevel = "info" | "warn" | "error";

export type LogFields = Record<string, unknown>;

/**
 * Emits one JSON object per line. Info goes to stdout, warnings and errors to
 * stderr, so log shippers can route them separately.
 */
export function log(level: LogLevel, event: string, fields: LogFields = {}): void {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    event,
    ...fields,
  });

  if (level === "info") {
    console.log(line);
  } else {
    console.error(line);
  }
}
