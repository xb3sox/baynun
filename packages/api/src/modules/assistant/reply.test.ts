import { describe, expect, it } from "vitest";

import {
  answerSources,
  linkReply,
  MAX_SOURCE_CONVERSATIONS,
  REPLY_MAX_CHARS,
} from "./reply";

import type { ConversationRef } from "./tools";

const refs = new Map<string, ConversationRef>([
  ["c1", { id: "c1", title: "Late delivery", contactName: "Sara" }],
  ["c2", { id: "c2", title: null, contactName: null }],
]);

describe("linkReply (issue #512)", () => {
  it("keeps plain text as one part", () => {
    expect(linkReply("  Two conversations.  ", refs)).toEqual([
      { type: "text", text: "Two conversations." },
    ]);
  });

  it("links cited conversations a tool returned", () => {
    expect(
      linkReply("See [[conversation:c1]] and [[conversation:c2]].", refs),
    ).toEqual([
      { type: "text", text: "See " },
      { type: "conversation", conversationId: "c1", title: "Late delivery" },
      { type: "text", text: " and " },
      { type: "conversation", conversationId: "c2", title: null },
      { type: "text", text: "." },
    ]);
  });

  it("drops citations of anything else and merges the text around them", () => {
    expect(linkReply("A [[conversation:other]] B", refs)).toEqual([
      { type: "text", text: "A  B" },
    ]);
  });

  it("leaves other bracket text alone and caps the length", () => {
    expect(linkReply("[[link:c1]]", refs)).toEqual([
      { type: "text", text: "[[link:c1]]" },
    ]);
    const long = linkReply("x".repeat(REPLY_MAX_CHARS + 50), refs);
    expect(long[0]?.type === "text" && long[0].text.length).toBe(
      REPLY_MAX_CHARS,
    );
    expect(linkReply("", refs)).toEqual([]);
  });
});

describe("answerSources (issue #512)", () => {
  const many = new Map<string, ConversationRef>(
    Array.from({ length: MAX_SOURCE_CONVERSATIONS + 5 }, (_, i) => [
      `c${i}`,
      { id: `c${i}`, title: null, contactName: null },
    ]),
  );

  it("lists the cited conversations first, then the others, capped", () => {
    const last = `c${MAX_SOURCE_CONVERSATIONS + 4}`;
    const reply = linkReply(
      `[[conversation:${last}]] [[conversation:c3]] [[conversation:${last}]]`,
      many,
    );
    const ids = answerSources(reply, many).map((ref) => ref.id);
    expect(ids).toHaveLength(MAX_SOURCE_CONVERSATIONS);
    expect(ids.slice(0, 4)).toEqual([last, "c3", "c0", "c1"]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("lists every conversation a tool returned when there are few", () => {
    expect(answerSources(linkReply("None cited.", refs), refs)).toEqual([
      ...refs.values(),
    ]);
  });
});
