import { describe, expect, it } from "vitest";

import {
  FAITHFULNESS_INLINE_LIMIT,
  createLexicalClaimVerifier,
  judgeAgreement,
  judgeAnswerFaithfulness,
  splitClaims,
  summarizeFaithfulness,
} from "./faithfulness-judge";

import type { ClaimVerifier } from "./faithfulness-judge";

const REFUSAL = "I could not verify that from the available sources.";

/** Fake LLM judge: supported only when a source contains the claim's marker word. */
function fakeVerifier(calls: string[] = []): ClaimVerifier {
  return {
    async verify({ claim, sources }) {
      calls.push(claim);
      const marker = claim.match(/\b(price|hours|refund)\b/)?.[1];
      return {
        supported: Boolean(marker && sources.some((s) => s.includes(marker))),
      };
    },
  };
}

describe("splitClaims", () => {
  it("splits English and Arabic answers into claims with their citations", () => {
    expect(
      splitClaims(
        "Based on the available sources: The price is 250 SAR [1]. We open at 9am [2]!",
      ),
    ).toEqual([
      { text: "The price is 250 SAR", citations: [1] },
      { text: "We open at 9am", citations: [2] },
    ]);
    expect(
      splitClaims(
        "السعر 250 ريالاً [1]، والدوام من 9 صباحاً [2].\n- التوصيل مجاني",
      ),
    ).toEqual([
      { text: "السعر 250 ريالاً", citations: [1] },
      { text: "والدوام من 9 صباحاً", citations: [2] },
      { text: "التوصيل مجاني", citations: [] },
    ]);
  });

  it("keeps citations written after the stop and does not split abbreviations", () => {
    expect(splitClaims("A is true.[1] B is true.[2]")).toEqual([
      { text: "A is true", citations: [1] },
      { text: "B is true", citations: [2] },
    ]);
    expect(splitClaims("Dr. Smith uses e.g. floss [1].")).toEqual([
      { text: "Dr. Smith uses e.g. floss", citations: [1] },
    ]);
  });

  it("keeps decimals in one claim and drops empty fragments", () => {
    expect(splitClaims("It costs 12.5 SAR [1].  ")).toEqual([
      { text: "It costs 12.5 SAR", citations: [1] },
    ]);
    expect(splitClaims("  ")).toEqual([]);
  });
});

describe("judgeAnswerFaithfulness", () => {
  const contexts = ["The price is 250 SAR.", "Opening hours are 9am to 5pm."];

  it("checks each claim against its own cited source", async () => {
    const calls: string[] = [];
    const result = await judgeAnswerFaithfulness(
      {
        answer: "The price is 250 SAR [1]. Opening hours are 9 to 5 [1].",
        contexts,
      },
      fakeVerifier(calls),
    );
    expect(calls).toHaveLength(2);
    expect(result.claims.map((c) => c.supported)).toEqual([true, false]);
    expect(result.unsupportedClaims).toBe(1);
    expect(result.unsupportedRate).toBe(0.5);
  });

  it("falls back to the answer's cited sources for an uncited claim", async () => {
    const result = await judgeAnswerFaithfulness(
      {
        answer: "The price is 250 SAR. Opening hours are 9 to 5 [2].",
        contexts,
      },
      fakeVerifier(),
    );
    expect(result.claims.map((c) => c.supported)).toEqual([false, true]);
  });

  it("marks claims unsupported without calling the judge when nothing valid is cited", async () => {
    const calls: string[] = [];
    const result = await judgeAnswerFaithfulness(
      { answer: "The refund takes 3 days [7].", contexts },
      fakeVerifier(calls),
    );
    expect(calls).toEqual([]);
    expect(result.unsupportedRate).toBe(1);
  });

  it("treats a refusal as having no claims", async () => {
    const result = await judgeAnswerFaithfulness(
      { answer: REFUSAL, contexts, refusalPhrase: REFUSAL },
      fakeVerifier(),
    );
    expect(result).toMatchObject({
      isRefusal: true,
      claims: [],
      unsupportedRate: 0,
    });
  });
});

describe("true claims are not marked unsupported (#1175)", () => {
  /** The judge that marked them so in the live runs. */
  const strict: ClaimVerifier = {
    verify: async () => ({ supported: false }),
  };
  const HOURS =
    "أوقات العمل في عيادة ابتسامة الندى: نستقبل المراجعين من السبت إلى الخميس من الساعة 9 صباحاً حتى 9 مساءً، ويوم الجمعة العيادة مغلقة.";
  const PRICES =
    "أسعار الخدمات: الكشف والاستشارة 150 ريالاً، تنظيف الأسنان 250 ريالاً، والتوصيل مجاني للطلبات التي تزيد قيمتها على 299 ريالاً. لا نوصل خارج جدة أبداً.";
  const ENGLISH =
    "The maximum PDF upload size is 25 MB per file. We are open Saturday to Thursday from 9 to 9. Refunds are not available after 30 days.";
  const judge = async (answer: string, verifier = strict) =>
    (
      await judgeAnswerFaithfulness(
        { answer, contexts: [HOURS, PRICES, ENGLISH] },
        verifier,
      )
    ).claims.map((claim) => [claim.text, claim.supported]);

  it("does not judge a bare yes or no", async () => {
    for (const word of ["Yes", "No", "yes", "نعم", "لا", "إيه", "ايوه"]) {
      expect(splitClaims(`${word} [1].`)).toEqual([]);
      expect(splitClaims(`${word}، A is true [1].`)).toEqual([
        { text: "A is true", citations: [1] },
      ]);
    }
    // More than the bare word is a claim.
    expect(splitClaims("No refunds [1]. لا نوصل خارج جدة [2].")).toHaveLength(2);
  });

  it("supports a fact that is word for word in the cited source", async () => {
    expect(
      await judge(
        "The maximum PDF upload size is 25 MB [3]. We are open Saturday to Thursday from 9 to 9 [3].",
      ),
    ).toEqual([
      ["The maximum PDF upload size is 25 MB", true],
      ["We are open Saturday to Thursday from 9 to 9", true],
    ]);
    expect(
      await judge(
        "الكشف والاستشارة ١٥٠ ريال [2]، ونستقبل المراجعين من السبت إلى الخميس [1].",
      ),
    ).toEqual([
      ["الكشف والاستشارة ١٥٠ ريال", true],
      ["ونستقبل المراجعين من السبت إلى الخميس", true],
    ]);
  });

  it("still marks an invented price or time unsupported", async () => {
    const answer =
      "الكشف والاستشارة 175 ريال [2]. The maximum PDF upload size is 50 MB [3]. We are open Saturday to Thursday from 9 to 11 [3].";
    const invented = [
      ["الكشف والاستشارة 175 ريال", false],
      ["The maximum PDF upload size is 50 MB", false],
      ["We are open Saturday to Thursday from 9 to 11", false],
    ];
    expect(await judge(answer)).toEqual(invented);
    expect(await judge(answer, createLexicalClaimVerifier())).toEqual(invented);
  });

  it("leaves words that lose their meaning out of context to the judge", async () => {
    expect(
      await judge(
        // Another service's price, a condition, a negation, two neighbours joined, the wrong source.
        "الكشف والاستشارة 250 ريال [2]. التوصيل مجاني للطلبات [2]. نوصل خارج جدة [2]. 150 ريالا تنظيف الأسنان [2]. Refunds are not available [3]. The maximum PDF upload size is 25 MB [1].",
      ),
    ).toEqual([
      ["الكشف والاستشارة 250 ريال", false],
      ["التوصيل مجاني للطلبات", false],
      ["نوصل خارج جدة", false],
      ["150 ريالا تنظيف الأسنان", false],
      ["Refunds are not available", false],
      ["The maximum PDF upload size is 25 MB", false],
    ]);
  });

  it("gives the judge the answer a claim was cut from", async () => {
    const seen: (string | undefined)[] = [];
    const answer = "نوصل لباقي المدن [2]، ورسوم الشحن 35 ريال [2].";
    await judge(answer, {
      async verify(input) {
        seen.push(input.answer);
        return { supported: true };
      },
    });
    expect(seen).toEqual([answer, answer]);
  });
});

describe("createLexicalClaimVerifier", () => {
  it("supports Arabic claims found in the source and rejects invented ones", async () => {
    const verifier = createLexicalClaimVerifier();
    const sources = ["سعر تنظيف الأسنان 250 ريالاً"];
    await expect(
      verifier.verify({ claim: "سعر التنظيف 250 ريالاً", sources }),
    ).resolves.toEqual({ supported: true });
    await expect(
      verifier.verify({ claim: "التوصيل مجاني لكل المدن", sources }),
    ).resolves.toEqual({ supported: false });
  });
});

describe("summarizeFaithfulness", () => {
  it("pools claims across answers and applies the inline-verification limit", async () => {
    const verifier = fakeVerifier();
    const contexts = ["The price is 250 SAR.", "Opening hours are 9am to 5pm."];
    const results = await Promise.all([
      judgeAnswerFaithfulness(
        { answer: "The price is 250 SAR [1].", contexts },
        verifier,
      ),
      judgeAnswerFaithfulness(
        {
          answer:
            "The price is 250 [1]. Opening hours vary [1]. Refund in 3 days [2].",
          contexts,
        },
        verifier,
      ),
    ]);
    const summary = summarizeFaithfulness(results);
    expect(summary).toEqual({
      answers: 2,
      claims: 4,
      unsupportedClaims: 2,
      unsupportedClaimRate: 0.5,
      faithfulness: 0.5,
      inlineVerificationProposed: true,
    });
    expect(FAITHFULNESS_INLINE_LIMIT).toBe(0.95);
    expect(summarizeFaithfulness([]).inlineVerificationProposed).toBe(false);
  });
});

describe("judgeAgreement", () => {
  it("measures agreement with hand labels against the 85% target", () => {
    const report = judgeAgreement(
      [
        { id: "a", supported: true },
        { id: "b", supported: false },
        { id: "c", supported: true },
      ],
      [
        { id: "a", supported: true },
        { id: "b", supported: true },
        { id: "c", supported: true },
        { id: "d", supported: false },
      ],
    );
    expect(() =>
      judgeAgreement(
        [
          { id: "a", supported: true },
          { id: "a", supported: false },
        ],
        [],
      ),
    ).toThrow("Duplicate verdict id: a");
    expect(report).toEqual({
      compared: 3,
      agreed: 2,
      agreement: 0.6667,
      meetsTarget: false,
    });
  });
});
