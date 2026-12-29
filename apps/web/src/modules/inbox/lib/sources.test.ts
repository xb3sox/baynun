import { describe, expect, it } from "vitest";

import { answerSourcesOf } from "./sources";

const document = {
  id: "s1",
  citationIndex: 2,
  sourceName: "Delivery policy",
  quotedContent: "25 SAR inside Jeddah",
  pageNumber: 3,
};
const answer = (over: object) => ({
  senderType: "agent",
  sources: [],
  metadata: null,
  ...over,
});

/** #1058: only what is stored with the answer is shown as its source. */
describe("answerSourcesOf", () => {
  it("lists the stored passages", () => {
    expect(answerSourcesOf(answer({ sources: [document] }))).toEqual([
      {
        key: "s1",
        index: 2,
        name: "Delivery policy",
        quote: "25 SAR inside Jeddah",
        page: 3,
        url: null,
      },
    ]);
  });

  it("lists the web pages the answer cites, after the passages", () => {
    const sources = answerSourcesOf(
      answer({
        sources: [document],
        metadata: {
          webSources: [
            { url: "https://example.com/areas", title: "Areas" },
            { url: "https://example.com/x", title: "" },
          ],
        },
      }),
    );
    expect(sources?.map(({ index, name, url }) => [index, name, url])).toEqual([
      [2, "Delivery policy", null],
      [3, "Areas", "https://example.com/areas"],
      [4, "example.com", "https://example.com/x"],
    ]);
  });

  it("never links to anything but a web page", () => {
    const metadata = {
      webSources: [
        { url: "javascript:alert(1)", title: "x" },
        { url: "not a url", title: "y" },
        { title: "z" },
        null,
      ],
    };
    expect(answerSourcesOf(answer({ metadata }))).toEqual([]);
  });

  it("is empty for an answer with no stored source, and null for the rest", () => {
    expect(answerSourcesOf(answer({}))).toEqual([]);
    expect(answerSourcesOf(answer({ senderType: "human" }))).toBeNull();
    expect(answerSourcesOf(answer({ senderType: "visitor" }))).toBeNull();
    // A sent notice, not an answer.
    expect(
      answerSourcesOf(answer({ metadata: { appointmentNotice: "confirmed" } })),
    ).toBeNull();
  });
});
