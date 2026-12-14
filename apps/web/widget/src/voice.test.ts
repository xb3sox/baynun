import { describe, expect, it } from "vitest";

import { STRINGS } from "./i18n";
import {
  CALL_LIMIT,
  callErrorOf,
  canCall,
  createEndpointer,
  levelOf,
  micErrorOf,
  newCallId,
  recorderType,
  turnFailure,
} from "./voice";

function FakeRecorder() {}

const win = (secure: boolean, mic: boolean, recorder: boolean, audio = true) =>
  ({
    isSecureContext: secure,
    navigator: { mediaDevices: mic ? { getUserMedia: () => null } : {} },
    MediaRecorder: recorder ? FakeRecorder : undefined,
    AudioContext: audio ? FakeRecorder : undefined,
  }) as unknown as Window;

describe("widget web call (issue #527)", () => {
  it("maps microphone failures to what the visitor can do", () => {
    expect(micErrorOf({ name: "NotAllowedError" })).toBe("denied");
    expect(micErrorOf({ name: "SecurityError" })).toBe("denied");
    expect(micErrorOf({ name: "NotFoundError" })).toBe("unavailable");
    expect(micErrorOf({ name: "NotReadableError" })).toBe("unavailable");
    expect(micErrorOf(null)).toBe("unavailable");
  });

  it("offers a call only over HTTPS with a microphone, recorder and Web Audio", () => {
    expect(canCall(win(true, true, true))).toBe(true);
    expect(canCall(win(false, true, true))).toBe(false);
    expect(canCall(win(true, false, true))).toBe(false);
    expect(canCall(win(true, true, false))).toBe(false);
    expect(canCall(win(true, true, true, false))).toBe(false);
  });

  it("records Opus where supported, else AAC (iOS Safari)", () => {
    expect(recorderType(() => true)).toBe("audio/webm;codecs=opus");
    expect(recorderType((t) => t === "audio/mp4")).toBe("audio/mp4");
    expect(recorderType(() => false)).toBeUndefined();
  });

  it("measures loudness of time-domain samples", () => {
    expect(levelOf(new Uint8Array([128, 128, 128]))).toBe(0);
    expect(levelOf(new Uint8Array([0, 0]))).toBe(1);
    expect(levelOf(new Uint8Array())).toBe(0);
  });

  it("ends an utterance after speech and a pause, never on silence alone", () => {
    const endpoint = createEndpointer({ threshold: 0.1, silenceMs: 1000 });
    expect(endpoint(0, 0)).toBe("wait");
    expect(endpoint(0, 5000)).toBe("wait");
    expect(endpoint(0.5, 5100)).toBe("speaking");
    expect(endpoint(0.01, 5900)).toBe("speaking");
    expect(endpoint(0.01, 6100)).toBe("done");
  });

  it("cuts off a very long utterance", () => {
    const endpoint = createEndpointer({ threshold: 0.1, maxMs: 3000 });
    expect(endpoint(0.5, 0)).toBe("speaking");
    expect(endpoint(0.5, 2900)).toBe("speaking");
    expect(endpoint(0.5, 3000)).toBe("done");
  });
});

const res = (code: string) =>
  new Response(JSON.stringify({ code }), { status: 503 });

describe("web call minutes (issue #755)", () => {
  it("makes a 32-hex call id from random bytes", () => {
    const id = newCallId((b) => b.fill(171));
    expect(id).toBe("ab".repeat(16));
    expect(id).toMatch(/^[a-f0-9]{32}$/);
  });

  it("ends the call with the time-limit message when minutes ran out", () => {
    expect(
      callErrorOf(Object.assign(new Error("503"), { name: CALL_LIMIT })),
    ).toBe("limit");
    expect(callErrorOf(new Error("500"))).toBe("failed");
  });

  it("reads minutes used up from a turn's 503", async () => {
    expect(callErrorOf(await turnFailure(res("voice.minutes_exhausted")))).toBe(
      "limit",
    );
    expect(callErrorOf(await turnFailure(res("voice.unavailable")))).toBe(
      "failed",
    );
  });
});

describe("per-visitor daily call minutes (issue #762)", () => {
  it("ends the call with the come-back-tomorrow message", async () => {
    const capped = new Response(
      JSON.stringify({ code: "voice.visitor_minutes_exhausted" }),
      { status: 429 },
    );
    expect(callErrorOf(await turnFailure(capped))).toBe("daily");
  });

  it("has the message in English and Arabic", () => {
    expect(STRINGS.en.callDailyLimit).toMatch(/tomorrow/i);
    expect(STRINGS.ar.callDailyLimit).toMatch(/غد/);
  });
});
