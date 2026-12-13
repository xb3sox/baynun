/**
 * Issue #526: the voice loop with fake speech providers and a fake call.
 * No real speech-to-text or text-to-speech is ever called.
 */
import { describe, expect, it, vi } from "vitest";

import {
  createFakeCallTransport,
  createFakeSpeechToText,
  createFakeTextToSpeech,
  FAKE_SPEECH_STARTED,
} from "./fake";
import { billedVoiceMinutes } from "./metering";
import { normalizePhoneNumber } from "./service";
import { runVoiceSession } from "./session";
import { toSpeakableText } from "./speakable";

import type { VoiceSessionEvent } from "./session";

const providers = (wordDelayMs = 0) => ({
  stt: createFakeSpeechToText(),
  tts: createFakeTextToSpeech({ wordDelayMs }),
});

function deferred(): { promise: Promise<void>; resolve: () => void } {
  const holder: { resolve?: () => void } = {};
  const promise = new Promise<void>((r) => {
    holder.resolve = r;
  });
  return { promise, resolve: () => holder.resolve?.() };
}

describe("runVoiceSession", () => {
  it("greets, answers each utterance in order and ends on hang-up", async () => {
    const transport = createFakeCallTransport();
    const heard: string[] = [];
    const session = runVoiceSession({
      providers: providers(),
      transport,
      language: "ar-SA",
      greeting: "أهلاً بك",
      respond: async (text) => {
        heard.push(text);
        return `رد ${text}`;
      },
    });
    await transport.waitForPlayed("ar-SA:بك");
    transport.say("متى تفتحون");
    await transport.waitForPlayed("ar-SA:تفتحون");
    transport.say("وين الفرع");
    await transport.waitForPlayed("ar-SA:الفرع");
    transport.hangUpCaller();

    await expect(session).resolves.toEqual({ turns: 2, bargeIns: 0 });
    expect(heard).toEqual(["متى تفتحون", "وين الفرع"]);
    expect(transport.played).toEqual([
      "ar-SA:أهلاً",
      "ar-SA:بك",
      "ar-SA:رد",
      "ar-SA:متى",
      "ar-SA:تفتحون",
      "ar-SA:رد",
      "ar-SA:وين",
      "ar-SA:الفرع",
    ]);
  });

  it("stops talking at once when the caller interrupts (barge-in)", async () => {
    const transport = createFakeCallTransport();
    const events: VoiceSessionEvent[] = [];
    const long = Array.from({ length: 50 }, (_, i) => `w${i}`).join(" ");
    const session = runVoiceSession({
      providers: providers(5),
      transport,
      language: "ar-SA",
      respond: async (text) => (text === "first" ? long : "short answer"),
      onEvent: (e) => events.push(e),
    });
    transport.say("first");
    await transport.waitForPlayed("ar-SA:w2");
    transport.say(FAKE_SPEECH_STARTED);
    transport.say("second");
    await transport.waitForPlayed("ar-SA:answer");
    transport.hangUpCaller();

    const result = await session;
    expect(result.bargeIns).toBe(1);
    expect(transport.clears).toBe(1);
    // The long reply was cut off well before its end.
    expect(transport.played).not.toContain("ar-SA:w49");
    expect(events).toContainEqual({ type: "barge_in" });
    expect(events).toContainEqual(
      expect.objectContaining({ type: "reply", interrupted: true }),
    );
    expect(events).toContainEqual({
      type: "reply",
      text: "short answer",
      interrupted: false,
    });
  });

  it("does not speak a reply overtaken by a newer utterance", async () => {
    const transport = createFakeCallTransport();
    const { promise: slow, resolve: release } = deferred();
    const session = runVoiceSession({
      providers: providers(),
      transport,
      language: "en-US",
      respond: async (text) => {
        if (text === "one") await slow;
        return `reply-${text}`;
      },
    });
    transport.say("one");
    transport.say("two");
    await new Promise((r) => setTimeout(r, 10));
    release();
    await transport.waitForPlayed("en-US:reply-two");
    transport.hangUpCaller();
    await session;
    expect(transport.played).toEqual(["en-US:reply-two"]);
  });

  it("keeps the call going when one reply fails", async () => {
    const transport = createFakeCallTransport();
    const events: VoiceSessionEvent[] = [];
    const session = runVoiceSession({
      providers: providers(),
      transport,
      language: "ar-SA",
      respond: async (text) => {
        if (text === "boom") throw new Error("model down");
        return "ok";
      },
      onEvent: (e) => events.push(e),
    });
    transport.say("boom");
    transport.say("again");
    await transport.waitForPlayed("ar-SA:ok");
    transport.hangUpCaller();
    await session;
    expect(events.some((e) => e.type === "error")).toBe(true);
  });

  it("hangs up when its signal aborts (minutes ran out)", async () => {
    const transport = createFakeCallTransport();
    const stop = new AbortController();
    const session = runVoiceSession({
      providers: providers(),
      transport,
      language: "ar-SA",
      respond: async () => null,
      signal: stop.signal,
    });
    transport.say("hello");
    await new Promise((r) => setTimeout(r, 5));
    // The caller stays silent: the stop alone must end the call.
    stop.abort();
    await session;
    expect(transport.hungUp).toBe(true);
  });

  it("cancels the turn in flight and says nothing once the caller hangs up", async () => {
    const transport = createFakeCallTransport();
    const { promise: slow, resolve: release } = deferred();
    let turnSignal: AbortSignal | undefined;
    const session = runVoiceSession({
      providers: providers(),
      transport,
      language: "ar-SA",
      respond: async (_text, signal) => {
        turnSignal = signal;
        await slow;
        return "too late";
      },
    });
    transport.say("question");
    await vi.waitFor(() => expect(turnSignal).toBeDefined());
    transport.hangUpCaller();
    await vi.waitFor(() => expect(turnSignal?.aborted).toBe(true));
    release();
    await session;
    expect(transport.played).toEqual([]);
  });
});

describe("toSpeakableText", () => {
  it("drops citations, links, markdown and machine lines", () => {
    expect(
      toSpeakableText(
        "**Hours**: 9 to 5 [1]. See [our page](https://x.test/a) or https://x.test\n- Sat [2, 3]\n[[SUGGEST]] a | b",
      ),
    ).toBe("Hours: 9 to 5. See our page or Sat");
  });
});

describe("billedVoiceMinutes", () => {
  it("bills every started minute", () => {
    expect(billedVoiceMinutes(0)).toBe(0);
    expect(billedVoiceMinutes(1)).toBe(1);
    expect(billedVoiceMinutes(60)).toBe(1);
    expect(billedVoiceMinutes(61)).toBe(2);
  });
});

describe("normalizePhoneNumber", () => {
  it("accepts E.164 and 00-prefixed numbers, rejects the rest", () => {
    expect(normalizePhoneNumber("+966 11 234 5678")).toBe("+966112345678");
    expect(normalizePhoneNumber("00966112345678")).toBe("+966112345678");
    expect(normalizePhoneNumber("0112345678")).toBeNull();
    expect(normalizePhoneNumber("anonymous")).toBeNull();
  });
});
