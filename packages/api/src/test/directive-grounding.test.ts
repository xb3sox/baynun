/**
 * Issues #200 and #201: the acknowledgement for directive-only replies and
 * the appointment grounding rule (`appointmentFromVisitor`). Pure functions;
 * the stream/storage/outbox path is covered in leads-appointments.test.ts.
 */
import { describe, expect, it } from "vitest";

import {
  appointmentFromVisitor,
  createReplyResolver,
} from "../modules/chat/directive-actions";
import {
  DIRECTIVE_EXAMPLES,
  isBlankReply,
  isPromptExampleValue,
  parseDirectives,
  zoneOffsetLabel,
} from "../modules/chat/directives";
import { createDirectiveStreamTransform } from "../modules/chat/model-gateway";
import { buildDirectiveInstructions } from "../modules/chat/prompt-builder";

const TZ = "Asia/Riyadh";
const NOW = new Date("2026-12-01T09:00:00Z");

const textPart = (id: string, ...texts: string[]) => [
  { type: "text-start", id },
  ...texts.map((text) => ({ type: "text-delta", id, text })),
  { type: "text-end", id },
];
// A normal, completed generation end (see `generationOutcome`).
const USAGE = { inputTokens: 10, outputTokens: 5 };
const end = [
  { type: "finish-step", finishReason: "stop", usage: USAGE },
  { type: "finish", finishReason: "stop", totalUsage: USAGE },
];

function ground(
  directive: string,
  visitorText: string,
  knowledgeText = "",
  latestVisitorMessage = visitorText.split("\n").at(-1)!,
  now = NOW,
) {
  const appt = parseDirectives(directive, { timeZone: TZ }).appointment!;
  return appointmentFromVisitor(appt, {
    visitorText,
    latestVisitorMessage,
    knowledgeText,
    now,
  });
}

describe("Issue #201: appointment grounding", () => {
  it("the exact journey case: copied Arabic example values never reach staff", () => {
    const visitor =
      "I would like to book a cleaning appointment tomorrow at 5pm.";
    expect(ground("[[APPT]] تنظيف أسنان | | بكرة العصر |", visitor)).toEqual({
      service: undefined,
      requestedAt: null,
      requestedTimeText: visitor,
      notes: undefined,
    });
  });

  it("always stores the visitor's latest message (trimmed, capped) as the request text, whatever the model wrote", () => {
    expect(
      ground(
        "[[APPT]] cleaning | 2026-12-02T17:00:00+03:00 | Tomorrow at 5PM",
        "book a cleaning tomorrow at 5pm please",
      ).requestedTimeText,
    ).toBe("book a cleaning tomorrow at 5pm please");
    expect(
      ground(
        "[[APPT]] تنظيف | 2026-12-02T17:00:00+03:00 | بكرة العصر",
        "ابي احجز تنظيف\n  بكرة الساعة ٥ العصر  ",
        "",
        "  بكرة الساعة ٥ العصر  ",
      ).requestedTimeText,
    ).toBe("بكرة الساعة ٥ العصر");
    expect(
      ground("[[APPT]] cleaning | | x", "y".repeat(300)).requestedTimeText,
    ).toHaveLength(200);
  });

  it("the live qwen3 case: a wrong-day ISO is kept only by the simple rule; the visitor's sentence is the request text", () => {
    const visitor =
      "I would like to book a cleaning appointment tomorrow at 5pm.";
    // Live model output: today 17:00 for "tomorrow at 5pm". It is future and
    // within 12 months, so it is kept as an AI-read suggestion for staff.
    expect(
      ground("[[APPT]] cleaning | 2026-12-01T17:00:00+03:00 | 5pm", visitor),
    ).toMatchObject({
      service: "cleaning",
      requestedAt: new Date("2026-12-01T14:00:00Z"),
      requestedTimeText: visitor,
    });
  });

  it("keeps a service the visitor or the knowledge named (Arabic article folded), drops others", () => {
    const kb = "سعر تنظيف الأسنان: 300 ريال. We offer teeth whitening.";
    expect(
      ground("[[APPT]] تنظيف أسنان | | بكرة", "ابي موعد بكرة", kb).service,
    ).toBe("تنظيف أسنان");
    expect(
      ground("[[APPT]] Teeth whitening | | tomorrow", "tomorrow", kb).service,
    ).toBe("Teeth whitening");
    expect(
      ground("[[APPT]] Implants | | tomorrow", "tomorrow", kb).service,
    ).toBeUndefined();
  });

  it("never stitches a service together from different sources or lines", () => {
    expect(
      ground(
        "[[APPT]] Teeth whitening | | tomorrow",
        "teeth tomorrow",
        "whitening",
      ).service,
    ).toBeUndefined();
    expect(
      ground("[[APPT]] whitening teeth | | x", "x", "teeth whitening").service,
    ).toBeUndefined();
    expect(
      ground(
        "[[APPT]] dental cleaning | | x",
        "x",
        "We offer dental\ncleaning tools are sold separately",
      ).service,
    ).toBeUndefined();
  });

  it("rejects every prompt example value and any <placeholder>", () => {
    const visitor = "book cleaning tomorrow 5pm";
    for (const set of Object.values(DIRECTIVE_EXAMPLES)) {
      const result = ground(
        `[[APPT]] ${set.service} | | ${set.timeText} | ${set.notes}`,
        `${visitor} ${set.service} ${set.timeText}`,
        set.service,
        visitor,
      );
      expect(result).toMatchObject({
        service: undefined,
        requestedAt: null,
        requestedTimeText: visitor,
        notes: undefined,
      });
    }
    expect(isPromptExampleValue("<anything>")).toBe(true);
    expect(isPromptExampleValue("Cleaning")).toBe(false);
  });

  it("keeps an ISO time only when it parses, is in the future and within 12 months", () => {
    const at = (iso: string, now = NOW) =>
      ground(`[[APPT]] cleaning | ${iso} | x`, "x", "", "x", now).requestedAt;
    expect(at("2026-12-02T16:00:00+03:00")).toEqual(
      new Date("2026-12-02T13:00:00Z"),
    );
    expect(at("2026-11-30T16:00:00+03:00")).toBeNull(); // past
    expect(at("2027-12-01T09:00:00Z")).toEqual(new Date("2027-12-01T09:00Z"));
    expect(at("2027-12-01T09:01:00Z")).toBeNull(); // > 12 months
    expect(at("YYYY-MM-DDTHH:mm:00+03:00")).toBeNull(); // copied placeholder
    expect(at("tomorrow at 5")).toBeNull(); // not ISO
    // 29 February clamps to the 28th a year later.
    const leapNow = new Date("2028-02-29T09:00:00Z");
    expect(at("2029-02-28T09:00:00Z", leapNow)).not.toBeNull();
    expect(at("2029-02-28T09:01:00Z", leapNow)).toBeNull();
  });

  it("the prompt shows placeholders only, with the zone's real offset", () => {
    const prompt = buildDirectiveInstructions({ timeZone: TZ, now: NOW });
    expect(prompt).not.toContain("بكرة العصر");
    expect(prompt).not.toContain("تنظيف أسنان");
    expect(prompt).not.toContain("0501234567");
    expect(prompt).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    expect(prompt).toContain(DIRECTIVE_EXAMPLES.en.service);
    expect(prompt).toContain(DIRECTIVE_EXAMPLES.ar.timeText);
    expect(prompt).toContain("YYYY-MM-DDTHH:mm:00±HH:MM");
    expect(prompt).toContain("today it is +03:00");
    expect(prompt).toContain("never copy example values");
    expect(prompt).toMatch(/action line is never the whole reply/);
    expect(zoneOffsetLabel(NOW, "America/St_Johns")).toBe("-03:30");
  });
});

describe("Issue #200: acknowledgement for directive-only replies", () => {
  const acks = {
    lead: "LEAD-ACK",
    appointment: "APPT-ACK",
    escalate: "ESC-ACK",
    generic: "GENERIC-ACK",
    unconfirmedTime: "TIME-ACK",
  };
  const resolveReply = createReplyResolver({
    acknowledgements: acks,
    visitorText: "I'm Sara, 0551112222, cleaning tomorrow",
    channel: "widget",
  });
  const resolve = (raw: string) => resolveReply(raw, false);

  it("picks the acknowledgement by directive", () => {
    expect(resolve("[[LEAD]] Sara | 0551112222")).toBe("LEAD-ACK");
    expect(resolve("[[APPT]] cleaning | | tomorrow")).toBe("APPT-ACK");
    expect(resolve("[[ESCALATE]]")).toBe("ESC-ACK");
    expect(
      resolve("[[LEAD]] Sara | 0551112222\n[[APPT]] cleaning | | tomorrow"),
    ).toBe("LEAD-ACK APPT-ACK");
    // A handoff takes priority over everything else.
    expect(resolve("[[LEAD]] Sara\n[[ESCALATE]]")).toBe("ESC-ACK");
  });

  it.each([
    ["empty", "", true],
    ["spaces", "  \n\t ", true],
    ["zero-width only", "​‏⁠", true],
    ["lone variation selector", "️", true],
    ["punctuation only", " ...!؟،", true],
    ["mark after punctuation", ".́", true],
    ["keycap #", "#️⃣", false],
    ["keycap * without selector", "*⃣", false],
    ["thumbs up", "👍", false],
    ["Arabic letter", "ب", false],
    ["Arabic letter with tashkeel", "بً", false],
    ["digit", "5", false],
    ["ok", "ok", false],
  ])("isBlankReply: %s", (_name, text, blank) => {
    expect(isBlankReply(text)).toBe(blank);
  });

  it("blank, punctuation-only or invisible visible text counts as empty; emoji do not", () => {
    expect(resolve("#️⃣\n[[LEAD]] Sara")).toBeNull();
    expect(resolve(" .\n[[LEAD]] Sara")).toBe("LEAD-ACK");
    expect(resolve("​‏\n[[LEAD]] Sara")).toBe("LEAD-ACK");
    expect(resolve("️\n[[LEAD]] Sara")).toBe("LEAD-ACK");
    expect(resolve("👍\n[[LEAD]] Sara")).toBeNull();
    expect(isBlankReply(" ...\n!")).toBe(true);
    expect(isBlankReply("ok")).toBe(false);
    expect(isBlankReply("تم")).toBe(false);
  });

  it("generic when nothing the directive carried is usable", () => {
    expect(resolve("[[LEAD]] Mallory | 0599999999")).toBe("GENERIC-ACK");
    expect(resolve("[[lead]] Sara")).toBe("GENERIC-ACK"); // malformed
  });

  it("leaves readable replies and empty model output alone", () => {
    expect(resolve("Thanks Sara!\n[[LEAD]] Sara")).toBeNull();
    expect(resolve("")).toBeNull();
    expect(resolve("   ")).toBeNull();
  });

  /** Runs model parts through the directive stream transform. */
  async function streamThrough(
    parts: Array<Record<string, unknown>>,
    holdUntilEnd = false,
  ) {
    let raw = "";
    let visible = "";
    const transform = createDirectiveStreamTransform(
      (text) => {
        raw = text;
      },
      {
        resolveReply,
        holdUntilEnd,
        onVisibleText: (text) => {
          visible = text;
        },
      },
    )({
      tools: {},
      stopStream: () => {},
    } as never);
    const out = new ReadableStream({
      start(controller) {
        for (const part of parts) controller.enqueue(part);
        controller.close();
      },
    }).pipeThrough(transform as never);
    const seen: Array<{ type: string; text?: string; id?: string }> = [];
    for await (const part of out as AsyncIterable<(typeof seen)[number]>) {
      seen.push(part);
    }
    return {
      seen,
      text: seen
        .filter((p) => p.type === "text-delta")
        .map((p) => p.text)
        .join(""),
      // What executeGroundedChatTurn stores, and what it acts on.
      stored: visible.trim(),
      directives: parseDirectives(raw, { timeZone: TZ }),
    };
  }

  it("stream transform: the acknowledgement is its own text part before the step ends", async () => {
    const { seen, text, stored } = await streamThrough([
      ...textPart("a", " .\n[[LE", "AD]] Sara | 0551112222"),
      ...end,
    ]);
    expect(text).toBe("LEAD-ACK");
    expect(stored).toBe(text);
    // A stray variation selector is held back too, never streamed alone.
    const selector = await streamThrough([
      ...textPart("v", "️\n[[LEAD]] Sara"),
      ...end,
    ]);
    expect(selector.text).toBe("LEAD-ACK");
    const types = seen.map((p) => p.type);
    expect(types.slice(-5)).toEqual([
      "text-start",
      "text-delta",
      "text-end",
      "finish-step",
      "finish",
    ]);
  });

  it("stream transform: decided per generation, so a later readable part wins", async () => {
    const run = await streamThrough([
      ...textPart("a", "[[LEAD]] Sara | 0551112222"),
      ...textPart("b", "Thanks Sara!"),
      ...end,
    ]);
    expect(run.text).toBe("Thanks Sara!");
    expect(run.stored).toBe(run.text);
    // The directive ends with its part: the phone is not glued to part b.
    expect(run.directives.lead).toEqual({ name: "Sara", phone: "0551112222" });

    // Two readable parts: stored exactly as streamed (no inserted newline).
    const plain = await streamThrough([
      ...textPart("a", "Thank"),
      ...textPart("b", " you"),
      ...end,
    ]);
    expect(plain.text).toBe("Thank you");
    expect(plain.stored).toBe("Thank you");
    // A literal bracket held at a part boundary: stored as streamed.
    const bracket = await streamThrough([
      ...textPart("a", "See ["),
      ...textPart("b", "details]"),
      ...end,
    ]);
    expect(bracket.text).toBe("See [details]");
    expect(bracket.stored).toBe("See [details]");

    const blank = await streamThrough([
      ...textPart("a", "[[LEAD]] Sara"),
      ...textPart("b", " ."),
      ...end,
    ]);
    expect(blank.text).toBe("LEAD-ACK");
    expect(blank.stored).toBe(blank.text);
  });

  it("an appointment request always gets the acknowledgement instead of the model's prose", () => {
    const prose = "Booked for tomorrow at 5pm!\n[[APPT]] cleaning | | x";
    expect(resolve(prose)).toBe("APPT-ACK");
    expect(resolve(`Hi Sara\n[[LEAD]] Sara | 0551112222\n${prose}`)).toBe(
      "LEAD-ACK APPT-ACK",
    );
    expect(resolve(`${prose}\n[[ESCALATE]]`)).toBe("APPT-ACK ESC-ACK");
    // Already streamed (an unheld turn): only an appointment adds anything.
    expect(resolveReply(prose, true)).toBe("APPT-ACK");
    expect(resolveReply("Hi Sara\n[[LEAD]] Sara", true)).toBeNull();
    expect(resolveReply("[[ESCALATE]]", true)).toBeNull();
  });

  it("stream transform, held turn: the model's time never reaches the visitor; no directive keeps the prose", async () => {
    const booked = await streamThrough(
      [
        ...textPart(
          "a",
          "Booked for tomorrow ",
          "at 5pm!\n[[APPT]] clean",
          "ing | | x",
        ),
        ...end,
      ],
      true,
    );
    expect(booked.text).toBe("APPT-ACK");
    expect(booked.stored).toBe("APPT-ACK");
    expect(JSON.stringify(booked.seen)).not.toContain("5pm");

    const plain = await streamThrough(
      [...textPart("a", "When ", "would suit you?"), ...end],
      true,
    );
    expect(plain.text).toBe("When would suit you?");
    expect(plain.stored).toBe("When would suit you?");
    // Sent as one chunk at the end of the step.
    expect(plain.seen.filter((p) => p.type === "text-delta")).toHaveLength(1);
  });

  it("stream transform, unheld turn: streams a sentence at a time; a late appointment appends the acknowledgement", async () => {
    const run = await streamThrough([
      ...textPart("a", "We offer", " cleaning. We", " open at 9."),
      ...end,
    ]);
    const deltas = run.seen.filter((p) => p.type === "text-delta");
    expect(deltas.map((p) => p.text)).toEqual([
      "We offer cleaning.",
      " We open at 9.",
    ]);
    expect(run.stored).toBe("We offer cleaning. We open at 9.");

    const late = await streamThrough([
      ...textPart("a", "Sure.\n[[APPT]] cleaning | | x"),
      ...end,
    ]);
    expect(late.text).toBe("Sure.\n\nAPPT-ACK");
    expect(late.stored).toBe(late.text);
  });

  it("stream transform: an aborted stream (no finish) gets no acknowledgement", async () => {
    const { text } = await streamThrough([
      { type: "text-start", id: "a" },
      { type: "text-delta", id: "a", text: "[[ESCALATE]]" },
    ]);
    expect(text).toBe("");
  });
});
