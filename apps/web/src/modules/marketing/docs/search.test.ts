import { describe, expect, it } from "vitest";

import { searchDocs } from "./search";

const docs = [
  {
    slug: "create-agent",
    title: "Create your first agent",
    description: "Four short steps.",
    content: "Pick the closest type of business.",
    tags: ["agents"],
    faq: [{ q: "How long does it take?", a: "A few minutes." }],
  },
  {
    slug: "embed-widget",
    title: "Add the chat to your website",
    description: "Paste one line of code.",
    content: "Paste it before the closing body tag.",
    tags: ["widget", "website"],
    faq: [],
  },
  {
    slug: "add-knowledge",
    title: "تزويد الوكيل بمعلوماتك",
    description: "موقعك أو نص تلصقه.",
    content: "أضف صفحة الأسئلة الشائعة.",
    tags: ["المعرفة"],
    faq: [],
  },
];

describe("searchDocs", () => {
  it("returns every doc for an empty or blank query", () => {
    expect(searchDocs(docs, "")).toHaveLength(3);
    expect(searchDocs(docs, "   ")).toHaveLength(3);
  });

  it("matches the title, description, body, tags and FAQ, ignoring case", () => {
    expect(searchDocs(docs, "WEBSITE").map((d) => d.slug)).toEqual([
      "embed-widget",
    ]);
    expect(searchDocs(docs, "few minutes").map((d) => d.slug)).toEqual([
      "create-agent",
    ]);
    expect(searchDocs(docs, "closing body").map((d) => d.slug)).toEqual([
      "embed-widget",
    ]);
  });

  it("requires every word of the query to match", () => {
    expect(searchDocs(docs, "paste agent")).toEqual([]);
    expect(searchDocs(docs, "paste code").map((d) => d.slug)).toEqual([
      "embed-widget",
    ]);
  });

  it("ranks title matches above body matches", () => {
    const ranked = searchDocs(docs, "agent").map((d) => d.slug);
    expect(ranked[0]).toBe("create-agent");
  });

  it("matches Arabic regardless of alef and teh marbuta forms", () => {
    expect(searchDocs(docs, "معلومات").map((d) => d.slug)).toEqual([
      "add-knowledge",
    ]);
    expect(searchDocs(docs, "اضف الاسئله").map((d) => d.slug)).toEqual([
      "add-knowledge",
    ]);
  });
});

it("matches Arabic queries with punctuation, Persian kaf and yeh", () => {
  expect(searchDocs(docs, "الوکیل؟").map((item) => item.slug)).toEqual([
    "add-knowledge",
  ]);
});
