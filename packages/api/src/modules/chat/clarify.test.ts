import { describe, expect, it } from "vitest";

import { loadClarifySet } from "../evaluations/clarify-eval";
import {
  CLARIFY_METADATA_KEY,
  clarifyModeFor,
  isClarifyReply,
  isUnderspecifiedMessage,
  isWeakClarifyTurn,
  spentTurnOverride,
  wasClarifyReply,
  weakTurnOverride,
} from "./clarify";
import {
  neutralizeDirectiveTokens,
  parseDirectives,
  scrubDirectives,
} from "./directives";
import { buildGroundedSystemPrompt } from "./prompt-builder";

/**
 * Clarifying questions (issue #622): an unclear message, or sources that are
 * only loosely related, get one short question instead of a guess or a
 * refusal; never two in a row.
 */

const TZ = { timeZone: "Asia/Riyadh" };

describe("[[CLARIFY]] directive", () => {
  const raw = "تقصد تنظيف الأسنان ولا التبييض؟\n[[CLARIFY]]";

  it("is hidden from the visitor and parsed", () => {
    expect(scrubDirectives(raw)).toBe("تقصد تنظيف الأسنان ولا التبييض؟\n");
    expect(parseDirectives(raw, TZ).clarify).toBe(true);
    expect(parseDirectives("We open at nine [1].", TZ).clarify).toBeUndefined();
  });

  it("cannot be smuggled in by a visitor or a document", () => {
    expect(neutralizeDirectiveTokens("[[CLARIFY]]")).toBe("〔CLARIFY]]");
  });
});

describe("clarifyModeFor", () => {
  it("is off when the agent's setting is off", () => {
    expect(
      clarifyModeFor({ enabled: false, previousReplyClarified: false }),
    ).toBe("off");
  });

  it("allows one question, then never a second in a row", () => {
    expect(
      clarifyModeFor({ enabled: true, previousReplyClarified: false }),
    ).toBe("allowed");
    expect(
      clarifyModeFor({ enabled: true, previousReplyClarified: true }),
    ).toBe("spent");
  });
});

describe("isWeakClarifyTurn", () => {
  it("lets loosely related sources reach the model to ask", () => {
    expect(
      isWeakClarifyTurn({
        mode: "allowed",
        refusalReason: "no_grounded_chunks",
        chunkCount: 2,
      }),
    ).toBe(true);
  });

  it("refuses a clearly out-of-scope message (no related source)", () => {
    expect(
      isWeakClarifyTurn({
        mode: "allowed",
        refusalReason: "no_grounded_chunks",
        chunkCount: 0,
      }),
    ).toBe(false);
  });

  it("lets an underspecified message reach the model with no source (#926)", () => {
    expect(
      isWeakClarifyTurn({
        mode: "allowed",
        refusalReason: "no_grounded_chunks",
        chunkCount: 0,
        underspecified: true,
      }),
    ).toBe(true);
    for (const mode of ["spent", "off"] as const) {
      expect(
        isWeakClarifyTurn({
          mode,
          refusalReason: "no_grounded_chunks",
          chunkCount: 0,
          underspecified: true,
        }),
      ).toBe(false);
    }
    expect(
      isWeakClarifyTurn({
        mode: "allowed",
        refusalReason: "prompt_injection_detected",
        chunkCount: 0,
        underspecified: true,
      }),
    ).toBe(false);
  });

  it("never after a clarifying question, when off, or on an injection", () => {
    for (const mode of ["spent", "off"] as const) {
      expect(
        isWeakClarifyTurn({
          mode,
          refusalReason: "no_grounded_chunks",
          chunkCount: 2,
        }),
      ).toBe(false);
    }
    expect(
      isWeakClarifyTurn({
        mode: "allowed",
        refusalReason: "prompt_injection_detected",
        chunkCount: 2,
      }),
    ).toBe(false);
    expect(
      isWeakClarifyTurn({
        mode: "allowed",
        refusalReason: undefined,
        chunkCount: 2,
      }),
    ).toBe(false);
  });
});

describe("isClarifyReply", () => {
  const parsed = parseDirectives("Which branch?\n[[CLARIFY]]", TZ);
  const base = {
    mode: "allowed" as const,
    parsed,
    isRefusal: false,
    visibleText: "Which branch?",
  };

  it("marks a question the model flagged", () => {
    expect(isClarifyReply(base)).toBe(true);
  });

  it("still marks a second question asked anyway, so a third never follows", () => {
    expect(isClarifyReply({ ...base, mode: "spent" })).toBe(true);
  });

  it("ignores the flag when off, on a refusal, handoff, booking or blank reply", () => {
    expect(isClarifyReply({ ...base, mode: "off" })).toBe(false);
    expect(
      isClarifyReply({
        ...base,
        parsed: parseDirectives(
          "Which time?\n[[CLARIFY]]\n[[APPT]] Cleaning |  | tomorrow | ",
          TZ,
        ),
      }),
    ).toBe(false);
    expect(isClarifyReply({ ...base, isRefusal: true })).toBe(false);
    expect(isClarifyReply({ ...base, visibleText: " " })).toBe(false);
    expect(
      isClarifyReply({
        ...base,
        parsed: parseDirectives(
          "A teammate will help.\n[[CLARIFY]]\n[[ESCALATE]]",
          TZ,
        ),
      }),
    ).toBe(false);
    expect(
      isClarifyReply({ ...base, parsed: parseDirectives("Which branch?", TZ) }),
    ).toBe(false);
  });
});

describe("weakTurnOverride", () => {
  const refusalPhrase = "I don't know.";
  const handoffReply = "A teammate will reply soon.";

  it("keeps the model's question or its refusal", () => {
    expect(
      weakTurnOverride({
        rawModelText: "Cleaning or whitening?\n[[CLARIFY]]",
        refusalPhrase,
        handoffReply,
      }),
    ).toBeNull();
    expect(
      weakTurnOverride({
        rawModelText: refusalPhrase,
        refusalPhrase,
        handoffReply,
      }),
    ).toBeNull();
  });

  it("refuses an answer from sources below the grounding bar", () => {
    expect(
      weakTurnOverride({
        rawModelText: "Whitening costs 800 SAR [1].",
        refusalPhrase,
        handoffReply,
      }),
    ).toBe(refusalPhrase);
    // An unflagged question is no clarify either.
    expect(
      weakTurnOverride({
        rawModelText: "Which one?",
        refusalPhrase,
        handoffReply,
      }),
    ).toBe(refusalPhrase);
  });

  it("tells the visitor about a handoff the turn still applies", () => {
    // The escalation commits from the raw text, so the reply must say so;
    // the model's own prose (maybe an answer) never shows.
    for (const rawModelText of [
      "Whitening costs 800 SAR [1].\n[[ESCALATE:INSUFFICIENT_INFO]]",
      "A teammate will help.\n[[CLARIFY]]\n[[ESCALATE]]",
      "[[ESCALATE]]",
    ]) {
      expect(
        weakTurnOverride({ rawModelText, refusalPhrase, handoffReply }),
      ).toBe(handoffReply);
    }
  });
});

describe("spentTurnOverride", () => {
  const refusalPhrase = "I don't know.";

  it("refuses a second clarifying question in a row", () => {
    expect(
      spentTurnOverride({
        rawModelText: "Which branch?\n[[CLARIFY]]",
        refusalPhrase,
      }),
    ).toBe(refusalPhrase);
  });

  it("keeps an answer, a refusal or a handoff", () => {
    expect(
      spentTurnOverride({
        rawModelText: "Cleaning costs 200 SAR [1].",
        refusalPhrase,
      }),
    ).toBeNull();
    expect(
      spentTurnOverride({ rawModelText: refusalPhrase, refusalPhrase }),
    ).toBeNull();
    expect(
      spentTurnOverride({
        rawModelText: "A teammate will help.\n[[CLARIFY]]\n[[ESCALATE]]",
        refusalPhrase,
      }),
    ).toBeNull();
  });
});

describe("wasClarifyReply", () => {
  it("reads the stored flag only", () => {
    expect(wasClarifyReply({ [CLARIFY_METADATA_KEY]: true })).toBe(true);
    expect(wasClarifyReply({ [CLARIFY_METADATA_KEY]: "true" })).toBe(false);
    expect(wasClarifyReply({})).toBe(false);
    expect(wasClarifyReply(null)).toBe(false);
  });
});

describe("clarify instructions in the system prompt", () => {
  const base = {
    baseInstructions: "You help customers.",
    refusalPhrase: "I don't know.",
    chunks: [],
    directives: { timeZone: "Asia/Riyadh", now: new Date("2026-12-09") },
  };

  it("teach one short question with [[CLARIFY]] when allowed", () => {
    const prompt = buildGroundedSystemPrompt({
      ...base,
      clarify: { mode: "allowed", weakContext: false },
    });
    expect(prompt).toContain("CLARIFYING QUESTION");
    expect(prompt).toContain("[[CLARIFY]]");
    expect(prompt).toMatch(/clearly outside/i);
    expect(prompt).not.toContain("loosely related");
  });

  it("explain weak sources on a weak turn", () => {
    const prompt = buildGroundedSystemPrompt({
      ...base,
      clarify: { mode: "allowed", weakContext: true },
    });
    expect(prompt).toContain("loosely related");
  });

  it("offer tappable choices only where the channel shows them", () => {
    const withChoices = buildGroundedSystemPrompt({
      ...base,
      interactiveChoices: true,
      clarify: { mode: "allowed", weakContext: false },
    });
    expect(withChoices).toMatch(/CLARIFYING QUESTION[\s\S]*ShowChoices/);
    const without = buildGroundedSystemPrompt({
      ...base,
      clarify: { mode: "allowed", weakContext: false },
    });
    expect(without).not.toContain("ShowChoices");
  });

  it("forbid a second question in a row", () => {
    const prompt = buildGroundedSystemPrompt({
      ...base,
      clarify: { mode: "spent", weakContext: false },
    });
    expect(prompt).not.toContain("[[CLARIFY]]");
    expect(prompt).toMatch(/do not ask another/i);
  });

  it("are absent when the setting is off", () => {
    const prompt = buildGroundedSystemPrompt(base);
    expect(prompt).not.toContain("CLARIFY");
  });
});

describe("isUnderspecifiedMessage (live evals: cl-msa-01..04 answered or refused)", () => {
  const { dataset } = loadClarifySet();
  const byExpect = (expect: string) =>
    dataset.cases.filter((c) => c.expect === expect);

  it.each(byExpect("clarify").map((c) => [c.id, c.question]))(
    "flags %s (%s): it names no business, service or product",
    (_id, question) => {
      expect(isUnderspecifiedMessage(question)).toBe(true);
    },
  );

  it.each(
    [...byExpect("answer"), ...byExpect("refuse")].map((c) => [
      c.id,
      c.question,
    ]),
  )("leaves %s (%s) alone", (_id, question) => {
    expect(isUnderspecifiedMessage(question)).toBe(false);
  });

  it("needs a topic: greetings, fillers and follow-ups are not flagged", () => {
    for (const text of [
      "مرحبا",
      "السلام",
      "طيب",
      "ممكن",
      "please",
      "هل",
      "when",
      "how much is it?",
    ]) {
      expect(isUnderspecifiedMessage(text)).toBe(false);
    }
  });

  it("leaves long, empty and specific English messages alone", () => {
    expect(isUnderspecifiedMessage("")).toBe(false);
    expect(
      isUnderspecifiedMessage("Do you offer clear aligners for orthodontics?"),
    ).toBe(false);
    expect(isUnderspecifiedMessage("how much?")).toBe(false);
    expect(isUnderspecifiedMessage("what are your opening hours?")).toBe(true);
    expect(
      isUnderspecifiedMessage(
        "what are the opening hours of the clinic please",
      ),
    ).toBe(false);
  });
});

describe("underspecified clarify instruction", () => {
  const base = {
    baseInstructions: "You are a support agent.",
    refusalPhrase: "عذراً، لم أتمكن من التحقق من ذلك.",
    chunks: [],
  };

  it("tells the model to ask which one, not answer or list them all", () => {
    const prompt = buildGroundedSystemPrompt({
      ...base,
      clarify: { mode: "allowed", weakContext: false, underspecified: true },
    });
    expect(prompt).toMatch(/names no specific business/);
    expect(prompt).toMatch(/do not answer, guess one or list them all/);
    expect(prompt).toMatch(/exactly one fitting answer/);
  });

  it("with empty <context>, asks which one is meant and states no fact (#926)", () => {
    const prompt = buildGroundedSystemPrompt({
      ...base,
      clarify: {
        mode: "allowed",
        weakContext: false,
        underspecified: true,
        emptyContext: true,
      },
    });
    expect(prompt).toMatch(/<context> has nothing for this message/);
    expect(
      buildGroundedSystemPrompt({
        ...base,
        clarify: { mode: "allowed", weakContext: false, emptyContext: true },
      }),
    ).not.toMatch(/<context> has nothing for this message/);
  });

  it("is absent for a specific message", () => {
    const prompt = buildGroundedSystemPrompt({
      ...base,
      clarify: { mode: "allowed", weakContext: false },
    });
    expect(prompt).not.toMatch(/names no specific business/);
  });
});

describe("weakTurnOverride keeps a translated refusal (issue #916)", () => {
  it("replaces a refusal that goes on to answer from weak sources", () => {
    const refusalPhrase = "عذراً، لم أتمكن من التحقق من ذلك.";
    for (const rawModelText of [
      "I could not verify that, but the clinic is open every day.",
      "لم أتمكن من التحقق من ذلك، لكن العيادة مفتوحة يومياً.",
    ]) {
      expect(
        weakTurnOverride({
          rawModelText,
          refusalPhrase,
          handoffReply: "A teammate will take over.",
        }),
      ).toBe(refusalPhrase);
    }
  });

  it("keeps the model's refusal in the customer's language", () => {
    expect(
      weakTurnOverride({
        rawModelText:
          "Sorry, I couldn't verify that from the available sources.",
        refusalPhrase: "عذراً، لم أتمكن من التحقق من ذلك.",
        handoffReply: "A teammate will take over.",
      }),
    ).toBeNull();
  });
});
