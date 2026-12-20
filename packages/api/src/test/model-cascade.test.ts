/**
 * Issue #610: model cascade. The cheap model answers first; the agent's
 * model answers when the cheap one is unsure, and both are metered.
 */
import { APICallError, streamText, tool } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import * as z from "zod";

import {
  CASCADE_ESCALATE_MARKER,
  CASCADE_INSTRUCTION,
  cascadeModelFor,
  judgeCascadeAnswer,
  parseCascadeAgentIds,
} from "../modules/ai/model-cascade";
import { resolveAiConfig, validateAiConfig } from "../modules/ai/provider";
import {
  createVercelModelGateway,
  withCascadeModel,
} from "../modules/chat/model-gateway";

import type { CascadeEscalation } from "../modules/chat/model-gateway";
import type { StreamGenerationInput } from "../modules/core/contracts";

const USAGE = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

function streamingModel(text: string) {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "text-start", id: "t" });
          controller.enqueue({ type: "text-delta", id: "t", delta: text });
          controller.enqueue({ type: "text-end", id: "t" });
          controller.enqueue({
            type: "finish",
            finishReason: { unified: "stop", raw: undefined },
            usage: USAGE,
          });
          controller.close();
        },
      }),
    }),
  });
}

function generatingModel(
  text: string,
  finish: "stop" | "length" = "stop",
): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text", text }],
      finishReason: { unified: finish, raw: undefined },
      usage: USAGE,
      warnings: [],
    }),
  });
}

async function runTurn(
  models: Record<string, MockLanguageModelV4>,
  extra: Partial<StreamGenerationInput>,
) {
  const gateway = createVercelModelGateway((name) => {
    const model = models[name];
    if (!model) throw new Error(`unexpected model ${name}`);
    return model;
  });
  const onFinish = vi.fn<NonNullable<StreamGenerationInput["onFinish"]>>(
    async () => undefined,
  );
  const onCascadeEscalation = vi.fn<
    NonNullable<StreamGenerationInput["onCascadeEscalation"]>
  >(async () => undefined);
  const output = await gateway.streamText({
    workspaceId: "org_model_cascade_test",
    agentId: "agent_1",
    model: "gpt-4o",
    cascadeModel: "gpt-4.1-nano",
    temperature: 0.2,
    maxTokens: 100,
    systemInstructions: "Be brief.",
    messages: [{ role: "user", content: "Hi" }],
    onFinish,
    onCascadeEscalation,
    ...extra,
  });
  let text = "";
  for await (const chunk of output.textStream) text += chunk;
  const metrics = await output.getMetrics();
  return { text, metrics, onFinish, onCascadeEscalation };
}

describe("model cascade in the gateway", () => {
  it("answers with the cheap model when it is sure, metered as it", async () => {
    const strong = streamingModel("Strong");
    const cheap = generatingModel("Cheap answer.");
    const { text, metrics, onFinish, onCascadeEscalation } = await runTurn(
      { "gpt-4o": strong, "gpt-4.1-nano": cheap },
      {},
    );
    expect(text).toBe("Cheap answer.");
    expect(strong.doStreamCalls).toHaveLength(0);
    expect(onCascadeEscalation).not.toHaveBeenCalled();
    expect(onFinish.mock.calls[0]?.[0].model).toBe("gpt-4.1-nano");
    // gpt-4.1-nano: 10 * 0.1 + 5 * 0.4 per 1M tokens.
    expect(metrics.estimatedCostUsd).toBeCloseTo(0.000003, 6);
  });

  it("asks the cheap model to flag doubt in the system prompt", async () => {
    const cheap = generatingModel("Cheap answer.");
    await runTurn(
      { "gpt-4o": streamingModel("Strong"), "gpt-4.1-nano": cheap },
      {},
    );
    const system = cheap.doGenerateCalls[0]?.prompt.find(
      (message) => message.role === "system",
    );
    expect(system?.content).toContain("Be brief.");
    expect(system?.content).toContain(CASCADE_INSTRUCTION);
  });

  it("escalates when the cheap model is unsure and meters both", async () => {
    const { text, metrics, onFinish, onCascadeEscalation } = await runTurn(
      {
        "gpt-4o": streamingModel("Strong answer."),
        "gpt-4.1-nano": generatingModel(CASCADE_ESCALATE_MARKER),
      },
      {},
    );
    expect(text).toBe("Strong answer.");
    expect(text).not.toContain(CASCADE_ESCALATE_MARKER);
    expect(onFinish.mock.calls[0]?.[0].model).toBe("gpt-4o");
    // gpt-4o: 10 * 2.5 + 5 * 10 per 1M tokens.
    expect(metrics.estimatedCostUsd).toBeCloseTo(0.000075, 6);
    expect(onCascadeEscalation).toHaveBeenCalledOnce();
    expect(onCascadeEscalation.mock.calls[0]?.[0]).toMatchObject({
      model: "gpt-4.1-nano",
      reason: "unsure",
      promptTokens: 10,
      completionTokens: 5,
    });
  });

  it("escalates an answer the cheap model did not finish", async () => {
    const { text, onCascadeEscalation } = await runTurn(
      {
        "gpt-4o": streamingModel("Strong answer."),
        "gpt-4.1-nano": generatingModel("Cut", "length"),
      },
      {},
    );
    expect(text).toBe("Strong answer.");
    expect(onCascadeEscalation.mock.calls[0]?.[0].reason).toBe("unfinished");
  });

  it("escalates when the cheap model fails", async () => {
    const { text, onCascadeEscalation } = await runTurn(
      {
        "gpt-4o": streamingModel("Strong answer."),
        "gpt-4.1-nano": new MockLanguageModelV4({
          doGenerate: async () => {
            throw new Error("provider unavailable");
          },
        }),
      },
      {},
    );
    expect(text).toBe("Strong answer.");
    expect(onCascadeEscalation.mock.calls[0]?.[0]).toMatchObject({
      reason: "error",
      promptTokens: 0,
      errorMessage: "provider unavailable",
    });
  });

  it("screens the cheap model's reply like any other", async () => {
    const screenReply = vi.fn<
      NonNullable<StreamGenerationInput["screenReply"]>
    >((sentence) => ({ text: sentence }));
    await runTurn(
      {
        "gpt-4o": streamingModel("Strong"),
        "gpt-4.1-nano": generatingModel("Cheap answer."),
      },
      { screenReply },
    );
    expect(screenReply).toHaveBeenCalled();
  });

  it("answers with the cheap model on a turn with the choices tool", async () => {
    const cheap = generatingModel("Cheap answer.");
    const { text } = await runTurn(
      { "gpt-4o": streamingModel("Strong answer."), "gpt-4.1-nano": cheap },
      { tools: { show_choices: choicesTool() }, maxSteps: 2 },
    );
    expect(text).toBe("Cheap answer.");
    expect(cheap.doGenerateCalls).toHaveLength(1);
  });

  it("escalates a cheap tool call and keeps every later step strong", async () => {
    const cheap = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [
          {
            type: "tool-call",
            toolCallId: "c1",
            toolName: "show_choices",
            input: "{}",
          },
        ],
        finishReason: { unified: "tool-calls", raw: undefined },
        usage: USAGE,
        warnings: [],
      }),
    });
    const { text, onFinish, onCascadeEscalation } = await runTurn(
      { "gpt-4o": streamingModel("Strong answer."), "gpt-4.1-nano": cheap },
      { tools: { show_choices: choicesTool() }, maxSteps: 2 },
    );
    expect(text).toBe("Strong answer.");
    expect(cheap.doGenerateCalls).toHaveLength(1);
    expect(onCascadeEscalation.mock.calls[0]?.[0].reason).toBe("tool-calls");
    expect(onFinish.mock.calls[0]?.[0].model).toBe("gpt-4o");
  });

  it("does not call the cheap model again on a retry after escalating", async () => {
    let calls = 0;
    const answering = streamingModel("Strong answer.");
    const strong = new MockLanguageModelV4({
      doStream: async (options) => {
        calls += 1;
        if (calls === 1) {
          throw new APICallError({
            message: "overloaded",
            url: "https://provider.test",
            requestBodyValues: {},
            statusCode: 503,
            isRetryable: true,
          });
        }
        return answering.doStream(options);
      },
    });
    const cheap = generatingModel(CASCADE_ESCALATE_MARKER);
    const { text, onCascadeEscalation } = await runTurn(
      { "gpt-4o": strong, "gpt-4.1-nano": cheap },
      {},
    );
    expect(text).toBe("Strong answer.");
    expect(cheap.doGenerateCalls).toHaveLength(1);
    expect(onCascadeEscalation).toHaveBeenCalledOnce();
  }, 15_000);

  it("escalates a cheap call that takes too long", async () => {
    const onEscalate = vi.fn<(escalation: CascadeEscalation) => void>();
    const strong = streamingModel("Strong answer.");
    const cheap = new MockLanguageModelV4({
      doGenerate: ({ abortSignal }) =>
        new Promise((_, reject) => {
          abortSignal?.addEventListener("abort", () =>
            reject(abortSignal.reason),
          );
        }),
    });
    const model = withCascadeModel(
      strong,
      () => cheap,
      {
        onEscalate,
        onAnswer: vi.fn<(usedCheap: boolean) => void>(),
      },
      20,
    );
    const result = streamText({ model, prompt: "Hi" });
    expect(await result.text).toBe("Strong answer.");
    // The provider read the prompt: estimated, never metered as free.
    expect(onEscalate.mock.calls[0]?.[0]).toMatchObject({ reason: "error" });
    expect(onEscalate.mock.calls[0]?.[0].promptTokens).toBeGreaterThan(0);
  });

  it("meters an abort during the cheap call as the cheap model", async () => {
    const turnAbort = new AbortController();
    const cheap = new MockLanguageModelV4({
      doGenerate: ({ abortSignal }) =>
        new Promise((_, reject) => {
          abortSignal?.addEventListener("abort", () =>
            reject(abortSignal.reason),
          );
          turnAbort.abort();
        }),
    });
    const onIncomplete = vi.fn<
      NonNullable<StreamGenerationInput["onIncomplete"]>
    >(async () => undefined);
    const { onCascadeEscalation } = await runTurn(
      { "gpt-4o": streamingModel("Strong answer."), "gpt-4.1-nano": cheap },
      { abortSignal: turnAbort.signal, onIncomplete },
    );
    expect(onCascadeEscalation).not.toHaveBeenCalled();
    expect(onIncomplete.mock.calls[0]?.[0]).toMatchObject({
      status: "aborted",
      model: "gpt-4.1-nano",
    });
  });
});

function choicesTool() {
  return tool({
    inputSchema: z.object({}),
    execute: async () => "ok",
  });
}

describe("cascade policy", () => {
  const config = {
    cascadeModel: "gpt-4.1-nano",
    cascadeAgentIds: parseCascadeAgentIds(" agent_1 , agent_2,"),
  };

  it("is off by default", () => {
    const off = resolveAiConfig({});
    expect(off.cascadeModel).toBeUndefined();
    expect(
      cascadeModelFor({
        agentId: "agent_1",
        model: "gpt-4o",
        hasTools: false,
        config: off,
      }),
    ).toBeUndefined();
  });

  it("runs only for listed agents, or every agent with *", () => {
    const turn = { model: "gpt-4o", hasTools: false };
    expect(cascadeModelFor({ ...turn, agentId: "agent_2", config })).toBe(
      "gpt-4.1-nano",
    );
    expect(
      cascadeModelFor({ ...turn, agentId: "agent_3", config }),
    ).toBeUndefined();
    expect(
      cascadeModelFor({
        ...turn,
        agentId: "agent_3",
        config: { ...config, cascadeAgentIds: parseCascadeAgentIds("*") },
      }),
    ).toBe("gpt-4.1-nano");
  });

  it("skips turns with tools and agents already on the cheap model", () => {
    expect(
      cascadeModelFor({
        agentId: "agent_1",
        model: "gpt-4o",
        hasTools: true,
        config,
      }),
    ).toBeUndefined();
    expect(
      cascadeModelFor({
        agentId: "agent_1",
        model: "gpt-4.1-nano",
        hasTools: false,
        config,
      }),
    ).toBeUndefined();
  });

  it("judges the cheap answer", () => {
    const sure = { text: "Yes.", finishReason: "stop", hasToolCalls: false };
    expect(judgeCascadeAnswer(sure)).toBeNull();
    expect(
      judgeCascadeAnswer({
        ...sure,
        text: `I think ${CASCADE_ESCALATE_MARKER}`,
      }),
    ).toBe("unsure");
    expect(judgeCascadeAnswer({ ...sure, text: "  " })).toBe("empty");
    expect(judgeCascadeAnswer({ ...sure, finishReason: "length" })).toBe(
      "unfinished",
    );
    expect(judgeCascadeAnswer({ ...sure, hasToolCalls: true })).toBe(
      "tool-calls",
    );
  });

  it("refuses a cascade model it cannot price or call", () => {
    expect(
      validateAiConfig(resolveAiConfig({ AI_CASCADE_MODEL: "gpt-4.1-nano" })),
    ).toEqual([]);
    expect(
      validateAiConfig(resolveAiConfig({ AI_CASCADE_MODEL: "mystery-model" })),
    ).toEqual([expect.stringContaining("has no price")]);
    expect(
      validateAiConfig(
        resolveAiConfig({ AI_CASCADE_MODEL: "anthropic:claude-haiku-5-5" }),
      ),
    ).toEqual([expect.stringContaining("provider is not configured")]);
  });
});
