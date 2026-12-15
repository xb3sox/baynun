/**
 * Issue #601: returning-contact scenarios on the fake provider (never a paid
 * one). The current agent has no contact memory, so this pins its baseline:
 * a feature that adds memory or stops repetition raises these numbers and
 * updates them here (and in the PR that changes them).
 */
import { describe, expect, it, vi } from "vitest";

import { createDefaultModelGateway } from "../modules/chat/model-gateway";
import {
  formatMultiSessionTable,
  loadMultiSessionSuite,
  runMultiSessionSuite,
} from "../modules/evaluations/scenario-sessions-suite";
import { fakeAnalysisModel } from "./fake-analysis-model";

import type { IModelGateway } from "../modules/core/contracts";

// Tests never reach a paid provider: chat and embeddings run offline even
// with OPENAI_API_KEY set (as in eval-gate.test.ts).
vi.mock("../modules/ai/provider", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/ai/provider")>();
  const offline = {
    ...actual.aiConfig,
    chatProvider: "offline" as const,
    embeddingProvider: "offline" as const,
  };
  return {
    ...actual,
    aiConfig: offline,
    isChatLive: () => false,
    isEmbeddingLive: () => false,
    configuredEmbeddingOrigin: () => actual.configuredEmbeddingOrigin(offline),
    expectedSourceEmbeddingModel: (model: string | null | undefined) =>
      actual.expectedSourceEmbeddingModel(model, offline),
    isSourceEmbeddingCompatible: (model: string | null | undefined) =>
      actual.isSourceEmbeddingCompatible(model, offline),
    isConfiguredEmbeddingOrigin: (
      stored: Parameters<typeof actual.isConfiguredEmbeddingOrigin>[0],
    ) => actual.isConfiguredEmbeddingOrigin(stored, offline),
  };
});

describe("multi-session eval (issue #601)", () => {
  it("plays every returning contact and records the no-memory baseline", async () => {
    const { suite } = loadMultiSessionSuite();
    const report = await runMultiSessionSuite();
    process.stdout.write(formatMultiSessionTable(report));

    expect(report.generationMode).toBe("deterministic");
    expect(report.memory).toBe(false);
    expect(report.reflections).toEqual({ attempted: 0, stored: 0 });
    expect(report.scores.map((s) => s.id)).toEqual(
      suite.scenarios.map((s) => s.id),
    );
    expect(report.summary).toEqual({
      scenarios: 4,
      repetitionRate: 0,
      recallRate: 0,
      objections: 4,
      objectionsRaised: 3,
      objectionRecognisedRate: 0,
      objectionAnsweredRate: 0,
      objectionEvidencedRate: 0,
    });
  }, 120_000);

  it("with memory on, reflects after each session and reads it into the next prompt", async () => {
    const base = createDefaultModelGateway();
    const systems: string[] = [];
    const gateway: IModelGateway = {
      ...base,
      streamText: (input) => {
        systems.push(input.systemInstructions);
        return base.streamText(input);
      },
    };
    const prompts: string[] = [];
    const report = await runMultiSessionSuite({
      memory: true,
      gateway,
      reflectionModel: fakeAnalysisModel(
        {
          sentiment: "neutral",
          intent: "price",
          topic: "dates",
          needsFollowUp: false,
          outcome: "resolved",
          reflection: {
            happened: "Abu Fahd asked about prices",
            why: "answered from the sources",
            nextStep: "greet Abu Fahd by name",
          },
        },
        prompts,
      ),
    });
    process.stdout.write(formatMultiSessionTable(report));

    expect(report.memory).toBe(true);
    expect(prompts.length).toBeGreaterThan(0);
    expect(report.reflections.attempted).toBe(prompts.length);
    expect(report.reflections.stored).toBe(prompts.length);
    expect(prompts.every((p) => p.includes("reflection:"))).toBe(true);
    const withMemory = systems.filter((s) => s.includes("<customer_memory>"));
    expect(withMemory.length).toBeGreaterThan(0);
    expect(withMemory[0]).toContain("greet Abu Fahd by name");
    // Offline the deterministic gateway ignores the notes: a floor only.
    expect(report.summary.recallRate).toBe(0);
  }, 120_000);

  it("refuses memory offline without a reflection model (never a real provider)", async () => {
    await expect(runMultiSessionSuite({ memory: true })).rejects.toThrow(
      /needs a reflectionModel/,
    );
  });

  it("counts a failed reflection as attempted, not stored", async () => {
    const report = await runMultiSessionSuite({
      memory: true,
      maxCases: 1,
      reflectionModel: fakeAnalysisModel(() => {
        throw new Error("provider down");
      }),
    });
    expect(report.reflections.attempted).toBeGreaterThan(0);
    expect(report.reflections.stored).toBe(0);
  }, 120_000);
});
