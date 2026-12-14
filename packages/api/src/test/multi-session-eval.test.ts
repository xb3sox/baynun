/**
 * Issue #601: returning-contact scenarios on the fake provider (never a paid
 * one). The current agent has no contact memory, so this pins its baseline:
 * a feature that adds memory or stops repetition raises these numbers and
 * updates them here (and in the PR that changes them).
 */
import { describe, expect, it, vi } from "vitest";

import {
  formatMultiSessionTable,
  loadMultiSessionSuite,
  runMultiSessionSuite,
} from "../modules/evaluations/scenario-sessions-suite";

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
});
