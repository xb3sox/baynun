import { describe, expect, it } from "vitest";

import {
  citationLabel,
  createLatestGate,
  createRetryTarget,
  createWriteClock,
  handlingOf,
  isAgentAllowedInFrame,
  isCountryBlockedError,
  sameMessageIds,
  toHostedHistory,
  withoutCitations,
} from "./hosted-chat";

const read = (status: string) => ({
  conversationId: "c_1",
  status,
  messages: [
    { id: "m1", senderType: "visitor", content: "مرحبا" },
    { id: "m2", senderType: "agent", content: "Hi", sources: [] },
    { id: "m3", senderType: "human", content: "معك سارة من الفريق" },
  ],
});

describe("hosted chat history", () => {
  it("keeps the history while a teammate is asked for or answering", () => {
    for (const status of ["waiting", "human_handling", "escalated"]) {
      const history = toHostedHistory(read(status));
      expect(history?.messages.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
    }
    expect(toHostedHistory(read("waiting"))?.handling).toBe("waiting");
    expect(toHostedHistory(read("human_handling"))?.handling).toBe("human");
  });

  it("marks staff replies so they render apart from AI answers", () => {
    const history = toHostedHistory(read("human_handling"));
    expect([...(history?.humanIds ?? [])]).toEqual(["m3"]);
    expect(history?.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "assistant",
    ]);
    expect(history?.sourcesByReply).toHaveLength(2);
  });

  it("reads back the visitor's rating of a resolved conversation", () => {
    expect(toHostedHistory({ ...read("closed"), csat: "up" })).toEqual(
      expect.objectContaining({ handling: "resolved", csat: "up" }),
    );
    expect(toHostedHistory(read("closed"))?.csat).toBeNull();
    expect(toHostedHistory({ ...read("closed"), csat: 5 })?.csat).toBeNull();
  });

  it("drops a rating read that started before the last rating write", () => {
    const clock = createWriteClock();
    let shown: string | null = null;
    const stale = clock.readStarted(); // poll in flight, server still says null
    shown = "up"; // the visitor's rating is saved
    clock.wrote();
    if (clock.isCurrent(stale)) shown = null; // the held poll lands late
    expect(shown).toBe("up");
    const fresh = clock.readStarted();
    expect(clock.isCurrent(fresh)).toBe(true);
  });

  it("drops a history read that a newer read superseded", () => {
    const gate = createLatestGate();
    const heldPoll = gate.begin(); // status: closed, still in flight
    const afterTurn = gate.begin(); // status: active, lands first
    expect(gate.isLatest(afterTurn)).toBe(true);
    expect(gate.isLatest(heldPoll)).toBe(false);
  });

  it("tolerates a status it does not know", () => {
    expect(toHostedHistory(read("future_state"))?.handling).toBe("ai");
    expect(toHostedHistory({ messages: "nope" })).toBeNull();
  });

  it("maps every handoff state", () => {
    expect(handlingOf("active")).toBe("ai");
    expect(handlingOf("closed")).toBe("resolved");
    expect(handlingOf(undefined)).toBe("ai");
  });

  it("offers a flow's buttons only on the newest AI reply", () => {
    const buttons = [
      { id: "b1", label: "نعم" },
      { id: "b2", label: "No" },
    ];
    const flowRead = (last: "agent" | "human" | "visitor") => ({
      status: "active",
      messages: [
        { id: "m1", senderType: "visitor", content: "مرحبا" },
        { id: "m2", senderType: last, content: "Pick one", buttons },
      ],
    });
    expect(toHostedHistory(flowRead("agent"))?.quickReplies).toEqual({
      messageId: "m2",
      buttons,
      interactive: null,
    });
    expect(toHostedHistory(flowRead("human"))?.quickReplies).toBeNull();
    expect(toHostedHistory(read("active"))?.quickReplies).toBeNull();
    const older = {
      messages: [
        { id: "m1", senderType: "agent", content: "Pick", buttons },
        { id: "m2", senderType: "visitor", content: "نعم" },
      ],
    };
    expect(toHostedHistory(older)?.quickReplies).toBeNull();
    const broken = {
      messages: [
        { id: "m1", senderType: "agent", content: "Pick", buttons: "x" },
      ],
    };
    expect(toHostedHistory(broken)?.messages).toHaveLength(1);
    expect(toHostedHistory(broken)?.quickReplies).toBeNull();
  });

  it("reads an AI reply's list or cards; only https images and links", () => {
    // Issue #510: the AI's choices come as quick replies too.
    expect(
      toHostedHistory(
        cards({
          type: "cards",
          items: [
            {
              id: "c1",
              label: "Desk lamp",
              price: "120 SAR",
              imageUrl: "https://cdn.example.com/lamp.png",
              url: "javascript:alert(1)",
            },
          ],
        }),
      )?.quickReplies,
    ).toEqual({
      messageId: "m1",
      buttons: [{ id: "c1", label: "Desk lamp" }],
      interactive: {
        type: "cards",
        items: [
          {
            id: "c1",
            label: "Desk lamp",
            price: "120 SAR",
            imageUrl: "https://cdn.example.com/lamp.png",
          },
        ],
      },
    });
    // An unreadable list falls back to the quick replies, not the history.
    const broken = toHostedHistory(cards({ type: "carousel", items: 1 }));
    expect(broken?.messages).toHaveLength(1);
    expect(broken?.quickReplies?.interactive).toBeNull();
    expect(broken?.quickReplies?.buttons).toHaveLength(1);
  });

  it("compares message lists by id and order", () => {
    const a = toHostedHistory(read("active"))?.messages ?? [];
    expect(sameMessageIds(a, [...a])).toBe(true);
    expect(sameMessageIds(a, a.slice(1))).toBe(false);
    expect(sameMessageIds(a, [...a].reverse())).toBe(false);
  });
});

describe("isAgentAllowedInFrame", () => {
  it("shows only the agent the framing policy was built for", () => {
    expect(isAgentAllowedInFrame("agent-1", "agent-1")).toBe(true);
    // The slug was reassigned between the page load and the agent fetch.
    expect(isAgentAllowedInFrame("agent-1", "agent-2")).toBe(false);
  });

  it("shows any agent when only the app may frame the page", () => {
    expect(isAgentAllowedInFrame(undefined, "agent-2")).toBe(true);
  });
});

describe("retry of a stored turn (#180)", () => {
  it("retries the last stored turn by id on regenerate", () => {
    const target = createRetryTarget();
    expect(target.forRequest("submit-message", "c_1")).toBeUndefined();
    target.record("c_1", "m_1");
    expect(target.forRequest("regenerate-message", "c_1")).toBe("m_1");
    // Every Retry of the same turn answers the same stored message.
    expect(target.forRequest("regenerate-message", "c_1")).toBe("m_1");
  });

  it("forgets it on a new turn or in another conversation", () => {
    const target = createRetryTarget();
    target.record("c_1", "m_1");
    expect(target.forRequest("regenerate-message", "c_2")).toBeUndefined();
    expect(target.forRequest("regenerate-message", null)).toBeUndefined();
    expect(target.forRequest("submit-message", "c_1")).toBeUndefined();
    // The new turn was never stored (refused or failed before storing).
    expect(target.forRequest("regenerate-message", "c_1")).toBeUndefined();
  });
});

describe("country refusal", () => {
  it("recognises the server's refusal in the transport's error", () => {
    // The chat transport puts the response body in the error message.
    const body = JSON.stringify({
      code: "common:error.countryBlocked",
      message: "Chat is not available in your region.",
      status: 403,
    });
    expect(isCountryBlockedError(new Error(body))).toBe(true);
  });

  it("ignores any other error", () => {
    expect(isCountryBlockedError(undefined)).toBe(false);
    expect(isCountryBlockedError(new Error("Failed to fetch"))).toBe(false);
    expect(
      isCountryBlockedError(
        new Error(JSON.stringify({ code: "rate_limit.exceeded" })),
      ),
    ).toBe(false);
  });
});

const withSuggestions = (messages: Array<Record<string, unknown>>) =>
  toHostedHistory({ conversationId: "c_1", status: "active", messages });

describe("follow-up suggestions (#101)", () => {
  it("offers the newest AI answer's suggestions, tied to that message", () => {
    const history = withSuggestions([
      { id: "m1", senderType: "visitor", content: "Hi", suggestions: [] },
      {
        id: "m2",
        senderType: "agent",
        content: "We open at nine.",
        suggestions: ["Fridays?", "Parking?"],
      },
    ]);
    expect(history?.followUps).toEqual({
      messageId: "m2",
      suggestions: ["Fridays?", "Parking?"],
    });
  });

  it("offers none under a visitor or staff message, or an older answer", () => {
    expect(
      withSuggestions([
        { id: "m1", senderType: "agent", content: "A", suggestions: ["x"] },
        { id: "m2", senderType: "visitor", content: "Q" },
      ])?.followUps,
    ).toBeNull();
    expect(
      withSuggestions([
        { id: "m1", senderType: "human", content: "A", suggestions: ["x"] },
      ])?.followUps,
    ).toBeNull();
    expect(
      withSuggestions([{ id: "m1", senderType: "agent", content: "A" }])
        ?.followUps,
    ).toBeNull();
  });

  it("caps the list at three and survives a malformed field", () => {
    expect(
      withSuggestions([
        {
          id: "m1",
          senderType: "agent",
          content: "A",
          suggestions: ["a", "b", "c", "d"],
        },
      ])?.followUps?.suggestions,
    ).toEqual(["a", "b", "c"]);
    const history = withSuggestions([
      { id: "m1", senderType: "agent", content: "A", suggestions: "oops" },
    ]);
    expect(history?.messages).toHaveLength(1);
    expect(history?.followUps).toBeNull();
  });
});

function cards(interactive: unknown) {
  return {
    messages: [
      {
        id: "m1",
        senderType: "agent",
        content: "Our lamps",
        buttons: [{ id: "c1", label: "Desk lamp" }],
        interactive,
      },
    ],
  };
}

describe("source markers", () => {
  it.each([
    ["Open daily [1].", "Open daily."],
    ["Open daily [1][2]\nSee you [12]", "Open daily\nSee you"],
    // Still being written.
    ["Open daily [1", "Open daily"],
    ["[Hours](https://example.com)", "[Hours](https://example.com)"],
    ["[1](https://example.com)", "[1](https://example.com)"],
    ["Use `list[1]` here [1]", "Use `list[1]` here"],
    ["```\nlist[1]\n```", "```\nlist[1]\n```"],
    ["[2026] [a]", "[2026] [a]"],
  ])("takes them out of %j", (text, expected) => {
    expect(withoutCitations(text)).toBe(expected);
  });
});

describe("source pill label", () => {
  it("names a source that has no name of its own", () => {
    const source = { citationIndex: 2, sourceName: null, pageNumber: 3 };
    expect(citationLabel(source, (page) => `p. ${page}`, "Sources")).toBe(
      "[2] Sources, p. 3",
    );
    expect(
      citationLabel(
        { ...source, sourceName: "Returns.pdf" },
        (page) => `p. ${page}`,
        "Sources",
      ),
    ).toBe("[2] Returns.pdf, p. 3");
  });
});
