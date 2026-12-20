/**
 * Issue #38: every exit path of a chat generation is metered and settles
 * `getMetrics()` - finished, aborted (visitor disconnect / takeover),
 * errored (error part or a provider stream that throws) and a cancelled
 * response body. No real provider: a mock model streams slowly.
 */
import { MockLanguageModelV4 } from "ai/test";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { and, eq, gte } from "@workspace/db";
import {
  agent,
  aiCostEvent,
  conversation,
  lead,
  message,
  organization,
  whatsappSendJob,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import {
  ABORT_DRAIN_MS,
  createVercelModelGateway,
  METERING_WAIT_MS,
  REWRITE_TIMEOUT_MS,
  rewriteMultiTurnQuery,
  TURN_TIMEOUT_MESSAGE,
} from "../modules/chat/model-gateway";
import { estimatePromptTokens } from "../modules/chat/prompt-budget";
import {
  chatStreamRequestSchema,
  executeGroundedChatTurn,
  requestWaitUntil,
} from "../modules/chat/service";
import { recordVisitorMessage } from "../modules/escalation/handoff";

import type { TurnDeadline } from "../modules/chat/model-gateway";
import type { StreamGenerationInput } from "../modules/core/contracts";

type OnFinish = NonNullable<StreamGenerationInput["onFinish"]>;
type OnIncomplete = NonNullable<StreamGenerationInput["onIncomplete"]>;
type OnUsage = NonNullable<
  Parameters<typeof rewriteMultiTurnQuery>[0]["onUsage"]
>;

const spy = vi.hoisted(() => ({
  /** `createDefaultModelGateway` / the query rewrite use the mock model. */
  live: false,
  /**
   * The query-rewrite model, when set: "hang" never answers (until
   * aborted). null: the slow streaming chat model.
   */
  rewrite: null as "hang" | "answer" | "answer-no-usage" | null,
  /** The chat turn's reply transaction throws (directive side effects). */
  failReplyStore: false,
  /** Abort signal the mock model saw on its last call. */
  lastSignal: undefined as AbortSignal | undefined,
  /** Prompt text (system + user) each rewrite call sent. */
  rewritePrompts: [] as string[],
  /**
   * The chat model streams these deltas and finishes "stop" WITHOUT usage
   * (an OpenAI-compatible endpoint that reports none). null: slow model.
   */
  noUsageText: null as string[] | null,
  /**
   * The chat model sends one delta (and with "error" an error part), then
   * stalls, ignoring the abort.
   */
  stall: false as false | "stall" | "error",
  /** Turn deadline of `createDefaultModelGateway` (small bounds). */
  deadline: null as TurnDeadline | null,
}));

const USAGE = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

/**
 * Streams "w0 w1 ... w5" one delta every 20ms, honouring the abort signal.
 * `fail`: "throw" errors the provider stream at delta 2; "part" sends an
 * error part there and ends the stream; "error-then-stop" sends an error
 * part there and still finishes with reason stop; "truncated" ends after
 * the text with no finish chunk; "finish-error" finishes with reason error.
 */
function slowModel(
  fail?: "throw" | "part" | "finish-error" | "error-then-stop" | "truncated",
) {
  return new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => {
      spy.lastSignal = abortSignal;
      let i = 0;
      return {
        stream: new ReadableStream({
          async pull(controller) {
            await new Promise((r) => setTimeout(r, 20));
            if (abortSignal?.aborted) {
              controller.error(abortSignal.reason);
              return;
            }
            if (i === 0) controller.enqueue({ type: "text-start", id: "t" });
            if ((fail === "throw" || fail === "part") && i === 2) {
              if (fail === "throw") {
                controller.error(new Error("provider stream broke"));
              } else {
                controller.enqueue({ type: "error", error: new Error("bad") });
                controller.close();
              }
              return;
            }
            if (fail === "error-then-stop" && i === 2) {
              controller.enqueue({ type: "error", error: new Error("bad") });
            }
            if (i < 6) {
              controller.enqueue({
                type: "text-delta",
                id: "t",
                delta: `w${i} `,
              });
              i++;
              return;
            }
            controller.enqueue({ type: "text-end", id: "t" });
            if (fail === "truncated") {
              controller.close();
              return;
            }
            controller.enqueue({
              type: "finish",
              finishReason: {
                unified: fail === "finish-error" ? "error" : "stop",
                raw: undefined,
              },
              usage: USAGE,
            });
            controller.close();
          },
        }),
      };
    },
  });
}

/**
 * Emits one delta, then never answers another read and ignores the abort
 * signal (a stalled provider connection).
 */
function stalledModel() {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "text-start", id: "t" });
          controller.enqueue({ type: "text-delta", id: "t", delta: "w0 " });
        },
        pull: () => new Promise<void>(() => {}),
      }),
    }),
  });
}

/**
 * "ABC" at once; after 100ms "DEF", "GHI", "JKL" (one per read), then the
 * next read errors.
 */
function burstThenErrorModel() {
  const steps = ["ABC", "DEF", "GHI", "JKL"];
  let i = 0;
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream({
        async pull(controller) {
          if (i === 0) controller.enqueue({ type: "text-start", id: "t" });
          if (i === 1) await new Promise((r) => setTimeout(r, 100));
          const delta = steps[i++];
          if (delta === undefined) {
            controller.error(new Error("provider stream broke"));
            return;
          }
          controller.enqueue({ type: "text-delta", id: "t", delta });
        },
      }),
    }),
  });
}

/** One delta, then closes its stream as soon as the request aborts. */
function closesOnAbortModel() {
  return new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "text-start", id: "t" });
          controller.enqueue({ type: "text-delta", id: "t", delta: "w0 " });
        },
        pull: (controller) =>
          new Promise<void>((resolve) => {
            abortSignal?.addEventListener("abort", () => {
              controller.close();
              resolve();
            });
          }),
      }),
    }),
  });
}

/** One delta and an error part, then nothing more (and no abort honoured). */
function errorThenStallModel() {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "text-start", id: "t" });
          controller.enqueue({ type: "text-delta", id: "t", delta: "w0 " });
          controller.enqueue({ type: "error", error: new Error("bad") });
        },
        pull: () => new Promise<void>(() => {}),
      }),
    }),
  });
}

/**
 * `count` deltas "s0 ".."sN ", `gapMs` apart, then a normal finish; with
 * `errorFirst`, an error part comes before them.
 */
function steadyModel(count: number, gapMs: number, errorFirst = false) {
  return new MockLanguageModelV4({
    doStream: async () => {
      let i = 0;
      return {
        stream: new ReadableStream({
          async pull(controller) {
            await new Promise((r) => setTimeout(r, gapMs));
            if (i === 0) controller.enqueue({ type: "text-start", id: "t" });
            if (i === 0 && errorFirst) {
              controller.enqueue({ type: "error", error: new Error("bad") });
            }
            if (i < count) {
              controller.enqueue({
                type: "text-delta",
                id: "t",
                delta: `s${i} `,
              });
              i++;
              return;
            }
            controller.enqueue({ type: "text-end", id: "t" });
            controller.enqueue({
              type: "finish",
              finishReason: { unified: "stop", raw: undefined },
              usage: USAGE,
            });
            controller.close();
          },
        }),
      };
    },
  });
}

/** Records unhandled rejections while `run` executes (and shortly after). */
async function unhandledDuring(run: () => Promise<void>): Promise<unknown[]> {
  const seen: unknown[] = [];
  const listener = (reason: unknown) => {
    seen.push(reason);
  };
  process.on("unhandledRejection", listener);
  try {
    await run();
    await new Promise((r) => setTimeout(r, 100));
  } finally {
    process.off("unhandledRejection", listener);
  }
  return seen;
}

/** Streams `deltas`, then a normal "stop" finish with no usage reported. */
function noUsageModel(deltas: string[]) {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "text-start", id: "t" });
          for (const delta of deltas) {
            controller.enqueue({ type: "text-delta", id: "t", delta });
          }
          controller.enqueue({ type: "text-end", id: "t" });
          controller.enqueue({
            type: "finish",
            finishReason: { unified: "stop", raw: undefined },
            usage: {
              inputTokens: {
                total: undefined,
                noCache: undefined,
                cacheRead: undefined,
                cacheWrite: undefined,
              },
              outputTokens: {
                total: undefined,
                text: undefined,
                reasoning: undefined,
              },
            },
          });
          controller.close();
        },
      }),
    }),
  });
}

const rewriteModel = () =>
  new MockLanguageModelV4({
    doGenerate: async ({ abortSignal, prompt }) => {
      spy.rewritePrompts.push(
        prompt
          .map((m) =>
            typeof m.content === "string"
              ? m.content
              : m.content
                  .map((part) => ("text" in part ? part.text : ""))
                  .join(""),
          )
          .join("\n"),
      );
      if (spy.rewrite === "answer" || spy.rewrite === "answer-no-usage") {
        return {
          content: [{ type: "text", text: "standalone query" }],
          finishReason: { unified: "stop", raw: undefined },
          usage:
            spy.rewrite === "answer"
              ? USAGE
              : {
                  inputTokens: {
                    total: undefined,
                    noCache: undefined,
                    cacheRead: undefined,
                    cacheWrite: undefined,
                  },
                  outputTokens: {
                    total: undefined,
                    text: undefined,
                    reasoning: undefined,
                  },
                },
          warnings: [],
        };
      }
      return new Promise((_, reject) => {
        abortSignal?.addEventListener("abort", () =>
          reject(abortSignal.reason as Error),
        );
      });
    },
  });

vi.mock("../modules/ai/provider", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/ai/provider")>();
  return {
    ...actual,
    isChatLive: () => spy.live,
    resolveLanguageModel: () =>
      spy.rewrite !== null
        ? rewriteModel()
        : spy.stall
          ? spy.stall === "error"
            ? errorThenStallModel()
            : stalledModel()
          : spy.noUsageText
            ? noUsageModel(spy.noUsageText)
            : slowModel(),
  };
});

vi.mock("../modules/chat/model-gateway", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/chat/model-gateway")>();
  return {
    ...actual,
    createDefaultModelGateway: () =>
      spy.deadline
        ? actual.createVercelModelGateway(undefined, spy.deadline)
        : actual.createDefaultModelGateway(),
  };
});

vi.mock("../modules/chat/directive-actions", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/chat/directive-actions")>();
  return {
    ...actual,
    applyChatDirectives: async (
      ...args: Parameters<typeof actual.applyChatDirectives>
    ) => {
      if (spy.failReplyStore) throw new Error("reply store failed");
      return actual.applyChatDirectives(...args);
    },
  };
});

vi.mock("../modules/retrieval/retrieval-service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../modules/retrieval/retrieval-service")
    >();
  return {
    ...actual,
    retrieveWorkspaceChunks: async () => ({
      chunks: [
        {
          chunkId: "chunk-metering",
          score: 0.99,
          denseScore: 0.99,
          content: "We are open from 9am to 5pm, Sunday to Thursday.",
          sourceId: "src-metering",
        },
      ],
      maxDenseScore: 0.99,
      retrievalMs: 1,
    }),
  };
});

const baseInput = (
  extra: Partial<StreamGenerationInput>,
): StreamGenerationInput => ({
  workspaceId: "org_metering_unit",
  agentId: "agt_metering_unit",
  model: "gpt-4o-mini",
  temperature: 0.2,
  maxTokens: 100,
  systemInstructions: "S".repeat(400),
  messages: [{ role: "user", content: "hello there" }],
  ...extra,
});

/**
 * Reads the response body to the end; runs `stopAfter.action` after that
 * many chunks. Returns the decoded body and the read error, if any (an
 * aborted / errored stream may end the read with one).
 */
async function drain(
  res: Response,
  stopAfter?: { chunks: number; action: () => void },
): Promise<{ text: string; error?: unknown }> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return { text };
      text += decoder.decode(value, { stream: true });
      n++;
      if (stopAfter && n === stopAfter.chunks) stopAfter.action();
    }
  } catch (error) {
    return { text, error };
  }
}

function withTimeout<T>(promise: Promise<T>, ms = 3000): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error("did not settle")), ms),
    ),
  ]);
}

describe("live gateway settles and meters every exit path", () => {
  beforeEach(() => {
    spy.lastSignal = undefined;
  });

  it("finished: onFinish gets the provider's usage", async () => {
    const onFinish = vi.fn<OnFinish>(async () => {});
    const onIncomplete = vi.fn<OnIncomplete>(async () => {});
    const out = await createVercelModelGateway(() => slowModel()).streamText(
      baseInput({ onFinish, onIncomplete }),
    );
    const body = await drain(out.toUIMessageStreamResponse());
    expect(body.error).toBeUndefined();
    expect(body.text).toContain("w5");
    const metrics = await withTimeout(out.getMetrics());
    expect(metrics).toMatchObject({ promptTokens: 10, completionTokens: 5 });
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onFinish).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining("w5") }),
    );
    expect(onIncomplete).not.toHaveBeenCalled();
  });

  it("textStream projection (agents, benchmarks): finishes and settles", async () => {
    const onFinish = vi.fn<OnFinish>(async () => {});
    const out = await createVercelModelGateway(() => slowModel()).streamText(
      baseInput({ onFinish }),
    );
    let text = "";
    for await (const delta of out.textStream) text += delta;
    expect(text).toBe("w0 w1 w2 w3 w4 w5 ");
    await expect(withTimeout(out.getMetrics())).resolves.toMatchObject({
      promptTokens: 10,
      completionTokens: 5,
    });
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it("textStream projection: a provider failure settles as errored", async () => {
    const onIncomplete = vi.fn<OnIncomplete>(async () => {});
    const out = await createVercelModelGateway(() =>
      slowModel("throw"),
    ).streamText(baseInput({ onIncomplete }));
    await expect(
      (async () => {
        for await (const _ of out.textStream) void _;
      })(),
    ).rejects.toThrow("provider stream broke");
    await withTimeout(out.getMetrics());
    expect(onIncomplete).toHaveBeenCalledWith(
      expect.objectContaining({ status: "errored" }),
    );
  });

  it("a stalled onFinish does not hold getMetrics", async () => {
    const out = await createVercelModelGateway(() => slowModel()).streamText(
      baseInput({ onFinish: () => new Promise<void>(() => {}) }),
    );
    void drain(out.toUIMessageStreamResponse());
    await expect(withTimeout(out.getMetrics())).resolves.toMatchObject({
      promptTokens: 10,
    });
  });

  it("aborted mid-stream: estimated usage with status aborted", async () => {
    const ac = new AbortController();
    const onFinish = vi.fn<OnFinish>(async () => {});
    const onIncomplete = vi.fn<OnIncomplete>(async () => {});
    const waitUntil = vi.fn<(task: Promise<unknown>) => void>();
    const out = await createVercelModelGateway(() => slowModel()).streamText(
      baseInput({ abortSignal: ac.signal, onFinish, onIncomplete, waitUntil }),
    );
    await drain(out.toUIMessageStreamResponse(), {
      chunks: 4,
      action: () => ac.abort(),
    });
    const metrics = await withTimeout(out.getMetrics());
    expect(onFinish).not.toHaveBeenCalled();
    expect(onIncomplete).toHaveBeenCalledTimes(1);
    expect(onIncomplete).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "aborted",
        // 400 system chars + "\n" + 11 message chars, ~4 chars a token.
        promptTokens: 103,
      }),
    );
    // The usage write outlives the response: handed to the runtime.
    expect(waitUntil).toHaveBeenCalledTimes(1);
    await expect(waitUntil.mock.calls[0]![0]).resolves.toBeUndefined();
    expect(metrics.promptTokens).toBe(103);
    expect(metrics.completionTokens).toBeGreaterThan(0);
    expect(metrics.estimatedCostUsd).toBeGreaterThan(0);
  });

  it("cancelled response body: the generation is aborted and metered", async () => {
    const onIncomplete = vi.fn<OnIncomplete>(async () => {});
    const out = await createVercelModelGateway(() => slowModel()).streamText(
      baseInput({ onIncomplete }),
    );
    const res = out.toUIMessageStreamResponse();
    const reader = res.body!.getReader();
    await reader.read();
    await reader.read();
    await reader.cancel();
    await withTimeout(out.getMetrics());
    expect(onIncomplete).toHaveBeenCalledWith(
      expect.objectContaining({ status: "aborted" }),
    );
    expect(spy.lastSignal?.aborted).toBe(true);
  });

  it.each(["throw", "part"] as const)(
    "provider failure (%s): status errored, getMetrics resolves",
    async (fail) => {
      const onFinish = vi.fn<OnFinish>(async () => {});
      const onIncomplete = vi.fn<OnIncomplete>(async () => {});
      const out = await createVercelModelGateway(() =>
        slowModel(fail),
      ).streamText(baseInput({ onFinish, onIncomplete }));
      await drain(out.toUIMessageStreamResponse());
      await withTimeout(out.getMetrics());
      expect(onFinish).not.toHaveBeenCalled();
      expect(onIncomplete).toHaveBeenCalledTimes(1);
      expect(onIncomplete).toHaveBeenCalledWith(
        expect.objectContaining({ status: "errored" }),
      );
    },
  );

  it.each(["throw", "part"] as const)(
    "provider failure (%s): reading to the end waits for the usage write",
    async (fail) => {
      let written = false;
      const out = await createVercelModelGateway(() =>
        slowModel(fail),
      ).streamText(
        baseInput({
          onIncomplete: async () => {
            await new Promise((r) => setTimeout(r, 200));
            written = true;
          },
        }),
      );
      // A consumer like the WhatsApp turn: the body's end bounds its work.
      await drain(out.toUIMessageStreamResponse());
      expect(written).toBe(true);
    },
  );

  it("finish reason error (no error part): errored with the provider's usage", async () => {
    const onFinish = vi.fn<OnFinish>(async () => {});
    const onIncomplete = vi.fn<OnIncomplete>(async () => {});
    const out = await createVercelModelGateway(() =>
      slowModel("finish-error"),
    ).streamText(baseInput({ onFinish, onIncomplete }));
    await drain(out.toUIMessageStreamResponse());
    await withTimeout(out.getMetrics());
    expect(onFinish).not.toHaveBeenCalled();
    expect(onIncomplete).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "errored",
        promptTokens: 10,
        completionTokens: 5,
      }),
    );
  });

  it.each([
    ["stop", true],
    ["finish-error", false],
  ] as const)(
    "acknowledgement only for a successful finish (%s)",
    async (kind, acknowledged) => {
      const out = await createVercelModelGateway(() =>
        slowModel(kind === "stop" ? undefined : kind),
      ).streamText(
        baseInput({
          resolveReply: () => "ACK_APPOINTMENT_RECEIVED",
          holdReplyUntilEnd: true,
        }),
      );
      const body = await drain(out.toUIMessageStreamResponse());
      expect(body.text.includes("ACK_APPOINTMENT_RECEIVED")).toBe(acknowledged);
    },
  );

  it.each(["error-then-stop", "truncated", "finish-error"] as const)(
    "one outcome (%s): errored, estimated usage, nothing stored, no acknowledgement",
    async (kind) => {
      const onFinish = vi.fn<OnFinish>(async () => {});
      const onIncomplete = vi.fn<OnIncomplete>(async () => {});
      const out = await createVercelModelGateway(() =>
        slowModel(kind),
      ).streamText(
        baseInput({
          onFinish,
          onIncomplete,
          resolveReply: () => "ACK_APPOINTMENT_RECEIVED",
          holdReplyUntilEnd: true,
        }),
      );
      const body = await drain(out.toUIMessageStreamResponse());
      await withTimeout(out.getMetrics());
      expect(body.text).not.toContain("ACK_APPOINTMENT_RECEIVED");
      expect(onFinish).not.toHaveBeenCalled();
      expect(onIncomplete).toHaveBeenCalledTimes(1);
      const usage = onIncomplete.mock.calls[0]![0];
      expect(usage.status).toBe("errored");
      expect(usage.promptTokens).toBeGreaterThan(0);
      expect(usage.completionTokens).toBeGreaterThan(0);
    },
  );

  it.each(["finish-error", "abort"] as const)(
    "a never-settling usage write does not hold the response open (%s)",
    async (kind) => {
      const ac = new AbortController();
      const out = await createVercelModelGateway(() =>
        slowModel(kind === "abort" ? undefined : kind),
      ).streamText(
        baseInput({
          abortSignal: ac.signal,
          onIncomplete: () => new Promise<void>(() => {}),
        }),
      );
      const started = Date.now();
      await withTimeout(
        drain(
          out.toUIMessageStreamResponse(),
          kind === "abort"
            ? { chunks: 3, action: () => ac.abort() }
            : undefined,
        ),
        METERING_WAIT_MS + 3000,
      );
      expect(Date.now() - started).toBeLessThan(METERING_WAIT_MS + 2000);
    },
    15_000,
  );

  it.each(["throw", "part", "finish-error", "truncated"] as const)(
    "errored (%s): the usage write is handed to waitUntil",
    async (kind) => {
      const waitUntil = vi.fn<(task: Promise<unknown>) => void>();
      const onIncomplete = vi.fn<OnIncomplete>(async () => {});
      const out = await createVercelModelGateway(() =>
        slowModel(kind),
      ).streamText(baseInput({ onIncomplete, waitUntil }));
      await drain(out.toUIMessageStreamResponse());
      expect(waitUntil).toHaveBeenCalledTimes(1);
      await waitUntil.mock.calls[0]![0];
      expect(onIncomplete).toHaveBeenCalledWith(
        expect.objectContaining({ status: "errored" }),
      );
    },
  );

  it("a stalled provider that ignores the abort: the request abort still ends and meters the turn", async () => {
    const ac = new AbortController();
    const onIncomplete = vi.fn<OnIncomplete>(async () => {});
    const out = await createVercelModelGateway(() => stalledModel()).streamText(
      baseInput({ abortSignal: ac.signal, onIncomplete }),
    );
    const res = out.toUIMessageStreamResponse();
    // Abort once the stall is under way.
    setTimeout(() => ac.abort(), 200);
    const body = await withTimeout(drain(res), METERING_WAIT_MS + 3000);
    expect(body.text).toContain("w0");
    await expect(withTimeout(out.getMetrics())).resolves.toMatchObject({
      promptTokens: 103,
    });
    expect(onIncomplete).toHaveBeenCalledTimes(1);
    expect(onIncomplete).toHaveBeenCalledWith(
      expect.objectContaining({ status: "aborted" }),
    );
  }, 15_000);

  it("abort while the consumer is paused (no pending read): metered once, metrics resolve", async () => {
    const ac = new AbortController();
    const onIncomplete = vi.fn<OnIncomplete>(async () => {});
    const out = await createVercelModelGateway(() => stalledModel()).streamText(
      baseInput({ abortSignal: ac.signal, onIncomplete }),
    );
    // Body taken but never read: the wrapper's queue fills (backpressure)
    // and no read is pending when the abort lands. Not cancelled.
    const body = out.toUIMessageStreamResponse().body!;
    await new Promise((r) => setTimeout(r, 100));
    ac.abort();
    await expect(withTimeout(out.getMetrics())).resolves.toMatchObject({
      promptTokens: 103,
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(onIncomplete).toHaveBeenCalledTimes(1);
    expect(onIncomplete).toHaveBeenCalledWith(
      expect.objectContaining({ status: "aborted" }),
    );
    expect(body.locked).toBe(false);
  });

  it.each([
    ["finish", "completed"],
    ["throw", "errored"],
    ["abort", "aborted"],
  ] as const)(
    "consumer reads one chunk and stops (%s): metered once as %s without resuming reads",
    async (kind, status) => {
      const ac = new AbortController();
      const onFinish = vi.fn<OnFinish>(async () => {});
      const onIncomplete = vi.fn<OnIncomplete>(async () => {});
      const out = await createVercelModelGateway(() =>
        kind === "abort"
          ? stalledModel()
          : slowModel(kind === "throw" ? "throw" : undefined),
      ).streamText(
        baseInput({ abortSignal: ac.signal, onFinish, onIncomplete }),
      );
      const reader = out.toUIMessageStreamResponse().body!.getReader();
      await reader.read();
      // No further reads, no cancel.
      if (kind === "abort") setTimeout(() => ac.abort(), 100);
      await withTimeout(out.getMetrics());
      await new Promise((r) => setTimeout(r, 50));
      if (status === "completed") {
        expect(onFinish).toHaveBeenCalledTimes(1);
        expect(onIncomplete).not.toHaveBeenCalled();
      } else {
        expect(onFinish).not.toHaveBeenCalled();
        expect(onIncomplete).toHaveBeenCalledTimes(1);
        expect(onIncomplete).toHaveBeenCalledWith(
          expect.objectContaining({ status }),
        );
      }
    },
  );

  it("chunks buffered before a provider error are delivered, in order, then the error", async () => {
    const out = await createVercelModelGateway(() =>
      burstThenErrorModel(),
    ).streamText(baseInput({}));
    const reader = out.toUIMessageStreamResponse().body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes("ABC")) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    // Paused while the provider sends DEF, GHI, JKL and fails.
    await new Promise((r) => setTimeout(r, 400));
    let error: unknown;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
    } catch (caught) {
      error = caught;
    }
    const at = ["ABC", "DEF", "GHI", "JKL"].map((t) => text.indexOf(t));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    expect(error).toBeDefined();
    await withTimeout(out.getMetrics());
  });

  it("a waitUntil that throws does not break the turn: metered, stream ends", async () => {
    const onIncomplete = vi.fn<OnIncomplete>(async () => {});
    const out = await createVercelModelGateway(() =>
      slowModel("throw"),
    ).streamText(
      baseInput({
        onIncomplete,
        waitUntil: () => {
          throw new Error("waitUntil unavailable");
        },
      }),
    );
    const body = await withTimeout(drain(out.toUIMessageStreamResponse()));
    expect(body.error).toBeDefined();
    await withTimeout(out.getMetrics());
    expect(onIncomplete).toHaveBeenCalledWith(
      expect.objectContaining({ status: "errored" }),
    );
  });

  it("request abort: the SDK's abort and [DONE] frames still reach the visitor", async () => {
    const ac = new AbortController();
    const onIncomplete = vi.fn<OnIncomplete>(async () => {});
    const out = await createVercelModelGateway(() =>
      closesOnAbortModel(),
    ).streamText(baseInput({ abortSignal: ac.signal, onIncomplete }));
    const body = await withTimeout(
      drain(out.toUIMessageStreamResponse(), {
        chunks: 3,
        action: () => ac.abort(),
      }),
    );
    expect(body.text).toContain('"type":"abort"');
    expect(body.text).toContain("[DONE]");
    await withTimeout(out.getMetrics());
    expect(onIncomplete).toHaveBeenCalledTimes(1);
    expect(onIncomplete).toHaveBeenCalledWith(
      expect.objectContaining({ status: "aborted" }),
    );
  });

  it("abort with a read in flight: that read's abort frame arrives, then [DONE]", async () => {
    const ac = new AbortController();
    const out = await createVercelModelGateway(() =>
      closesOnAbortModel(),
    ).streamText(baseInput({ abortSignal: ac.signal }));
    const reader = out.toUIMessageStreamResponse().body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    while (!text.includes("w0")) {
      const { value } = await reader.read();
      text += decoder.decode(value, { stream: true });
    }
    // The next read is in flight when the abort lands.
    const inFlight = reader.read();
    await new Promise((r) => setTimeout(r, 50));
    ac.abort();
    let next = await inFlight;
    while (!next.done) {
      text += decoder.decode(next.value, { stream: true });
      next = await reader.read();
    }
    const abortAt = text.indexOf('"type":"abort"');
    expect(abortAt).toBeGreaterThan(-1);
    expect(text.indexOf("[DONE]")).toBeGreaterThan(abortAt);
  });

  it("a waitUntil that rejects asynchronously leaves no unhandled rejection", async () => {
    const seen = await unhandledDuring(async () => {
      const ac = new AbortController();
      const out = await createVercelModelGateway(() => slowModel()).streamText(
        baseInput({
          abortSignal: ac.signal,
          waitUntil: (async () => {
            throw new Error("waitUntil unavailable");
          }) as (task: Promise<unknown>) => void,
        }),
      );
      await withTimeout(
        drain(out.toUIMessageStreamResponse(), {
          chunks: 3,
          action: () => ac.abort(),
        }),
      );
      await withTimeout(out.getMetrics());
    });
    expect(seen).toEqual([]);
  });

  it("cancelling while a pull is suspended never touches the closed output", async () => {
    // Node absorbs a close() on a cancelled stream, so watch the calls.
    const close = vi.spyOn(ReadableStreamDefaultController.prototype, "close");
    const error = vi.spyOn(ReadableStreamDefaultController.prototype, "error");
    const seen = await unhandledDuring(async () => {
      const out = await createVercelModelGateway(() =>
        stalledModel(),
      ).streamText(baseInput({}));
      const reader = out.toUIMessageStreamResponse().body!.getReader();
      const decoder = new TextDecoder();
      let text = "";
      while (!text.includes("w0")) {
        const { value } = await reader.read();
        text += decoder.decode(value, { stream: true });
      }
      const pending = reader.read(); // suspends in pull: nothing more comes
      await new Promise((r) => setTimeout(r, 50));
      await reader.cancel();
      await pending.catch(() => undefined);
      await withTimeout(out.getMetrics(), METERING_WAIT_MS + 3000);
      // Let the pump finish its bounded waits.
      await new Promise((r) => setTimeout(r, 1500));
    });
    const threw = [...close.mock.results, ...error.mock.results].filter(
      (r) => r.type === "throw",
    );
    close.mockRestore();
    error.mockRestore();
    expect(threw).toEqual([]);
    expect(seen).toEqual([]);
  }, 15_000);

  it("a usage write that never settles does not hold the response open", async () => {
    const out = await createVercelModelGateway(() =>
      slowModel("throw"),
    ).streamText(
      baseInput({ onIncomplete: () => new Promise<void>(() => {}) }),
    );
    const started = Date.now();
    const body = await withTimeout(
      drain(out.toUIMessageStreamResponse()),
      METERING_WAIT_MS + 3000,
    );
    expect(body.error).toBeDefined();
    expect(Date.now() - started).toBeLessThan(METERING_WAIT_MS + 2000);
  }, 15_000);

  it("a failing onFinish still settles getMetrics", async () => {
    const out = await createVercelModelGateway(() => slowModel()).streamText(
      baseInput({
        onFinish: async () => {
          throw new Error("storage failed");
        },
      }),
    );
    await drain(out.toUIMessageStreamResponse());
    await expect(withTimeout(out.getMetrics())).resolves.toMatchObject({
      promptTokens: 10,
    });
  });
});

describe("turn deadline (issue #229)", () => {
  const deadline = { idleMs: 200, totalMs: 10_000 };

  it("a provider that stalls without any client abort: errored within the idle bound, error frame, stream closes", async () => {
    const onFinish = vi.fn<OnFinish>(async () => {});
    const onIncomplete = vi.fn<OnIncomplete>(async () => {});
    const out = await createVercelModelGateway(
      () => stalledModel(),
      deadline,
    ).streamText(
      baseInput({ onFinish, onIncomplete, timeoutMessage: "TIMEOUT_NOTICE" }),
    );
    const started = Date.now();
    const body = await withTimeout(drain(out.toUIMessageStreamResponse()));
    // The idle bound, then the abort drain (the provider ignores the abort).
    expect(Date.now() - started).toBeLessThan(
      deadline.idleMs + ABORT_DRAIN_MS + 1000,
    );
    expect(body.text).toContain("w0");
    expect(body.text).toContain(
      'data: {"type":"error","errorText":"TIMEOUT_NOTICE"}',
    );
    await expect(withTimeout(out.getMetrics())).resolves.toMatchObject({
      promptTokens: 103,
    });
    expect(onFinish).not.toHaveBeenCalled();
    expect(onIncomplete).toHaveBeenCalledTimes(1);
    expect(onIncomplete).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "errored",
        timedOut: true,
        promptTokens: 103,
      }),
    );
  });

  it("an error part followed by a stall still ends the turn: metered once, notice, stream closes", async () => {
    const onIncomplete = vi.fn<OnIncomplete>(async () => {});
    const out = await createVercelModelGateway(
      () => errorThenStallModel(),
      deadline,
    ).streamText(
      baseInput({
        onIncomplete,
        timeoutMessage: "TIMEOUT_NOTICE",
        errorMessage: "ERROR_NOTICE",
      }),
    );
    const body = await withTimeout(drain(out.toUIMessageStreamResponse()));
    // The error part's frame carries the localized text, never details.
    expect(body.text).toContain('"errorText":"ERROR_NOTICE"');
    expect(body.text).not.toContain("bad");
    expect(body.text).toContain('"errorText":"TIMEOUT_NOTICE"');
    await withTimeout(out.getMetrics());
    expect(onIncomplete).toHaveBeenCalledTimes(1);
    expect(onIncomplete).toHaveBeenCalledWith(
      expect.objectContaining({ status: "errored" }),
    );
  });

  it("activity after an error part still counts: no timeout while the provider keeps sending", async () => {
    const onIncomplete = vi.fn<OnIncomplete>(async () => {});
    const out = await createVercelModelGateway(
      () => steadyModel(12, 25, true),
      { idleMs: 150, totalMs: 10_000 },
    ).streamText(baseInput({ onIncomplete, timeoutMessage: "TIMEOUT_NOTICE" }));
    const body = await withTimeout(drain(out.toUIMessageStreamResponse()));
    expect(body.text).not.toContain("TIMEOUT_NOTICE");
    await withTimeout(out.getMetrics());
    await new Promise((r) => setTimeout(r, 300));
    expect(onIncomplete).toHaveBeenCalledTimes(1);
    expect(onIncomplete.mock.calls[0]![0]).toMatchObject({ status: "errored" });
    expect(onIncomplete.mock.calls[0]![0].timedOut).toBeUndefined();
  });

  it("silence before the first chunk counts too; the default message is used without one", async () => {
    const onIncomplete = vi.fn<OnIncomplete>(async () => {});
    const out = await createVercelModelGateway(
      () =>
        new MockLanguageModelV4({
          doStream: async () => ({
            stream: new ReadableStream({ pull: () => new Promise(() => {}) }),
          }),
        }),
      deadline,
    ).streamText(baseInput({ onIncomplete }));
    const body = await withTimeout(drain(out.toUIMessageStreamResponse()));
    expect(body.text).toContain(TURN_TIMEOUT_MESSAGE);
    expect(onIncomplete).toHaveBeenCalledWith(
      expect.objectContaining({ status: "errored", timedOut: true }),
    );
  });

  it("a provider that keeps streaming past the total cap is ended as errored", async () => {
    const onFinish = vi.fn<OnFinish>(async () => {});
    const onIncomplete = vi.fn<OnIncomplete>(async () => {});
    // Six deltas 20ms apart: never idle for 1s, but over a 60ms cap.
    const out = await createVercelModelGateway(() => slowModel(), {
      idleMs: 1000,
      totalMs: 60,
    }).streamText(baseInput({ onFinish, onIncomplete }));
    const body = await withTimeout(drain(out.toUIMessageStreamResponse()));
    expect(body.text).not.toContain("w5");
    expect(body.text).toContain('"type":"error"');
    expect(onFinish).not.toHaveBeenCalled();
    expect(onIncomplete).toHaveBeenCalledTimes(1);
    expect(onIncomplete).toHaveBeenCalledWith(
      expect.objectContaining({ status: "errored", timedOut: true }),
    );
  });

  it.each([false, true])(
    "a steady stream inside the bounds completes, held reply or not (hold %s); the deadline never fires after it",
    async (hold) => {
      const onFinish = vi.fn<OnFinish>(async () => {});
      const onIncomplete = vi.fn<OnIncomplete>(async () => {});
      // Twelve deltas 25ms apart (~300ms): each gap far under a 150ms idle
      // bound, the whole generation twice over it. A held reply passes
      // nothing on until the end: the provider's parts still count.
      const out = await createVercelModelGateway(() => steadyModel(12, 25), {
        idleMs: 150,
        totalMs: 10_000,
      }).streamText(
        baseInput({
          onFinish,
          onIncomplete,
          ...(hold
            ? { holdReplyUntilEnd: true, resolveReply: () => null }
            : {}),
        }),
      );
      const body = await drain(out.toUIMessageStreamResponse());
      expect(body.text).toContain("s11");
      expect(body.text).not.toContain('"type":"error"');
      await withTimeout(out.getMetrics());
      await new Promise((r) => setTimeout(r, 300));
      expect(onFinish).toHaveBeenCalledTimes(1);
      expect(onIncomplete).not.toHaveBeenCalled();
    },
  );

  it("a client abort stays aborted (not a deadline)", async () => {
    const ac = new AbortController();
    const onIncomplete = vi.fn<OnIncomplete>(async () => {});
    const out = await createVercelModelGateway(
      () => stalledModel(),
      deadline,
    ).streamText(baseInput({ abortSignal: ac.signal, onIncomplete }));
    setTimeout(() => ac.abort(), 50);
    const body = await withTimeout(drain(out.toUIMessageStreamResponse()));
    expect(body.text).not.toContain('"type":"error"');
    await new Promise((r) => setTimeout(r, deadline.idleMs + 100));
    expect(onIncomplete).toHaveBeenCalledTimes(1);
    expect(onIncomplete.mock.calls[0]![0]).toMatchObject({ status: "aborted" });
    expect(onIncomplete.mock.calls[0]![0].timedOut).toBeUndefined();
  });

  it("textStream projection: a stall rejects the iteration (never a short answer) and settles as errored", async () => {
    const onIncomplete = vi.fn<OnIncomplete>(async () => {});
    const out = await createVercelModelGateway(
      () => stalledModel(),
      deadline,
    ).streamText(baseInput({ onIncomplete }));
    let text = "";
    await expect(
      withTimeout(
        (async () => {
          for await (const delta of out.textStream) text += delta;
        })(),
      ),
    ).rejects.toThrow("The model stopped responding");
    expect(text).toBe("w0 ");
    await withTimeout(out.getMetrics());
    expect(onIncomplete).toHaveBeenCalledWith(
      expect.objectContaining({ status: "errored", timedOut: true }),
    );
  });
});

describe("stream request locale", () => {
  it("keeps the page's language for the turn's notices; anything else is ignored, never a 400", () => {
    const messages = [{ role: "user" as const, content: "hi" }];
    expect(
      chatStreamRequestSchema.parse({ messages, locale: "en" }).locale,
    ).toBe("en");
    expect(
      chatStreamRequestSchema.parse({ messages, locale: "fr-FR" }).locale,
    ).toBeUndefined();
  });
});

describe("requestWaitUntil", () => {
  it("uses the runtime's waitUntil, and is undefined without one (Node)", () => {
    const waitUntil = vi.fn<(task: Promise<unknown>) => void>();
    const task = Promise.resolve();
    requestWaitUntil({ executionCtx: { waitUntil } })?.(task);
    expect(waitUntil).toHaveBeenCalledWith(task);
    const node = {
      get executionCtx(): { waitUntil: typeof waitUntil } {
        throw new Error("This context has no ExecutionContext");
      },
    };
    expect(requestWaitUntil(node)).toBeUndefined();
  });
});

describe("query rewrite", () => {
  it("gives up after 1.2 s, falls back and records estimated usage (#617)", async () => {
    expect(REWRITE_TIMEOUT_MS).toBe(1200);
    spy.live = true;
    spy.rewrite = "hang";
    try {
      const onUsage = vi.fn<OnUsage>(async () => {});
      const started = Date.now();
      const query = await rewriteMultiTurnQuery({
        history: [{ role: "user", content: "Do you open on Fridays?" }],
        latestQuery: "and Saturdays?",
        fallbackQuery: "Do you open on Fridays? and Saturdays?",
        onUsage,
      });
      const waited = Date.now() - started;
      expect(waited).toBeGreaterThanOrEqual(1150);
      expect(waited).toBeLessThan(1900);
      // The contextual fallback, not the bare follow-up.
      expect(query).toBe("Do you open on Fridays? and Saturdays?");
      expect(onUsage).toHaveBeenCalledWith(
        expect.objectContaining({ status: "aborted", completionTokens: 0 }),
      );
    } finally {
      spy.live = false;
      spy.rewrite = null;
    }
  }, 10_000);

  it("a visitor disconnect ends the rewrite before its deadline (#617)", async () => {
    spy.live = true;
    spy.rewrite = "hang";
    try {
      const onUsage = vi.fn<OnUsage>(async () => {});
      const started = Date.now();
      const query = await rewriteMultiTurnQuery({
        history: [{ role: "user", content: "Do you open on Fridays?" }],
        latestQuery: "and Saturdays?",
        abortSignal: AbortSignal.timeout(50),
        onUsage,
      });
      expect(Date.now() - started).toBeLessThan(1500);
      expect(query).toBe("and Saturdays?");
      expect(onUsage).toHaveBeenCalledWith(
        expect.objectContaining({ status: "aborted" }),
      );
    } finally {
      spy.live = false;
      spy.rewrite = null;
    }
  });

  it("a rewrite without provider usage is recorded with estimated tokens", async () => {
    spy.live = true;
    spy.rewrite = "answer-no-usage";
    try {
      const onUsage = vi.fn<OnUsage>(async () => {});
      const query = await rewriteMultiTurnQuery({
        history: [{ role: "user", content: "Do you open on Fridays?" }],
        latestQuery: "and Saturdays?",
        onUsage,
      });
      expect(query).toBe("standalone query");
      expect(onUsage).toHaveBeenCalledTimes(1);
      const usage = onUsage.mock.calls[0]![0];
      expect(usage.status).toBe("completed");
      expect(usage.promptTokens).toBeGreaterThan(0);
      expect(usage.completionTokens).toBeGreaterThan(0);
    } finally {
      spy.live = false;
      spy.rewrite = null;
    }
  });

  it("records the provider's usage when it answers", async () => {
    spy.live = true;
    spy.rewrite = "answer";
    try {
      const onUsage = vi.fn<OnUsage>(async () => {});
      const query = await rewriteMultiTurnQuery({
        history: [{ role: "user", content: "Do you open on Fridays?" }],
        latestQuery: "and Saturdays?",
        onUsage,
      });
      expect(query).toBe("standalone query");
      expect(onUsage).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "completed",
          promptTokens: 10,
          completionTokens: 5,
        }),
      );
    } finally {
      spy.live = false;
      spy.rewrite = null;
    }
  });
});

describe("query rewrite token budget (issue #147)", () => {
  const history = Array.from({ length: 4 }, (_, i) => ({
    role: "user" as const,
    content: `CTX${i}_${"y".repeat(3000)}`,
  }));

  it("drops the oldest context lines to fit the budget", async () => {
    spy.live = true;
    spy.rewrite = "answer";
    spy.rewritePrompts = [];
    try {
      await rewriteMultiTurnQuery({
        history,
        latestQuery: "and Saturdays?",
        tokenBudget: 2500,
      });
      expect(spy.rewritePrompts).toHaveLength(1);
      const sent = spy.rewritePrompts[0]!;
      expect(estimatePromptTokens(sent)).toBeLessThanOrEqual(2500);
      expect(sent).toContain("CTX3_");
      expect(sent).not.toContain("CTX0_");
      expect(sent).toContain("and Saturdays?");
    } finally {
      spy.live = false;
      spy.rewrite = null;
    }
  });

  it("skips the rewrite when no context fits; no budget keeps every line", async () => {
    spy.live = true;
    spy.rewrite = "answer";
    spy.rewritePrompts = [];
    try {
      await expect(
        rewriteMultiTurnQuery({
          history,
          latestQuery: "and Saturdays?",
          tokenBudget: 100,
        }),
      ).resolves.toBe("and Saturdays?");
      expect(spy.rewritePrompts).toHaveLength(0);

      await rewriteMultiTurnQuery({ history, latestQuery: "and Saturdays?" });
      expect(spy.rewritePrompts).toHaveLength(1);
      for (const i of [0, 1, 2, 3]) {
        expect(spy.rewritePrompts[0]).toContain(`CTX${i}_`);
      }
    } finally {
      spy.live = false;
      spy.rewrite = null;
    }
  });
});

describe("chat turn metering (real Postgres)", () => {
  const run = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
  const orgId = `org_meter_${run}`;
  const agentId = `agt_meter_${run}`;
  let foundAgent: typeof agent.$inferSelect;

  beforeAll(async () => {
    await db.insert(organization).values({
      id: orgId,
      name: `Metering ${run}`,
      slug: `meter-${run}`,
      createdAt: new Date(),
    });
    await db.insert(agent).values({
      id: agentId,
      workspaceId: orgId,
      name: "Metering",
      slug: `metering-${run}`,
      status: "active",
    });
    const [row] = await db.select().from(agent).where(eq(agent.id, agentId));
    if (!row) throw new Error("agent not seeded");
    foundAgent = row;
  });

  afterAll(async () => {
    spy.live = false;
    spy.failReplyStore = false;
    await db.delete(organization).where(eq(organization.id, orgId));
  });

  const turn = (abortSignal?: AbortSignal) =>
    executeGroundedChatTurn({
      foundAgent,
      workspaceId: orgId,
      visitorId: "vis_meter",
      channel: "playground",
      messages: [{ role: "user", content: "When are you open?" }],
      abortSignal,
    });

  /** Polls for this agent's cost rows with `status` (written after the stream). */
  async function costRows(
    status: "completed" | "aborted" | "errored",
    convId?: string,
  ) {
    // With a conversation: only rows written since it started.
    const since = convId
      ? (
          await db
            .select({ createdAt: conversation.createdAt })
            .from(conversation)
            .where(eq(conversation.id, convId))
        )[0]?.createdAt
      : undefined;
    let rows: Array<typeof aiCostEvent.$inferSelect> = [];
    for (let i = 0; i < 50 && rows.length === 0; i++) {
      rows = await db
        .select()
        .from(aiCostEvent)
        .where(
          and(
            eq(aiCostEvent.workspaceId, orgId),
            eq(aiCostEvent.agentId, agentId),
            eq(aiCostEvent.status, status),
            since ? gte(aiCostEvent.createdAt, since) : undefined,
          ),
        );
      if (rows.length === 0) await new Promise((r) => setTimeout(r, 50));
    }
    return rows;
  }

  it("aborted mid-stream: an ai_cost_event with status aborted", async () => {
    spy.live = true;
    const ac = new AbortController();
    await drain(await turn(ac.signal), {
      chunks: 3,
      action: () => ac.abort(),
    });
    const rows = await costRows("aborted");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.promptTokens).toBeGreaterThan(0);
    expect(Number(rows[0]!.estimatedCostUsd)).toBeGreaterThan(0);
  }, 30_000);

  it("completed: spend is recorded even when storing the reply fails", async () => {
    spy.live = true;
    spy.failReplyStore = true;
    try {
      await drain(await turn());
      const rows = await costRows("completed");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ promptTokens: 10, completionTokens: 5 });
    } finally {
      spy.failReplyStore = false;
    }
  }, 30_000);

  it("a normal stop without provider usage is completed: reply stored, directive applied, estimated cost", async () => {
    spy.live = true;
    spy.noUsageText = [
      // No citation: the mocked retrieval chunk has no stored row.
      "Thanks Sara! We are open 9am to 5pm.\n",
      "[[LEAD]] Sara Ahmed | 0551112222 | \n",
    ];
    try {
      const res = await executeGroundedChatTurn({
        foundAgent,
        workspaceId: orgId,
        visitorId: "vis_meter_nousage",
        // A public channel: the playground only simulates directives.
        requireVisitorToken: true,
        channel: "widget",
        messages: [
          {
            role: "user",
            content:
              "I'm Sara Ahmed, my phone is 0551112222. When are you open?",
          },
        ],
      });
      const convId = res.headers.get("X-Conversation-Id") ?? "";
      const body = await drain(res);
      expect(body.error).toBeUndefined();

      const rows = await costRows("completed", convId);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.promptTokens).toBeGreaterThan(0);
      expect(rows[0]!.completionTokens).toBeGreaterThan(0);

      // The reply is stored by the generation's onFinish: poll for it.
      let replies: Array<{ content: string }> = [];
      for (let i = 0; i < 50 && replies.length === 0; i++) {
        replies = await db
          .select({ content: message.content })
          .from(message)
          .where(
            and(
              eq(message.conversationId, convId),
              eq(message.senderType, "agent"),
            ),
          );
        if (replies.length === 0) await new Promise((r) => setTimeout(r, 50));
      }
      expect(replies).toHaveLength(1);
      expect(replies[0]!.content.length).toBeGreaterThan(0);
      const leads = await db
        .select({ id: lead.id })
        .from(lead)
        .where(eq(lead.conversationId, convId));
      expect(leads).toHaveLength(1);
    } finally {
      spy.noUsageText = null;
    }
  }, 30_000);

  it("a stalled provider with the visitor still connected: one errored cost row, localized notice, stream closes", async () => {
    spy.live = true;
    spy.stall = "stall";
    spy.deadline = { idleMs: 300, totalMs: 10_000 };
    try {
      const res = await executeGroundedChatTurn({
        // An Arabic agent embedded in an English widget: the notice sits in
        // the widget's UI, so it follows the request locale.
        foundAgent: {
          ...foundAgent,
          branding: { ...foundAgent.branding, language: "ar" },
        },
        workspaceId: orgId,
        visitorId: "vis_meter_stall",
        requireVisitorToken: true,
        channel: "widget",
        locale: "en",
        messages: [{ role: "user", content: "When are you open?" }],
      });
      const convId = res.headers.get("X-Conversation-Id") ?? "";
      const body = await withTimeout(drain(res), 10_000);
      expect(body.text).toContain('"type":"error"');
      expect(body.text).toContain("The assistant took too long to reply.");
      const rows = await costRows("errored", convId);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.promptTokens).toBeGreaterThan(0);
      expect(Number(rows[0]!.estimatedCostUsd)).toBeGreaterThan(0);
      // Nothing is stored as a reply on the streamed channels.
      const replies = await db
        .select({ id: message.id })
        .from(message)
        .where(
          and(
            eq(message.conversationId, convId),
            eq(message.senderType, "agent"),
          ),
        );
      expect(replies).toHaveLength(0);
    } finally {
      spy.stall = false;
      spy.deadline = null;
    }
  }, 30_000);

  it.each(["stall", "error"] as const)(
    "WhatsApp (%s): the stalled turn ends, is metered once, and the notice is queued for sending",
    async (kind) => {
      spy.live = true;
      spy.stall = kind;
      spy.deadline = { idleMs: 300, totalMs: 10_000 };
      try {
        const [conv] = await db
          .insert(conversation)
          .values({
            workspaceId: orgId,
            agentId,
            visitorId: `wa:meter:${run}`,
            channel: "whatsapp",
          })
          .returning({ id: conversation.id });
        const recorded = await recordVisitorMessage({
          workspaceId: orgId,
          conversationId: conv!.id,
          content: "When are you open?",
        });
        const res = await executeGroundedChatTurn({
          foundAgent,
          workspaceId: orgId,
          visitorId: "",
          channel: "whatsapp",
          conversationId: conv!.id,
          recordedVisitorMessage: recorded,
          messages: [{ role: "user", content: "When are you open?" }],
        });
        // What the WhatsApp webhook turn does: it must not hang.
        await withTimeout(res.text(), 10_000);
        const rows = await costRows("errored", conv!.id);
        expect(rows).toHaveLength(1);
        let notices: Array<{
          id: string;
          content: string;
          deliveryStatus: string | null;
        }> = [];
        for (let i = 0; i < 50 && notices.length === 0; i++) {
          notices = await db
            .select({
              id: message.id,
              content: message.content,
              deliveryStatus: message.deliveryStatus,
            })
            .from(message)
            .where(
              and(
                eq(message.conversationId, conv!.id),
                eq(message.senderType, "agent"),
              ),
            );
          if (notices.length === 0) await new Promise((r) => setTimeout(r, 50));
        }
        // The agent has no language set: the platform default locale (ar).
        expect(notices).toHaveLength(1);
        expect(notices[0]!.content).toContain("تأخر");
        // In the outbox: pending, with its send job (the window is open).
        expect(notices[0]!.deliveryStatus).toBe("pending");
        const jobs = await db
          .select({ status: whatsappSendJob.status })
          .from(whatsappSendJob)
          .where(eq(whatsappSendJob.messageId, notices[0]!.id));
        expect(jobs).toEqual([{ status: "queued" }]);
      } finally {
        spy.stall = false;
        spy.deadline = null;
      }
    },
    30_000,
  );
});
