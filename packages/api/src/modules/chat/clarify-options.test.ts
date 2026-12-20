import { describe, expect, it, vi } from "vitest";

import { loadClarifySet } from "../evaluations/clarify-eval";
import { loadArabicDialectSet } from "../evaluations/golden-arabic";
import {
  buildClarifyQuestion,
  clarifyLanguage,
  clarifyOptions,
  deterministicClarify,
  MAX_CLARIFY_OPTIONS,
  underspecifiedTopic,
} from "./clarify-options";

import type { VectorSearchResult } from "../core/contracts";

function chunk(
  id: string,
  heading: string | undefined,
  content: string,
  score = 0.5,
  sourceId = "src-1",
  sourceName = "Knowledge",
): VectorSearchResult {
  return { chunkId: id, score, content, heading, sourceId, sourceName };
}

const PRICES = [
  chunk("c1", "أسعار العيادة", "الكشف 150 ريالاً والتنظيف 250 ريالاً.", 0.9),
  chunk("c2", "قائمة المطعم", "الهامور المشوي 95 ريالاً للكيلو.", 0.8),
  chunk("c3", "Best sellers", "The Majdool box costs 120 SAR.", 0.7),
  chunk("c4", "التأمين الطبي", "نقبل معظم شركات التأمين.", 0.95),
];

describe("underspecifiedTopic (#926)", () => {
  it("finds the generic topic in MSA, dialect, Arabizi and English", () => {
    for (const message of [
      "كم السعر؟",
      "بكم؟",
      "kam el si3r?",
      "what are your prices?",
      "وش الدوام عندكم؟",
      "wsh el dawam?",
      "أبغى أحجز",
      "abi a7jz",
      "شكثر التوصيل؟",
      "kam el tawseel?",
      "هل يوجد موقف سيارات؟",
      "fi mawgif sayarat?",
    ]) {
      expect({ message, found: underspecifiedTopic(message) !== null }).toEqual(
        { message, found: true },
      );
    }
  });

  it("is null for a message that names what it asks about", () => {
    for (const message of [
      "كم سعر تنظيف الأسنان وإزالة الجير؟",
      "How much is a hair transplant at your clinic?",
      "من فاز بكأس العالم الأخيرة؟",
    ]) {
      expect({ message, found: underspecifiedTopic(message) !== null }).toEqual(
        { message, found: false },
      );
    }
  });
});

describe("clarifyOptions", () => {
  const price = underspecifiedTopic("كم السعر؟");
  if (!price) throw new Error("price topic missing");

  it("names the sources about the topic by heading, best first", () => {
    expect(clarifyOptions(PRICES, price)).toEqual([
      "أسعار العيادة",
      "قائمة المطعم",
      "Best sellers",
    ]);
  });

  it(`names at most ${MAX_CLARIFY_OPTIONS}`, () => {
    const many = [
      ...PRICES,
      chunk("c5", "أسعار الشحن", "رسوم الشحن 25 ريالاً.", 0.6),
    ];
    expect(clarifyOptions(many, price)).toHaveLength(MAX_CLARIFY_OPTIONS);
  });

  it("leaves out sources without a heading and repeats a heading once", () => {
    expect(
      clarifyOptions(
        [
          chunk("a", undefined, "السعر 100 ريال", 0.9),
          chunk("b", "الأسعار", "السعر 100 ريال", 0.8),
          chunk("c", "الأسعار", "السعر 200 ريال", 0.7),
        ],
        price,
      ),
    ).toEqual(["الأسعار"]);
  });

  it("adds the source's name when two sources share a heading", () => {
    expect(
      clarifyOptions(
        [
          chunk("a", "الأسعار", "السعر 100 ريال", 0.9, "s1", "فرع الرياض"),
          chunk("b", "الأسعار", "السعر 200 ريال", 0.8, "s2", "فرع جدة"),
        ],
        price,
      ),
    ).toEqual(["الأسعار (فرع الرياض)", "الأسعار (فرع جدة)"]);
  });
});

describe("buildClarifyQuestion", () => {
  it("asks in Arabic or English, with two or three options", () => {
    expect(buildClarifyQuestion(["أ", "ب"], "ar")).toBe("تقصد أ ولا ب؟");
    expect(buildClarifyQuestion(["أ", "ب", "ج"], "ar")).toBe(
      "تقصد أي واحد: أ، ب، ولا ج؟",
    );
    expect(buildClarifyQuestion(["A", "B"], "en")).toBe("Do you mean A or B?");
    expect(buildClarifyQuestion(["A", "B", "C"], "en")).toBe(
      "Which one do you mean: A, B or C?",
    );
  });

  it("answers Arabic script and Arabizi in Arabic, English in English", () => {
    expect(clarifyLanguage("كم السعر؟")).toBe("ar");
    expect(clarifyLanguage("kam el si3r?")).toBe("ar");
    expect(clarifyLanguage("what are your prices?")).toBe("en");
  });
});

describe("deterministicClarify", () => {
  it("asks which one, naming options and stating no fact", async () => {
    const searchTopic = vi.fn<(query: string) => Promise<VectorSearchResult[]>>(
      async () => [],
    );
    const result = await deterministicClarify({
      message: "كم السعر؟",
      chunks: PRICES,
      lookUpTopic: true,
      searchTopic,
    });
    expect(result?.question).toBe(
      "تقصد أي واحد: أسعار العيادة، قائمة المطعم، ولا Best sellers؟",
    );
    // No price, number or currency from the sources.
    expect(result?.question).not.toMatch(/\d|ريال|SAR/);
    expect(searchTopic).not.toHaveBeenCalled();
  });

  it("looks the topic up once when the message's own search found too little", async () => {
    const searchTopic = vi.fn<(query: string) => Promise<VectorSearchResult[]>>(
      async () => PRICES,
    );
    const result = await deterministicClarify({
      message: "what are your prices?",
      chunks: [],
      lookUpTopic: true,
      searchTopic,
    });
    expect(searchTopic).toHaveBeenCalledTimes(1);
    expect(result?.question).toMatch(/^Which one do you mean: /);
  });

  it("pays no extra search on a grounded turn (#617)", async () => {
    const searchTopic = vi.fn<(query: string) => Promise<VectorSearchResult[]>>(
      async () => PRICES,
    );
    const result = await deterministicClarify({
      message: "what are your prices?",
      chunks: [PRICES[0] as VectorSearchResult],
      lookUpTopic: false,
      searchTopic,
    });
    expect(searchTopic).not.toHaveBeenCalled();
    expect(result).toBeNull();
  });

  it("is null with one fitting source (the model answers it)", async () => {
    const result = await deterministicClarify({
      message: "كم السعر؟",
      chunks: [PRICES[0] as VectorSearchResult],
      lookUpTopic: true,
      searchTopic: async () => [],
    });
    expect(result).toBeNull();
  });

  it("is null for a specific question, with no lookup", async () => {
    const searchTopic = vi.fn<(query: string) => Promise<VectorSearchResult[]>>(
      async () => PRICES,
    );
    expect(
      await deterministicClarify({
        message: "كم سعر تنظيف الأسنان وإزالة الجير؟",
        chunks: PRICES,
        lookUpTopic: true,
        searchTopic,
      }),
    ).toBeNull();
    expect(searchTopic).not.toHaveBeenCalled();
  });

  it("asks on every should-clarify case of the clarify set, and only there", async () => {
    const { chunks } = loadArabicDialectSet();
    const { dataset } = loadClarifySet();
    const kb = chunks.map((c, i) =>
      chunk(c.id, c.heading, c.content, 1 - i * 0.01),
    );
    for (const item of dataset.cases) {
      const result = await deterministicClarify({
        message: item.question,
        chunks: [],
        lookUpTopic: true,
        // The topic lookup finds the sources that carry it.
        searchTopic: async () => kb,
      });
      if (item.expect === "clarify") {
        expect({
          id: item.id,
          asks: (result?.options.length ?? 0) >= 2,
        }).toEqual({ id: item.id, asks: true });
        expect(result?.question).not.toMatch(/\d/);
      } else {
        expect({ id: item.id, asks: result !== null }).toEqual({
          id: item.id,
          asks: false,
        });
      }
    }
  });
});
