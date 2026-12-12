import { describe, expect, it, vi } from "vitest";

vi.mock("~/lib/api/client", () => ({ api: {} }));

import { RecordsApiError } from "~/modules/common/records/errors";

import {
  ASSISTANT_HISTORY_TURNS,
  assistantErrorKey,
  assistantHistory,
  replyToText,
} from "./assistant";

import type { AssistantTurn } from "./assistant";

const failure = (status: number, code?: string) =>
  new RecordsApiError(status, code, "failed");

describe("owner assistant helpers (issue #512)", () => {
  it("keeps linked conversations as citations in the history", () => {
    expect(
      replyToText([
        { type: "text", text: "See " },
        { type: "conversation", conversationId: "c-1", title: "Late order" },
        { type: "text", text: " first." },
      ]),
    ).toBe("See Late order [[conversation:c-1]] first.");
  });

  it("sends the latest turns, opening with a question and ending with the new one", () => {
    const turns: AssistantTurn[] = Array.from(
      { length: ASSISTANT_HISTORY_TURNS + 3 },
      (_, index) => ({
        role: index % 2 === 0 ? "user" : "assistant",
        content: `turn ${index}`,
      }),
    );

    const history = assistantHistory(turns, "  next?  ");

    expect(history.at(0)?.role).toBe("user");
    expect(history.at(-1)).toEqual({ role: "user", content: "next?" });
    expect(history.length).toBeLessThanOrEqual(ASSISTANT_HISTORY_TURNS + 1);
    expect(assistantHistory([], "first")).toEqual([
      { role: "user", content: "first" },
    ]);
  });

  it("maps failures to a translated reason", () => {
    expect(assistantErrorKey(failure(429, "abuse.spend_cap_exceeded"))).toBe(
      "spendCap",
    );
    expect(assistantErrorKey(failure(429, "abuse.rate_limited"))).toBe(
      "rateLimited",
    );
    expect(
      assistantErrorKey(failure(503, "common:error.assistantNotConfigured")),
    ).toBe("notConfigured");
    expect(assistantErrorKey(failure(502, "assistant.failed"))).toBe("generic");
    expect(assistantErrorKey(new Error("offline"))).toBe("generic");
  });
});
