import * as z from "zod";

import { workspaceIdSchema } from "./errors";

import type { ToolSet } from "ai";

export const modelMessageSchema = z.object({
  role: z.enum(["system", "user", "assistant"]),
  content: z.string(),
});

export const streamGenerationInputSchema = z.object({
  workspaceId: workspaceIdSchema,
  agentId: z.string().min(1),
  model: z.string().min(1),
  temperature: z.number().min(0).max(2),
  maxTokens: z.number().int().positive(),
  messages: z.array(modelMessageSchema).min(1),
  systemInstructions: z.string(),
});

export type ModelMessage = z.infer<typeof modelMessageSchema>;
export type StreamGenerationInputBase = z.infer<
  typeof streamGenerationInputSchema
>;

/** Why the cascade's cheap answer was not used (issue #610). */
export type CascadeEscalationReason =
  | "unsure"
  | "empty"
  | "unfinished"
  | "tool-calls"
  | "error";

export interface GenerationMetrics {
  promptTokens: number;
  completionTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
}

export interface StreamGenerationInput extends StreamGenerationInputBase {
  abortSignal?: AbortSignal;
  /**
   * Answers instead when the provider call for `model` fails before
   * streaming (issue #102). Callbacks report which model answered.
   */
  fallbackModel?: string;
  /**
   * Model cascade (issue #610): this cheaper model answers first; `model`
   * answers instead when it is unsure (model-cascade.ts). Only for turns
   * without tools. Callbacks report which model answered.
   */
  cascadeModel?: string;
  /**
   * The cheap model's answer was not used: its usage, for the caller's AI
   * cost event (the turn's own callbacks meter the model that answered).
   */
  onCascadeEscalation?: (attempt: {
    model: string;
    reason: CascadeEscalationReason;
    promptTokens: number;
    completionTokens: number;
    durationMs: number;
    /** reason "error": what failed (provider message, or the timeout). */
    errorMessage?: string;
  }) => Promise<void>;
  /**
   * Chat turns: given the raw model text at the end of the generation's
   * step, returns the deterministic text the visitor gets instead of the
   * model's (`streamed` false) or after it (`streamed` true: readable text
   * already went out); null keeps the reply as is. Whatever is streamed is
   * reported back as `visibleText`, which the caller stores.
   */
  resolveReply?: (rawModelText: string, streamed: boolean) => string | null;
  /**
   * Chat turns: given the raw model text and the whole reply the visitor
   * gets (streamed text included), a paragraph added after it (issue #509:
   * the web sources line); null adds nothing. Not asked when `resolveReply`
   * replaced a held reply (an acknowledgement). Streamed and stored alike.
   */
  replyFooter?: (rawModelText: string, replyText: string) => string | null;
  /** Hold the whole visible reply until the step ends (one chunk). */
  holdReplyUntilEnd?: boolean;
  /**
   * Chat turns (issue #677): checks each sentence of the reply before it is
   * sent (`sentBefore`: the reply sent so far), and a held reply the
   * resolver did not replace. Returns the sentence as it may go out, or a
   * `replacement` sent instead of it and the rest of the reply.
   */
  screenReply?: (
    sentence: string,
    sentBefore: string,
  ) => { text: string; replacement?: string };
  /**
   * Tools the model may call (issue #364: the agent's HTTP actions). Their
   * calls and results never reach the visitor's stream.
   */
  tools?: ToolSet;
  /** Steps allowed with `tools`: tool rounds plus the final answer. */
  maxSteps?: number;
  /**
   * Tools whose result needs no answer (issue #510: `ShowChoices`): a step
   * that wrote reply text and called only these ends the turn, without
   * another model call.
   */
  finalTools?: readonly string[];
  onFinish?: (metrics: {
    /** The model that answered: `model`, or `fallbackModel` after a failure. */
    model: string;
    /** Raw model text (directives included) for directive parsing. */
    text: string;
    /** Exactly what the visitor was streamed (directives removed). */
    visibleText?: string;
    promptTokens: number;
    completionTokens: number;
    durationMs: number;
    /** First text the visitor received. */
    ttftMs: number;
    /**
     * First text the model produced. `ttftMs - modelTtftMs` is what holding
     * a reply and the time-promise gate (issue #208) cost.
     */
    modelTtftMs?: number;
  }) => Promise<void>;
  /**
   * The generation ended without finishing (aborted: visitor disconnect,
   * takeover; errored: provider/stream failure). The provider still bills
   * what it processed, so usage is estimated from the prompt and the text
   * generated so far. At most one of onFinish / onIncomplete runs.
   */
  /**
   * Keeps post-response work alive (the runtime's `waitUntil`): an aborted
   * stream's usage write runs after the response has ended.
   */
  waitUntil?: (task: Promise<unknown>) => void;
  /**
   * What the visitor reads when the model stops responding and the turn
   * deadline ends it (issue #229), in the turn's language.
   */
  timeoutMessage?: string;
  /** The text of any other error frame the visitor gets, localized. */
  errorMessage?: string;
  /**
   * The turn deadline fired (once), whatever the metering outcome: channels
   * without a stream (WhatsApp) send the visitor the notice here.
   */
  onTimeout?: () => Promise<void>;
  onIncomplete?: (usage: {
    status: "aborted" | "errored";
    /** The model that was answering (see onFinish). */
    model: string;
    /** The turn deadline ended it (status is then errored). */
    timedOut?: boolean;
    promptTokens: number;
    completionTokens: number;
    durationMs: number;
    /** First text the visitor received; absent when none was (#617). */
    ttftMs?: number;
  }) => Promise<void>;
}

export interface StreamGenerationOutput {
  toUIMessageStreamResponse: () => Response;
  textStream: AsyncIterable<string>;
  /**
   * Resolves once the generation ends, on every path (finished, aborted,
   * errored), before onFinish / onIncomplete complete. The generation only
   * runs while a projection (response body or `textStream`) is read.
   */
  getMetrics: () => Promise<GenerationMetrics>;
}

export const textGenerationInputSchema = z.object({
  workspaceId: workspaceIdSchema,
  model: z.string().min(1),
  system: z.string(),
  prompt: z.string().min(1),
  maxOutputTokens: z.number().int().positive(),
  timeoutMs: z.number().int().positive(),
  /**
   * `none` turns the model's thinking off (issue #872): a thinking model
   * can spend a small output allowance on reasoning and return no text.
   */
  reasoning: z.enum(["none"]).optional(),
});

/** One non-streamed generation (issue #516: inbox translation). */
export type TextGenerationInput = z.infer<typeof textGenerationInputSchema>;

/**
 * What a generation used, for the caller's AI cost event. `completed`
 * carries the provider's usage; `aborted` (deadline) and `errored` carry an
 * estimate, since the provider bills the prompt it already processed.
 */
export interface TextGenerationUsage {
  model: string;
  status: "completed" | "aborted" | "errored";
  promptTokens: number;
  completionTokens: number;
  estimatedCostUsd: number;
}

export interface TextGenerationOutput {
  /** The model's text; null when the call did not complete. */
  text: string | null;
  usage: TextGenerationUsage;
}

export interface IModelGateway {
  streamText(input: StreamGenerationInput): Promise<StreamGenerationOutput>;
  /**
   * A whole-text generation. Only live gateways have it: the offline
   * deterministic gateway cannot produce free-form text, so features built
   * on it (inbox translation) are unavailable there.
   */
  generateText?(input: TextGenerationInput): Promise<TextGenerationOutput>;
  calculateCost(
    model: string,
    promptTokens: number,
    completionTokens: number,
  ): number;
}
