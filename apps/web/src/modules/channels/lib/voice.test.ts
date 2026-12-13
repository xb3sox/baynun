import { describe, expect, it } from "vitest";

import {
  formatCallDuration,
  isVoiceCode,
  resendSecondsLeft,
  validateVoiceNumberDraft,
  voiceCallEventOf,
  voiceNumberState,
  voiceTransferEventOf,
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

describe("voiceTransferEventOf", () => {
  it("reads a connected transfer and its summary", () => {
    expect(
      voiceTransferEventOf({
        voiceTransfer: {
          callId: "c",
          status: "connected",
          target: { kind: "browser", userId: "u" },
          summary: "+966500000001 · “agent”",
        },
      }),
    ).toEqual({
      status: "connected",
      summary: "+966500000001 · “agent”",
      callbackNumber: null,
    });
  });

  it("reads an unanswered transfer's callback number", () => {
    expect(
      voiceTransferEventOf({
        voiceTransfer: {
          status: "no_answer",
          callback: { number: "+966500000001" },
          summary: "s",
        },
      }),
    ).toEqual({
      status: "no_answer",
      summary: "s",
      callbackNumber: "+966500000001",
    });
    expect(
      voiceTransferEventOf({
        voiceTransfer: { status: "no_answer", callback: null },
      }),
    ).toEqual({ status: "no_answer", summary: "", callbackNumber: null });
  });

  it("ignores anything else", () => {
    expect(voiceTransferEventOf({ voiceTransfer: { status: "x" } })).toBeNull();
    expect(voiceTransferEventOf({ voiceCall: {} })).toBeNull();
    expect(voiceTransferEventOf("nope")).toBeNull();
  });
});

describe("voiceNumberState", () => {
  const NOW = Date.parse("2026-12-13T10:00:00.000Z");
  const later = "2026-12-13T10:10:00.000Z";
  const earlier = "2026-12-13T09:50:00.000Z";

  it("is connected only once ownership is proven", () => {
    expect(
      voiceNumberState(
        {
          status: "connected",
          verifiedAt: earlier,
          verificationExpiresAt: null,
        },
        NOW,
      ),
    ).toBe("connected");
    expect(
      voiceNumberState(
        { status: "connected", verifiedAt: null, verificationExpiresAt: later },
        NOW,
      ),
    ).toBe("awaitingCode");
  });

  it("waits for the code until the claim expires", () => {
    expect(
      voiceNumberState(
        { status: "pending", verifiedAt: null, verificationExpiresAt: later },
        NOW,
      ),
    ).toBe("awaitingCode");
    expect(
      voiceNumberState(
        { status: "pending", verifiedAt: null, verificationExpiresAt: earlier },
        NOW,
      ),
    ).toBe("expired");
    expect(
      voiceNumberState(
        { status: "pending", verifiedAt: null, verificationExpiresAt: null },
        NOW,
      ),
    ).toBe("expired");
  });

  it("keeps a proven number that was switched off as disabled", () => {
    expect(
      voiceNumberState(
        {
          status: "disabled",
          verifiedAt: earlier,
          verificationExpiresAt: null,
        },
        NOW,
      ),
    ).toBe("disabled");
  });
});

describe("isVoiceCode", () => {
  it("accepts exactly six digits", () => {
    expect(isVoiceCode("123456")).toBe(true);
    expect(isVoiceCode("12345")).toBe(false);
    expect(isVoiceCode("12345a")).toBe(false);
    expect(isVoiceCode("1234567")).toBe(false);
  });
});

describe("resendSecondsLeft", () => {
  it("counts down whole seconds and stops at zero", () => {
    expect(resendSecondsLeft(10_000, 0)).toBe(10);
    expect(resendSecondsLeft(10_000, 9_001)).toBe(1);
    expect(resendSecondsLeft(10_000, 10_000)).toBe(0);
    expect(resendSecondsLeft(0, 10_000)).toBe(0);
  });
});
