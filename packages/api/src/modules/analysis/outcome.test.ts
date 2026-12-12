/**
 * Conversation outcome (issue #607), the pure parts: the database signals
 * overriding the model's proposal, the extraction schema and prompt, and
 * the offline eval over the hand-labelled Arabic and English sample with a
 * keyword fake model (no paid provider).
 */
import { describe, expect, it } from "vitest";

import { fakeAnalysisModel } from "../../test/fake-analysis-model";
import { fakeOutcomeModel } from "../../test/fake-outcome-model";
import {
  buildAnalysisOutputSchema,
  buildAnalysisPrompt,
  extractConversationAnalysis,
} from "./extract";
import { deriveConversationOutcome } from "./outcome";
import {
  caseSignals,
  formatOutcomeScore,
  loadOutcomeDataset,
  OUTCOME_ACCURACY_TARGET,
  runOutcomeEval,
  scoreOutcomes,
} from "./outcome-eval";

import type { OutcomeSignals } from "./outcome";

const NONE: OutcomeSignals = {
  humanInvolved: false,
  appointmentRequested: false,
  leadCaptured: false,
  lastReplyRefused: false,
};

describe("deriveConversationOutcome (issue #607)", () => {
  it("keeps the model's outcome when no signal says otherwise", () => {
    for (const model of ["resolved", "lead", "booked", "ongoing"] as const) {
      expect(
        deriveConversationOutcome({
          model,
          needsFollowUp: false,
          signals: NONE,
        }),
      ).toBe(model);
    }
  });

  it("a person who took part makes it escalated, whatever the model says", () => {
    expect(
      deriveConversationOutcome({
        model: "resolved",
        needsFollowUp: false,
        signals: {
          ...NONE,
          humanInvolved: true,
          appointmentRequested: true,
          leadCaptured: true,
        },
      }),
    ).toBe("escalated");
  });

  it("an appointment request is booked, then a captured lead is lead", () => {
    expect(
      deriveConversationOutcome({
        model: "resolved",
        needsFollowUp: false,
        signals: { ...NONE, appointmentRequested: true, leadCaptured: true },
      }),
    ).toBe("booked");
    expect(
      deriveConversationOutcome({
        model: "ongoing",
        needsFollowUp: true,
        signals: { ...NONE, leadCaptured: true },
      }),
    ).toBe("lead");
  });

  it("escalated without a handoff is unresolved (sent elsewhere)", () => {
    expect(
      deriveConversationOutcome({
        model: "escalated",
        needsFollowUp: false,
        signals: NONE,
      }),
    ).toBe("unresolved");
  });

  it("reuses the unresolved signals: a last refusal, a follow-up still owed", () => {
    for (const model of ["resolved", "ongoing"] as const) {
      expect(
        deriveConversationOutcome({
          model,
          needsFollowUp: false,
          signals: { ...NONE, lastReplyRefused: true },
        }),
      ).toBe("unresolved");
    }
    expect(
      deriveConversationOutcome({
        model: "resolved",
        needsFollowUp: true,
        signals: NONE,
      }),
    ).toBe("unresolved");
    // Waiting on the customer, or on a lead call back: not unresolved.
    expect(
      deriveConversationOutcome({
        model: "ongoing",
        needsFollowUp: true,
        signals: NONE,
      }),
    ).toBe("ongoing");
    expect(
      deriveConversationOutcome({
        model: "lead",
        needsFollowUp: true,
        signals: NONE,
      }),
    ).toBe("lead");
  });
});

describe("outcome extraction (issue #607)", () => {
  it("asks for one of the six outcomes", () => {
    const schema = buildAnalysisOutputSchema([]);
    const base = {
      sentiment: "neutral",
      intent: "x",
      topic: "y",
      needsFollowUp: false,
    };
    expect(schema.parse({ ...base, outcome: "booked" }).outcome).toBe("booked");
    const { system } = buildAnalysisPrompt({
      language: "ar",
      fields: [],
      transcript: [{ role: "visitor", content: "مرحبا" }],
    });
    for (const outcome of [
      "resolved",
      "lead",
      "booked",
      "escalated",
      "unresolved",
      "ongoing",
    ]) {
      expect(system).toContain(`${outcome} (`);
    }
  });

  it("a missing or garbled outcome falls back to ongoing, not a failed extraction", async () => {
    const base = {
      sentiment: "neutral",
      intent: "opening hours",
      topic: "hours",
      needsFollowUp: false,
    };
    for (const answer of [base, { ...base, outcome: "happy" }]) {
      const result = await extractConversationAnalysis({
        model: fakeAnalysisModel(answer),
        language: "en",
        fields: [],
        transcript: [
          { role: "visitor", content: "When do you open?" },
          { role: "agent", content: "I don't know.", refused: true },
        ],
      });
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.analysis.outcome).toBe("ongoing");
      // The rules still settle it: the last reply was a refusal.
      expect(
        deriveConversationOutcome({
          model: result.analysis.outcome,
          needsFollowUp: false,
          signals: { ...NONE, lastReplyRefused: true },
        }),
      ).toBe("unresolved");
    }
  });

  it("never sends the refusal flag to the model", () => {
    const { prompt } = buildAnalysisPrompt({
      language: "en",
      fields: [],
      transcript: [
        { role: "visitor", content: "Do you open on Friday?" },
        { role: "agent", content: "I don't know.", refused: true },
      ],
    });
    expect(prompt).not.toContain("refused");
  });
});

describe("hand-labelled outcome sample (issue #607)", () => {
  const cases = loadOutcomeDataset();

  it("has at least 100 Arabic and English conversations covering every outcome", () => {
    expect(cases.length).toBeGreaterThanOrEqual(100);
    expect(cases.filter((c) => c.language === "ar").length).toBeGreaterThan(40);
    expect(cases.filter((c) => c.language === "en").length).toBeGreaterThan(40);
    expect(new Set(cases.map((c) => c.label)).size).toBe(6);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
  });

  it("reads the last AI reply's refusal as the unresolved signal", () => {
    const refusedLast = cases.find((c) => c.id === "en-unr-01");
    const refusedEarlier = cases.find((c) => c.id === "en-res-08");
    expect(refusedLast && caseSignals(refusedLast).lastReplyRefused).toBe(true);
    expect(refusedEarlier && caseSignals(refusedEarlier).lastReplyRefused).toBe(
      false,
    );
  });

  it(`scores at least ${OUTCOME_ACCURACY_TARGET * 100}% through the real extraction and rules (fake model)`, async () => {
    const score = scoreOutcomes(
      await runOutcomeEval(cases, fakeOutcomeModel()),
    );
    console.info(formatOutcomeScore(score));
    expect(score.total).toBe(cases.length);
    expect(score.accuracy).toBeGreaterThanOrEqual(OUTCOME_ACCURACY_TARGET);
    expect(score.byLanguage.ar.accuracy).toBeGreaterThanOrEqual(
      OUTCOME_ACCURACY_TARGET,
    );
    expect(score.byLanguage.en.accuracy).toBeGreaterThanOrEqual(
      OUTCOME_ACCURACY_TARGET,
    );
  });

  it("the rules alone get every case the database decides right", () => {
    // Whatever the model says, a case with a handoff, an appointment or a
    // lead in the database lands on its hand label.
    const decided = cases.filter(
      (c) =>
        c.signals.humanInvolved ||
        c.signals.appointmentRequested ||
        c.signals.leadCaptured,
    );
    expect(decided.length).toBeGreaterThan(40);
    const misses = decided.flatMap((item) =>
      (["resolved", "unresolved", "ongoing"] as const)
        .map((model) =>
          deriveConversationOutcome({
            model,
            needsFollowUp: false,
            signals: caseSignals(item),
          }),
        )
        .filter((outcome) => outcome !== item.label)
        .map((outcome) => `${item.id}: ${outcome}`),
    );
    expect(misses).toEqual([]);
  });
});
