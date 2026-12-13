/**
 * Issue #102: when the agent's model fails before streaming, the fallback
 * model answers, and the turn is metered as the model that answered.
 */
import { APICallError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";

import { createVercelModelGateway } from "../modules/chat/model-gateway";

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

function answeringModel(text: string) {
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

function failingModel() {
  return new MockLanguageModelV4({
    doStream: async () => {
      throw new Error("provider unavailable");
    },
  });
}

function retryableError() {
  return new APICallError({
    message: "overloaded",
    url: "https://provider.test",
    requestBodyValues: {},
    statusCode: 503,
    isRetryable: true,
  });
}

/** Throws a retryable error on its first `failures` calls, then answers. */
function flakyModel(text: string, failures: number) {
  const answering = answeringModel(text);
  let calls = 0;
  return new MockLanguageModelV4({
    doStream: async (options) => {
      calls += 1;
      if (calls <= failures) throw retryableError();
      return answering.doStream(options);
    },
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
  const onIncomplete = vi.fn<
    NonNullable<StreamGenerationInput["onIncomplete"]>
  >(async () => undefined);
  const output = await gateway.streamText({
    workspaceId: "org_model_fallback_test",
    agentId: "agent_1",
    model: "gpt-4o",
    temperature: 0.2,
    maxTokens: 100,
    systemInstructions: "Be brief.",
    messages: [{ role: "user", content: "Hi" }],
    onFinish,
    onIncomplete,
    ...extra,
  });
  let text = "";
  for await (const chunk of output.textStream) text += chunk;
  const metrics = await output.getMetrics();
  return { text, metrics, onFinish, onIncomplete };
}

describe("fallback model on provider error", () => {
  it("answers with the fallback model and meters it", async () => {
    const { text, metrics, onFinish } = await runTurn(
      { "gpt-4o": failingModel(), "gpt-4o-mini": answeringModel("Hello") },
      { fallbackModel: "gpt-4o-mini" },
    );
    expect(text).toBe("Hello");
    expect(onFinish).toHaveBeenCalledOnce();
    expect(onFinish.mock.calls[0]?.[0].model).toBe("gpt-4o-mini");
    // gpt-4o-mini: 10 * 0.15 + 5 * 0.6 per 1M tokens.
    expect(metrics.estimatedCostUsd).toBeCloseTo(0.000005, 6);
  });

  it("keeps the agent's model when it answers", async () => {
    const { onFinish } = await runTurn(
      { "gpt-4o": answeringModel("Hi"), "gpt-4o-mini": failingModel() },
      { fallbackModel: "gpt-4o-mini" },
    );
    expect(onFinish.mock.calls[0]?.[0].model).toBe("gpt-4o");
  });

  it("errors as before without a fallback model", async () => {
    const { onFinish, onIncomplete } = await runTurn(
      { "gpt-4o": failingModel() },
      {},
    );
    expect(onFinish).not.toHaveBeenCalled();
    expect(onIncomplete).toHaveBeenCalledOnce();
    expect(onIncomplete.mock.calls[0]?.[0]).toMatchObject({
      status: "errored",
      model: "gpt-4o",
    });
  });

  it("meters the primary when a later retry answers on it", async () => {
    // Attempt 1: primary and fallback both fail (retryable), so streamText
    // retries; attempt 2: the primary answers.
    const { text, metrics, onFinish } = await runTurn(
      {
        "gpt-4o": flakyModel("Hi", 1),
        "gpt-4o-mini": new MockLanguageModelV4({
          doStream: async () => {
            throw retryableError();
          },
        }),
      },
      { fallbackModel: "gpt-4o-mini" },
    );
    expect(text).toBe("Hi");
    expect(onFinish.mock.calls[0]?.[0].model).toBe("gpt-4o");
    // gpt-4o: 10 * 2.5 + 5 * 10 per 1M tokens.
    expect(metrics.estimatedCostUsd).toBeCloseTo(0.000075, 6);
  }, 15_000);
});
