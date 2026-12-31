import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  generateText,
  isStepCount,
  streamText,
  wrapLanguageModel,
} from "ai";

import { logger } from "@workspace/shared/logger";

import { CASCADE_INSTRUCTION, judgeCascadeAnswer } from "../ai/model-cascade";
import { reportModelFailure } from "../ai/outage";
import {
  aiConfig,
  assertChatConfigured,
  OFFLINE_EMBEDDING_MODEL,
  isChatLive,
  modelPrice,
  resolveLanguageModel,
} from "../ai/provider";
import {
  assertWorkspaceId,
  streamGenerationInputSchema,
  textGenerationInputSchema,
} from "../core/contracts";
import {
  completeSentencesLength,
  createDirectiveScrubber,
  isBlankReply,
  promisesBookedSlot,
  scrubDirectives,
} from "./directives";
import { WITHHELD_UNTRUSTED_TEXT } from "./injection-guard";
import { estimateChatPromptTokens } from "./prompt-budget";

import type {
  CascadeEscalationReason,
  GenerationMetrics,
  IModelGateway,
  StreamGenerationInput,
  StreamGenerationOutput,
  TextGenerationInput,
  TextGenerationOutput,
  TextGenerationUsage,
} from "../core/contracts";
import type {
  FinishReason,
  LanguageModel,
  StopCondition,
  StreamTextTransform,
  ToolSet,
  UIMessageChunk,
} from "ai";

/**
 * Whether a model has a price (AI_MODEL_PRICES, else built in). Unknown
 * models are metered at cost 0; production refuses to start with one
 * configured (issue #228).
 */
export function isPricedModel(model: string): boolean {
  return modelPrice(model) !== undefined;
}

const warnedUnpricedModels = new Set<string>();
function warnUnpriced(model: string) {
  if (warnedUnpricedModels.has(model)) return;
  warnedUnpricedModels.add(model);
  logger.warn(
    { model },
    "No price known for this model: usage is recorded with cost 0",
  );
}

export { OFFLINE_EMBEDDING_MODEL };

const EMBEDDING_PRICING_PER_1M: Record<string, number> = {
  "text-embedding-3-small": 0.02,
  "text-embedding-3-large": 0.13,
  "text-embedding-ada-002": 0.1,
};

/** Live embedding usage is recorded (even at cost 0); offline usage is not. */
export function isMeteredEmbedding(model: string, totalTokens: number) {
  return model !== OFFLINE_EMBEDDING_MODEL && totalTokens > 0;
}

/**
 * Rounds a cost UP to the cost column's unit (numeric(10,6): 0.000001 USD),
 * so paid usage is never recorded as 0 and never escapes the spend cap.
 * The product is first cut to 3 decimals of micro-USD so float noise
 * (0.02 * 1e6 = 20000.000000000004) does not add a unit. `billable`
 * (tokens > 0 at a price > 0) is decided from the inputs, not the product,
 * which a denormal price can underflow to 0: billable usage is at least one
 * unit.
 */
export function roundUpToMicroUsd(usd: number, billable = usd > 0): number {
  const micro = usd > 0 ? Math.ceil(Number((usd * 1_000_000).toFixed(3))) : 0;
  return (billable ? Math.max(1, micro) : micro) / 1_000_000;
}

export function calculateEmbeddingCostUsd(
  model: string,
  totalTokens: number,
): number {
  if (!isMeteredEmbedding(model, totalTokens)) {
    return 0;
  }
  const per1M = Object.hasOwn(EMBEDDING_PRICING_PER_1M, model)
    ? EMBEDDING_PRICING_PER_1M[model]
    : undefined;
  if (per1M === undefined) {
    warnUnpriced(model);
    return 0;
  }
  return roundUpToMicroUsd(
    (totalTokens / 1_000_000) * per1M,
    totalTokens > 0 && per1M > 0,
  );
}

export function calculateModelCostUsd(
  model: string,
  promptTokens: number,
  completionTokens: number,
): number {
  const pricing = modelPrice(model);
  if (!pricing) {
    // Tokens are still recorded by the caller; no price is guessed.
    warnUnpriced(model);
    return 0;
  }
  const inputCost = (promptTokens / 1_000_000) * pricing.inputUsd;
  const outputCost = (completionTokens / 1_000_000) * pricing.outputUsd;
  return roundUpToMicroUsd(
    inputCost + outputCost,
    (promptTokens > 0 && pricing.inputUsd > 0) ||
      (completionTokens > 0 && pricing.outputUsd > 0),
  );
}

/** Rough token count (~4 characters a token) for usage the provider never reported. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Finish reasons of a generation that ended normally. */
const COMPLETED_FINISH_REASONS: ReadonlySet<FinishReason> =
  new Set<FinishReason>(["stop", "length", "content-filter", "tool-calls"]);

/**
 * The one decision on how a generation ended (issue #38). It is
 * `completed` only without any error part and with a normal finish reason;
 * anything else (error part, reason error / other, a stream that ended
 * without a finish) is `errored`. Directive acknowledgement, directive side
 * effects, reply storage and the cost status all follow it. Whether the
 * provider reported usage does not matter (many OpenAI-compatible
 * endpoints stream without it): missing usage is estimated.
 */
export function generationOutcome(input: {
  failed: boolean;
  finishReason?: FinishReason;
}): "completed" | "errored" {
  if (input.failed) return "errored";
  if (!input.finishReason || !COMPLETED_FINISH_REASONS.has(input.finishReason))
    return "errored";
  return "completed";
}

/**
 * Longest a stream waits for a pending usage write before it ends: the
 * write itself carries on (under waitUntil), the visitor is not held.
 */
export const METERING_WAIT_MS = 3000;

function waitAtMost(task: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    task,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Hands `task` to the runtime's `waitUntil`, never letting it throw or
 * reject into the turn (sync throw or async rejection): the task runs
 * either way; only its lifetime tracking is lost, which is logged.
 */
export function keepAlive(
  waitUntil: ((task: Promise<unknown>) => void) | undefined,
  task: Promise<unknown>,
): void {
  if (!waitUntil) return;
  Promise.resolve()
    .then(() => waitUntil(task))
    .catch((error: unknown) => {
      logger.error({ error }, "waitUntil rejected post-response work");
    });
}

/** How long an aborted turn keeps forwarding what the provider still sends. */
export const ABORT_DRAIN_MS = 1000;

/**
 * Turn deadline (issue #229): a provider that goes silent this long (before
 * the first chunk or between two) ends the turn as errored, even with the
 * visitor still connected. Generous: first tokens of a long prompt can be
 * slow.
 */
export const TURN_IDLE_TIMEOUT_MS = 45_000;
/** The longest a whole generation may stream, however steadily (#229). */
export const TURN_TOTAL_TIMEOUT_MS = 180_000;

export interface TurnDeadline {
  idleMs: number;
  totalMs: number;
}

/** Fallback for callers that pass no localized `errorMessage`. */
export const TURN_ERROR_MESSAGE = "Something went wrong, please try again.";

/** Fallback for callers that pass no localized `timeoutMessage`. */
export const TURN_TIMEOUT_MESSAGE =
  "The agent took too long to reply. Please send your message again.";

/**
 * Re-exposes `stream` with the turn's outcome independent of the consumer.
 *
 * Pump (one loop, started with the wrapper), a small state machine:
 * - `running`: reads the provider (each read raced against the turn's
 *   abort `signal`) and queues every chunk. End -> `terminal` (done; the
 *   SDK's onFinish settles it); a thrown read -> `onError`, `terminal`
 *   (error); abort -> `onAbort` (settled once, right away) and `draining`.
 *   On the turn deadline, `onAbort` may return a `frame` to queue (the
 *   visitor's error frame) and an `error` to end the output with.
 * - `draining`: keeps queueing what the provider still sends (the SDK's
 *   abort and [DONE] frames) until it closes, or cuts it off after
 *   ABORT_DRAIN_MS -> `terminal` (done, or `onAbort`'s error).
 * - `terminal`: set once (`onEnd` first), after the pending usage write
 *   (`beforeEnd`) or METERING_WAIT_MS at most. Nothing is queued after it.
 * Only the pump queues and sets `terminal`; only the output's `pull`
 * touches the controller, never after the consumer cancelled (`output`
 * guard). The queue drains in order before the terminal state, so chunks
 * buffered before an error still arrive. A chat reply is small, so
 * queueing regardless of backpressure is fine. Every promise is caught:
 * anything unexpected ends the turn as errored. The consumer's cancel
 * aborts the turn (`onCancel`).
 */
function pumpStream<T>(
  stream: ReadableStream<T>,
  handlers: {
    onError: (error: unknown) => void;
    onAbort: () => { frame?: T; error?: unknown } | undefined;
    onCancel: () => void;
    beforeEnd: () => Promise<void>;
    onEnd: () => void;
  },
  signal: AbortSignal,
): ReadableStream<T> {
  const reader = stream.getReader();
  const aborted = new Promise<"aborted">((resolve) => {
    if (signal.aborted) resolve("aborted");
    else
      signal.addEventListener("abort", () => resolve("aborted"), {
        once: true,
      });
  });
  const queue: T[] = [];
  let terminal: { error: unknown } | "done" | null = null;
  let output: "open" | "ended" | "cancelled" = "open";
  let wake: (() => void) | null = null;
  const notify = () => {
    wake?.();
    wake = null;
  };
  let cutoffTimer: ReturnType<typeof setTimeout> | undefined;
  const toTerminal = async (state: { error: unknown } | "done") => {
    clearTimeout(cutoffTimer);
    handlers.onEnd();
    await waitAtMost(handlers.beforeEnd(), METERING_WAIT_MS);
    terminal ??= state;
    notify();
  };
  const pump = async () => {
    let phase: "running" | "draining" = "running";
    let cutoff: Promise<"cutoff"> | null = null;
    // How the output ends once the provider is done (or cut off).
    let ending: { error: unknown } | "done" = "done";
    // Never more than one read outstanding, and never dropped: when the
    // abort wins the race, draining awaits that same read (it may carry the
    // SDK's abort frame) before reading on.
    let pending: ReturnType<typeof reader.read> | null = null;
    for (;;) {
      let next: Awaited<ReturnType<typeof reader.read>> | "aborted" | "cutoff";
      try {
        if (!pending) {
          pending = reader.read();
          // A read left behind by the cutoff may still reject.
          pending.catch(() => undefined);
        }
        next = await Promise.race([
          pending,
          phase === "running" ? aborted : (cutoff as Promise<"cutoff">),
        ]);
        if (next !== "aborted" && next !== "cutoff") pending = null;
      } catch (error) {
        pending = null;
        // While draining, the provider failing on the abort just ends it.
        if (phase === "running") handlers.onError(error);
        await toTerminal(phase === "running" ? { error } : ending);
        return;
      }
      if (next === "aborted") {
        const { frame, error } = handlers.onAbort() ?? {};
        if (error !== undefined) ending = { error };
        if (frame !== undefined && output !== "cancelled") {
          queue.push(frame);
          notify();
        }
        phase = "draining";
        cutoff = new Promise((resolve) => {
          cutoffTimer = setTimeout(() => resolve("cutoff"), ABORT_DRAIN_MS);
        });
        continue;
      }
      if (next === "cutoff") {
        // Best effort: a stalled provider may never settle its cancel.
        reader.cancel().catch(() => undefined);
        await toTerminal(ending);
        return;
      }
      if (next.done) {
        await toTerminal(ending);
        return;
      }
      if (output !== "cancelled") queue.push(next.value);
      notify();
    }
  };
  pump().catch((error: unknown) => {
    try {
      handlers.onError(error);
    } catch (handlerError) {
      logger.error({ error: handlerError }, "Settling a failed stream failed");
    }
    terminal ??= { error };
    notify();
  });
  return new ReadableStream<T>({
    async pull(controller) {
      // The pump wakes us after each chunk, at the end, and on cancel.
      if (queue.length === 0 && terminal === null) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
      if (output !== "open") return;
      if (queue.length > 0) {
        controller.enqueue(queue.shift() as T);
        return;
      }
      if (terminal === null) return;
      output = "ended";
      if (terminal === "done") controller.close();
      else controller.error(terminal.error);
    },
    cancel() {
      output = "cancelled";
      queue.length = 0;
      notify();
      handlers.onCancel();
    },
  });
}

/**
 * Stream transform that removes chat directives ([[LEAD]] ...) from what the
 * visitor receives, buffering at token boundaries so a partial "[[LE" never
 * leaves the server.
 *
 * - `onRawText` receives the unscrubbed model text, for directive parsing.
 *   Each text part ends a line there, as it does for the stream scrubber, so
 *   a directive never runs on into the next part.
 * - `onVisibleText` receives exactly the text streamed to the visitor so far.
 *   That is what the caller stores: stream and storage agree by construction.
 * - `resolveReply` decides the final reply once, at the end of the (single)
 *   step, from the whole raw text (issues #200, #201):
 *   - Until then, visible text with nothing readable in it (whitespace,
 *     punctuation, invisible characters) is held back. With `holdUntilEnd`,
 *     ALL visible text is held: the reply goes out as one chunk.
 *   - Nothing streamed yet: the resolver's text (an acknowledgement) goes out
 *     as its own text part instead of the held text; null sends the held text.
 *   - Readable text already streamed (an unheld turn): the resolver may still
 *     return a text to append (the appointment acknowledgement).
 *   - Time-promise gate (issue #208): released text streams one complete
 *     sentence at a time, each checked with `promisesBookedSlot` first. A
 *     sentence that promises a booked time is never sent; nothing after it
 *     is either, and the resolver's correction takes its place. Cost: the
 *     first visible text waits for the end of the first sentence.
 *   - An aborted stream (no step end) gets nothing more, nor does a failed
 *     one (`generationOutcome` not completed): no acknowledgement, no held
 *     text, since its directives are never applied.
 * - `screenReply` (issue #677) checks each sentence at the same gate, and a
 *   held reply as a whole unless the resolver replaced it: it may remove
 *   parts of it, or stop the reply there and give the text sent instead of
 *   the rest (which then wins over the resolver's).
 * - `replyFooter` (issue #509: the web sources line) is added after the
 *   whole reply as resolved, the gate's last sentence included, unless the
 *   resolver replaced a held reply.
 * - `failure` is shared with the gateway: an error part marks it.
 * - `onPart` sees every part the provider sends, held or not (the turn
 *   deadline's idle bound, the model's own first-token time; the SDK's
 *   onChunk only sees what passes).
 */
export function createDirectiveStreamTransform(
  onRawText: (text: string) => void,
  options: {
    resolveReply?: (rawModelText: string, streamed: boolean) => string | null;
    replyFooter?: (rawModelText: string, replyText: string) => string | null;
    screenReply?: StreamGenerationInput["screenReply"];
    holdUntilEnd?: boolean;
    onVisibleText?: (text: string) => void;
    failure?: { failed: boolean };
    onPart?: (part: { type: string }) => void;
  } = {},
): StreamTextTransform<ToolSet> {
  const {
    resolveReply,
    replyFooter,
    screenReply,
    holdUntilEnd = false,
    onVisibleText,
    failure = { failed: false },
    onPart,
  } = options;
  return () => {
    const scrubber = createDirectiveScrubber();
    let raw = "";
    let shown = "";
    let lastId: string | undefined;
    // Visible text held back; `released` once readable text has streamed.
    let held = "";
    let released = !resolveReply && !screenReply;
    let settled = !resolveReply && !replyFooter && !screenReply;
    // Time-promise gate (issue #208): released text goes out one complete
    // sentence at a time, each checked first. `pending` is the sentence
    // still being written; once one promises a booked slot the gate shuts
    // and the resolver's correction replaces everything after it.
    const gated = Boolean(resolveReply || screenReply);
    let pending = "";
    let blocked = false;
    // Set once `screenReply` stopped the reply: sent instead of the rest.
    let replacement: string | null = null;
    const screen = (text: string): string => {
      if (!screenReply || !text) return text;
      const result = screenReply(text, shown);
      if (result.replacement === undefined) return result.text;
      blocked = true;
      pending = "";
      replacement = result.replacement;
      return "";
    };
    // Visible text came before a tool round: the next step's text is
    // separated from it, not run on.
    let stepBreak = false;
    const gate = (text: string, final: boolean): string => {
      if (!gated) return text;
      if (blocked) return "";
      pending += text;
      const cut = final ? pending.length : completeSentencesLength(pending);
      const ready = pending.slice(0, cut);
      pending = pending.slice(cut);
      if (resolveReply && promisesBookedSlot(ready)) {
        blocked = true;
        pending = "";
        return "";
      }
      return screen(ready);
    };
    const visible = (text: string, final = false): string => {
      if (!released) {
        held += text;
        if (holdUntilEnd || isBlankReply(held)) return "";
        released = true;
        text = held;
        held = "";
      }
      return gate(text, final);
    };
    const show = (text: string) => {
      shown += text;
      onVisibleText?.(shown);
    };
    return new TransformStream({
      transform(part, controller) {
        onPart?.(part);
        if (part.type === "error") failure.failed = true;
        if (part.type === "text-delta") {
          raw += part.text;
          onRawText(raw);
          lastId = part.id;
          let scrubbed = scrubber.feed(part.text);
          // A new step's text after a tool round starts its own paragraph.
          if (stepBreak && /\S/.test(scrubbed)) {
            scrubbed = `\n\n${scrubbed.trimStart()}`;
            stepBreak = false;
          }
          const text = visible(scrubbed);
          if (text) {
            show(text);
            controller.enqueue({ ...part, text });
          }
          return;
        }
        if (part.type === "text-end") {
          if (raw && !raw.endsWith("\n")) {
            raw += "\n";
            onRawText(raw);
          }
          const tail = visible(scrubber.flush());
          if (tail) {
            show(tail);
            controller.enqueue({ type: "text-delta", id: part.id, text: tail });
          }
        }
        // A step that ends in tool calls (issue #364) is followed by another;
        // any other step end is the generation's.
        if (
          part.type === "finish-step" &&
          part.finishReason === "tool-calls" &&
          /\S/.test(shown + held + pending)
        ) {
          stepBreak = true;
        }
        if (
          ((part.type === "finish-step" &&
            part.finishReason !== "tool-calls") ||
            part.type === "finish") &&
          !settled
        ) {
          settled = true;
          // Released but still pending at the gate is not streamed yet.
          const streamed = released && shown !== "";
          released = true;
          const outcome = generationOutcome({
            failed: failure.failed,
            finishReason: part.finishReason,
          });
          if (outcome !== "completed") {
            held = "";
            pending = "";
            controller.enqueue(part);
            return;
          }
          // The last sentence is complete now: checked like the others. A
          // held reply never reached the gate: screened as a whole.
          const tail = gate("", true);
          // The resolver's text replaces a held reply: only what is sent
          // is screened. A sentence already stopped keeps its replacement.
          const resolved = replacement ?? resolveReply?.(raw, streamed) ?? null;
          const body =
            streamed || resolved !== null ? tail : held ? screen(held) : tail;
          const decided = replacement ?? resolved;
          let text = streamed
            ? decided
              ? `${shown.endsWith("\n") ? "\n" : "\n\n"}${decided}`
              : tail
            : (decided ?? body);
          // After the whole reply, its last sentence included (PR #546
          // review); an acknowledgement that replaced held text gets none.
          // Nor does a reply the screen stopped (its sources were cut).
          const footer =
            replacement === null && (streamed || decided === null)
              ? (replyFooter?.(raw, shown + text) ?? null)
              : null;
          if (footer) {
            text = text.trimEnd();
            text += `${paragraphBreak(shown + text)}${footer}`;
          }
          held = "";
          if (text) {
            const id = `${lastId ?? "txt"}-reply`;
            show(text);
            controller.enqueue({ type: "text-start", id });
            controller.enqueue({ type: "text-delta", id, text });
            controller.enqueue({ type: "text-end", id });
          }
        }
        controller.enqueue(part);
      },
      flush(controller) {
        // No text-end (aborted stream): only what was already readable.
        const tail = visible(scrubber.flush(), true);
        if (tail && lastId) {
          show(tail);
          controller.enqueue({ type: "text-delta", id: lastId, text: tail });
        }
      },
    });
  };
}

/** The break before a paragraph added after `text` (none after nothing). */
function paragraphBreak(text: string): string {
  if (!/\S/.test(text)) return "";
  return text.endsWith("\n") ? "\n" : "\n\n";
}

/**
 * A reply that never streamed (the deterministic gateway, a gateway that
 * reports no visible text), as the stream transform would send it: the
 * resolver's text, else the model's without directives as screened (issue
 * #677: or the screen's replacement), then the footer unless the resolver
 * replaced the reply.
 */
export function resolveHeldReply(
  rawModelText: string,
  options: Pick<
    StreamGenerationInput,
    "resolveReply" | "replyFooter" | "screenReply"
  >,
): string {
  const decided = options.resolveReply?.(rawModelText, false) ?? null;
  if (decided !== null) return decided;
  const screened = options.screenReply?.(
    scrubDirectives(rawModelText).trimEnd(),
    "",
  );
  if (screened?.replacement !== undefined) return screened.replacement;
  const reply = (screened?.text ?? scrubDirectives(rawModelText)).trimEnd();
  const footer = options.replyFooter?.(rawModelText, reply) ?? null;
  return footer ? `${reply}${paragraphBreak(reply)}${footer}` : reply;
}

/**
 * Ends the tool loop after a step that called only `names` and wrote reply
 * text itself (issue #510): their results need no answer, so no second
 * model call. `stepText` is the last step's own text, read from the raw
 * text (the directive transform may still hold it). A call with no text of
 * its own, even after a tool round's preamble, still gets its answer.
 */
function endsWithFinalTools(
  names: readonly string[],
  stepText: () => string,
): StopCondition<ToolSet> {
  return ({ steps }) => {
    const last = steps.at(-1);
    if (!last || names.length === 0 || last.toolCalls.length === 0) {
      return false;
    }
    return (
      last.toolCalls.every((call) => names.includes(call.toolName)) &&
      !isBlankReply(scrubDirectives(stepText()))
    );
  };
}

/** Drops tool call / result chunks: the visitor only reads the reply. */
function withoutToolChunks(): TransformStream<UIMessageChunk, UIMessageChunk> {
  return new TransformStream({
    transform(chunk, controller) {
      if (!chunk.type.startsWith("tool-")) controller.enqueue(chunk);
    },
  });
}

/** One UI message stream chunk as the SSE frame the SDK writes. */
function sseFrame(chunk: UIMessageChunk): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(chunk)}

`);
}

/**
 * `primary`, answered by `fallback` when opening its stream fails (provider
 * error, unknown model, rate limit). This runs per attempt inside
 * streamText's retries, so the first failed attempt already falls back; the
 * primary is not retried on its own. An aborted call never falls back; a
 * failure mid-stream is the turn's error as before. `onAnswer` reports which
 * model opened the stream on each successful attempt, so a later retry that
 * the primary answers is not metered as the fallback.
 */
export function withFallbackModel(
  primary: LanguageModel,
  fallback: () => LanguageModel,
  onFallback: (error: unknown) => void,
  onAnswer: (usedFallback: boolean) => void = () => undefined,
): LanguageModel {
  if (typeof primary === "string") return primary;
  return wrapLanguageModel({
    model: primary,
    middleware: {
      wrapStream: async ({ doStream, params }) => {
        try {
          const result = await doStream();
          onAnswer(false);
          return result;
        } catch (error) {
          if (params.abortSignal?.aborted) throw error;
          const next = fallback();
          if (typeof next === "string" || next.specificationVersion !== "v4") {
            throw error;
          }
          onFallback(error);
          const result = await next.doStream(params);
          onAnswer(true);
          return result;
        }
      },
    },
  });
}

// Provider-level (v4) types, from `ai`'s own LanguageModel union.
type LanguageModelV4 = Extract<LanguageModel, { specificationVersion: "v4" }>;
type LanguageModelV4Prompt = Parameters<
  LanguageModelV4["doGenerate"]
>[0]["prompt"];
type LanguageModelV4GenerateResult = Awaited<
  ReturnType<LanguageModelV4["doGenerate"]>
>;
type LanguageModelV4StreamPart =
  Awaited<
    ReturnType<LanguageModelV4["doStream"]>
  >["stream"] extends ReadableStream<infer Part>
    ? Part
    : never;

/** Adds the cascade's confidence instruction to the system prompt. */
function withCascadeInstruction(
  prompt: LanguageModelV4Prompt,
): LanguageModelV4Prompt {
  const at = prompt.findIndex((message) => message.role === "system");
  if (at === -1) {
    return [{ role: "system", content: CASCADE_INSTRUCTION }, ...prompt];
  }
  return prompt.map((message, index) =>
    index === at && message.role === "system"
      ? { ...message, content: `${message.content}\n\n${CASCADE_INSTRUCTION}` }
      : message,
  );
}

/** The prompt's text, for a usage estimate when none is reported. */
function promptText(prompt: LanguageModelV4Prompt): string {
  return prompt
    .flatMap((message) =>
      typeof message.content === "string"
        ? [message.content]
        : message.content.map((part) =>
            part.type === "text" ? part.text : "",
          ),
    )
    .join("\n");
}

/** A finished generation replayed as a stream (ai's simulateStreaming). */
function generatedAsStream(
  result: LanguageModelV4GenerateResult,
): ReadableStream<LanguageModelV4StreamPart> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue({ type: "stream-start", warnings: result.warnings });
      controller.enqueue({ type: "response-metadata", ...result.response });
      result.content.forEach((part, id) => {
        if (part.type !== "text" || part.text === "") return;
        controller.enqueue({ type: "text-start", id: String(id) });
        controller.enqueue({
          type: "text-delta",
          id: String(id),
          delta: part.text,
        });
        controller.enqueue({ type: "text-end", id: String(id) });
      });
      controller.enqueue({
        type: "finish",
        finishReason: result.finishReason,
        usage: result.usage,
        providerMetadata: result.providerMetadata,
      });
      controller.close();
    },
  });
}

export interface CascadeEscalation {
  reason: CascadeEscalationReason;
  promptTokens: number;
  completionTokens: number;
  durationMs: number;
  /** reason "error": what failed (provider message, or the timeout). */
  errorMessage?: string;
}

/** The cheap call's own bound: past it, the agent's model answers. */
export const CASCADE_TIMEOUT_MS = 15_000;

/**
 * Model cascade (issue #610): `cheap` answers first, whole (not streamed),
 * and its answer is replayed as the stream; when the judge finds it unsure
 * (model-cascade.ts), its call fails or it takes over `timeoutMs`, `strong`
 * streams instead and `onEscalate` reports the cheap call's usage. Once
 * escalated, every later step and retry of the turn goes to `strong` (one
 * model per turn keeps multi-step usage priced right). An aborted call
 * never escalates and is metered as `cheap`. `onAnswer` reports which one
 * answered; `onCheapSettled` fires when the cheap call ends (the turn's idle
 * deadline restarts there).
 */
export function withCascadeModel(
  strong: LanguageModel,
  cheap: () => LanguageModel,
  callbacks: {
    onEscalate: (escalation: CascadeEscalation) => void;
    onAnswer: (usedCheap: boolean) => void;
    onCheapSettled?: () => void;
    /** The cheap call failed or timed out; the visitor did not leave. */
    onCheapFailed?: (error: unknown) => void;
  },
  timeoutMs: number = CASCADE_TIMEOUT_MS,
): LanguageModel {
  if (typeof strong === "string") return strong;
  const { onEscalate, onAnswer, onCheapSettled } = callbacks;
  let escalated = false;
  return wrapLanguageModel({
    model: strong,
    middleware: {
      wrapStream: async ({ doStream, params }) => {
        const toStrong = () => {
          onAnswer(false);
          return doStream();
        };
        if (escalated) return toStrong();
        const start = Date.now();
        const escalate = (escalation: CascadeEscalation) => {
          escalated = true;
          onEscalate(escalation);
          return toStrong();
        };
        const model = cheap();
        if (typeof model === "string" || model.specificationVersion !== "v4") {
          return escalate({
            reason: "error",
            promptTokens: 0,
            completionTokens: 0,
            durationMs: 0,
            errorMessage: "the cascade model is not a callable v4 model",
          });
        }
        const timeout = AbortSignal.timeout(timeoutMs);
        const prompt = withCascadeInstruction(params.prompt);
        // A provider that times out (or reports no usage) has still read the
        // prompt: it is metered at an estimate, never as free.
        const estimatedPromptTokens = () => estimateTokens(promptText(prompt));
        // The cheap model is the one running: an abort meanwhile (settled
        // at once by streamText) is metered as it.
        onAnswer(true);
        let result: LanguageModelV4GenerateResult;
        try {
          result = await model.doGenerate({
            ...params,
            prompt,
            abortSignal: params.abortSignal
              ? AbortSignal.any([params.abortSignal, timeout])
              : timeout,
          });
        } catch (error) {
          onCheapSettled?.();
          if (params.abortSignal?.aborted) throw error;
          callbacks.onCheapFailed?.(error);
          logger.warn(
            { error, timedOut: timeout.aborted },
            "Cascade model failed: the agent's model answers",
          );
          return escalate({
            reason: "error",
            promptTokens: timeout.aborted ? estimatedPromptTokens() : 0,
            completionTokens: 0,
            durationMs: Date.now() - start,
            errorMessage: timeout.aborted
              ? `timed out after ${timeoutMs} ms`
              : error instanceof Error
                ? error.message
                : String(error),
          });
        }
        onCheapSettled?.();
        if (params.abortSignal?.aborted) {
          throw params.abortSignal.reason ?? new Error("aborted");
        }
        const reason = judgeCascadeAnswer({
          text: result.content
            .map((part) => (part.type === "text" ? part.text : ""))
            .join(""),
          finishReason: result.finishReason.unified,
          hasToolCalls: result.content.some(
            (part) => part.type === "tool-call",
          ),
        });
        if (reason) {
          return escalate({
            reason,
            promptTokens:
              result.usage.inputTokens.total ?? estimatedPromptTokens(),
            completionTokens:
              result.usage.outputTokens.total ??
              estimateTokens(
                result.content
                  .map((part) => (part.type === "text" ? part.text : ""))
                  .join(""),
              ),
            durationMs: Date.now() - start,
          });
        }
        return {
          stream: generatedAsStream(result),
          request: result.request,
          response: { headers: result.response?.headers },
        };
      },
    },
  });
}

export function createVercelModelGateway(
  resolveModel: (modelName: string) => LanguageModel = (name) =>
    resolveLanguageModel(name),
  deadline: TurnDeadline = {
    idleMs: TURN_IDLE_TIMEOUT_MS,
    totalMs: TURN_TOTAL_TIMEOUT_MS,
  },
): IModelGateway {
  const calculateCost: IModelGateway["calculateCost"] = (
    model,
    promptTokens,
    completionTokens,
  ) => calculateModelCostUsd(model, promptTokens, completionTokens);

  return {
    calculateCost,
    async streamText(
      input: StreamGenerationInput,
    ): Promise<StreamGenerationOutput> {
      const start = Date.now();
      const parsed = streamGenerationInputSchema.parse(input);
      assertWorkspaceId(parsed.workspaceId);

      let metrics: GenerationMetrics = {
        promptTokens: 0,
        completionTokens: 0,
        estimatedCostUsd: 0,
        latencyMs: 0,
      };
      let resolveDone!: () => void;
      const donePromise = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });
      // Visitor's first text (after the transform) vs the model's own first
      // text: the difference is what holding and the time-promise gate cost.
      let firstChunkMs: number | undefined;
      // The model that answers: the fallback's once the primary failed.
      let answeredModel = parsed.model;
      // The model being called: a failure is its own, also before any answer.
      let calledModel = parsed.model;
      // Failed models of this turn, each reported once (#1071): the SDK
      // retries a call, and one failure can end more than one stream.
      const reportedModels = new Set<string>();
      let outageReports: Promise<void> = Promise.resolve();
      const reportFailure = (failedModel: string, error: unknown) => {
        // The visitor left: whatever the stream ends with is no outage.
        if (abortSignal.aborted && !timedOut) return;
        if (reportedModels.has(failedModel)) return;
        reportedModels.add(failedModel);
        const earlier = outageReports;
        outageReports = reportModelFailure(error, {
          model: failedModel,
        }).then(() => earlier);
      };
      const fallbackModel = input.fallbackModel;
      const primaryModel = resolveModel(parsed.model);
      const agentModel =
        fallbackModel && fallbackModel !== parsed.model
          ? withFallbackModel(
              primaryModel,
              () => resolveModel(fallbackModel),
              (error) => {
                logger.warn(
                  { error, model: parsed.model, fallbackModel },
                  "Chat model failed: the fallback model answers",
                );
                reportFailure(parsed.model, error);
                calledModel = fallbackModel;
              },
              (usedFallback) => {
                answeredModel = usedFallback ? fallbackModel : parsed.model;
                calledModel = answeredModel;
              },
            )
          : primaryModel;
      // Issue #610: the caller leaves out turns with actions; a cheap tool
      // call (show choices) escalates.
      const cascadeModel =
        input.cascadeModel && input.cascadeModel !== parsed.model
          ? input.cascadeModel
          : undefined;
      const model = cascadeModel
        ? withCascadeModel(agentModel, () => resolveModel(cascadeModel), {
            onEscalate: (escalation) => {
              logger.info(
                { model: cascadeModel, reason: escalation.reason },
                "Cascade model unsure: the agent's model answers",
              );
              const write = Promise.resolve()
                .then(() =>
                  input.onCascadeEscalation?.({
                    model: cascadeModel,
                    ...escalation,
                  }),
                )
                .catch((error: unknown) => {
                  logger.error({ error }, "Recording cascade usage failed");
                });
              keepAlive(input.waitUntil, write);
            },
            onAnswer: (usedCheap) => {
              // The fallback's own report follows when the agent's model
              // streams.
              answeredModel = usedCheap ? cascadeModel : parsed.model;
              calledModel = answeredModel;
            },
            onCheapFailed: (error) => reportFailure(cascadeModel, error),
            // The cheap call sends no parts: the agent's model gets a
            // whole idle window of its own.
            onCheapSettled: () => {
              if (deadlineStopped) return;
              clearTimeout(idleTimer);
              idleTimer = setTimeout(expire, deadline.idleMs);
            },
          })
        : agentModel;
      let firstModelTextMs: number | undefined;
      let rawText = "";
      // Where the current step's text starts in `rawText`.
      let stepTextStart = 0;
      let visibleText = "";
      // Cancelling the response body (visitor gone) aborts the generation.
      const cancelled = new AbortController();
      const abortSignal = input.abortSignal
        ? AbortSignal.any([input.abortSignal, cancelled.signal])
        : cancelled.signal;
      // Turn deadline (#229): it aborts the same signal, so the abort path
      // ends the turn, but the outcome is errored, not aborted.
      let timedOut = false;
      // The caller's deadline work (the WhatsApp notice): independent of
      // metering, which may already be settled (an error part, then a stall).
      let timeoutWrite: Promise<void> = Promise.resolve();
      const expire = () => {
        if (deadlineStopped || abortSignal.aborted) return;
        timedOut = true;
        logger.warn(
          { model: parsed.model, ...deadline },
          "Chat generation hit the turn deadline",
        );
        reportFailure(
          calledModel,
          new DOMException("The model stopped responding", "TimeoutError"),
        );
        timeoutWrite = Promise.resolve()
          .then(() => input.onTimeout?.())
          .catch((error: unknown) => {
            logger.error({ error }, "Handling the turn deadline failed");
          });
        keepAlive(
          input.waitUntil,
          timeoutWrite.then(() => outageReports),
        );
        cancelled.abort();
      };
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      let totalTimer: ReturnType<typeof setTimeout> | undefined;
      let deadlineStopped = false;
      const stopDeadline = () => {
        deadlineStopped = true;
        clearTimeout(idleTimer);
        clearTimeout(totalTimer);
      };
      const abortStatus = () => (timedOut ? "errored" : "aborted");

      // Every exit path (finish, abort, error, broken stream) settles once:
      // getMetrics() resolves (before the caller's callback, so a slow or
      // failing callback cannot hold it), then usage is reported.
      let settled = false;
      // Usage reported by the steps finished so far (tool rounds, #364).
      const finishedSteps = { promptTokens: 0, completionTokens: 0 };
      const settle = async (
        status: "completed" | "aborted" | "errored",
        usage?: { promptTokens?: number; completionTokens?: number },
      ) => {
        if (settled) return;
        settled = true;
        // A finished generation is done with the deadline. An aborted or
        // errored one keeps it until its stream ends: a provider that sends
        // an error part and then hangs must still be cut off.
        if (status === "completed") stopDeadline();
        const durationMs = Date.now() - start;
        // A turn cut short after finished tool steps is metered at least
        // at what those steps reported (the estimate covers one prompt).
        const promptTokens =
          usage?.promptTokens ??
          Math.max(
            finishedSteps.promptTokens,
            estimateTokens(
              [
                parsed.systemInstructions,
                ...parsed.messages.map((m) => m.content),
              ].join("\n"),
            ),
          );
        const completionTokens =
          usage?.completionTokens ??
          Math.max(finishedSteps.completionTokens, estimateTokens(rawText));
        metrics = {
          promptTokens,
          completionTokens,
          estimatedCostUsd: calculateCost(
            answeredModel,
            promptTokens,
            completionTokens,
          ),
          latencyMs: durationMs,
        };
        resolveDone();
        if (status === "completed") {
          await input.onFinish?.({
            model: answeredModel,
            text: rawText,
            visibleText,
            promptTokens,
            completionTokens,
            durationMs,
            ttftMs: firstChunkMs ?? durationMs,
            modelTtftMs: firstModelTextMs ?? durationMs,
          });
        } else {
          await input.onIncomplete?.({
            status,
            model: answeredModel,
            ...(timedOut ? { timedOut } : {}),
            promptTokens,
            completionTokens,
            durationMs,
            ...(firstChunkMs === undefined ? {} : { ttftMs: firstChunkMs }),
          });
        }
      };
      // The usage write of an aborted / errored generation. Projections end
      // only after it (consumers reading to the end keep it alive); a
      // disconnected visitor's is handed to the runtime's waitUntil.
      let incompleteWrite: Promise<void> = Promise.resolve();
      const settleIncomplete = (
        status: "aborted" | "errored",
        usage?: { promptTokens?: number; completionTokens?: number },
      ) => {
        if (settled) return incompleteWrite;
        incompleteWrite = settle(status, usage).catch((error: unknown) => {
          logger.error({ error, status }, "Recording incomplete usage failed");
        });
        keepAlive(
          input.waitUntil,
          incompleteWrite.then(() => outageReports),
        );
        return incompleteWrite;
      };

      // Shared with the stream transform: one outcome for the generation.
      const failure = { failed: false };

      const result = streamText({
        model,
        system: parsed.systemInstructions,
        messages: parsed.messages,
        temperature: parsed.temperature,
        maxOutputTokens: parsed.maxTokens,
        abortSignal,
        // HTTP actions as tools (issue #364): tool rounds, then the answer.
        ...(input.tools && Object.keys(input.tools).length > 0
          ? {
              tools: input.tools,
              stopWhen: [
                isStepCount(input.maxSteps ?? 1),
                endsWithFinalTools(input.finalTools ?? [], () =>
                  rawText.slice(stepTextStart),
                ),
              ],
              // The last step answers: a tool call there would run with
              // its result unread and the turn would end with no reply.
              prepareStep: ({ stepNumber }: { stepNumber: number }) => {
                stepTextStart = rawText.length;
                return stepNumber >= (input.maxSteps ?? 1) - 1
                  ? { toolChoice: "none" as const }
                  : undefined;
              },
            }
          : {}),
        experimental_transform: createDirectiveStreamTransform(
          (text) => {
            rawText = text;
          },
          {
            resolveReply: input.resolveReply,
            replyFooter: input.replyFooter,
            screenReply: input.screenReply,
            holdUntilEnd: input.holdReplyUntilEnd,
            onVisibleText: (text) => {
              visibleText = text;
            },
            failure,
            // Any provider part, even held text, restarts the idle bound.
            onPart: (part) => {
              if (
                part.type === "text-delta" &&
                firstModelTextMs === undefined
              ) {
                firstModelTextMs = Math.max(1, Date.now() - start);
              }
              // Errored already (an error part) or not: activity counts
              // until the stream ends.
              if (deadlineStopped) return;
              clearTimeout(idleTimer);
              idleTimer = setTimeout(expire, deadline.idleMs);
            },
          },
        ),
        // ai v7 calls this for every part ("start" first, before any model
        // text): only text the visitor reads counts (issue #208).
        onChunk: ({ chunk }) => {
          if (
            chunk.type === "text-delta" &&
            chunk.text !== "" &&
            firstChunkMs === undefined
          ) {
            firstChunkMs = Math.max(1, Date.now() - start);
          }
        },
        onStepFinish: ({ usage }) => {
          finishedSteps.promptTokens += usage.inputTokens ?? 0;
          finishedSteps.completionTokens += usage.outputTokens ?? 0;
        },
        // `text` here is the scrubbed stream; the raw model text (with its
        // directives) is what onFinish hands to the caller to parse.
        // `usage` is the sum over every step (ai v7: tool rounds included),
        // so a multi-step turn is metered and spend-capped in full.
        onFinish: async ({ usage, finishReason }) => {
          const reported = {
            promptTokens: usage.inputTokens,
            completionTokens: usage.outputTokens,
          };
          // Not completed (error part, reason error / other): metered as
          // errored; the output is never stored or acted on. Either way,
          // usage the provider did not report is estimated.
          if (
            generationOutcome({ failed: failure.failed, finishReason }) !==
            "completed"
          ) {
            // Never awaited here: the SDK would hold the stream open on it.
            // The wrapper bounds the wait (METERING_WAIT_MS); waitUntil
            // tracks the write.
            void settleIncomplete("errored", reported);
            return;
          }
          await settle("completed", reported);
        },
        onAbort: () => {
          void settleIncomplete(abortStatus());
        },
        // An error part; onFinish may follow, but the turn is settled here.
        onError: ({ error }) => {
          failure.failed = true;
          logger.warn({ error }, "Chat generation failed");
          reportFailure(calledModel, error);
          void settleIncomplete("errored");
        },
      });

      idleTimer = setTimeout(expire, deadline.idleMs);
      totalTimer = setTimeout(expire, deadline.totalMs);

      // A provider stream that throws reaches neither onError nor onFinish,
      // and a cancelled body reaches nothing: pump the outgoing streams.
      // On the deadline, the response body tells the visitor with an error
      // frame (`timeoutFrame`); the text projection, which callers read as
      // the answer, ends with an error.
      const watch = <T>(stream: ReadableStream<T>, timeoutFrame?: () => T) =>
        pumpStream(
          stream,
          {
            onError: (error) => {
              reportFailure(calledModel, error);
              void settleIncomplete("errored");
            },
            onAbort: () => {
              void settleIncomplete(abortStatus());
              if (!timedOut) return undefined;
              return timeoutFrame
                ? { frame: timeoutFrame() }
                : { error: new Error("The model stopped responding") };
            },
            beforeEnd: () =>
              Promise.all([incompleteWrite, timeoutWrite, outageReports]).then(
                () => undefined,
              ),
            onEnd: stopDeadline,
            // The consumer left: abort the turn (the pump settles it).
            onCancel: () => cancelled.abort(),
          },
          abortSignal,
        );

      return {
        toUIMessageStreamResponse: () => {
          // Error frames carry the turn's localized text, never details.
          // Tool calls and their results (issue #364) stay server-side.
          const res = createUIMessageStreamResponse({
            stream: result
              .toUIMessageStream({
                onError: () => input.errorMessage ?? TURN_ERROR_MESSAGE,
              })
              .pipeThrough(withoutToolChunks()),
          });
          // useChat shows an error frame's text; the widget shows its own
          // error copy for it.
          const timeoutFrame = () =>
            sseFrame({
              type: "error",
              errorText: input.timeoutMessage ?? TURN_TIMEOUT_MESSAGE,
            });
          return new Response(res.body ? watch(res.body, timeoutFrame) : null, {
            status: res.status,
            statusText: res.statusText,
            headers: res.headers,
          });
        },
        textStream: watch(result.textStream),
        getMetrics: async () => {
          await donePromise;
          return metrics;
        },
      };
    },
    async generateText(
      input: TextGenerationInput,
    ): Promise<TextGenerationOutput> {
      const parsed = textGenerationInputSchema.parse(input);
      assertWorkspaceId(parsed.workspaceId);
      const timeout = AbortSignal.timeout(parsed.timeoutMs);
      const estimatedPrompt = () =>
        estimateTokens(`${parsed.system}\n${parsed.prompt}`);
      const usageOf = (
        status: TextGenerationUsage["status"],
        promptTokens: number,
        completionTokens: number,
      ): TextGenerationUsage => ({
        model: parsed.model,
        status,
        promptTokens,
        completionTokens,
        estimatedCostUsd: calculateCost(
          parsed.model,
          promptTokens,
          completionTokens,
        ),
      });
      try {
        const res = await generateText({
          model: resolveModel(parsed.model),
          system: parsed.system,
          prompt: parsed.prompt,
          maxOutputTokens: parsed.maxOutputTokens,
          ...(parsed.reasoning && { reasoning: parsed.reasoning }),
          abortSignal: timeout,
        });
        return {
          text: res.text,
          // Not reported (some compatible endpoints): estimated, as for chat.
          usage: usageOf(
            "completed",
            res.usage.inputTokens ?? estimatedPrompt(),
            res.usage.outputTokens ?? estimateTokens(res.text),
          ),
        };
      } catch (error) {
        // Timed out or failed: the provider may still bill the prompt.
        logger.warn(
          { error, model: parsed.model },
          "Text generation did not complete",
        );
        await reportModelFailure(error, { model: parsed.model });
        return {
          text: null,
          usage: usageOf(
            timeout.aborted ? "aborted" : "errored",
            estimatedPrompt(),
            0,
          ),
        };
      }
    },
  };
}

function unescapeXmlText(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
}

export function createDeterministicModelGateway(): IModelGateway {
  const calculateCost: IModelGateway["calculateCost"] = (
    model,
    promptTokens,
    completionTokens,
  ) => calculateModelCostUsd(model, promptTokens, completionTokens);

  return {
    calculateCost,
    async streamText(
      input: StreamGenerationInput,
    ): Promise<StreamGenerationOutput> {
      const start = Date.now();
      const parsed = streamGenerationInputSchema.parse(input);
      assertWorkspaceId(parsed.workspaceId);

      // Extract first <source ...>...</source> snippet from systemInstructions to build grounded answer with [1]
      const match = /<source index="1"[^>]*>\n([\s\S]*?)\n<\/source>/.exec(
        parsed.systemInstructions,
      );
      const excerpt = unescapeXmlText(match?.[1]?.trim() ?? "");
      const answerMatch = /\nAnswer:\s*([\s\S]+)/.exec(excerpt);
      const targetText = (answerMatch?.[1] ?? excerpt).trim();
      const snippet =
        targetText.split(/(?<=[.!?])\s+/)[0] ?? targetText.slice(0, 220);
      const question =
        [...parsed.messages].reverse().find((m) => m.role === "user")
          ?.content ?? "";
      const lead = /^\P{L}*\p{Script=Arabic}/u.test(question)
        ? ""
        : "Based on the available sources: ";
      const answerText = snippet
        ? `${lead}${snippet} [1]`
        : "I could not verify that from the available sources.";

      const promptTokens = Math.ceil(
        (parsed.systemInstructions.length +
          parsed.messages.map((m) => m.content).join(" ").length) /
          4,
      );
      const completionTokens = Math.ceil(answerText.length / 4);
      const durationMs = Math.max(1, Date.now() - start);
      // Same contract as the live gateway: the visitor never sees directives.
      const visibleText = resolveHeldReply(answerText, input);

      const metrics: GenerationMetrics = {
        promptTokens,
        completionTokens,
        estimatedCostUsd: calculateCost(
          parsed.model,
          promptTokens,
          completionTokens,
        ),
        latencyMs: durationMs,
      };

      const uiStream = createUIMessageStream({
        execute: async ({ writer }) => {
          const id = `txt_${crypto.randomUUID().slice(0, 8)}`;
          writer.write({ type: "text-start", id });
          const ttftMs = Math.max(1, Date.now() - start);
          writer.write({ type: "text-delta", id, delta: visibleText });
          writer.write({ type: "text-end", id });
          if (input.onFinish) {
            await input.onFinish({
              model: parsed.model,
              text: answerText,
              visibleText,
              promptTokens,
              completionTokens,
              durationMs,
              ttftMs,
            });
          }
        },
      });

      async function* iterateText() {
        yield visibleText;
      }

      return {
        toUIMessageStreamResponse: () =>
          createUIMessageStreamResponse({ stream: uiStream }),
        textStream: iterateText(),
        getMetrics: async () => metrics,
      };
    },
  };
}

export function createStaticStreamResponse(
  text: string,
  onComplete?: () => Promise<void>,
): Response {
  const uiStream = createUIMessageStream({
    execute: async ({ writer }) => {
      const id = `txt_${crypto.randomUUID().slice(0, 8)}`;
      writer.write({ type: "text-start", id });
      writer.write({ type: "text-delta", id, delta: text });
      writer.write({ type: "text-end", id });
      if (onComplete) {
        await onComplete();
      }
    },
  });
  return createUIMessageStreamResponse({ stream: uiStream });
}

/**
 * Follow-up rewrite deadline (#617). Its fallback is the contextual query
 * (`contextualFollowUpQuery`), searched while the rewrite runs, so a timeout
 * costs no extra wait and keeps the earlier turn's context.
 */
export const REWRITE_TIMEOUT_MS = 1200;

/**
 * A follow-up with the visitor's previous message before it ("When are you
 * open? and Saturdays?"): what an offline rewrite produces, and the
 * fallback of a live one that times out or fails.
 */
export function contextualFollowUpQuery(
  history: Array<{ role: "user" | "assistant"; content: string }>,
  latestQuery: string,
): string {
  const prev = [...history].reverse().find((m) => m.role === "user")?.content;
  // A withheld turn (#606) holds only the placeholder: it adds no context.
  if (!prev || prev.includes(WITHHELD_UNTRUSTED_TEXT)) return latestQuery;
  return `${prev} ${latestQuery}`;
}
/** Output cap of the follow-up rewrite, as the first-turn one's (#617). */
const MULTI_TURN_REWRITE_MAX_OUTPUT_TOKENS = 300;

export async function rewriteMultiTurnQuery(input: {
  history: Array<{ role: "user" | "assistant"; content: string }>;
  latestQuery: string;
  /**
   * Public chat: the prompt token budget. The oldest context lines are
   * dropped to fit; without room for any, the query is used as is.
   */
  tokenBudget?: number;
  /** Visitor disconnect: stop the rewrite too (the query is used as is). */
  abortSignal?: AbortSignal;
  /**
   * Returned when the rewrite times out, fails or is cut off (#617);
   * defaults to `latestQuery`.
   */
  fallbackQuery?: string;
  onUsage?: (usage: {
    model: string;
    status: "completed" | "aborted" | "errored";
    promptTokens: number;
    completionTokens: number;
    estimatedCostUsd: number;
  }) => Promise<void>;
}): Promise<string> {
  if (input.history.length === 0) return input.latestQuery;
  // Visitor already gone: no call is sent, so none is metered.
  if (input.abortSignal?.aborted) return input.latestQuery;

  if (!isChatLive()) {
    // Offline/deterministic fallback: combine prior user turn context for pronoun resolution
    return contextualFollowUpQuery(input.history, input.latestQuery);
  }
  const fallback = input.fallbackQuery ?? input.latestQuery;

  const modelName = aiConfig.utilityModel;
  const system =
    "Rewrite the follow-up user question into a standalone search query using the conversation context. Output only the rewritten query.";
  const buildPrompt = (lines: string[]) =>
    `Context:\n${lines.join("\n")}\n\nFollow-up: ${input.latestQuery}`;
  let contextLines = input.history
    .slice(-4)
    .map((m) => `${m.role}: ${m.content}`);
  if (input.tokenBudget !== undefined) {
    const budget = input.tokenBudget;
    const fits = () =>
      estimateChatPromptTokens(system, [
        { content: buildPrompt(contextLines) },
      ]) <= budget;
    while (contextLines.length > 0 && !fits()) {
      contextLines = contextLines.slice(1);
    }
    if (contextLines.length === 0) return input.latestQuery;
  }
  const prompt = buildPrompt(contextLines);
  const timeout = input.abortSignal
    ? AbortSignal.any([
        input.abortSignal,
        AbortSignal.timeout(REWRITE_TIMEOUT_MS),
      ])
    : AbortSignal.timeout(REWRITE_TIMEOUT_MS);
  let rewritten = fallback;
  let usage: {
    status: "completed" | "aborted" | "errored";
    promptTokens: number;
    completionTokens: number;
  };
  try {
    const res = await generateText({
      model: resolveLanguageModel(modelName),
      system,
      prompt,
      abortSignal: timeout,
      maxOutputTokens: MULTI_TURN_REWRITE_MAX_OUTPUT_TOKENS,
    });
    usage = {
      status: "completed",
      // Not reported (some compatible endpoints): estimated, as for chat.
      promptTokens:
        res.usage.inputTokens ?? estimateTokens(`${system}\n${prompt}`),
      completionTokens: res.usage.outputTokens ?? estimateTokens(res.text),
    };
    // A rewrite cut off at the cap is half a query: the fallback.
    rewritten =
      res.finishReason === "length"
        ? fallback
        : res.text.trim() || input.latestQuery;
  } catch (error) {
    // Not waited for: the turn goes on. Its short time limit is no outage.
    if (!timeout.aborted) void reportModelFailure(error, { model: modelName });
    // Timed out or failed: the provider may still bill the prompt.
    usage = {
      status: timeout.aborted ? "aborted" : "errored",
      promptTokens: estimateTokens(`${system}\n${prompt}`),
      completionTokens: 0,
    };
  }
  if (input.onUsage && (usage.promptTokens > 0 || usage.completionTokens > 0)) {
    // A failed usage write is logged; it never fails the visitor's turn.
    await input
      .onUsage({
        model: modelName,
        ...usage,
        estimatedCostUsd: calculateModelCostUsd(
          modelName,
          usage.promptTokens,
          usage.completionTokens,
        ),
      })
      .catch((error: unknown) => {
        logger.error({ error }, "Recording query-rewrite usage failed");
      });
  }
  return rewritten;
}

/**
 * The platform gateway: live when a provider is configured, the offline
 * deterministic gateway in development/tests (or when declared), and a
 * translated 503 in production without a provider.
 */
export function createDefaultModelGateway(): IModelGateway {
  assertChatConfigured();
  if (isChatLive()) {
    return createVercelModelGateway();
  }
  return createDeterministicModelGateway();
}
