import { describe, expect, it } from "vitest";

import {
  checkCascadeRun,
  createCascadeArmStats,
  formatCascadeModelFailure,
  formatCascadeReport,
  isCascadeModelError,
  qualityDelta,
  withCascadeArm,
} from "./cascade-eval";

import type {
  IModelGateway,
  StreamGenerationInput,
  StreamGenerationOutput,
} from "../core/contracts";
import type { CascadeSetResult } from "./cascade-eval";

/**
 * Fake gateway (no provider call): with a cascade model it escalates the
 * calls whose question contains "hard" and lets the cheap model answer the
 * rest. Each call costs $0.01 and takes 100 ms; an escalation's cheap
 * attempt costs $0.001.
 */
function fakeGateway(seen: StreamGenerationInput[] = []): IModelGateway {
  return {
    calculateCost: () => 0.001,
    async streamText(input): Promise<StreamGenerationOutput> {
      seen.push(input);
      const question = input.messages.at(-1)?.content ?? "";
      const broken = question.includes("broken");
      const escalated =
        input.cascadeModel !== undefined &&
        (question.includes("hard") || broken);
      if (escalated) {
        await input.onCascadeEscalation?.({
          model: input.cascadeModel ?? "",
          reason: broken ? "error" : "unsure",
          promptTokens: 10,
          completionTokens: 2,
          durationMs: 40,
          ...(broken && { errorMessage: "model deprecated" }),
        });
      }
      const model =
        input.cascadeModel !== undefined && !escalated
          ? input.cascadeModel
          : input.model;
      await input.onFinish?.({
        model,
        text: "answer",
        promptTokens: 10,
        completionTokens: 5,
        durationMs: 100,
        ttftMs: 10,
      } as Parameters<NonNullable<StreamGenerationInput["onFinish"]>>[0]);
      return {
        toUIMessageStreamResponse: () => new Response(""),
        textStream: (async function* () {
          yield "answer";
        })(),
        getMetrics: async () => ({
          promptTokens: 10,
          completionTokens: 5,
          estimatedCostUsd: 0.01,
          latencyMs: 100,
        }),
      };
    },
  };
}

const call = (question: string): StreamGenerationInput => ({
  workspaceId: "ws",
  agentId: "agt",
  model: "strong-model",
  temperature: 0,
  maxTokens: 50,
  systemInstructions: "sys",
  messages: [{ role: "user", content: question }],
});

async function play(gateway: IModelGateway, questions: string[]) {
  for (const question of questions) {
    const output = await gateway.streamText(call(question));
    for await (const _ of output.textStream) {
      // drain: metrics are added once the stream is read
    }
  }
}

describe("cascade arm", () => {
  it("clears the cascade model on the strong arm and counts its cost", async () => {
    const seen: StreamGenerationInput[] = [];
    const stats = createCascadeArmStats("strong");
    await play(withCascadeArm(fakeGateway(seen), { stats }), ["easy", "hard"]);
    expect(seen.every((input) => input.cascadeModel === undefined)).toBe(true);
    expect(stats).toMatchObject({
      generations: 2,
      cheapAnswered: 0,
      escalations: 0,
      latencyMsTotal: 200,
    });
    expect(stats.costUsd).toBeCloseTo(0.02);
  });

  it("sets the cascade model and counts escalations and cheap answers", async () => {
    const seen: StreamGenerationInput[] = [];
    const stats = createCascadeArmStats("cascade");
    await play(
      withCascadeArm(fakeGateway(seen), { cascadeModel: "cheap", stats }),
      ["easy", "hard", "easy 2"],
    );
    expect(seen.every((input) => input.cascadeModel === "cheap")).toBe(true);
    expect(stats).toMatchObject({
      generations: 3,
      cheapAnswered: 2,
      escalations: 1,
      escalationReasons: { unsure: 1 },
      latencyMsTotal: 300,
    });
    // Three answering calls plus one escalated cheap attempt.
    expect(stats.costUsd).toBeCloseTo(0.031);
  });

  it("stops the run once the cascade model errors", async () => {
    const stats = createCascadeArmStats("cascade");
    const gateway = withCascadeArm(fakeGateway(), {
      cascadeModel: "cheap",
      stats,
    });
    await play(gateway, ["easy", "broken"]);
    expect(stats.modelErrors).toEqual(["model deprecated"]);
    const next = play(gateway, ["easy"]);
    await expect(next).rejects.toThrow("model deprecated");
    await next.catch((error: unknown) => {
      expect(isCascadeModelError(error)).toBe(true);
    });
    expect(stats.generations).toBe(2);
  });

  it("reports a cascade model failure loudly", () => {
    const report = formatCascadeModelFailure("cheap", [
      "deprecated",
      "deprecated",
    ]);
    expect(report).toContain("❌ **Failed:**");
    expect(report).toContain("errored on 2 call(s)");
    expect(report.match(/- deprecated/g)).toHaveLength(1);
  });

  it("still calls the caller's own callbacks", async () => {
    const finished: string[] = [];
    const escalated: string[] = [];
    const gateway = withCascadeArm(fakeGateway(), {
      cascadeModel: "cheap",
      stats: createCascadeArmStats("cascade"),
    });
    const output = await gateway.streamText({
      ...call("hard"),
      onFinish: async (finish) => {
        finished.push(finish.model);
      },
      onCascadeEscalation: async (attempt) => {
        escalated.push(attempt.reason);
      },
    });
    for await (const _ of output.textStream) {
      // drain
    }
    expect(finished).toEqual(["strong-model"]);
    expect(escalated).toEqual(["unsure"]);
  });
});

describe("cascade report", () => {
  const strongStats = {
    ...createCascadeArmStats("strong"),
    generations: 4,
    costUsd: 0.04,
    latencyMsTotal: 400,
  };
  const cascadeStats = {
    ...createCascadeArmStats("cascade"),
    generations: 4,
    cheapAnswered: 3,
    escalations: 1,
    escalationReasons: { unsure: 1 },
    costUsd: 0.013,
    latencyMsTotal: 320,
  };
  const result: CascadeSetResult = {
    set: "RAGAS set",
    strong: {
      stats: strongStats,
      quality: { cases: 4, metrics: { faithfulness: 0.9, passRate: 1 } },
    },
    cascade: {
      stats: cascadeStats,
      quality: { cases: 4, metrics: { faithfulness: 0.85, passRate: 1 } },
    },
  };

  it("reports the quality delta per metric", () => {
    expect(qualityDelta(result)).toEqual({ faithfulness: -0.05, passRate: 0 });
  });

  it("formats escalation rate, cost and latency savings", () => {
    const markdown = formatCascadeReport([result], "cheap", "strong-model");
    expect(markdown).toContain("| faithfulness | 0.9000 | 0.8500 | -0.0500 |");
    expect(markdown).toContain("| escalation rate | — | 25.0% | |");
    expect(markdown).toContain("| cheap answered | — | 75.0% | |");
    expect(markdown).toContain("| cost (USD) | $0.0400 | $0.0130 | -67.5% |");
    expect(markdown).toContain("| avg latency (ms) | 100 | 80 | -20.0% |");
    expect(markdown).toContain("Escalations by reason: unsure 1.");
    expect(markdown).not.toContain("not a like-for-like");
  });

  it("flags arms that ran a different number of cases", () => {
    const uneven = {
      ...result,
      cascade: { ...result.cascade, quality: { cases: 3, metrics: {} } },
    };
    expect(formatCascadeReport([uneven], "cheap", "strong")).toContain(
      "not a like-for-like comparison",
    );
  });
});

describe("cascade run check", () => {
  const base = {
    cascadeModel: "gpt-4.1-nano",
    strongModel: "gpt-4o-mini",
    isLive: true,
    isProviderConfigured: () => true,
    hasPrice: () => true,
    canonical: (model: string) => model.replace(/^openai:/, ""),
  };

  it("runs a live, priced, different cheap model", () => {
    expect(checkCascadeRun(base)).toBeNull();
  });

  it("skips without a cascade model, against itself, or offline", () => {
    expect(checkCascadeRun({ ...base, cascadeModel: undefined })?.kind).toBe(
      "skip",
    );
    expect(
      checkCascadeRun({ ...base, cascadeModel: "openai:gpt-4o-mini" })?.reason,
    ).toContain("is the chat model");
    expect(checkCascadeRun({ ...base, isLive: false })?.reason).toContain(
      "offline",
    );
  });

  it("refuses an unconfigured provider or an unpriced model", () => {
    expect(
      checkCascadeRun({ ...base, isProviderConfigured: () => false }),
    ).toMatchObject({ kind: "invalid" });
    expect(checkCascadeRun({ ...base, hasPrice: () => false })).toMatchObject({
      kind: "invalid",
    });
  });
});
