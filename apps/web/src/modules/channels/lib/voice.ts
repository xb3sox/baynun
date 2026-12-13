/** Pure helpers for the phone call screens (issue #526; no React, no network). */

/** Same rule as the API: `+`, country code, up to 15 digits. */
const E164 = /^\+[1-9]\d{6,14}$/;

export interface VoiceNumberDraft {
  agentId: string;
  phoneNumber: string;
}

export interface VoiceNumberErrors {
  agentId?: "required";
  phoneNumber?: "required" | "invalid";
}

/** Spaces, dashes, brackets and a `00` prefix are accepted, as the API does. */
export function normalizeVoiceNumber(raw: string): string {
  const compact = raw.replace(/[\s().-]/g, "");
  return compact.startsWith("00") ? `+${compact.slice(2)}` : compact;
}

export function validateVoiceNumberDraft(
  draft: VoiceNumberDraft,
): VoiceNumberErrors {
  const errors: VoiceNumberErrors = {};
  if (!draft.agentId) errors.agentId = "required";
  const number = normalizeVoiceNumber(draft.phoneNumber);
  if (!number) errors.phoneNumber = "required";
  else if (!E164.test(number)) errors.phoneNumber = "invalid";
  return errors;
}

/** Matches the API's wait between two codes for the same number (#751). */
export const VOICE_CODE_RESEND_MS = 60_000;

export type VoiceNumberState =
  | "connected"
  | "awaitingCode"
  | "expired"
  | "disabled";

/**
 * Where a number stands (#760): it counts as connected only once ownership
 * is proven (`verifiedAt`); an unproven claim waits for its code until it
 * expires.
 */
export function voiceNumberState(
  number: {
    status: string;
    verifiedAt: string | null;
    verificationExpiresAt: string | null;
  },
  now: number,
): VoiceNumberState {
  if (number.verifiedAt) {
    return number.status === "connected" ? "connected" : "disabled";
  }
  const expiresAt = number.verificationExpiresAt
    ? Date.parse(number.verificationExpiresAt)
    : Number.NaN;
  return expiresAt > now ? "awaitingCode" : "expired";
}

/** The code sent to the number: exactly six digits. */
export function isVoiceCode(code: string): boolean {
  return /^\d{6}$/.test(code);
}

/** Whole seconds until another code may be asked for. */
export function resendSecondsLeft(until: number, now: number): number {
  return Math.max(0, Math.ceil((until - now) / 1000));
}

/** `m:ss` (or `h:mm:ss`) for a call's duration. */
export function formatCallDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(seconds % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** The call event a `system` message carries, if it is one. */
export function voiceCallEventOf(
  metadata: unknown,
): { status: "completed" | "failed"; durationSeconds: number } | null {
  if (!metadata || typeof metadata !== "object") return null;
  const event = (metadata as { voiceCall?: unknown }).voiceCall;
  if (!event || typeof event !== "object") return null;
  const { status, durationSeconds } = event as {
    status?: unknown;
    durationSeconds?: unknown;
  };
  if (status !== "completed" && status !== "failed") return null;
  if (typeof durationSeconds !== "number") return null;
  return { status, durationSeconds };
}

export interface VoiceTransferEvent {
  status: "connected" | "no_answer";
  /** Who called and what they said, as handed to the staff member. */
  summary: string;
  /** The number to call back when no one answered (null if withheld). */
  callbackNumber: string | null;
}

/** The call transfer event (issue #528) a `system` message carries. */
export function voiceTransferEventOf(
  metadata: unknown,
): VoiceTransferEvent | null {
  if (!metadata || typeof metadata !== "object") return null;
  const event = (metadata as { voiceTransfer?: unknown }).voiceTransfer;
  if (!event || typeof event !== "object") return null;
  const { status, summary, callback } = event as {
    status?: unknown;
    summary?: unknown;
    callback?: { number?: unknown } | null;
  };
  if (status !== "connected" && status !== "no_answer") return null;
  const number = callback?.number;
  return {
    status,
    summary: typeof summary === "string" ? summary : "",
    callbackNumber: typeof number === "string" ? number : null,
  };
}
