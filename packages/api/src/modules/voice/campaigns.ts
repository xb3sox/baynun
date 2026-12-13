/**
 * Outbound AI call campaigns (issue #530).
 *
 * The owner picks one of the workspace's numbers (its agent talks), a
 * contact segment, a goal, an opening sentence, calling hours and days, and
 * a retry rule. The worker pass (`runVoiceCampaignPass`) starts new
 * campaigns (the segment's contacts with a phone number; opted-out ones are
 * skipped), then places due calls through the #481 dialer: only inside the
 * calling window, only while the contact has not opted out on any channel,
 * and only with plan minutes reserved. The bridge runs `handleOutboundCall`
 * when the callee answers and `endOutboundCall` when a call ends. Each
 * contact ends with one result: goal reached, follow-up needed, answered,
 * no answer (every attempt), opted out, skipped or stopped.
 *
 * Calls stay refused while no telephony or speech provider is configured.
 */
import * as z from "zod";

import { and, asc, desc, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  contact,
  contactSegment,
  conversation,
  message,
  voiceCall,
  voiceCampaign,
  voiceCampaignContact,
  voiceNumber,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { recordAuditEvent } from "../audit/service";
import { recordVisitorMessage } from "../escalation/handoff";
import { isValidTimeZone } from "../missions/quiet-hours";
import { safeErrorInfo } from "../whatsapp/service";
import { CALLING_HOURS_LIMIT, DEFAULT_CALLING_DAYS } from "./calling-hours";
import { endOutboundCall, stopQueued } from "./campaign-pass";
import { isCallOptOutRequest, recordVoiceOptOut } from "./consent";
import { getVoiceDialer } from "./dialer";
import { getVoiceProviders } from "./providers";
import { respondToCaller, voiceLanguageOf } from "./service";
import { runVoiceSession } from "./session";

import type { AuditTx } from "../audit/service";
import type { CallTransport, VoiceProviders } from "./providers";
import type { VoiceActor } from "./service";
import type { VoiceSessionControls, VoiceSessionEvent } from "./session";
import type { LanguageModel } from "ai";

export {
  allowedCallTime,
  endOutboundCall,
  getVoiceDialer,
  runVoiceCampaignPass,
  VOICE_CAMPAIGN_BATCH_SIZE,
} from "./campaign-pass";
export type {
  OutboundCallEnd,
  VoiceCampaignPassOptions,
  VoiceCampaignPassResult,
} from "./campaign-pass";

type CampaignRow = typeof voiceCampaign.$inferSelect;
type CallRow = typeof voiceCall.$inferSelect;
type AgentRow = typeof agent.$inferSelect;

const OPT_OUT_HINT = {
  ar: "إذا ما تبي نتصل عليك مرة ثانية، قل: توقف.",
  en: "If you'd rather not get these calls, just say stop.",
} as const;

const OPT_OUT_GOODBYE = {
  ar: "أبشر، ما راح نتصل عليك مرة ثانية. مع السلامة.",
  en: "Understood, we won't call you again. Goodbye.",
} as const;

// ---------------------------------------------------------------------------
// Owner actions
// ---------------------------------------------------------------------------

export const createVoiceCampaignSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    goal: z.string().trim().min(3).max(500),
    openingText: z.string().trim().min(3).max(500),
    voiceNumberId: z.string().trim().min(1).max(128),
    segmentId: z.string().trim().min(1).max(128),
    maxAttempts: z.number().int().min(1).max(5).default(2),
    retryAfterMinutes: z.number().int().min(15).max(10_080).default(120),
    callingHours: z
      .object({
        start: z.number().int().min(CALLING_HOURS_LIMIT.start).max(23),
        end: z.number().int().min(1).max(CALLING_HOURS_LIMIT.end),
      })
      .refine((h) => h.start < h.end, {
        message: "Calling hours must end after they start",
      })
      .default({ ...CALLING_HOURS_LIMIT }),
    callingDays: z
      .array(z.number().int().min(0).max(6))
      .min(1)
      .max(7)
      .default([...DEFAULT_CALLING_DAYS])
      .transform((days) => [...new Set(days)].sort((a, b) => a - b)),
    timezone: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .refine(isValidTimeZone, { message: "Unknown time zone" })
      .default("Asia/Riyadh"),
  })
  .strict();

export type CreateVoiceCampaignInput = z.infer<
  typeof createVoiceCampaignSchema
>;

function notFound(what: string): HttpException {
  return new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "error.not_found",
    message: `${what} not found`,
  });
}

function conflict(code: string, text: string): HttpException {
  return new HttpException(HttpStatusCode.CONFLICT, { code, message: text });
}

function audit(
  actor: VoiceActor,
  action: string,
  resourceId: string,
  diff: Record<string, unknown>,
  tx: AuditTx,
) {
  return recordAuditEvent(
    {
      workspaceId: actor.workspaceId,
      actorType: "user",
      actorId: actor.userId,
      action,
      resourceType: "voice_campaign",
      resourceId,
      diff,
      ipAddress: actor.ipAddress ?? null,
      userAgent: actor.userAgent ?? null,
    },
    tx,
  );
}

export function serializeVoiceCampaign(
  row: CampaignRow,
  stats: Record<string, number> = {},
) {
  return {
    id: row.id,
    name: row.name,
    goal: row.goal,
    openingText: row.openingText,
    voiceNumberId: row.voiceNumberId,
    segmentId: row.segmentId,
    maxAttempts: row.maxAttempts,
    retryAfterMinutes: row.retryAfterMinutes,
    callingHours: { start: row.callingStart, end: row.callingEnd },
    callingDays: row.callingDays,
    timezone: row.timezone,
    status: row.status,
    statusReason: row.statusReason,
    contactCount: row.contactCount,
    stats,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    createdAt: row.createdAt,
  };
}

/** Starts a campaign; the worker resolves the segment on its next pass. */
export async function createVoiceCampaign(
  actor: VoiceActor,
  input: CreateVoiceCampaignInput,
) {
  if (!getVoiceProviders() || !getVoiceDialer()) {
    throw conflict(
      "voice.providers_unavailable",
      "Outbound calls need a telephony and speech provider",
    );
  }
  const row = await db.transaction(async (tx) => {
    const [number] = await tx
      .select({
        id: voiceNumber.id,
        status: voiceNumber.status,
        verifiedAt: voiceNumber.verifiedAt,
      })
      .from(voiceNumber)
      .where(
        and(
          eq(voiceNumber.id, input.voiceNumberId),
          eq(voiceNumber.workspaceId, actor.workspaceId),
        ),
      )
      .limit(1);
    if (!number) throw notFound("Phone number");
    // Calls go out only from a number proven to be the workspace's (#751).
    if (number.status !== "connected" || !number.verifiedAt) {
      throw conflict(
        "voice.number_disabled",
        "The phone number is disabled or not verified",
      );
    }
    const [segment] = await tx
      .select({ id: contactSegment.id })
      .from(contactSegment)
      .where(
        and(
          eq(contactSegment.id, input.segmentId),
          eq(contactSegment.workspaceId, actor.workspaceId),
        ),
      )
      .limit(1);
    if (!segment) throw notFound("Segment");

    const [created] = await tx
      .insert(voiceCampaign)
      .values({
        workspaceId: actor.workspaceId,
        name: input.name,
        goal: input.goal,
        openingText: input.openingText,
        voiceNumberId: number.id,
        segmentId: segment.id,
        maxAttempts: input.maxAttempts,
        retryAfterMinutes: input.retryAfterMinutes,
        callingStart: input.callingHours.start,
        callingEnd: input.callingHours.end,
        callingDays: input.callingDays,
        timezone: input.timezone,
        createdBy: actor.userId,
      })
      .returning();
    if (!created) throw new Error("Voice campaign could not be stored");
    await audit(
      actor,
      "voice.campaign_created",
      created.id,
      {
        voiceNumberId: number.id,
        segmentId: segment.id,
        maxAttempts: input.maxAttempts,
        retryAfterMinutes: input.retryAfterMinutes,
        callingHours: input.callingHours,
        callingDays: input.callingDays,
        timezone: input.timezone,
      },
      tx,
    );
    return created;
  });
  return serializeVoiceCampaign(row);
}

async function statsOf(campaignIds: string[]) {
  const stats = new Map<string, Record<string, number>>();
  if (campaignIds.length === 0) return stats;
  const rows = await db
    .select({
      campaignId: voiceCampaignContact.campaignId,
      status: voiceCampaignContact.status,
      count: sql<number>`count(*)::int`,
    })
    .from(voiceCampaignContact)
    .where(inArray(voiceCampaignContact.campaignId, campaignIds))
    .groupBy(voiceCampaignContact.campaignId, voiceCampaignContact.status);
  for (const row of rows) {
    const entry = stats.get(row.campaignId) ?? {};
    entry[row.status] = row.count;
    stats.set(row.campaignId, entry);
  }
  return stats;
}

export async function listVoiceCampaigns(workspaceId: string) {
  const rows = await db
    .select()
    .from(voiceCampaign)
    .where(eq(voiceCampaign.workspaceId, workspaceId))
    .orderBy(desc(voiceCampaign.createdAt))
    .limit(100);
  const stats = await statsOf(rows.map((r) => r.id));
  return rows.map((r) => serializeVoiceCampaign(r, stats.get(r.id)));
}

/** One campaign and its result per contact. */
export async function getVoiceCampaign(
  workspaceId: string,
  campaignId: string,
) {
  const [row] = await db
    .select()
    .from(voiceCampaign)
    .where(
      and(
        eq(voiceCampaign.id, campaignId),
        eq(voiceCampaign.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  if (!row) throw notFound("Campaign");
  const contacts = await db
    .select({
      contactId: voiceCampaignContact.contactId,
      name: contact.name,
      phone: voiceCampaignContact.phone,
      status: voiceCampaignContact.status,
      statusReason: voiceCampaignContact.statusReason,
      attempts: voiceCampaignContact.attempts,
      answered: voiceCampaignContact.answered,
      nextCallAt: voiceCampaignContact.nextCallAt,
      lastCallId: voiceCampaignContact.lastCallId,
      lastCalledAt: voiceCampaignContact.lastCalledAt,
      conversationId: voiceCall.conversationId,
      completedAt: voiceCampaignContact.completedAt,
    })
    .from(voiceCampaignContact)
    .innerJoin(contact, eq(contact.id, voiceCampaignContact.contactId))
    .leftJoin(voiceCall, eq(voiceCall.id, voiceCampaignContact.lastCallId))
    .where(
      and(
        eq(voiceCampaignContact.campaignId, row.id),
        eq(voiceCampaignContact.workspaceId, workspaceId),
      ),
    )
    .orderBy(asc(voiceCampaignContact.createdAt), asc(voiceCampaignContact.id))
    .limit(5_000);
  const stats = await statsOf([row.id]);
  return {
    campaign: serializeVoiceCampaign(row, stats.get(row.id)),
    contacts,
  };
}

/** Stops a running campaign: no new call is placed; live calls finish. */
export async function cancelVoiceCampaign(
  actor: VoiceActor,
  campaignId: string,
  now: Date = new Date(),
) {
  const row = await db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(voiceCampaign)
      .where(
        and(
          eq(voiceCampaign.id, campaignId),
          eq(voiceCampaign.workspaceId, actor.workspaceId),
        ),
      )
      .limit(1)
      .for("update");
    if (!current) throw notFound("Campaign");
    if (current.status !== "running") {
      throw conflict("voice.campaign_not_running", "The campaign has ended");
    }
    const [updated] = await tx
      .update(voiceCampaign)
      .set({ status: "cancelled", completedAt: now })
      .where(eq(voiceCampaign.id, current.id))
      .returning();
    await stopQueued(tx, current.id, "campaign_cancelled", now);
    await audit(actor, "voice.campaign_cancelled", current.id, {}, tx);
    return updated ?? current;
  });
  return serializeVoiceCampaign(row);
}

// ---------------------------------------------------------------------------
// The call itself
// ---------------------------------------------------------------------------

interface AnsweredOutboundCall {
  call: CallRow;
  foundAgent: AgentRow;
  campaign: CampaignRow;
  opening: string;
}

function languageOf(foundAgent: Pick<AgentRow, "branding">) {
  return voiceLanguageOf(foundAgent) === "en-US" ? "en" : "ar";
}

/**
 * The callee answered: opens the call's inbox thread with the campaign's
 * opening sentence (and how to stop calls). Null when the call is unknown,
 * already answered or ended, or its agent is inactive.
 */
export async function answerOutboundCall(
  callId: string,
  now: Date = new Date(),
): Promise<AnsweredOutboundCall | null> {
  const [found] = await db
    .select({ call: voiceCall, row: voiceCampaignContact })
    .from(voiceCall)
    .innerJoin(
      voiceCampaignContact,
      eq(voiceCampaignContact.lastCallId, voiceCall.id),
    )
    .where(
      and(
        eq(voiceCall.id, callId),
        eq(voiceCall.direction, "outbound"),
        eq(voiceCall.status, "ringing"),
      ),
    )
    .limit(1);
  if (!found) return null;
  const [campaign] = await db
    .select()
    .from(voiceCampaign)
    .where(eq(voiceCampaign.id, found.row.campaignId))
    .limit(1);
  const [foundAgent] = found.call.voiceNumberId
    ? await db
        .select({ agent })
        .from(voiceNumber)
        .innerJoin(agent, eq(agent.id, voiceNumber.agentId))
        .where(
          and(
            eq(voiceNumber.id, found.call.voiceNumberId),
            eq(agent.workspaceId, found.call.workspaceId),
            eq(agent.status, "active"),
          ),
        )
        .limit(1)
    : [];
  if (!campaign || !foundAgent) {
    await endOutboundCall(
      callId,
      { status: "failed", reason: "agent_inactive" },
      { now, model: null },
    );
    return null;
  }

  const lang = languageOf(foundAgent.agent);
  const opening = `${campaign.openingText} ${OPT_OUT_HINT[lang]}`;
  const call = await db.transaction(async (tx) => {
    const [conv] = await tx
      .insert(conversation)
      .values({
        workspaceId: found.call.workspaceId,
        agentId: foundAgent.agent.id,
        contactId: found.row.contactId,
        visitorId: `voice:${callId}`,
        channel: "voice",
        status: "active",
        handlingMode: "ai",
      })
      .returning({ id: conversation.id });
    if (!conv) throw new Error("Call conversation could not be created");
    await tx.insert(message).values({
      conversationId: conv.id,
      senderType: "agent",
      content: opening,
      deliveryStatus: "sent",
      metadata: {
        channel: "voice",
        voice: { callId, voiceCampaignId: campaign.id },
      },
    });
    const [updated] = await tx
      .update(voiceCall)
      .set({ status: "in_progress", answeredAt: now, conversationId: conv.id })
      .where(and(eq(voiceCall.id, callId), eq(voiceCall.status, "ringing")))
      .returning();
    if (!updated) throw new Error("Call was answered twice");
    return updated;
  });
  await db
    .update(voiceCampaignContact)
    .set({ answered: true })
    .where(eq(voiceCampaignContact.id, found.row.id));
  return { call, foundAgent: foundAgent.agent, campaign, opening };
}

/**
 * One callee utterance: a request to stop calls is recorded at once (the
 * contact is opted out of calls, the goodbye is spoken even if overtaken
 * and the session hangs up, taking no further turn); anything else is
 * answered like an inbound caller, toward the campaign's goal.
 */
export async function respondToCallee(
  answered: AnsweredOutboundCall,
  utterance: string,
  options: {
    turn: number;
    signal?: AbortSignal;
    waitUntil?: (task: Promise<unknown>) => void;
    controls: Pick<VoiceSessionControls, "end">;
  },
): Promise<string | null> {
  const { call, foundAgent } = answered;
  if (!isCallOptOutRequest(utterance) || !call.conversationId) {
    return respondToCaller(call, foundAgent, utterance, {
      turn: options.turn,
      signal: options.signal,
      waitUntil: options.waitUntil,
      outboundGoal: answered.campaign.goal,
    });
  }
  const now = new Date();
  await recordVisitorMessage({
    workspaceId: call.workspaceId,
    conversationId: call.conversationId,
    content: utterance.trim().slice(0, 2_000),
    providerMessageId: `voice:${call.id}:${options.turn}`,
    metadata: { channel: "voice", type: "text", voice: { callId: call.id } },
  });
  if (call.contactId) {
    await recordVoiceOptOut({
      workspaceId: call.workspaceId,
      contactId: call.contactId,
      callId: call.id,
      eventAt: now,
    });
  }
  await db
    .update(voiceCampaignContact)
    .set({
      status: "opted_out",
      statusReason: "asked_on_call",
      answered: true,
      completedAt: now,
    })
    .where(
      and(
        eq(voiceCampaignContact.lastCallId, call.id),
        eq(voiceCampaignContact.status, "calling"),
      ),
    );
  const goodbye = OPT_OUT_GOODBYE[languageOf(foundAgent)];
  await db.insert(message).values({
    conversationId: call.conversationId,
    senderType: "agent",
    content: goodbye,
    deliveryStatus: "sent",
    metadata: { channel: "voice", voice: { callId: call.id } },
  });
  options.controls.end({ hangup: true });
  return goodbye;
}

export type OutboundCallOutcome =
  | { answered: false; reason: string }
  | { answered: true; callId: string; status: "completed" | "failed" };

/**
 * Runs one answered outbound call end to end (the #481 bridge calls this
 * with the call's audio): open, converse, then store the call and the
 * contact's result.
 */
export async function handleOutboundCall(input: {
  callId: string;
  transport: CallTransport;
  providers?: VoiceProviders;
  /** Judges the result; defaults to the utility model when live. */
  model?: LanguageModel | null;
  onEvent?: (event: VoiceSessionEvent) => void;
}): Promise<OutboundCallOutcome> {
  const providers = input.providers ?? getVoiceProviders();
  if (!providers) {
    await input.transport.hangup();
    await endOutboundCall(
      input.callId,
      { status: "failed", reason: "not_configured" },
      { model: null },
    );
    return { answered: false, reason: "not_configured" };
  }
  let answered: AnsweredOutboundCall | null = null;
  try {
    answered = await answerOutboundCall(input.callId);
  } catch (error) {
    logger.error(
      { ...safeErrorInfo(error), callId: input.callId },
      "Outbound voice call could not be answered",
    );
    await input.transport.hangup();
    await endOutboundCall(
      input.callId,
      { status: "failed", reason: "error" },
      { model: null },
    );
    return { answered: false, reason: "error" };
  }
  if (!answered) {
    await input.transport.hangup();
    return { answered: false, reason: "not_found" };
  }

  const limit = new AbortController();
  const timer = setTimeout(
    () => limit.abort(),
    answered.call.allowedMinutes * 60_000,
  );
  const pending: Array<Promise<unknown>> = [];
  let stopRequested = false;
  let status: "completed" | "failed" = "completed";
  let reason: string | undefined;
  let endedAt: Date | undefined;
  try {
    let turn = 0;
    await runVoiceSession({
      providers,
      transport: input.transport,
      language: voiceLanguageOf(answered.foundAgent),
      greeting: answered.opening,
      signal: limit.signal,
      onEvent: input.onEvent,
      respond: (utterance, signal, controls) =>
        respondToCallee(answered, utterance, {
          turn: ++turn,
          signal,
          waitUntil: (task) => pending.push(task),
          controls: {
            end: (options) => {
              stopRequested = true;
              controls.end(options);
            },
          },
        }),
    });
    endedAt = new Date();
    if (stopRequested) reason = "contact_opted_out";
    else if (limit.signal.aborted) reason = "minutes_exhausted";
  } catch (error) {
    endedAt = new Date();
    status = "failed";
    reason = "error";
    logger.error(
      { ...safeErrorInfo(error), callId: input.callId },
      "Outbound voice call failed",
    );
    await input.transport.hangup();
  } finally {
    clearTimeout(timer);
    await Promise.allSettled(pending);
    await endOutboundCall(
      input.callId,
      { status, reason },
      { now: endedAt, model: input.model },
    );
  }
  return { answered: true, callId: input.callId, status };
}
