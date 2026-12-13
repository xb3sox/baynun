import { describe, expect, it } from "vitest";

import { articleDescription } from "./metadata";

describe("articleDescription", () => {
  it("uses an article's text without markdown markers", () => {
    expect(
      articleDescription({
        title: "Returns",
        body: "# Returns\n\n**Refunds** within 14 days.",
        pairs: [],
      }),
    ).toBe("Returns Refunds within 14 days.");
  });

  it("uses a Q&A set's questions", () => {
    expect(
      articleDescription({
        title: "FAQ",
        body: null,
        pairs: [
          { question: "هل التوصيل مجاني؟", answer: "نعم" },
          { question: "Do you ship?", answer: "Yes" },
        ],
      }),
    ).toBe("هل التوصيل مجاني؟ Do you ship?");
  });

  it("cuts a long text at a word, and falls back to the title", () => {
    const long = articleDescription({
      title: "Long",
      body: "word ".repeat(80),
      pairs: [],
    });
    expect(long.length).toBeLessThanOrEqual(161);
    expect(long.endsWith("word…")).toBe(true);
    expect(articleDescription({ title: "Empty", body: "  ", pairs: [] })).toBe(
      "Empty",
    );
  });
});
