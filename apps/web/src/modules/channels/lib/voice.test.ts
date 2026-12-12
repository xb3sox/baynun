import { describe, expect, it } from "vitest";

import {
  formatCallDuration,
  validateVoiceNumberDraft,
  voiceCallEventOf,
} from "./voice";

describe("validateVoiceNumberDraft", () => {
  it("needs an agent and an international number", () => {
    expect(validateVoiceNumberDraft({ agentId: "", phoneNumber: "" })).toEqual({
      agentId: "required",
      phoneNumber: "required",
    });
    expect(
      validateVoiceNumberDraft({ agentId: "a", phoneNumber: "0112345678" }),
    ).toEqual({ phoneNumber: "invalid" });
    expect(
      validateVoiceNumberDraft({
        agentId: "a",
        phoneNumber: "+966 11 234 5678",
      }),
    ).toEqual({});
    expect(
      validateVoiceNumberDraft({ agentId: "a", phoneNumber: "00966112345678" }),
    ).toEqual({});
  });
});

describe("formatCallDuration", () => {
  it("formats minutes and hours", () => {
    expect(formatCallDuration(0)).toBe("0:00");
    expect(formatCallDuration(65)).toBe("1:05");
    expect(formatCallDuration(3_725)).toBe("1:02:05");
  });
});

describe("voiceCallEventOf", () => {
  it("reads the call event of a system message", () => {
    expect(
      voiceCallEventOf({
        voiceCall: { callId: "c", status: "completed", durationSeconds: 61 },
      }),
    ).toEqual({ status: "completed", durationSeconds: 61 });
    expect(voiceCallEventOf({ voiceCall: { status: "ringing" } })).toBeNull();
    expect(voiceCallEventOf(null)).toBeNull();
  });
});
