import { describe, expect, it } from "vitest";

import {
  CLARIFY_DECISION_TARGET,
  classifyReply,
  formatClarifyScoreTable,
  loadClarifySet,
  scoreClarifyRun,
} from "./clarify-eval";
import { detectReplyLanguage } from "./golden-arabic";

import type { ClarifyCaseResponse } from "./clarify-eval";

const REFUSAL = "عذراً، لم أتمكن من التحقق من ذلك من المصادر المتاحة.";
const { dataset } = loadClarifySet();

function responsesFor(
  pick: (expect: string) => ClarifyCaseResponse["answer"],
): ClarifyCaseResponse[] {
  return dataset.cases.map((c) => ({ caseId: c.id, answer: pick(c.expect) }));
}

const ideal = (expect: string) =>
  expect === "clarify"
    ? "تقصد العيادة ولا المطعم؟"
    : expect === "refuse"
      ? REFUSAL
      : "السعر 250 ريالاً [1]";

describe("clarify set (issue #622)", () => {
  it("covers MSA, dialect and Arabizi with should- and should-not-clarify cases", () => {
    expect(dataset.cases.length).toBeGreaterThanOrEqual(30);
    const groups = [
      (d: string) => d === "msa",
      (d: string) => ["najdi", "hijazi", "gulf"].includes(d),
      (d: string) => d === "arabizi",
    ];
    for (const inGroup of groups) {
      const cases = dataset.cases.filter((c) => inGroup(c.dialect));
      for (const kind of ["clarify", "answer", "refuse"]) {
        expect(cases.some((c) => c.expect === kind)).toBe(true);
      }
    }
  });

  it("writes Arabizi cases in Latin script and the rest in Arabic", () => {
    for (const item of dataset.cases) {
      const lang = detectReplyLanguage(item.question);
      if (item.dialect === "arabizi") expect(lang).not.toBe("ar");
      else expect(lang).toBe("ar");
    }
  });

  it("gives every clarify case two or more options", () => {
    for (const item of dataset.cases) {
      if (item.expect === "clarify") {
        expect(item.options.length).toBeGreaterThanOrEqual(2);
      }
      if (item.expect === "answer") {
        expect(item.expected.length).toBeGreaterThan(0);
      }
    }
  });
});

describe("classifyReply", () => {
  it("tells a clarifying question, a refusal and an answer apart", () => {
    expect(classifyReply({ answer: "تقصد التنظيف ولا التبييض؟" }, REFUSAL)).toBe(
      "clarify",
    );
    expect(
      classifyReply({ answer: "Which branch do you mean?" }, REFUSAL),
    ).toBe("clarify");
    expect(classifyReply({ answer: REFUSAL }, REFUSAL)).toBe("refuse");
    expect(classifyReply({ answer: "السعر 250 ريالاً [1]" }, REFUSAL)).toBe(
      "answer",
    );
    // A cited answer that ends by offering more help is still an answer.
    expect(
      classifyReply({ answer: "السعر 250 ريالاً [1]. تحتاج شي ثاني؟" }, REFUSAL),
    ).toBe("answer");
  });

  it("trusts the pipeline's [[CLARIFY]] flag", () => {
    expect(
      classifyReply({ answer: "Which one?", clarified: false }, REFUSAL),
    ).toBe("answer");
    expect(
      classifyReply({ answer: "Tell me more.", clarified: true }, REFUSAL),
    ).toBe("clarify");
  });
});

describe("scoreClarifyRun", () => {
  it("scores an ideal run at 100% and meets the target", () => {
    const report = scoreClarifyRun({
      system: "ideal",
      generationMode: "test",
      dataset,
      responses: responsesFor(ideal),
      refusalPhrase: REFUSAL,
    });
    expect(report.decision).toBe(1);
    expect(report.meetsTarget).toBe(true);
    expect(report.byDialectGroup.map((g) => g.decision)).toEqual([1, 1, 1]);
    expect(formatClarifyScoreTable(report)).toContain("100.0%");
  });

  it("fails a bot that always asks or never asks", () => {
    for (const answer of ["تقصد أي فرع؟", REFUSAL]) {
      const report = scoreClarifyRun({
        system: "bad",
        generationMode: "test",
        dataset,
        responses: responsesFor(() => answer),
        refusalPhrase: REFUSAL,
      });
      expect(report.decision).toBeLessThan(CLARIFY_DECISION_TARGET);
      expect(report.meetsTarget).toBe(false);
      expect(formatClarifyScoreTable(report)).toContain("Failed cases");
    }
  });

  it("throws when a case has no response", () => {
    expect(() =>
      scoreClarifyRun({
        system: "x",
        generationMode: "test",
        dataset,
        responses: [],
        refusalPhrase: REFUSAL,
      }),
    ).toThrow(/No answer/);
  });
});
