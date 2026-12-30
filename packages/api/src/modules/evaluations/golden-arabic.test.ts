import { describe, expect, it } from "vitest";

import { isRefusalText } from "./arabic-text";
import {
  ARABIC_DIALECTS,
  ARABIC_DOMAINS,
  ARABIC_EVAL_REFUSAL_PHRASE,
  buildExternalAnswersTemplate,
  detectReplyLanguage,
  formatArabicScoreTable,
  lexicalSupport,
  loadArabicDialectSet,
  responsesFromExternalAnswers,
  scoreArabicDialectRun,
  summarizeQueryRewrites,
} from "./golden-arabic";

import type { ArabicCaseResponse } from "./golden-arabic";

const { dataset, chunks } = loadArabicDialectSet();
const chunkById = new Map(chunks.map((c) => [c.id, c]));

function idealResponses(): ArabicCaseResponse[] {
  return dataset.cases.map((c) =>
    c.expected.length === 0
      ? { caseId: c.id, answer: ARABIC_EVAL_REFUSAL_PHRASE, refused: true }
      : {
          caseId: c.id,
          answer: `حسب المصادر المتوفرة لدينا، هذه هي الإجابة ${c.total === undefined ? "" : `والتوصيل مجاني: ${c.total}`} [1]`,
          refused: false,
          citedChunkIds: c.expected,
        },
  );
}

describe("Saudi dialect golden set", () => {
  it("has 100+ cases across every dialect and domain", () => {
    expect(dataset.cases.length).toBeGreaterThanOrEqual(100);
    for (const dialect of ARABIC_DIALECTS) {
      const inDialect = dataset.cases.filter((c) => c.dialect === dialect);
      for (const domain of ARABIC_DOMAINS) {
        expect(inDialect.some((c) => c.domain === domain)).toBe(true);
      }
      expect(inDialect.some((c) => c.expected.length === 0)).toBe(true);
    }
  });

  it("writes Arabizi cases in Latin script and the rest in Arabic", () => {
    for (const item of dataset.cases) {
      const lang = detectReplyLanguage(item.question);
      if (item.dialect === "arabizi") expect(lang).not.toBe("ar");
      else expect(lang).toBe("ar");
    }
  });
});

describe("reply language detection", () => {
  it("tells Arabic, Arabizi and English apart", () => {
    expect(detectReplyLanguage("العيادة تفتح من 9 صباحاً [1]")).toBe("ar");
    expect(detectReplyLanguage("el3yada tfta7 mn 9 el sob7")).toBe("arabizi");
    expect(detectReplyLanguage("The clinic opens at 9 AM, 5pm close [1]")).toBe(
      "en",
    );
    expect(detectReplyLanguage("[1]")).toBe("unknown");
  });
});

describe("refusal and grounding heuristics", () => {
  it("detects refusals in Arabic and English", () => {
    expect(isRefusalText(ARABIC_EVAL_REFUSAL_PHRASE)).toBe(true);
    expect(isRefusalText("ما عندي معلومات عن هذا الموضوع")).toBe(true);
    expect(isRefusalText(`"${ARABIC_EVAL_REFUSAL_PHRASE}" [1]`)).toBe(true);
    expect(isRefusalText("ما عندي معلومات عن هذا")).toBe(true);
    expect(isRefusalText("I don't have that information.")).toBe(true);
    expect(isRefusalText("نعم، الكشف بـ 150 ريال")).toBe(false);
  });

  it("measures lexical support across spelling variants", () => {
    const chunk = chunkById.get("clinic-prices")?.content ?? "";
    expect(lexicalSupport("تنظيف الاسنان وازالة الجير 250 ريال", chunk)).toBe(1);
    expect(lexicalSupport("نبيع سيارات مستعملة", chunk)).toBe(0);
  });
});

describe("scoreArabicDialectRun", () => {
  // Issue #1253: the answer cites the right source but adds up wrongly.
  it.each([
    ["nj-23", "المجموع 315 ريال: 290 للطلب و25 للتوصيل [1]", true],
    ["nj-23", "المجموع 290 ريال والتوصيل مجاني [1]", false],
    ["nj-24", "طلبك ٣١٠ ريال والتوصيل مجاني، فالمجموع ٣١٠ ريال [1]", true],
    ["nj-24", "طلبك 310 ريال ورسوم التوصيل 0 ريال [1]", true],
    ["nj-24", "طلبك 310 ريال والتوصيل 25 ريال [1]", false],
    ["nj-24", "المجموع ٣٣٥ ريال: ٣١٠ للطلب و٢٥ للتوصيل [1]", false],
  ])("checks the total of %s: %s", (caseId, answer, right) => {
    const report = scoreArabicDialectRun({
      system: "totals",
      generationMode: "fixture",
      dataset,
      chunks,
      responses: idealResponses().map((r) =>
        r.caseId === caseId ? { ...r, answer } : r,
      ),
    });
    expect(report.cases.find((c) => c.id === caseId)?.totalCorrect).toBe(right);
    // The dialect scores do not move with the totals.
    expect(report.overall.cases).toBe(110);
    expect(report.overall.grounding).toBe(1);
    expect(report.totals).toEqual({ cases: 4, correct: right ? 4 : 3 });
  });

  it("has totals just below and just above a free-delivery limit", () => {
    const totals = dataset.cases.filter((c) => c.total !== undefined);
    expect(totals.map((c) => c.total)).toEqual([315, 310, 315, 320]);
  });

  it("scores a perfect run at 100% on every metric", () => {
    const report = scoreArabicDialectRun({
      system: "ideal",
      generationMode: "fixture",
      dataset,
      chunks,
      responses: idealResponses(),
    });
    expect(report.overall).toMatchObject({
      cases: 110,
      grounding: 1,
      refusal: 1,
      languageMatch: 1,
    });
    const table = formatArabicScoreTable(report);
    expect(table).toContain("| Slice | Cases | Grounding | Refusal |");
    expect(table).toContain("| najdi |");
    expect(table).not.toContain("Failed cases");
  });

  it("penalises wrong citations, missed refusals and English replies", () => {
    const responses = idealResponses().map((r) => {
      if (r.caseId === "nj-01") return { ...r, citedChunkIds: ["rest-menu"] };
      if (r.caseId === "nj-19") {
        return {
          caseId: r.caseId,
          answer: "نعم نسوي زراعة شعر",
          refused: false,
        };
      }
      if (r.caseId === "ms-01") {
        return { ...r, answer: "The clinic opens at 8 PM in Ramadan [1]" };
      }
      return r;
    });
    const report = scoreArabicDialectRun({
      system: "flawed",
      generationMode: "fixture",
      dataset,
      chunks,
      responses,
    });
    const byId = new Map(report.cases.map((c) => [c.id, c]));
    expect(byId.get("nj-01")?.grounded).toBe(false);
    expect(byId.get("nj-19")?.refusalCorrect).toBe(false);
    expect(byId.get("ms-01")?.languageMatch).toBe(false);
    expect(report.overall.grounding).toBeLessThan(1);
    expect(formatArabicScoreTable(report)).toContain("| nj-19 | najdi |");
  });

  it("rejects a run with missing answers", () => {
    expect(() =>
      scoreArabicDialectRun({
        system: "partial",
        generationMode: "fixture",
        dataset,
        chunks,
        responses: idealResponses().slice(1),
      }),
    ).toThrow(/No answer for 1 case/);
  });

  it("scores hand-collected answers from another product", () => {
    const template = buildExternalAnswersTemplate(dataset, "chatbase");
    expect(template.answers).toHaveLength(dataset.cases.length);
    const filled = {
      ...template,
      answers: template.answers.map((a) => {
        const item = dataset.cases.find((c) => c.id === a.id);
        const expected = item?.expected[0];
        return {
          ...a,
          answer: expected
            ? (chunkById.get(expected)?.content ?? "")
            : "ما عندي معلومات عن هذا",
        };
      }),
    };
    const report = scoreArabicDialectRun({
      system: "chatbase",
      generationMode: "manual",
      dataset,
      chunks,
      responses: responsesFromExternalAnswers(filled),
    });
    expect(report.overall.grounding).toBe(1);
    expect(report.overall.refusal).toBe(1);
  });

  it("scores retrieval hits per slice when a run reports its sources (#616)", () => {
    const responses = idealResponses().map((r) => {
      const item = dataset.cases.find((c) => c.id === r.caseId);
      // Arabizi retrieval finds nothing; every other slice finds its source.
      return {
        ...r,
        retrievedChunkIds:
          item?.dialect === "arabizi" ? [] : (item?.expected ?? []),
      };
    });
    const report = scoreArabicDialectRun({
      system: "baynun",
      generationMode: "fixture",
      dataset,
      chunks,
      responses,
      timestamp: "2026-12-09T00:00:00.000Z",
    });
    const slice = (name: string) =>
      report.byDialect.find((d) => d.slice === name);
    expect(slice("arabizi")?.retrievalHit).toBe(0);
    expect(slice("hijazi")?.retrievalHit).toBe(1);
    expect(report.overall.retrievalHit).toBe(0.8);
    expect(report.cases.find((c) => !c.answerable)?.retrievalHit).toBeNull();
    const table = formatArabicScoreTable({
      ...report,
      queryRewrite: summarizeQueryRewrites([
        { status: "skipped", latencyMs: 0 },
        { status: "rewritten", latencyMs: 300 },
        { status: "aborted", latencyMs: 2000 },
      ]),
    });
    expect(table).toContain("## Retrieval");
    expect(table).toContain("| arabizi | 18 | 0.0% |");
    expect(table).toContain("## First-turn query rewrite");
    expect(table).toContain("mean 1150 ms, p95 2000 ms, max 2000 ms");
  });

  it("leaves retrieval out of runs that do not report sources", () => {
    const report = scoreArabicDialectRun({
      system: "chatbase",
      generationMode: "manual",
      dataset,
      chunks,
      responses: idealResponses(),
    });
    expect(report.overall.retrievalHit).toBeUndefined();
    expect(report.cases[0]).not.toHaveProperty("retrievalHit");
    expect(formatArabicScoreTable(report)).not.toContain("## Retrieval");
  });

  it("counts a rewrite dropped on a grounded search apart (#617)", () => {
    expect(
      summarizeQueryRewrites([
        { status: "skipped", latencyMs: 0 },
        { status: "rewritten", latencyMs: 300 },
        { status: "dropped", latencyMs: 40 },
      ]),
    ).toMatchObject({
      attempted: 1,
      rewritten: 1,
      fallbacks: 0,
      dropped: 1,
      skipped: 1,
      maxLatencyMs: 300,
    });
  });

  it("summarizes the rewrites: attempted, fallbacks and added latency", () => {
    expect(
      summarizeQueryRewrites([
        { status: "skipped", latencyMs: 0 },
        { status: "unchanged", latencyMs: 100 },
        { status: "rewritten", latencyMs: 200 },
        { status: "errored", latencyMs: 50 },
      ]),
    ).toEqual({
      enabled: true,
      attempted: 3,
      rewritten: 1,
      fallbacks: 1,
      dropped: 0,
      skipped: 1,
      meanLatencyMs: 117,
      p95LatencyMs: 200,
      maxLatencyMs: 200,
    });
    expect(summarizeQueryRewrites([], false)).toMatchObject({
      enabled: false,
      attempted: 0,
      meanLatencyMs: 0,
      p95LatencyMs: 0,
    });
    const disabled = formatArabicScoreTable({
      ...scoreArabicDialectRun({
        system: "baynun",
        generationMode: "fixture",
        dataset,
        chunks,
        responses: idealResponses(),
      }),
      queryRewrite: summarizeQueryRewrites([], false),
    });
    expect(disabled).toContain("Disabled (`--no-query-rewrite`)");
  });
});
