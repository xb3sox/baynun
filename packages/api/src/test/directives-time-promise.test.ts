/**
 * Issue #208: prose that promises a booked/confirmed time never reaches the
 * visitor, with or without an [[APPT]] directive. Pure: the rule on an
 * Arabic + English eval set, the reply resolver, the stream gate, and its
 * time-to-first-token cost on a fake model and a fake clock.
 */
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getTranslation } from "@workspace/i18n/server";

import { createReplyResolver } from "../modules/chat/directive-actions";
import {
  completeSentencesLength,
  promisesBookedSlot,
} from "../modules/chat/directives";
import {
  createDirectiveStreamTransform,
  createVercelModelGateway,
  estimateTokens,
} from "../modules/chat/model-gateway";

/** Replies that promise a booked or confirmed slot: must be caught. */
const PROMISES = {
  en: [
    "Your appointment is booked for tomorrow at 5pm.",
    "You're booked for Sunday at 4:30 PM!",
    "I've booked you in for 10am on Monday.",
    "Great, I have scheduled your cleaning for 2026-12-03 at 16:00.",
    "Done! Your appointment is confirmed for Thursday at 3 p.m.",
    "See you tomorrow at 9!",
    "See you on Tuesday at 11am.",
    "We'll see you this Saturday at noon.",
    "Your booking has been confirmed for the 5th at 2pm.",
    "Perfect, you’re all set for tomorrow morning.",
    "We have reserved 6pm tonight for you.",
    "Your slot is locked in for Wednesday at 1pm.",
    "It's confirmed: Friday at 10:00.",
    "We're expecting you tomorrow at 4pm.",
    // PR #393 review: noun and verb apart, bare "Booked!", courtesy clauses.
    "Your appointment on Sunday at 5pm is confirmed.",
    "Your booking for tomorrow at 4pm is confirmed.",
    "See you Sunday at 5pm!",
    "All set for Sunday at 5pm.",
    "Booked! Sunday at 5pm.",
    "Your appointment is scheduled for 3 May.",
    "I have booked you for tomorrow at 5pm if that works for you.",
    "Your appointment has been booked for Sunday at 5pm, until then take care.",
    "Your appointment is booked for Sunday 5pm and the doctor is available then.",
    "We have booked you with Dr. Ali for tomorrow at 5pm.",
    // PR #457 review: commitment and time on different lines (markdown).
    "Your appointment is confirmed:\n- Date: Sunday\n- Time: 5pm",
    "Your appointment is booked for\nSunday at 5pm.",
    "✅ Booked!\nSunday, 5pm",
    "Your appointment is confirmed.\n\n**Date:** Sunday\n**Time:** 5pm",
    "Your appointment is confirmed! 🎉\n- Sunday at 5pm\n\nAnything else?",
    "Your appointment is confirmed:\n- Sunday at 5pm\nAnything else?",
    "Sunday at 5pm:\nBooked.",
  ],
  ar: [
    "تم حجز موعدك يوم الأحد الساعة ٤ العصر.",
    "تم تأكيد موعدك بكرة الساعة ٥.",
    "حجزت لك موعد بكرة الساعة ١٠ الصبح.",
    "حجزنا لك يوم الخميس الساعة ٣ م.",
    "موعدك مؤكد يوم الاثنين الساعة ٩ صباحاً.",
    "موعدك صار مؤكد بكرة العصر.",
    "نشوفك بكرة الساعة ٤!",
    "بانتظارك يوم السبت الساعة ١١ ص.",
    "تم تثبيت الحجز الساعة 16:00 يوم الأربعاء.",
    "أكدت لك الموعد اليوم الساعة ٧ مساءً.",
    "ننتظرك غداً الساعة ٢ الظهر.",
    "محجوز لك يوم الجمعة الساعة ٥.",
    "تم الحجز لبكرة الساعة ٦ المغرب.",
    "في انتظارك الليلة الساعة ٨.",
    "موعدك يوم الأحد الساعة ٥ مؤكد.",
    "حجزت لك بكرة الساعة ٥ إذا يناسبك.",
    "تم تأكيد موعدك:\nالأحد الساعة ٥",
    "تم حجز موعدك ✅\n- اليوم: الأحد\n- الساعة: ٥ م",
    "موعدك مؤكد.\n\n**اليوم:** الأحد\n**الساعة:** ٥ العصر",
    "حجزنا لك موعدك في\nيوم الأحد الساعة ٥.",
  ],
} as const;

/** Ordinary replies (hours, offers, requests, questions): must pass. */
const SAFE = {
  en: [
    "We are open Sunday to Thursday from 9am to 5pm.",
    "Your appointment request is received. The team will confirm the time with you.",
    "Would you like to book for tomorrow at 5pm?",
    "Shall I request Sunday at 4pm for you?",
    "Appointments can be booked for any weekday morning.",
    "Your request for tomorrow at 5pm is pending until the team confirms it.",
    "Your appointment is not confirmed yet; the team will confirm the time.",
    "A cleaning takes about 45 minutes.",
    "We have slots available tomorrow afternoon.",
    "Our team will confirm the time with you by phone.",
    "Thanks, Sara! What time suits you?",
    "Your booking is confirmed.",
    "Teeth whitening costs 500 SAR.",
    "Once the team confirms, we will see you on Sunday at 4pm.",
    "We will see you on Sunday at 4pm once the team confirms it.",
    "If Sunday at 5pm suits you, I can have it booked for you.",
    "Dr. Ali works on Sunday at 5pm.",
    "Confirmed! What else can I help with?",
    "Your appointment may be booked for Sunday at 5pm by the team.",
    "Our hours:\n- Sunday to Thursday: 9am to 5pm\n- Friday: closed\n\nWhat time suits you?",
    "Your appointment request is received:\n- Service: cleaning\n- Time: tomorrow at 5pm\n\nThe team will confirm the time with you.",
    "Thanks, Sara!\nWould you like Sunday at 5pm or Monday at 4pm?",
  ],
  ar: [
    "ساعات العمل من الأحد إلى الخميس من ٩ الصبح إلى ٥ العصر.",
    "استلمنا طلب موعدك، وبيأكد لك الفريق الوقت.",
    "هل تبي أحجز لك بكرة الساعة ٥؟",
    "سيتم تأكيد موعدك يوم الأحد الساعة ٤ من الفريق.",
    "طلبك لموعد بكرة الساعة ٥ وصل للفريق.",
    "الفريق بيأكد لك الوقت قريب.",
    "التنظيف ياخذ تقريباً ٤٥ دقيقة.",
    "عندنا مواعيد متاحة بكرة العصر.",
    "إذا يناسبك، نقدر نحجز لك الساعة ٤.",
    "لم يتم تأكيد الموعد بعد.",
    "تبييض الأسنان بـ ٥٠٠ ريال.",
    "تم استلام رسالتك، شكراً لك.",
    "متى يناسبك الموعد؟",
    "الموعد غير مؤكد حتى يتواصل معك الفريق يوم الأحد.",
    "ساعات العمل:\n- من الأحد إلى الخميس: ٩ الصبح إلى ٥ العصر\n- الجمعة: مغلق",
    "استلمنا طلب موعدك:\n- الخدمة: تنظيف\n- الوقت: بكرة الساعة ٥\n\nالفريق بيأكد لك الوقت.",
  ],
} as const;

describe("Issue #208: time-promise rule, Arabic + English eval set", () => {
  it.each([...PROMISES.en, ...PROMISES.ar])("promise: %s", (text) => {
    expect(promisesBookedSlot(text)).toBe(true);
  });

  it.each([...SAFE.en, ...SAFE.ar])("safe: %s", (text) => {
    expect(promisesBookedSlot(text)).toBe(false);
  });

  it("scores 100% recall and precision per language on the eval set", () => {
    for (const lang of ["en", "ar"] as const) {
      const caught = PROMISES[lang].filter(promisesBookedSlot).length;
      const flagged = SAFE[lang].filter(promisesBookedSlot).length;
      expect({ lang, recall: caught / PROMISES[lang].length }).toEqual({
        lang,
        recall: 1,
      });
      expect({ lang, falsePositives: flagged }).toEqual({
        lang,
        falsePositives: 0,
      });
    }
  });

  it("finds a promise inside a longer reply, sentence by sentence", () => {
    expect(
      promisesBookedSlot(
        "Thanks Sara. Your appointment is booked for tomorrow at 5pm. Anything else?",
      ),
    ).toBe(true);
    // Commitment and time in different sentences: not one promise.
    expect(
      promisesBookedSlot("Your booking is confirmed. We open at 9am."),
    ).toBe(false);
  });

  it("the shipped corrections never trip the rule themselves", async () => {
    for (const locale of ["en", "ar"]) {
      const { t } = await getTranslation({ locale, ns: "common" });
      const time = t("directiveAck.unconfirmedTime");
      expect(time).not.toBe("directiveAck.unconfirmedTime");
      expect(promisesBookedSlot(time)).toBe(false);
      expect(promisesBookedSlot(t("directiveAck.appointment"))).toBe(false);
    }
  });

  it("complete sentences end at . ! ? ؟ … before the next one, or a line break", () => {
    expect(completeSentencesLength("Hi. We open")).toBe(3);
    expect(completeSentencesLength("Hi.\nWe")).toBe(4);
    expect(completeSentencesLength("مرحبا؟ نعم")).toBe(6);
    expect(completeSentencesLength("At 4.30")).toBe(0);
    expect(completeSentencesLength("Done.")).toBe(0);
    // No break after an abbreviation or a bare "Booked!".
    expect(completeSentencesLength("See Dr. Ali")).toBe(0);
    expect(completeSentencesLength("Booked! Sunday")).toBe(0);
    expect(completeSentencesLength("Booked! Sunday at 5pm. Hi")).toBe(22);
    // Same line: the end counts once the next sentence starts.
    expect(completeSentencesLength("Hi. ")).toBe(0);
    expect(completeSentencesLength("Hi! 🙂 We")).toBe(3);
  });

  it("a line break ends a sentence only on a complete line (PR #457 review)", () => {
    expect(completeSentencesLength("Hi! 🙂\nWe")).toBe("Hi! 🙂\n".length);
    // Mid-sentence: on into the next line; a blank line ends it.
    expect(completeSentencesLength("It is booked for\nSunday")).toBe(0);
    expect(completeSentencesLength("- Friday: closed\n\nWhat")).toBe(18);
    // After ":" or a commitment without its time: on past blank lines too.
    expect(completeSentencesLength("Our hours:\n\n- Sunday")).toBe(0);
    expect(completeSentencesLength("Your booking is confirmed.\n\nSun")).toBe(
      0,
    );
    expect(completeSentencesLength("✅ Booked!\nSunday")).toBe(0);
    expect(completeSentencesLength("Booked:\n🎉\n\nSunday")).toBe(0);
    expect(completeSentencesLength("Hi.\n---\nWe")).toBe("Hi.\n---\n".length);
    expect(completeSentencesLength("Booked:\n- Sunday 5pm.\nHi")).toBe(
      "Booked:\n- Sunday 5pm.\n".length,
    );
  });
});

const ACKS = {
  lead: "LEAD-ACK",
  appointment: "APPT-ACK",
  escalate: "ESC-ACK",
  generic: "GENERIC-ACK",
  unconfirmedTime: "TIME-ACK",
};
const resolveReply = createReplyResolver({
  acknowledgements: ACKS,
  visitorText: "I'm Sara, 0551112222, cleaning tomorrow",
  channel: "widget",
});

const USAGE = { inputTokens: 10, outputTokens: 5 };
const end = [
  { type: "finish-step", finishReason: "stop", usage: USAGE },
  { type: "finish", finishReason: "stop", totalUsage: USAGE },
];
const textPart = (id: string, ...texts: string[]) => [
  { type: "text-start", id },
  ...texts.map((text) => ({ type: "text-delta", id, text })),
  { type: "text-end", id },
];

/** Runs model parts through the stream transform (resolver attached). */
async function streamThrough(
  parts: Array<Record<string, unknown>>,
  holdUntilEnd = false,
) {
  let visible = "";
  const transform = createDirectiveStreamTransform(() => {}, {
    resolveReply,
    holdUntilEnd,
    onVisibleText: (text) => {
      visible = text;
    },
  })({ tools: {}, stopStream: () => {} } as never);
  const out = new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  }).pipeThrough(transform as never);
  const deltas: string[] = [];
  for await (const part of out as AsyncIterable<{
    type: string;
    text?: string;
  }>) {
    if (part.type === "text-delta") deltas.push(part.text ?? "");
  }
  return { deltas, text: deltas.join(""), stored: visible.trim() };
}

describe("Issue #208: replies are checked before release", () => {
  it("resolver: a promise without a directive gets the correction, held or streamed", () => {
    expect(resolveReply("Booked for tomorrow at 5pm!", false)).toBe("TIME-ACK");
    expect(resolveReply("Sure. See you on Sunday at 4pm.", true)).toBe(
      "TIME-ACK",
    );
    expect(resolveReply("نشوفك بكرة الساعة ٤!\n[[ESCALATE]]", false)).toBe(
      "TIME-ACK ESC-ACK",
    );
    // An appointment request keeps its own acknowledgement.
    expect(
      resolveReply(
        "Booked for tomorrow at 5pm!\n[[APPT]] cleaning | | x",
        true,
      ),
    ).toBe("APPT-ACK");
    expect(resolveReply("We open at 9am.", true)).toBeNull();
    // PR #457 review: a promise over lines, as the final check sees it.
    expect(resolveReply("✅ Booked!\nSunday, 5pm", false)).toBe("TIME-ACK");
  });

  it("unheld turn, no directive: the promise sentence never streams; the correction follows the released ones", async () => {
    const run = await streamThrough([
      ...textPart(
        "a",
        "Thanks Sara! Your appoint",
        "ment is booked for tom",
        "orrow at 5pm. See you",
        " soon.",
      ),
      ...end,
    ]);
    expect(run.text).toBe("Thanks Sara!\n\nTIME-ACK");
    expect(run.stored).toBe(run.text);
    expect(run.text).not.toContain("5pm");
  });

  it("unheld turn: a promise in the first sentence is replaced outright (Arabic)", async () => {
    const run = await streamThrough([
      ...textPart("a", "تم حجز موعدك ", "بكرة الساعة ٥", ". نشوفك!"),
      ...end,
    ]);
    expect(run.text).toBe("TIME-ACK");
    expect(run.stored).toBe("TIME-ACK");
  });

  it("unheld turn: a promise set out over lines never streams (PR #457 review)", async () => {
    const run = await streamThrough([
      ...textPart(
        "a",
        "Thanks Sara!\nYour appointment is confirmed:\n",
        "- Date: Sunday\n",
        "- Time: 5pm\n\nAnything else?",
      ),
      ...end,
    ]);
    expect(run.text).toBe("Thanks Sara!\n\nTIME-ACK");
    expect(run.stored).toBe(run.text.trim());
    const arabic = await streamThrough([
      ...textPart("a", "تم تأكيد موعدك:\n", "الأحد الساعة ٥"),
      ...end,
    ]);
    expect(arabic.text).toBe("TIME-ACK");
  });

  it("the last sentence (no trailing space) is checked at the end of the step", async () => {
    const promise = await streamThrough([
      ...textPart("a", "Sure. ", "See you at 4pm."),
      ...end,
    ]);
    expect(promise.text).toBe("Sure.\n\nTIME-ACK");
    const safe = await streamThrough([
      ...textPart("a", "Sure. ", "We open at 9am."),
      ...end,
    ]);
    expect(safe.text).toBe("Sure. We open at 9am.");
    expect(safe.stored).toBe(safe.text);
  });

  it("held turn: the whole reply is replaced", async () => {
    const run = await streamThrough(
      [...textPart("a", "You're booked for ", "Sunday at 4:30 PM!"), ...end],
      true,
    );
    expect(run.text).toBe("TIME-ACK");
  });

  it("issue #45: steps split by tool calls stay separate paragraphs", async () => {
    const toolStep = [
      ...textPart("a", "Let me check that."),
      { type: "finish-step", finishReason: "tool-calls", usage: USAGE },
    ];
    const reply = textPart("b", "Your order ships Monday.");
    const expected = "Let me check that.\n\nYour order ships Monday.";
    const streamed = await streamThrough([...toolStep, ...reply, ...end]);
    expect(streamed.text).toBe(expected);
    expect(streamed.stored).toBe(expected);
    const held = await streamThrough([...toolStep, ...reply, ...end], true);
    expect(held.text).toBe(expected);
    // A blank first step adds no leading blank line.
    const blank = await streamThrough([
      ...textPart("a", " "),
      { type: "finish-step", finishReason: "tool-calls", usage: USAGE },
      ...reply,
      ...end,
    ]);
    expect(blank.text.trim()).toBe("Your order ships Monday.");
    expect(blank.text.startsWith("\n")).toBe(false);
  });

  it("an aborted stream releases only complete, checked text", async () => {
    const run = await streamThrough([
      { type: "text-start", id: "a" },
      { type: "text-delta", id: "a", text: "Hi. See you tomorrow at 5pm" },
    ]);
    expect(run.text).toBe("Hi.");
  });

  /*
   * Time-to-first-token cost: on an unheld turn the first visible text now
   * waits for the end of the first sentence. Measured on the safe replies
   * of the eval set (the ones that stream): the first release comes after
   * the whole first sentence instead of its first token. Production traces
   * carry both numbers (`ttftMs` for the visitor, `modelTtftMs` for the
   * model) on the model.generate span.
   */
  it("first-release delay: the first sentence, median under 20 tokens on the eval set", () => {
    const delays = [...SAFE.en, ...SAFE.ar]
      .map((reply) => {
        const cut = completeSentencesLength(`${reply} `);
        return estimateTokens(reply.slice(0, cut || reply.length));
      })
      .sort((a, b) => a - b);
    const median = delays[Math.floor(delays.length / 2)]!;
    expect(median).toBeLessThan(20);
  });
});

/*
 * TTFT benchmark: a fake model streams each safe eval-set reply at a fixed
 * rate, after a fixed prompt time, through the live gateway on a fake
 * clock: no provider, no paid API, the same ms every run. The gateway's own
 * `ttftMs` (visitor's first text) minus `modelTtftMs` (model's first text)
 * is the release check's cost, as on the model.generate span. It scales
 * with the rate: gap = tokens held * 1000 / TOKENS_PER_SECOND.
 */
const TOKENS_PER_SECOND = 50;
const TOKEN_MS = 1000 / TOKENS_PER_SECOND;
const PROMPT_MS = 400;
const MODEL_USAGE = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

/** 4-character tokens: estimateTokens' rate. */
const toTokens = (reply: string) => reply.match(/[\s\S]{1,4}/gu) ?? [];

/** Streams `reply` one token every TOKEN_MS, the first at PROMPT_MS. */
function fixedRateModel(reply: string) {
  const tokens = toTokens(reply);
  const at = (i: number) => PROMPT_MS + i * TOKEN_MS;
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          tokens.forEach((delta, i) => {
            setTimeout(() => {
              if (i === 0) controller.enqueue({ type: "text-start", id: "t" });
              controller.enqueue({ type: "text-delta", id: "t", delta });
            }, at(i));
          });
          setTimeout(
            () => {
              controller.enqueue({ type: "text-end", id: "t" });
              controller.enqueue({
                type: "finish",
                finishReason: { unified: "stop", raw: undefined },
                usage: MODEL_USAGE,
              });
              controller.close();
            },
            at(tokens.length - 1),
          );
        },
      }),
    }),
  });
}

type ReleaseCheck = "none" | "gate" | "hold";

/**
 * Tokens the visitor waits for after the model's first: none, up to the end
 * of the first sentence (the gate), or the whole reply (a held turn).
 */
function tokensHeld(reply: string, check: ReleaseCheck): number {
  const tokens = toTokens(reply);
  if (check === "none") return 0;
  let text = "";
  const sentenceEnd = tokens.findIndex(
    (token) => completeSentencesLength((text += token)) > 0,
  );
  return check === "gate" && sentenceEnd !== -1
    ? sentenceEnd
    : tokens.length - 1;
}

/** One turn through the gateway: the visitor's text and the TTFT gap in ms. */
async function benchmarkTurn(reply: string, check: ReleaseCheck) {
  const gateway = createVercelModelGateway(() => fixedRateModel(reply));
  const run: { gapMs?: number; text: string; done: boolean } = {
    text: "",
    done: false,
  };
  const output = await gateway.streamText({
    workspaceId: "org_ttft_benchmark",
    agentId: "agent_1",
    model: "gpt-4o-mini",
    temperature: 0.2,
    maxTokens: 300,
    systemInstructions: "Be brief.",
    messages: [{ role: "user", content: "Hi" }],
    ...(check === "none"
      ? {}
      : { resolveReply, holdReplyUntilEnd: check === "hold" }),
    onFinish: async ({ ttftMs, modelTtftMs }) => {
      expect(modelTtftMs).toBe(PROMPT_MS);
      run.gapMs = ttftMs - PROMPT_MS;
    },
  });
  const reading = (async () => {
    for await (const chunk of output.textStream) run.text += chunk;
    run.done = true;
  })();
  for (let tick = 0; !(run.done && run.gapMs !== undefined); tick++) {
    if (tick > 1000) throw new Error("benchmark turn never finished");
    await vi.advanceTimersByTimeAsync(TOKEN_MS);
  }
  await reading;
  return { text: run.text, gapMs: run.gapMs };
}

/** Median / p90 / max TTFT gap (ms) over one language's safe replies. */
async function gapReport(replies: readonly string[], check: ReleaseCheck) {
  const gaps: number[] = [];
  for (const reply of replies) {
    const { text, gapMs } = await benchmarkTurn(reply, check);
    // Safe replies reach the visitor unchanged, after exactly the tokens
    // the check holds.
    expect(text).toBe(reply);
    expect({ reply, gapMs }).toEqual({
      reply,
      gapMs: tokensHeld(reply, check) * TOKEN_MS,
    });
    gaps.push(gapMs ?? Number.NaN);
  }
  gaps.sort((a, b) => a - b);
  const at = (p: number) => gaps[Math.floor((gaps.length - 1) * p)];
  return { medianMs: at(0.5), p90Ms: at(0.9), maxMs: at(1) };
}

describe("Issue #208: TTFT benchmark (fake model at 50 tokens/s, fake clock)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("no release check: the visitor's first text is the model's (gap 0 ms)", async () => {
    const none = { medianMs: 0, p90Ms: 0, maxMs: 0 };
    expect(await gapReport(SAFE.en, "none")).toEqual(none);
    expect(await gapReport(SAFE.ar, "none")).toEqual(none);
  });

  // A list reply waits for its whole list (a sentence runs on over lines,
  // PR #457 review): the max below is "...is received:\n- ...\n- ...\n\n".
  it("unheld turn (time-promise gate): waits for the first sentence", async () => {
    expect(await gapReport(SAFE.en, "gate")).toEqual({
      medianMs: 200,
      p90Ms: 300,
      maxMs: 400,
    });
    expect(await gapReport(SAFE.ar, "gate")).toEqual({
      medianMs: 140,
      p90Ms: 260,
      maxMs: 340,
    });
  });

  it("held turn (booking intent): waits for the whole reply", async () => {
    expect(await gapReport(SAFE.en, "hold")).toEqual({
      medianMs: 240,
      p90Ms: 340,
      maxMs: 600,
    });
    expect(await gapReport(SAFE.ar, "hold")).toEqual({
      medianMs: 140,
      p90Ms: 260,
      maxMs: 400,
    });
  });
});
