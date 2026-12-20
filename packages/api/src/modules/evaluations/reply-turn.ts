import type {
  IModelGateway,
  StreamGenerationInput,
  StreamGenerationOutput,
} from "../core/contracts";
import type { ReplyMetric } from "./reply-metrics";

/**
 * Per-reply measurement at the turn boundary (issue #617). No filesystem:
 * the eval runners load it, and some are on the API's runtime import graph
 * (src/test/runtime-imports.test.ts). Writing and reporting the replies is
 * reply-metrics.ts, for the CLIs only.
 */

export type ReplyRecorder = (metric: Omit<ReplyMetric, "suite">) => void;

/** One reply, measured at the turn boundary (docs/QUALITY_GATES.md 3.3.1). */
export interface ReplyTurn {
  /** Adds a model call made before the answer (the query rewrite). */
  addCost(costUsd: number): void;
  /** The answer's call, with its escalated cascade attempts priced. */
  instrument(call: StreamGenerationInput): StreamGenerationInput;
  /** Reads the answer: its first text is the turn's TTFT; adds its cost. */
  readText(stream: StreamGenerationOutput): Promise<string>;
  /** Records the reply; a turn with no text (refused) shows it now. */
  finish(): void;
}

/**
 * Starts measuring one reply when the turn starts, before the query
 * rewrite and retrieval: TTFT runs to the first visible text, latency to
 * the reply's end, and cost sums the rewrite, the answer and any escalated
 * cascade attempt (embeddings are not priced: a fraction of a cent).
 * Without `record` it measures nothing. A turn that throws (token cap,
 * abort) is never finished, so never counted.
 */
export function startReplyTurn(input: {
  record?: ReplyRecorder;
  model: string;
  calculateCost: IModelGateway["calculateCost"];
  now?: () => number;
}): ReplyTurn {
  const now = input.now ?? Date.now;
  const start = now();
  let firstTextMs: number | undefined;
  let costUsd = 0;
  let model = input.model;
  return {
    addCost(cost) {
      costUsd += cost;
    },
    instrument(call) {
      return {
        ...call,
        onCascadeEscalation: async (attempt) => {
          costUsd += input.calculateCost(
            attempt.model,
            attempt.promptTokens,
            attempt.completionTokens,
          );
          await call.onCascadeEscalation?.(attempt);
        },
        onFinish: async (finish) => {
          model = finish.model;
          await call.onFinish?.(finish);
        },
      };
    },
    async readText(stream) {
      let text = "";
      for await (const delta of stream.textStream) {
        if (firstTextMs === undefined && delta) firstTextMs = now() - start;
        text += delta;
      }
      costUsd += (await stream.getMetrics()).estimatedCostUsd;
      return text;
    },
    finish() {
      if (!input.record) return;
      const latencyMs = now() - start;
      input.record({
        model,
        ttftMs: firstTextMs ?? latencyMs,
        latencyMs,
        costUsd,
      });
    },
  };
}
