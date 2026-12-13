/**
 * Inbound AI phone calls (issue #526).
 *
 * Numbers: the owner connects a phone number (reached through the SIP trunk
 * or provider chosen in #481) to an agent. A call is routed ONLY by the
 * dialled number, unique platform-wide, and only once the workspace proved
 * it owns the number (#751): provisioned on our provider account, or a
 * one-time code sent to it. An unproven claim expires.
 *
 * Calls: `startInboundCall` answers or refuses a call (unknown or disabled
 * number, inactive agent, no plan minutes left, redelivered call). Each
 * answered call is one inbox conversation on the `voice` channel; every
 * caller utterance is stored as a visitor message and answered by the same
 * grounded chat pipeline as text channels (knowledge, tools, handoff), so
 * `respondToCaller` returns the agent's reply to speak. `endInboundCall`
 * stores the status, duration and billed minutes, and posts them to the
 * thread.
 */
import { createHash, randomInt, timingSafeEqual } from "node:crypto";

import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  gt,
  lte,
  ne,
  or,
  sql,
} from "@workspace/db";
import {
  agent,
  contact,
  conversation,
  message,
  voiceCall,
  voiceNumber,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { recordAuditEvent } from "../audit/service";
import {
  assertAgentInWorkspace,
  executeGroundedChatTurn,
} from "../chat/service";
import { recordVisitorMessage } from "../escalation/handoff";
import { billedVoiceMinutes, getVoiceMinuteQuota } from "./metering";
import { getVoiceNumberVerifier } from "./providers";

export type VoiceNumberRow = typeof voiceNumber.$inferSelect;
export type VoiceCallRow = typeof voiceCall.$inferSelect;
type AgentRow = typeof agent.$inferSelect;

/** E.164: `+`, country code, up to 15 digits. */
export const E164_PATTERN = /^\+[1-9]\d{6,14}$/;

/** Telephony routes a number may arrive through (#481 picks the stack). */
export const VOICE_NUMBER_PROVIDERS = ["sip"] as const;
export type VoiceNumberProvider = (typeof VOICE_NUMBER_PROVIDERS)[number];

/**
 * Longest single call. A call reserves up to this many of the plan's minutes
 * when it is answered, so concurrent calls cannot overspend the quota and a
 * call never closed (crash) holds at most this much until the month ends.
 */
export const MAX_CALL_MINUTES = 30;

/** An unproven number claim frees the number after this (#751). */
export const VOICE_CLAIM_TTL_MS = 15 * 60_000;
/** Shortest gap between two codes sent to the same number. */
export const VOICE_CODE_RESEND_MS = 60_000;
/** Unexpired, unproven claims a workspace may hold at once. */
export const MAX_OPEN_VOICE_CLAIMS = 3;
/** Wrong codes allowed per claim before it locks until it expires. */
export const MAX_VOICE_CODE_ATTEMPTS = 5;

/** Longest utterance stored (speech-to-text output). */
const MAX_UTTERANCE_CHARS = 2_000;

const GREETING = {
  ar: "أهلاً بك! كيف أقدر أساعدك؟",
  en: "Hello! How can I help you?",
} as const;

export interface VoiceActor {
  workspaceId: string;
  userId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

/** Normalizes a dialled or caller number to E.164; null if it is not one. */
export function normalizePhoneNumber(raw: string): string | null {
  const compact = raw.replace(/[\s().-]/g, "");
  const e164 = compact.startsWith("00") ? `+${compact.slice(2)}` : compact;
  return E164_PATTERN.test(e164) ? e164 : null;
}

/** The agent's speech language: its reply language, Saudi Arabic default. */
export function voiceLanguageOf(foundAgent: Pick<AgentRow, "branding">) {
  return foundAgent.branding?.language === "en" ? "en-US" : "ar-SA";
}

export function voiceGreetingOf(foundAgent: Pick<AgentRow, "branding">) {
  return foundAgent.branding?.language === "en" ? GREETING.en : GREETING.ar;
}

function isUniqueViolation(error: unknown): boolean {
  const code =
    (error as { code?: unknown; cause?: { code?: unknown } } | null)?.cause
      ?.code ?? (error as { code?: unknown } | null)?.code;
  return code === "23505";
}

function auditMeta(actor: VoiceActor) {
  return {
    workspaceId: actor.workspaceId,
    actorType: "user" as const,
    actorId: actor.userId,
    resourceType: "voice_number",
    ipAddress: actor.ipAddress ?? null,
    userAgent: actor.userAgent ?? null,
  };
}

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

export function serializeVoiceNumber(row: VoiceNumberRow) {
  return {
    id: row.id,
    agentId: row.agentId,
    phoneNumber: row.phoneNumber,
    provider: row.provider,
    status: row.status,
    recordCalls: row.recordCalls,
    verifiedAt: row.verifiedAt,
    verificationExpiresAt: row.verifiedAt ? null : row.verificationExpiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** A disconnected, unproven claim kept until it expires (#751). */
const isNotTombstone = or(
  isNotNull(voiceNumber.verifiedAt),
  ne(voiceNumber.status, "disabled"),
);

export function listVoiceNumbers(workspaceId: string) {
  return db
    .select()
    .from(voiceNumber)
    .where(and(eq(voiceNumber.workspaceId, workspaceId), isNotTombstone))
    .orderBy(desc(voiceNumber.createdAt));
}

/** SHA-256 of a one-time code, bound to the number it was sent to. */
export function hashVoiceVerificationCode(
  phoneNumber: string,
  code: string,
): string {
  return createHash("sha256")
    .update(`${phoneNumber}:${code}`, "utf8")
    .digest("hex");
}

function newVerificationCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

function codeMatches(row: VoiceNumberRow, code: string): boolean {
  if (!row.verificationCodeHash) return false;
  const expected = Buffer.from(row.verificationCodeHash, "hex");
  const actual = Buffer.from(
    hashVoiceVerificationCode(row.phoneNumber, code),
    "hex",
  );
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function tooManyAttempts(): HttpException {
  return new HttpException(HttpStatusCode.TOO_MANY_REQUESTS, {
    code: "voice.too_many_attempts",
    message: "Too many wrong codes; connect the number again later",
  });
}

function numberTaken(): HttpException {
  return new HttpException(HttpStatusCode.CONFLICT, {
    code: "voice.number_taken",
    message: "This phone number is already connected",
  });
}

export interface VoiceNumberClaim {
  row: VoiceNumberRow;
  verification: {
    method: "provisioned" | "code";
    /** False when no verifier is configured or sending failed. */
    codeSent: boolean;
    expiresAt: Date | null;
  };
}

/**
 * Connects a number to an agent. A number provisioned on our provider
 * account is connected at once; any other stays `pending` until the code
 * sent to it is entered (`verifyVoiceNumber`). Connecting the workspace's
 * own pending number again resends the code (throttled).
 */
export async function connectVoiceNumber(
  actor: VoiceActor,
  input: {
    agentId: string;
    phoneNumber: string;
    provider: VoiceNumberProvider;
  },
  now: Date = new Date(),
): Promise<VoiceNumberClaim> {
  await assertAgentInWorkspace(actor.workspaceId, input.agentId);
  const phoneNumber = normalizePhoneNumber(input.phoneNumber);
  if (!phoneNumber) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "voice.invalid_number",
      message: "Enter the number in international format, e.g. +966112345678",
    });
  }
  const verifier = getVoiceNumberVerifier();
  const isProvisioned =
    (await verifier?.isProvisioned(phoneNumber, {
      workspaceId: actor.workspaceId,
      provider: input.provider,
    })) ?? false;
  const code = isProvisioned ? null : newVerificationCode();
  const codeFields = code
    ? {
        verificationCodeHash: hashVoiceVerificationCode(phoneNumber, code),
        verificationSentAt: now,
      }
    : {};

  let row: VoiceNumberRow;
  try {
    row = await db.transaction(async (tx) => {
      // An unproven claim past its expiry frees the number.
      await tx
        .delete(voiceNumber)
        .where(
          and(
            eq(voiceNumber.phoneNumber, phoneNumber),
            isNull(voiceNumber.verifiedAt),
            lte(voiceNumber.verificationExpiresAt, now),
          ),
        );
      const [existing] = await tx
        .select()
        .from(voiceNumber)
        .where(eq(voiceNumber.phoneNumber, phoneNumber))
        .for("update")
        .limit(1);
      if (existing) {
        if (existing.workspaceId !== actor.workspaceId || existing.verifiedAt) {
          throw numberTaken();
        }
        // The workspace's own unproven claim (pending, or disconnected but
        // kept until it expires so its lock, throttle and expiry hold).
        if (isProvisioned) {
          const [proven] = await tx
            .update(voiceNumber)
            .set({
              agentId: input.agentId,
              status: "connected",
              verifiedAt: now,
              verificationMethod: "provisioned",
              verificationCodeHash: null,
              verificationExpiresAt: null,
            })
            .where(eq(voiceNumber.id, existing.id))
            .returning();
          if (!proven) throw new Error("Voice number could not be updated");
          await recordAuditEvent(
            {
              ...auditMeta(actor),
              action: "voice.number_connected",
              resourceId: proven.id,
              diff: { agentId: proven.agentId, provider: proven.provider },
            },
            tx,
          );
          return proven;
        }
        if (existing.verificationAttempts >= MAX_VOICE_CODE_ATTEMPTS) {
          throw tooManyAttempts();
        }
        const sentAt = existing.verificationSentAt?.getTime() ?? 0;
        if (now.getTime() - sentAt < VOICE_CODE_RESEND_MS) {
          throw new HttpException(HttpStatusCode.TOO_MANY_REQUESTS, {
            code: "voice.code_recently_sent",
            message: "A code was just sent; wait a minute before asking again",
          });
        }
        // Resend: a new code, same expiry and attempt count.
        const [updated] = await tx
          .update(voiceNumber)
          .set({ agentId: input.agentId, status: "pending", ...codeFields })
          .where(eq(voiceNumber.id, existing.id))
          .returning();
        if (!updated) throw new Error("Voice number could not be updated");
        return updated;
      }
      if (!isProvisioned) {
        const [open] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(voiceNumber)
          .where(
            and(
              eq(voiceNumber.workspaceId, actor.workspaceId),
              isNull(voiceNumber.verifiedAt),
              gt(voiceNumber.verificationExpiresAt, now),
            ),
          );
        if ((open?.count ?? 0) >= MAX_OPEN_VOICE_CLAIMS) {
          throw new HttpException(HttpStatusCode.TOO_MANY_REQUESTS, {
            code: "voice.too_many_claims",
            message: "Finish verifying your other numbers first",
          });
        }
      }
      const [inserted] = await tx
        .insert(voiceNumber)
        .values({
          workspaceId: actor.workspaceId,
          agentId: input.agentId,
          phoneNumber,
          provider: input.provider,
          status: isProvisioned ? "connected" : "pending",
          verifiedAt: isProvisioned ? now : null,
          verificationMethod: isProvisioned ? "provisioned" : "code",
          verificationExpiresAt: isProvisioned
            ? null
            : new Date(now.getTime() + VOICE_CLAIM_TTL_MS),
          ...codeFields,
          createdBy: actor.userId,
        })
        .returning();
      if (!inserted) throw new Error("Voice number could not be stored");
      await recordAuditEvent(
        {
          ...auditMeta(actor),
          action: isProvisioned
            ? "voice.number_connected"
            : "voice.number_claimed",
          resourceId: inserted.id,
          diff: { agentId: inserted.agentId, provider: inserted.provider },
        },
        tx,
      );
      return inserted;
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    throw numberTaken();
  }

  let codeSent = false;
  if (code && verifier) {
    try {
      await verifier.sendCode(phoneNumber, code);
      codeSent = true;
    } catch {
      // Not delivered: the owner may ask for a new code at once.
      await db
        .update(voiceNumber)
        .set({ verificationSentAt: null })
        .where(eq(voiceNumber.id, row.id));
    }
  }
  return {
    row,
    verification: {
      method: isProvisioned ? "provisioned" : "code",
      codeSent,
      expiresAt: row.verifiedAt ? null : row.verificationExpiresAt,
    },
  };
}

/**
 * Proves ownership of a pending number with the code sent to it. Wrong
 * codes count against the claim; it locks after `MAX_VOICE_CODE_ATTEMPTS`
 * and frees the number when it expires.
 */
export async function verifyVoiceNumber(
  actor: VoiceActor,
  numberId: string,
  code: string,
  now: Date = new Date(),
): Promise<VoiceNumberRow> {
  const outcome = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(voiceNumber)
      .where(
        and(
          eq(voiceNumber.id, numberId),
          eq(voiceNumber.workspaceId, actor.workspaceId),
        ),
      )
      .for("update")
      .limit(1);
    // A disconnected claim is kept only to hold its limits.
    if (!row || (!row.verifiedAt && row.status === "disabled")) {
      return { kind: "not_found" as const };
    }
    if (row.verifiedAt) return { kind: "verified" as const, row };
    if (
      !row.verificationExpiresAt ||
      row.verificationExpiresAt.getTime() <= now.getTime()
    ) {
      return { kind: "expired" as const };
    }
    if (row.verificationAttempts >= MAX_VOICE_CODE_ATTEMPTS) {
      return { kind: "locked" as const };
    }
    if (!codeMatches(row, code)) {
      // Committed before the error, so every wrong guess counts.
      await tx
        .update(voiceNumber)
        .set({
          verificationAttempts: sql`${voiceNumber.verificationAttempts} + 1`,
        })
        .where(eq(voiceNumber.id, row.id));
      return { kind: "wrong" as const };
    }
    const [verified] = await tx
      .update(voiceNumber)
      .set({
        status: "connected",
        verifiedAt: now,
        verificationCodeHash: null,
        verificationExpiresAt: null,
      })
      .where(eq(voiceNumber.id, row.id))
      .returning();
    if (!verified) throw new Error("Voice number could not be verified");
    await recordAuditEvent(
      {
        ...auditMeta(actor),
        action: "voice.number_verified",
        resourceId: verified.id,
        diff: { method: "code" },
      },
      tx,
    );
    return { kind: "verified" as const, row: verified };
  });

  switch (outcome.kind) {
    case "verified":
      return outcome.row;
    case "not_found":
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "error.not_found",
        message: "Phone number not found",
      });
    case "expired":
      throw new HttpException(HttpStatusCode.GONE, {
        code: "voice.code_expired",
        message: "The code expired; connect the number again",
      });
    case "locked":
      throw tooManyAttempts();
    case "wrong":
      throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
        code: "voice.wrong_code",
        message: "That code is not right",
      });
  }
}

/**
 * Disconnects a number. An unproven claim that has not expired is kept,
 * disabled, until it expires: deleting it would reset its wrong-code lock,
 * resend throttle and expiry, and let a re-claim brute-force or squat.
 */
export async function disconnectVoiceNumber(
  actor: VoiceActor,
  numberId: string,
  now: Date = new Date(),
): Promise<void> {
  await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(voiceNumber)
      .where(
        and(
          eq(voiceNumber.id, numberId),
          eq(voiceNumber.workspaceId, actor.workspaceId),
          isNotTombstone,
        ),
      )
      .for("update")
      .limit(1);
    if (!current) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "error.not_found",
        message: "Phone number not found",
      });
    }
    const holdsLimits =
      !current.verifiedAt &&
      (current.verificationExpiresAt?.getTime() ?? 0) > now.getTime();
    if (holdsLimits) {
      await tx
        .update(voiceNumber)
        .set({ status: "disabled", verificationCodeHash: null })
        .where(eq(voiceNumber.id, current.id));
    } else {
      await tx.delete(voiceNumber).where(eq(voiceNumber.id, current.id));
    }
    await recordAuditEvent(
      {
        ...auditMeta(actor),
        action: "voice.number_disconnected",
        resourceId: current.id,
        diff: { agentId: current.agentId, provider: current.provider },
      },
      tx,
    );
  });
}

export function serializeVoiceCall(row: VoiceCallRow) {
  return {
    id: row.id,
    voiceNumberId: row.voiceNumberId,
    conversationId: row.conversationId,
    fromNumber: row.fromNumber,
    toNumber: row.toNumber,
    status: row.status,
    endReason: row.endReason,
    startedAt: row.startedAt,
    answeredAt: row.answeredAt,
    endedAt: row.endedAt,
    durationSeconds: row.durationSeconds,
    billedMinutes: row.billedMinutes,
  };
}

export function listVoiceCalls(workspaceId: string, limit = 50) {
  return db
    .select()
    .from(voiceCall)
    .where(eq(voiceCall.workspaceId, workspaceId))
    .orderBy(desc(voiceCall.startedAt))
    .limit(limit);
}

// ---------------------------------------------------------------------------
// Calls
// ---------------------------------------------------------------------------

export interface InboundCallRequest {
  provider: string;
  providerCallId: string;
  /** Caller number (may be withheld). */
  from: string;
  /** Dialled number. */
  to: string;
}

export type InboundCallDecision =
  | {
      kind: "answer";
      call: VoiceCallRow;
      foundAgent: AgentRow;
      /** Longest the call may last: the plan's minutes left. */
      maxDurationMs: number;
    }
  | {
      kind: "reject";
      reason: "unknown_number" | "agent_inactive" | "no_minutes" | "duplicate";
    };

async function findOrCreateCallerContact(
  workspaceId: string,
  phone: string | null,
  visitorId: string,
): Promise<string> {
  if (phone) {
    // One contact per (workspace, phone), shared with WhatsApp.
    await db
      .insert(contact)
      .values({ workspaceId, phone, channel: "voice" })
      .onConflictDoNothing({ target: [contact.workspaceId, contact.phone] });
    const [row] = await db
      .select({ id: contact.id })
      .from(contact)
      .where(
        and(eq(contact.workspaceId, workspaceId), eq(contact.phone, phone)),
      )
      .limit(1);
    if (row) return row.id;
  }
  const [created] = await db
    .insert(contact)
    .values({ workspaceId, visitorId, channel: "voice" })
    .returning({ id: contact.id });
  if (!created) throw new Error("Caller contact could not be created");
  return created.id;
}

/** Answers or refuses one inbound call; never throws for a known refusal. */
export async function startInboundCall(
  request: InboundCallRequest,
  now: Date = new Date(),
): Promise<InboundCallDecision> {
  const to = normalizePhoneNumber(request.to);
  const [number] = to
    ? await db
        .select()
        .from(voiceNumber)
        .where(
          and(
            eq(voiceNumber.phoneNumber, to),
            // Only a proven number routes (#751); pending claims are ignored.
            eq(voiceNumber.status, "connected"),
            isNotNull(voiceNumber.verifiedAt),
          ),
        )
        .limit(1)
    : [];
  if (!number) {
    return { kind: "reject", reason: "unknown_number" };
  }

  const from = normalizePhoneNumber(request.from);
  const base = {
    workspaceId: number.workspaceId,
    voiceNumberId: number.id,
    provider: request.provider,
    providerCallId: request.providerCallId,
    fromNumber: from ?? "anonymous",
    toNumber: number.phoneNumber,
    startedAt: now,
  };
  const refuse = async (
    reason: "agent_inactive" | "no_minutes",
  ): Promise<InboundCallDecision> => {
    await db
      .insert(voiceCall)
      .values({ ...base, status: "rejected", endReason: reason, endedAt: now })
      .onConflictDoNothing();
    return { kind: "reject", reason };
  };

  const [foundAgent] = await db
    .select()
    .from(agent)
    .where(
      and(
        eq(agent.id, number.agentId),
        eq(agent.workspaceId, number.workspaceId),
        eq(agent.status, "active"),
      ),
    )
    .limit(1);
  if (!foundAgent) return refuse("agent_inactive");

  const callId = crypto.randomUUID();
  const visitorId = `voice:${callId}`;
  const contactId = await findOrCreateCallerContact(
    number.workspaceId,
    from,
    visitorId,
  );
  try {
    const call = await db.transaction(async (tx) => {
      // Quota check and reservation are atomic per workspace.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`voice-minutes:${number.workspaceId}`}))`,
      );
      const quota = await getVoiceMinuteQuota(number.workspaceId, now, tx);
      const allowedMinutes = Math.min(quota.remaining, MAX_CALL_MINUTES);
      if (allowedMinutes <= 0) return null;
      const [conv] = await tx
        .insert(conversation)
        .values({
          workspaceId: number.workspaceId,
          agentId: number.agentId,
          contactId,
          visitorId,
          channel: "voice",
          status: "active",
          handlingMode: "ai",
        })
        .returning({ id: conversation.id });
      if (!conv) throw new Error("Call conversation could not be created");
      const [row] = await tx
        .insert(voiceCall)
        .values({
          ...base,
          id: callId,
          conversationId: conv.id,
          contactId,
          status: "in_progress",
          answeredAt: now,
          allowedMinutes,
        })
        .returning();
      if (!row) throw new Error("Call could not be stored");
      return row;
    });
    if (!call) {
      // The contact may stay: it is the caller's, shared across channels.
      return refuse("no_minutes");
    }
    return {
      kind: "answer",
      call,
      foundAgent,
      maxDurationMs: call.allowedMinutes * 60_000,
    };
  } catch (error) {
    // The provider redelivered a call already being handled.
    if (isUniqueViolation(error))
      return { kind: "reject", reason: "duplicate" };
    throw error;
  }
}

/**
 * Stores one caller utterance and returns the agent's spoken reply (null
 * when a teammate handles the conversation or nothing was stored). Replies
 * are taken from the conversation's pending agent messages and marked sent.
 */
export async function respondToCaller(
  call: VoiceCallRow,
  foundAgent: AgentRow,
  utterance: string,
  options: {
    turn: number;
    signal?: AbortSignal;
    waitUntil?: (task: Promise<unknown>) => void;
  },
): Promise<string | null> {
  const conversationId = call.conversationId;
  const content = utterance.trim().slice(0, MAX_UTTERANCE_CHARS);
  if (!conversationId || !content) return null;

  const recorded = await recordVisitorMessage({
    workspaceId: call.workspaceId,
    conversationId,
    content,
    providerMessageId: `voice:${call.id}:${options.turn}`,
    metadata: { channel: "voice", type: "text", voice: { callId: call.id } },
  });
  if (recorded.aiAnswers) {
    const res = await executeGroundedChatTurn({
      foundAgent,
      workspaceId: call.workspaceId,
      visitorId: "",
      channel: "voice",
      conversationId,
      recordedVisitorMessage: recorded,
      messages: [{ role: "user", content }],
      abortSignal: options.signal,
      waitUntil: options.waitUntil,
    });
    // The reply is stored (`pending`) when the stream completes.
    await res.text();
  }
  return takePendingVoiceReplies(call.workspaceId, conversationId);
}

/** The conversation's pending replies, oldest first, marked sent. */
export async function takePendingVoiceReplies(
  workspaceId: string,
  conversationId: string,
): Promise<string | null> {
  const rows = await db
    .update(message)
    .set({ deliveryStatus: "sent" })
    .where(
      and(
        eq(message.conversationId, conversationId),
        // A teammate's typed reply after a handoff is spoken too.
        inArray(message.senderType, ["agent", "human"]),
        eq(message.deliveryStatus, "pending"),
        sql`exists (select 1 from ${conversation} where ${conversation.id} = ${message.conversationId} and ${conversation.workspaceId} = ${workspaceId})`,
      ),
    )
    .returning({ content: message.content, createdAt: message.createdAt });
  if (rows.length === 0) return null;
  return rows
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .map((r) => r.content)
    .join("\n");
}

/** English, stored like other system events; the inbox localizes it. */
function callEndedText(status: VoiceCallRow["status"], seconds: number) {
  const mm = Math.floor(seconds / 60);
  const ss = String(seconds % 60).padStart(2, "0");
  return status === "completed"
    ? `Call ended after ${mm}:${ss}.`
    : `Call failed after ${mm}:${ss}.`;
}

/**
 * Ends a call once: duration from answer to now, minutes billed (rounded
 * up), and a system event in its thread. A second end is a no-op.
 */
export async function endInboundCall(
  callId: string,
  outcome: { status: "completed" | "failed"; reason?: string },
  now: Date = new Date(),
): Promise<VoiceCallRow | null> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(voiceCall)
      .where(and(eq(voiceCall.id, callId), isNull(voiceCall.endedAt)))
      .for("update")
      .limit(1);
    if (!current) return null;
    const answeredAt = current.answeredAt ?? now;
    // Every started second counts, so an answered call bills a minute.
    const durationSeconds = Math.max(
      0,
      Math.ceil((now.getTime() - answeredAt.getTime()) / 1000),
    );
    const [row] = await tx
      .update(voiceCall)
      .set({
        status: outcome.status,
        endReason: outcome.reason ?? null,
        endedAt: now,
        durationSeconds,
        billedMinutes: billedVoiceMinutes(durationSeconds),
      })
      .where(eq(voiceCall.id, callId))
      .returning();
    if (!row) return null;
    if (row.conversationId) {
      await tx.insert(message).values({
        conversationId: row.conversationId,
        senderType: "system",
        content: callEndedText(row.status, durationSeconds),
        metadata: {
          voiceCall: {
            callId: row.id,
            status: row.status,
            durationSeconds,
          },
        },
        createdAt: sql`clock_timestamp()`,
      });
      await tx
        .update(conversation)
        .set({ lastMessageAt: now })
        .where(eq(conversation.id, row.conversationId));
    }
    return row;
  });
}
