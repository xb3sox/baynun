/** One event of the AI SDK UI message stream (`data: {...}` lines). */
export interface StreamEvent {
  type: string;
  delta?: unknown;
  errorText?: unknown;
}

/**
 * Incremental SSE parser: feed decoded text chunks as they arrive, then call
 * with `end = true` once the body is done so a trailing unterminated line is
 * not lost. Keepalives, comments and non-JSON lines are skipped.
 */
export function createSseParser(onEvent: (event: StreamEvent) => void) {
  let buffer = "";
  return (chunk: string, end = false) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = end ? "" : (lines.pop() ?? "");
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") {
        // End-of-stream marker: lets the caller tell a complete body from a cut one.
        onEvent({ type: "done" });
        continue;
      }
      if (!data) continue;
      try {
        const event = JSON.parse(data) as StreamEvent | null;
        if (typeof event?.type === "string") onEvent(event);
      } catch {
        // Not JSON: ignore.
      }
    }
  };
}
