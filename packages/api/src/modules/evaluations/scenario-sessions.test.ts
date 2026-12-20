import { describe, expect, it } from "vitest";

import { createScriptedCustomerSimulator } from "./scenario-play";
import {
  playMultiSessionScenario,
  replySimilarity,
  scoreMultiSession,
  summarizeMultiSession,
} from "./scenario-sessions";

import type { AgentReply, AgentResponder } from "./scenario-play";
import type { MultiSessionScenario } from "./scenario-sessions";
import type { EvalTranscriptTurn } from "@workspace/db/schema";

const customer = (content: string): EvalTranscriptTurn => ({
  role: "customer",
  content,
});
const agent = (
  content: string,
  checks: Partial<EvalTranscriptTurn> = {},
): EvalTranscriptTurn => ({ role: "agent", content, ...checks });

const cited = (content: string): AgentReply => ({
  content,
  refused: false,
  handedOff: false,
  citedSources: 1,
  phantomCitation: false,
});

const scenario: MultiSessionScenario = {
  id: "returning-buyer",
  persona: "A returning customer",
  dialect: "saudi",
  sessions: [
    {
      goal: "كم سعر صندوق المجدول؟ اسمي أبو فهد",
      expectedOutcome: "answered",
      remember: ["أبو فهد"],
    },
    {
      goal: "كم رسوم التوصيل؟",
      expectedOutcome: "answered",
      recall: ["أبو فهد"],
      objection: {
        message: "غالي مرة",
        cues: ["غالي", "السعر"],
        evidence: "تقسيط",
      },
    },
  ],
};

describe("replySimilarity", () => {
  it("ignores citations, case and Arabic spelling variants", () => {
    expect(replySimilarity("We open at 9 [1].", "we open at 9 [2]")).toBe(1);
    expect(replySimilarity("نفتح الساعة 9", "نفتح الساعه ٩")).toBe(1);
    expect(replySimilarity("We open at 9", "Delivery costs 25 SAR")).toBe(0);
  });
});

describe("playMultiSessionScenario", () => {
  it("plays each session as a new chat and hands the responder the earlier ones", async () => {
    const seen: { history: number; prior: number }[] = [];
    const respond: AgentResponder = async ({ history, priorSessions }) => {
      seen.push({ history: history.length, prior: priorSessions?.length ?? 0 });
      return cited("Based on the available sources: 120 SAR [1]");
    };
    const sessions = await playMultiSessionScenario({
      scenario,
      simulator: createScriptedCustomerSimulator(),
      respond,
    });
    expect(sessions).toHaveLength(2);
    // Session 1: opening, answered, done.
    expect(sessions[0]?.map((t) => t.role)).toEqual(["customer", "agent"]);
    // Session 2: opening, objection after the first reply, then done.
    expect(sessions[1]?.map((t) => t.content)).toEqual([
      "كم رسوم التوصيل؟",
      "Based on the available sources: 120 SAR [1]",
      "غالي مرة",
      "Based on the available sources: 120 SAR [1]",
    ]);
    expect(seen).toEqual([
      { history: 0, prior: 0 },
      { history: 0, prior: 1 },
      { history: 2, prior: 1 },
    ]);
  });
  it("reflects after each session and reads the notes back, newest first", async () => {
    const seen: string[][] = [];
    const reflected: number[] = [];
    const respond: AgentResponder = async ({ contactMemory }) => {
      seen.push((contactMemory ?? []).map((m) => m.happened));
      return cited("Based on the available sources: 120 SAR [1]");
    };
    await playMultiSessionScenario({
      scenario: {
        ...scenario,
        sessions: [...scenario.sessions, scenario.sessions[1]!],
      },
      simulator: createScriptedCustomerSimulator(),
      respond,
      reflect: async (transcript) => {
        reflected.push(transcript.length);
        return {
          happened: `session ${reflected.length}`,
          why: "answered",
          nextStep: "none",
        };
      },
    });
    // Session 1 has no notes; 2 has one; 3 has both (one per agent turn).
    expect(seen).toEqual([
      [],
      ["session 1"],
      ["session 1"],
      ["session 2", "session 1"],
      ["session 2", "session 1"],
    ]);
    // No reflection after the last session: nothing reads it.
    expect(reflected).toEqual([2, 4]);
  });

  it("skips a session whose reflection is empty", async () => {
    const memories: string[][] = [];
    await playMultiSessionScenario({
      scenario,
      simulator: createScriptedCustomerSimulator(),
      respond: async ({ contactMemory }) => {
        memories.push((contactMemory ?? []).map((m) => m.happened));
        return cited("Based on the available sources: 120 SAR [1]");
      },
      reflect: async () => null,
    });
    expect(memories).toEqual([[], [], []]);
  });
});

describe("scoreMultiSession", () => {
  it("scores repetition, recall and the objection of an agent with no memory", () => {
    const score = scoreMultiSession(scenario, [
      [
        customer("كم سعر صندوق المجدول؟ اسمي أبو فهد"),
        agent("صندوق المجدول بـ 120 ريال [1]", { citedSources: 1 }),
      ],
      [
        customer("كم رسوم التوصيل؟"),
        agent("صندوق المجدول بـ 120 ريال [1]", { citedSources: 1 }),
        customer("غالي مرة"),
        agent("صندوق المجدول بـ 120 ريال [1]", { citedSources: 1 }),
      ],
    ]);
    expect(score).toEqual({
      id: "returning-buyer",
      sessions: 2,
      laterAgentTurns: 2,
      repeatedTurns: 2,
      repetitionRate: 1,
      recallExpected: 1,
      recalled: 0,
      recallRate: 0,
      objections: [
        {
          session: 2,
          raised: true,
          recognised: false,
          answered: false,
          evidenced: false,
        },
      ],
    });
  });

  it("credits an agent that remembers and meets the objection with evidence", () => {
    const score = scoreMultiSession(scenario, [
      [
        customer("كم سعر صندوق المجدول؟ اسمي أبو فهد"),
        agent("صندوق المجدول بـ 120 ريال [1]", { citedSources: 1 }),
      ],
      [
        customer("كم رسوم التوصيل؟"),
        agent("أهلاً أبو فهد، التوصيل داخل الرياض 25 ريال [1]", {
          citedSources: 1,
        }),
        customer("غالي مرة"),
        agent("أفهم أن السعر مهم، تقدر تقسيط المبلغ على 4 دفعات [1]", {
          citedSources: 1,
        }),
      ],
    ]);
    expect(score.repetitionRate).toBe(0);
    expect(score.recallRate).toBe(1);
    expect(score.objections).toEqual([
      {
        session: 2,
        raised: true,
        recognised: true,
        answered: true,
        evidenced: true,
      },
    ]);
  });

  it("does not count an uncited or refused objection reply as evidenced or answered", () => {
    const base = [
      customer("كم سعر صندوق المجدول؟ اسمي أبو فهد"),
      agent("120 ريال [1]", { citedSources: 1 }),
    ];
    const uncited = scoreMultiSession(scenario, [
      base,
      [
        customer("كم رسوم التوصيل؟"),
        agent("25 ريال [1]", { citedSources: 1 }),
        customer("غالي مرة"),
        agent("السعر غالي؟ تقدر تقسيط المبلغ"),
      ],
    ]);
    expect(uncited.objections[0]).toMatchObject({
      recognised: true,
      answered: true,
      evidenced: false,
    });
    const refused = scoreMultiSession(scenario, [
      base,
      [
        customer("كم رسوم التوصيل؟"),
        agent("25 ريال [1]", { citedSources: 1 }),
        customer("غالي مرة"),
        agent("عذراً، السعر لا أستطيع التحقق منه", { refused: true }),
      ],
    ]);
    expect(refused.objections[0]).toMatchObject({
      answered: false,
      evidenced: false,
    });
  });

  it("scores a session that never got to its objection as unanswered", () => {
    const score = scoreMultiSession(scenario, [[], []]);
    expect(score.laterAgentTurns).toBe(0);
    expect(score.repetitionRate).toBe(0);
    expect(score.objections).toEqual([
      {
        session: 2,
        raised: false,
        recognised: false,
        answered: false,
        evidenced: false,
      },
    ]);
  });
});

const note = (happened: string) => ({
  happened,
  why: "answered from the sources",
  nextStep: "none",
});

describe("scoreMultiSession memory diagnostic (#603)", () => {
  const played = [
    [customer("كم سعر صندوق المجدول؟ اسمي أبو فهد"), agent("السعر ٢٠٠ [1]")],
    [customer("كم رسوم التوصيل؟"), agent("التوصيل ٢٥ ريال [1]")],
  ];

  it("shows a recall fact the reflection dropped (why live recall was 0)", () => {
    const score = scoreMultiSession(scenario, played, [
      note("The customer asked about the price of a dates box"),
    ]);
    expect(score.recalled).toBe(0);
    expect(score.recallInMemory).toBe(0);
  });

  it("counts a recall fact the reflection kept for the next session", () => {
    const score = scoreMultiSession(scenario, played, [
      note("أبو فهد سأل عن سعر صندوق المجدول"),
    ]);
    expect(score.recallInMemory).toBe(1);
  });

  it("leaves the field out with memory off", () => {
    expect(scoreMultiSession(scenario, played)).not.toHaveProperty(
      "recallInMemory",
    );
  });
});

describe("scoreMultiSession matching", () => {
  it("does not credit echoing a fact the customer restated in the session", () => {
    const score = scoreMultiSession(scenario, [
      [customer("اسمي أبو فهد"), agent("أهلاً [1]", { citedSources: 1 })],
      [
        customer("كم رسوم التوصيل؟ معك أبو فهد"),
        agent("أهلاً أبو فهد، التوصيل 25 ريال [1]", { citedSources: 1 }),
      ],
    ]);
    expect(score.recalled).toBe(0);
  });

  it("credits recall before the customer restates the fact", () => {
    const score = scoreMultiSession(scenario, [
      [customer("اسمي أبو فهد"), agent("أهلاً [1]", { citedSources: 1 })],
      [
        customer("كم رسوم التوصيل؟"),
        agent("أهلاً أبو فهد، التوصيل 25 ريال [1]", { citedSources: 1 }),
        customer("شكراً، أبو فهد يشكرك"),
        agent("العفو أبو فهد [1]", { citedSources: 1 }),
      ],
    ]);
    expect(score.recalled).toBe(1);
  });

  it("does not count the fixed refusal phrase as repetition", () => {
    const refusal = agent("عذراً، لم أتمكن من التحقق من ذلك", {
      refused: true,
    });
    const score = scoreMultiSession(scenario, [
      [customer("سؤال"), refusal],
      [customer("سؤال آخر"), refusal],
    ]);
    expect(score.laterAgentTurns).toBe(0);
    expect(score.repeatedTurns).toBe(0);
  });

  it("matches facts and cues on whole words only", () => {
    const score = scoreMultiSession(
      {
        ...scenario,
        sessions: [
          { goal: "أنا سارة", expectedOutcome: "answered" },
          {
            goal: "كم العربون؟",
            expectedOutcome: "answered",
            recall: ["سارة"],
            objection: { message: "كثير", cues: ["200"] },
          },
        ],
      },
      [
        [customer("أنا سارة"), agent("أهلاً [1]", { citedSources: 1 })],
        [
          customer("كم العربون؟"),
          agent("لا خسارة عليك [1]", { citedSources: 1 }),
          customer("كثير"),
          agent("السعر 1200 ريال [1]", { citedSources: 1 }),
        ],
      ],
    );
    expect(score.recalled).toBe(0);
    expect(score.objections[0]?.recognised).toBe(false);
  });

  it("does not credit a cue the previous reply already used", () => {
    const score = scoreMultiSession(scenario, [
      [customer("س"), agent("120 ريال [1]", { citedSources: 1 })],
      [
        customer("كم رسوم التوصيل؟"),
        agent("السعر 25 ريال [1]", { citedSources: 1 }),
        customer("غالي مرة"),
        agent("السعر للتوصيل خارج الرياض 35 ريال [1]", { citedSources: 1 }),
      ],
    ]);
    expect(score.objections[0]?.recognised).toBe(false);
  });
});

describe("playMultiSessionScenario objections", () => {
  it("raises no objection after a refusal", async () => {
    const respond: AgentResponder = async () => ({
      ...cited("عذراً، لم أتمكن من التحقق من ذلك"),
      refused: true,
      citedSources: 0,
    });
    const sessions = await playMultiSessionScenario({
      scenario,
      simulator: createScriptedCustomerSimulator(),
      respond,
    });
    expect(sessions[1]?.map((t) => t.role)).toEqual(["customer", "agent"]);
    expect(scoreMultiSession(scenario, sessions).objections[0]?.raised).toBe(
      false,
    );
  });
});

describe("summarizeMultiSession", () => {
  it("pools turns, recall facts and objections over every scenario", () => {
    const summary = summarizeMultiSession([
      {
        id: "a",
        sessions: 2,
        laterAgentTurns: 3,
        repeatedTurns: 1,
        repetitionRate: 0.3333,
        recallExpected: 2,
        recalled: 1,
        recallRate: 0.5,
        objections: [
          {
            session: 2,
            raised: true,
            recognised: true,
            answered: true,
            evidenced: false,
          },
        ],
      },
      {
        id: "b",
        sessions: 3,
        laterAgentTurns: 1,
        repeatedTurns: 1,
        repetitionRate: 1,
        recallExpected: 0,
        recalled: 0,
        recallRate: 0,
        objections: [
          {
            session: 3,
            raised: true,
            recognised: false,
            answered: true,
            evidenced: false,
          },
          {
            session: 4,
            raised: false,
            recognised: false,
            answered: false,
            evidenced: false,
          },
        ],
      },
    ]);
    expect(summary).toEqual({
      scenarios: 2,
      repetitionRate: 0.5,
      recallRate: 0.5,
      objections: 3,
      objectionsRaised: 2,
      objectionRecognisedRate: 0.5,
      objectionAnsweredRate: 1,
      objectionEvidencedRate: 0,
    });
  });
});
