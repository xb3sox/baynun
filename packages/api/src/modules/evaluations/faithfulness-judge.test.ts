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

  it("supports offline a fact that is word for word in the cited source", async () => {
    expect(
      await judge(
        "The maximum PDF upload size is 25 MB [3]. الكشف والاستشارة ١٥٠ ريال [2]، ونستقبل المراجعين من السبت إلى الخميس [1].",
        createLexicalClaimVerifier(),
      ),
    ).toEqual([
      ["The maximum PDF upload size is 25 MB", true],
      ["الكشف والاستشارة ١٥٠ ريال", true],
      ["ونستقبل المراجعين من السبت إلى الخميس", true],
    ]);
  });

  it("reads one number in its usual spellings offline", async () => {
    const offline = createLexicalClaimVerifier();
    const holds = async (claim: string, source: string) =>
      (await offline.verify({ claim, sources: [source] })).supported;
    const hours = ["9", "9:00", "09:00", "٩", "٩:٠٠"];
    const prices = [
      "1200",
      "1,200",
      "1200.00",
      "١٢٠٠",
      "١٬٢٠٠",

      "١٢٠٠٫٠٠",
    ];
    const decimals = ["12.5", "12.50", "12.500", "١٢٫٥", "١٢٫٥٠"];
    const whole = ["12", "12.0", "12.00", "12.000"];
    const pairs = [hours, prices, decimals, whole].flatMap((spellings) =>
      spellings.flatMap((claimed) =>
        spellings.map((stated) => [claimed, stated]),
      ),
    );
    const others = [
      ["9:30", "9:00"],
      ["9:30", "9"],
      ["1200", "1,250"],
      ["1200", "120"],
      ["1.2", "1,200"],
      ["12", "1,200"],
      ["900", "9:00"],
      ["1.200", "1,200"],
      ["9:30", "930"],
      ["12", "1,2"],
      ["12.50", "12.05"],
      ["120", "12"],
    ];
    const held = async (list: string[][]) => {
      const verdicts = await Promise.all(
        list.map(([claimed, stated]) =>
          holds(`نفتح أبواب المتجر ${claimed}`, `نفتح أبواب المتجر ${stated}`),
        ),
      );
      return list.filter((_, i) => verdicts[i]);
    };
    expect(await held(pairs)).toEqual(pairs);
    expect(await held(others)).toEqual([]);
  });

  it("supports offline an answer that is only a time or a small number", async () => {
    const offline = createLexicalClaimVerifier();
    const verdict = async (claim: string, source: string) =>
      (await offline.verify({ claim, sources: [source] })).supported;
    expect(await verdict("09:00", "Opening time: 09:00.")).toBe(true);
    expect(await verdict("09:00–05:00", "Open 09:00–05:00 daily.")).toBe(true);
    expect(await verdict("٩ ص", "نفتح الساعة ٩ ص")).toBe(true);
    expect(await verdict("5", "Returns within 5 days.")).toBe(true);
    expect(await verdict("08:00", "Opening time: 09:00.")).toBe(false);
    expect(await verdict("5", "Returns within 15 days.")).toBe(false);
  });

  it("reads a number with an attached Arabic prefix or currency offline", async () => {
    const offline = createLexicalClaimVerifier();
    const held = async (list: string[][]) => {
      const verdicts = await Promise.all(
        list.map(([claim, source]) =>
          offline.verify({ claim: claim!, sources: [source!] }),
        ),
      );
      return list.filter((_, i) => verdicts[i]!.supported);
    };
    const price = "سعر التنظيف 250 ريالاً";
    const same = [
      ..."بـ250 ب250 لـ250 ل250 و250 ف250 ك250 وب250 وبـ250 فل250 الـ250 بـ٢٥٠ وب٢٥٠٫٠٠"
        .split(" ")
        .flatMap((number) => [
          [`سعر التنظيف ${number} ريالاً`, price],
          [price, `سعر التنظيف ${number} ريالاً`],
        ]),
      ["سعر التنظيف بـ250ريالاً", price],
      ["سعر التنظيف بـ1,200 ريال", "سعر التنظيف ١٬٢٠٠ ريال"],
      ["الخصم بـ20% على التنظيف", "الخصم 20 % على التنظيف"],
      ["الخصم بـ٢٠٪ على التنظيف", "الخصم 20% على التنظيف"],
      ["Cleaning costs SAR250", "Cleaning costs 250 SAR"],
      ["Cleaning costs $250", "Cleaning costs 250 $"],
    ];
    const different = [
      ["سعر التنظيف بـ350 ريالاً", price],
      ["سعر التنظيف بـ25 ريالاً", price],
      ["سعر طابعة المكتب A250", "سعر طابعة المكتب 250"],
      ["سعر طابعة المكتب 250", "سعر طابعة المكتب A250"],
      ["سعر طابعة المكتب A250", "سعر طابعة المكتب B250"],
      ["سعر جهاز iPhone 15 الجديد", "سعر جهاز iPhone 16 الجديد"],
      ["سعر جهاز iPhone15 الجديد", "سعر جهاز iPhone16 الجديد"],
    ];
    expect(await held(same)).toEqual(same);
    expect(await held(different)).toEqual([]);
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

  it("keeps the judge's no, also for words the source holds", async () => {
    const source = [
      "إلى الرياض، رسوم الشحن 35 ريال. إلى جدة، رسوم الشحن 20 ريال.",
      "من السبت إلى الخميس، نستقبل المراجعين من الساعة 9 حتى 9.",
      "مش كل الطلبات توصيلها مجاني. مو كل الفروع تفتح يوم الجمعة. We don't deliver to other cities.",
      "Refunds are not available after 30 days. The Riyadh branch is open daily. It opens at 9 in the morning.",
    ];
    const answer =
      "إلى جدة، رسوم الشحن 35 ريال [1]. يوم الجمعة، نستقبل المراجعين من الساعة 9 حتى 9 [2]. كل الطلبات توصيلها مجاني [3]. كل الفروع تفتح يوم الجمعة [3]. We deliver to other cities [3]. deliver to other cities [3]. Refunds are not available [4]. The Jeddah branch is open daily [4]. It opens at 9 in the morning [4].";
    const { claims } = await judgeAnswerFaithfulness(
      { answer, contexts: source },
      strict,
    );
    expect(claims).toHaveLength(11);
    expect(claims.filter(({ supported }) => supported)).toEqual([]);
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
