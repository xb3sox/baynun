import { describe, expect, it } from "vitest";

import {
  createDirectiveScrubber,
  neutralizeDirectiveTokens,
  parseDirectives,
  scrubDirectives,
} from "./directives";
import {
  FOLLOW_UP_SUGGESTION_MAX_CHARS,
  FOLLOW_UP_SUGGESTIONS_MAX,
  followUpSuggestionsFor,
  parseFollowUpSuggestions,
  readFollowUpSuggestions,
} from "./follow-ups";
import { buildGroundedSystemPrompt } from "./prompt-builder";

/**
 * Follow-up suggestions (issue #101): the model ends a reply with one
 * machine-only `[[SUGGEST]]` line; the visitor never sees it and the server
 * keeps at most three short, clean suggestions.
 */

const TZ = { timeZone: "Asia/Riyadh" };

describe("parseFollowUpSuggestions", () => {
  it("keeps at most three trimmed suggestions", () => {
    expect(
      parseFollowUpSuggestions(
        " What are your hours? | Do you deliver? | How much is it? | Where are you? ",
      ),
    ).toEqual(["What are your hours?", "Do you deliver?", "How much is it?"]);
    expect(FOLLOW_UP_SUGGESTIONS_MAX).toBe(3);
  });

  it("keeps Arabic suggestions as written", () => {
    expect(parseFollowUpSuggestions("كم السعر؟ | هل يوجد توصيل؟")).toEqual([
      "كم السعر؟",
      "هل يوجد توصيل؟",
    ]);
  });

  it("drops blanks, repeats, bullets and wrapping quotes", () => {
    expect(
      parseFollowUpSuggestions(
        '| "Do you deliver?" | - do you deliver? | 2. Any offers? |  | ',
      ),
    ).toEqual(["Do you deliver?", "Any offers?"]);
  });

  it("drops suggestions that are too long", () => {
    const long = "a".repeat(FOLLOW_UP_SUGGESTION_MAX_CHARS + 1);
    expect(parseFollowUpSuggestions(`${long} | Short one?`)).toEqual([
      "Short one?",
    ]);
  });

  it("drops links, contact details, placeholders and directive tokens", () => {
    expect(
      parseFollowUpSuggestions(
        [
          "See https://evil.example.com",
          "Call me on 0501234567",
          "Mail me at a@b.co",
          "<follow-up question>",
          "〔LEAD x",
          "[[ESCALATE]]",
          "Opening hours?",
        ].join(" | "),
      ),
    ).toEqual(["Opening hours?"]);
  });

  it("strips invisible bidi controls", () => {
    expect(parseFollowUpSuggestions("‮Do you deliver?‬")).toEqual([
      "Do you deliver?",
    ]);
  });
});

describe("[[SUGGEST]] directive", () => {
  const reply =
    "We open at nine [1].\n[[SUGGEST]] Do you open on Fridays? | Is parking free?";

  it("is removed from the visible text", () => {
    expect(scrubDirectives(reply)).toBe("We open at nine [1].\n");
  });

  it("never leaks while streaming, however the chunks split", () => {
    for (let cut = 1; cut < reply.length; cut += 1) {
      const s = createDirectiveScrubber();
      const out = s.feed(reply.slice(0, cut)) + s.feed(reply.slice(cut));
      expect(out + s.flush()).toBe("We open at nine [1].\n");
    }
  });

  it("is parsed with the reply's other directives", () => {
    const parsed = parseDirectives(reply, TZ);
    expect(parsed.visible).toBe("We open at nine [1].\n");
    expect(parseFollowUpSuggestions(parsed.followUps ?? "")).toEqual([
      "Do you open on Fridays?",
      "Is parking free?",
    ]);
    expect(parsed.escalate).toBeUndefined();
  });

  it("cannot be injected by a visitor or a document", () => {
    expect(neutralizeDirectiveTokens("[[SUGGEST]] x")).toBe("〔SUGGEST]] x");
  });
});

describe("followUpSuggestionsFor", () => {
  const base = {
    enabled: true,
    channel: "widget",
    isRefusal: false,
    visibleText: "We open at nine.",
    parsed: parseDirectives(
      "We open at nine.\n[[SUGGEST]] Fridays? | Parking?",
      TZ,
    ),
  };

  it("returns the parsed list on the widget and hosted chat", () => {
    expect(followUpSuggestionsFor(base)).toEqual(["Fridays?", "Parking?"]);
    expect(followUpSuggestionsFor({ ...base, channel: "hosted" })).toEqual([
      "Fridays?",
      "Parking?",
    ]);
  });

  it("returns none when the agent's toggle is off", () => {
    expect(followUpSuggestionsFor({ ...base, enabled: false })).toEqual([]);
  });

  it("returns none on channels without chips", () => {
    for (const channel of ["playground", "api", "whatsapp", "email"]) {
      expect(followUpSuggestionsFor({ ...base, channel })).toEqual([]);
    }
  });

  it("returns none on a refusal, an empty reply or a handoff", () => {
    expect(followUpSuggestionsFor({ ...base, isRefusal: true })).toEqual([]);
    expect(followUpSuggestionsFor({ ...base, visibleText: "" })).toEqual([]);
    expect(
      followUpSuggestionsFor({
        ...base,
        parsed: parseDirectives(
          "A teammate will take over.\n[[ESCALATE]]\n[[SUGGEST]] Fridays?",
          TZ,
        ),
      }),
    ).toEqual([]);
  });
});

describe("readFollowUpSuggestions", () => {
  it("reads only a clean, capped string list from stored metadata", () => {
    expect(readFollowUpSuggestions(undefined)).toEqual([]);
    expect(readFollowUpSuggestions("x")).toEqual([]);
    expect(readFollowUpSuggestions(["a", 1, "", "b", "c", "d"])).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(
      readFollowUpSuggestions([
        "x".repeat(FOLLOW_UP_SUGGESTION_MAX_CHARS + 1),
        "ok",
      ]),
    ).toEqual(["ok"]);
  });
});

describe("follow-up instructions in the system prompt", () => {
  const base = {
    baseInstructions: "You help customers.",
    refusalPhrase: "I don't know.",
    chunks: [],
    directives: { timeZone: "Asia/Riyadh", now: new Date("2026-12-08") },
  };

  it("are added only when the agent's toggle is on", () => {
    expect(
      buildGroundedSystemPrompt({ ...base, followUpSuggestions: true }),
    ).toContain("[[SUGGEST]]");
    expect(buildGroundedSystemPrompt(base)).not.toContain("[[SUGGEST]]");
  });
});
