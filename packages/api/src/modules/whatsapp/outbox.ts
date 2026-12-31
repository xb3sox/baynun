/**
 * WhatsApp outbound outbox (issue #66, slice 1): durable send jobs, the
 * worker that drains them, delivery-status webhooks and the sweeper.
 *
 * Flow: a `pending` agent/staff message on a WhatsApp conversation is queued
 * by `sendWhatsAppMessage` in the SAME transaction that stores it. The worker
 * claims a job (`FOR UPDATE SKIP LOCKED`), re-checks everything under the
 * message row lock, commits the job as `sending` (the idempotency marker),
 * calls the provider outside any transaction, then records the result.
 *
 * Delivery guarantee: at most one provider call per message per (re)queue,
 * never an automatic duplicate.
 * - A job runs twice (two workers, a replay): only one claim can move it from
 *   `queued` to `sending`, and a claim also skips a message that is no longer
 *   `pending` or already has a provider id.
 * - Retryable failures (the provider certainly did not accept: connect
 *   error, 429, a 5xx carrying Meta's own error) go back to `queued` with
 *   exponential backoff, up to `MAX_SEND_ATTEMPTS`, then fail permanently.
 * - An ambiguous outcome (timeout after the request left, a bare 5xx, a
 *   crash between the provider call and the commit) leaves the job
 *   `sending`; it is NEVER re-sent. Each (re)queue gets a fresh `callback_id`
 *   sent as `biz_opaque_callback_data`, which Meta echoes in status
 *   webhooks, so a send that did go out is reconciled by the webhook (a late
 *   status of an EARLIER attempt never matches a retry).
 *   If no status arrives within `UNCONFIRMED_AFTER_MS`, the sweeper marks the
 *   message `failed` (`delivery_unconfirmed`); a staff retry may then
 *   duplicate a message Meta accepted but never reported.
 *
 * Tenancy: a job only ever uses the connection named in its conversation's
 * thread key (`wa:<connectionId>:<contactId>`) AND owned by the message's
 * workspace; status webhooks match only messages of the verified connection.
 */
import { and, eq, inArray, isNull, lt, or, sql } from "@workspace/db";
import {
  consumeRateLimitBuckets,
  rateLimitDb,
  withRateLimitTimeout,
} from "@workspace/db/rate-limit";
import {
  channelConnection,
  contact,
  conversation,
  message,
  notification,
  whatsappSendJob,
  whatsappTemplate,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";
import { generateId } from "@workspace/shared/utils";

import { env } from "../../env";
import { interactiveOf, quickRepliesOf } from "../chat/quick-replies";
import {
  MISSION_BLOCK_MESSAGES,
  missionSendBlock,
} from "../missions/send-guard";
import { decryptWorkspaceSecret } from "../tools/secrets-vault";
import {
  CHOICES_SENT_AS_KEY,
  META_OUTSIDE_WINDOW_CODE,
  whatsappChoicesForm,
} from "./graph-provider";
import { selectWhatsAppProvider, whatsappSecretAad } from "./provider";
import { getWhatsAppThreadState } from "./window";

import type { AuditTx } from "../audit/service";
import type {
  WhatsAppChoice,
  WhatsAppProvider,
  WhatsAppSendFailure,
  WhatsAppSendResult,
} from "./provider";

type ConnectionRow = typeof channelConnection.$inferSelect;
type DeliveryStatus = (typeof message.$inferSelect)["deliveryStatus"];

export const MAX_SEND_ATTEMPTS = 5;
const BACKOFF_BASE_MS = 5_000;
const BACKOFF_MAX_MS = 10 * 60_000;
export const SENDS_PER_CONNECTION_PER_MINUTE = 600;
/** How long a `sending` job waits for a status webhook before failing. */
export const UNCONFIRMED_AFTER_MS = 15 * 60_000;
/** Pending messages older than this are not auto-sent by the backfill. */
export const BACKFILL_MAX_AGE_MS = 24 * 60 * 60_000;
const SWEEP_BATCH = 200;
const OUTBOUND_SENDER_TYPES = ["agent", "human"] as const;
const THREAD_KEY = /^wa:([^:]+):([^:]+)$/;

/** Stored on `message.metadata.deliveryError` for a failed send. */
export interface WhatsAppDeliveryError {
  code: string;
  message: string;
  providerCode: number | null;
  /** Where the verdict came from. */
  source: "send" | "webhook" | "system";
  at: string;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** Stored on `message.metadata.whatsappTemplate` for a template send. */
export interface WhatsAppTemplatePayload {
  templateId: string;
  name: string;
  languageCode: string;
  /** Sets the fee; kept here so it outlives the template (#1101). */
  category?: string;
  parameters: string[];
}

export function templatePayloadOf(
  metadata: Record<string, unknown> | null | undefined,
): WhatsAppTemplatePayload | null {
  const raw = metadata?.whatsappTemplate as
    | Partial<WhatsAppTemplatePayload>
    | undefined;
  if (
    !raw ||
    typeof raw.name !== "string" ||
    typeof raw.languageCode !== "string" ||
    !Array.isArray(raw.parameters) ||
    !raw.parameters.every((p) => typeof p === "string")
  )
    return null;
  return {
    templateId: typeof raw.templateId === "string" ? raw.templateId : "",
    name: raw.name,
    languageCode: raw.languageCode,
    parameters: raw.parameters,
  };
}

/** Why a send is refused before it reaches the provider. */
export type WhatsAppPolicyCode = "outside_service_window" | "contact_opted_out";

export const POLICY_MESSAGES: Record<WhatsAppPolicyCode, string> = {
  outside_service_window:
    "The 24-hour WhatsApp reply window has closed; send an approved template",
  contact_opted_out:
    "The contact opted out of business-initiated WhatsApp messages",
};

/**
 * Meta's messaging rules for one send: free-form text only inside the 24h
 * customer service window; templates (allowed any time) never to a contact
 * who opted out. Null when the send may go ahead (or the thread is not a
 * WhatsApp thread: the worker reports that itself).
 */
export async function checkWhatsAppSendPolicy(
  executor: AuditTx | typeof db,
  input: {
    workspaceId: string;
    conversationId: string;
    kind: "text" | "template";
    now?: Date;
  },
): Promise<WhatsAppPolicyCode | null> {
  const state = await getWhatsAppThreadState(
    executor,
    input.workspaceId,
    input.conversationId,
    input.now,
  );
  if (!state) return null;
  if (input.kind === "template") {
    return state.optedOut ? "contact_opted_out" : null;
  }
  return state.windowOpen ? null : "outside_service_window";
}

export type WhatsAppEnqueueResult =
  | { queued: true }
  | { queued: false; code: WhatsAppPolicyCode };

/**
 * The single outbound entry point: queues a stored `pending` agent or staff
 * message for the worker, in the caller's transaction, so a message never
 * exists without its job (nor a job without its message). Re-queues a
 * settled job (`failed`/`done`) for a retry; never touches one that is
 * queued or in flight.
 *
 * A send Meta would refuse is not queued: free-form text outside the 24h
 * window (`outside_service_window`) or a template to an opted-out contact
 * (`contact_opted_out`). The message is then stored `failed` with that
 * reason (staff are notified) and the result says so, so a caller that can
 * still answer its client (the inbox) refuses instead. The worker checks
 * again at send time (a job can wait in backoff past the window).
 *
 * `bulk` (campaign sends) puts the job in the low-priority lane: the worker
 * claims it only when no other job is due, so customer replies never wait
 * behind a campaign. A re-queue takes the lane of the new request.
 */
export async function sendWhatsAppMessage(
  tx: AuditTx,
  input: { workspaceId: string; messageId: string; bulk?: boolean },
): Promise<WhatsAppEnqueueResult> {
  const bulk = input.bulk === true;
  const [msg] = await tx
    .select({
      conversationId: message.conversationId,
      metadata: message.metadata,
    })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(
      and(
        eq(message.id, input.messageId),
        eq(conversation.workspaceId, input.workspaceId),
      ),
    )
    .limit(1);
  if (msg) {
    const code = await checkWhatsAppSendPolicy(tx, {
      workspaceId: input.workspaceId,
      conversationId: msg.conversationId,
      kind: templatePayloadOf(msg.metadata) ? "template" : "text",
    });
    if (code) {
      await failMessage(
        tx,
        {
          workspaceId: input.workspaceId,
          conversationId: msg.conversationId,
          messageId: input.messageId,
        },
        deliveryError(permanent(code, POLICY_MESSAGES[code]), "system"),
      );
      return { queued: false, code };
    }
  }

  await tx
    .insert(whatsappSendJob)
    .values({
      workspaceId: input.workspaceId,
      messageId: input.messageId,
      bulk,
    })
    .onConflictDoUpdate({
      target: whatsappSendJob.messageId,
      set: {
        status: "queued",
        bulk,
        callbackId: generateId(),
        attempts: 0,
        nextAttemptAt: sql`now()`,
        lastError: null,
        startedAt: null,
        completedAt: null,
      },
      setWhere: sql`${whatsappSendJob.status} in ('failed', 'done') and ${whatsappSendJob.workspaceId} = ${input.workspaceId}`,
    });
  return { queued: true };
}

/**
 * Withdraws queued (not yet claimed) sends of these messages: the job and
 * its message fail with `code`, no notification (staff stopped them). Used
 * when a mission is cancelled or a contact's mission ends (#533).
 */
export async function withdrawQueuedWhatsAppSends(
  tx: AuditTx,
  input: {
    workspaceId: string;
    messageIds: string[];
    code: string;
    message: string;
  },
): Promise<number> {
  if (input.messageIds.length === 0) return 0;
  const jobs = await tx
    .update(whatsappSendJob)
    .set({ status: "failed", lastError: input.code, completedAt: sql`now()` })
    .where(
      and(
        eq(whatsappSendJob.workspaceId, input.workspaceId),
        eq(whatsappSendJob.status, "queued"),
        inArray(whatsappSendJob.messageId, input.messageIds),
      ),
    )
    .returning({ messageId: whatsappSendJob.messageId });
  for (const job of jobs) {
    const [msg] = await tx
      .select({ conversationId: message.conversationId })
      .from(message)
      .where(eq(message.id, job.messageId))
      .limit(1);
    if (!msg) continue;
    await failMessage(
      tx,
      {
        workspaceId: input.workspaceId,
        conversationId: msg.conversationId,
        messageId: job.messageId,
      },
      deliveryError(permanent(input.code, input.message), "system"),
      { notify: false },
    );
  }
  return jobs.length;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function deliveryError(
  failure: Pick<WhatsAppSendFailure, "code" | "message" | "providerCode">,
  source: WhatsAppDeliveryError["source"],
): WhatsAppDeliveryError {
  return {
    code: failure.code,
    message: failure.message,
    providerCode: failure.providerCode ?? null,
    source,
    at: new Date().toISOString(),
  };
}

/**
 * Marks a still-undelivered message failed with its reason and notifies the
 * workspace. A no-op (false) when the message already advanced.
 */
async function failMessage(
  tx: AuditTx,
  target: { workspaceId: string; conversationId: string; messageId: string },
  error: WhatsAppDeliveryError,
  options: { from?: DeliveryStatus[]; notify?: boolean } = {},
): Promise<boolean> {
  const from = options.from ?? ["pending"];
  const updated = await tx
    .update(message)
    .set({
      deliveryStatus: "failed",
      metadata: sql`coalesce(${message.metadata}, '{}'::jsonb) || jsonb_build_object('deliveryError', ${JSON.stringify(error)}::jsonb)`,
    })
    .where(
      and(
        eq(message.id, target.messageId),
        inArray(message.deliveryStatus, from),
      ),
    )
    .returning({ id: message.id });
  if (updated.length === 0) return false;
  if (options.notify !== false) {
    await tx.insert(notification).values({
      workspaceId: target.workspaceId,
      type: "system",
      title: "A WhatsApp message could not be sent",
      body: `${error.code}: ${error.message}`.slice(0, 500),
      resourceRef: target.conversationId,
    });
  }
  return true;
}

function backoffMs(attempts: number, retryAfterMs?: number): number {
  const exp = Math.min(
    BACKOFF_MAX_MS,
    BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1),
  );
  // The provider's Retry-After (capped at 1h when parsed) is a floor.
  return Math.max(exp, retryAfterMs ?? 0);
}

const afterMs = (ms: number) =>
  sql`now() + make_interval(secs => ${Math.ceil(ms / 1000)})`;
const beforeMs = (ms: number) =>
  sql`now() - make_interval(secs => ${Math.ceil(ms / 1000)})`;

export function decryptAccessToken(conn: ConnectionRow): string | null {
  if (!conn.accessTokenEncrypted) return null;
  try {
    return decryptWorkspaceSecret(
      conn.workspaceId,
      whatsappSecretAad(conn.id, "access_token"),
      conn.accessTokenEncrypted,
    );
  } catch {
    return null;
  }
}

function permanent(code: string, message: string): WhatsAppSendFailure {
  return { ok: false, kind: "permanent", code, message };
}

// ---------------------------------------------------------------------------
// Worker: claim, send, record
// ---------------------------------------------------------------------------

export interface SendRateLimitResult {
  allowed: boolean;
  retryAfterMs: number;
}

export interface WhatsAppOutboxDependencies {
  /** Provider per connection; defaults to `selectWhatsAppProvider`. */
  resolveProvider?: (
    conn: ConnectionRow,
  ) => WhatsAppProvider | WhatsAppSendFailure;
  /** Per-connection send limiter; defaults to the shared Postgres one. */
  consumeSendRateLimit?: (connectionId: string) => Promise<SendRateLimitResult>;
  /** Test hook: runs after the claim commits, before the policy recheck. */
  afterClaim?: () => Promise<void>;
}

/**
 * The shared Postgres fixed-window limiter, used directly (not the HTTP
 * limiter module, whose proxy-trust startup check is for web servers). A
 * store failure throws: the claim rolls back and the job stays queued.
 */
async function consumePostgresSendRateLimit(
  connectionId: string,
): Promise<SendRateLimitResult> {
  const nowMs = Date.now();
  const [state] = await withRateLimitTimeout(
    consumeRateLimitBuckets(
      rateLimitDb,
      [
        {
          scope: "workspace",
          key: `whatsapp:send:${connectionId}`,
          limit: SENDS_PER_CONNECTION_PER_MINUTE,
          windowMs: 60_000,
        },
      ],
      nowMs,
    ),
  );
  return {
    allowed: state?.allowed === true,
    retryAfterMs: Math.max(1000, (state?.resetAtMs ?? nowMs) - nowMs),
  };
}

export type WhatsAppSendOutcomeResult =
  | "sent"
  | "retry_scheduled"
  | "failed"
  | "unconfirmed"
  | "skipped"
  | "rate_limited";

export interface WhatsAppSendOutcome {
  jobId: string;
  messageId: string;
  result: WhatsAppSendOutcomeResult;
  code?: string;
}

interface ClaimedSend {
  jobId: string;
  callbackId: string;
  attempts: number;
  workspaceId: string;
  conversationId: string;
  messageId: string;
  provider: WhatsAppProvider;
  phoneNumberId: string;
  accessToken: string;
  to: string;
  text: string;
  template: WhatsAppTemplatePayload | null;
  /** A reply's choices (issues #494, #510). */
  buttons: WhatsAppChoice[];
  /** An AI list or cards: sent as a list message. */
  asList: boolean;
}

type ClaimResult =
  | { kind: "send"; send: ClaimedSend }
  | { kind: "settled"; outcome: WhatsAppSendOutcome };

async function claimJob(
  tx: AuditTx,
  jobId: string,
  deps: WhatsAppOutboxDependencies,
): Promise<ClaimResult | null> {
  const [row] = await tx
    .select({
      job: {
        id: whatsappSendJob.id,
        workspaceId: whatsappSendJob.workspaceId,
        callbackId: whatsappSendJob.callbackId,
        attempts: whatsappSendJob.attempts,
      },
      msg: {
        id: message.id,
        content: message.content,
        metadata: message.metadata,
        senderType: message.senderType,
        deliveryStatus: message.deliveryStatus,
        providerMessageId: message.providerMessageId,
      },
      conv: {
        id: conversation.id,
        workspaceId: conversation.workspaceId,
        channel: conversation.channel,
        visitorId: conversation.visitorId,
        contactId: conversation.contactId,
      },
    })
    .from(whatsappSendJob)
    .innerJoin(message, eq(message.id, whatsappSendJob.messageId))
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(eq(whatsappSendJob.id, jobId))
    .limit(1)
    .for("update", { of: message });
  if (!row) return null;

  const { job, msg, conv } = row;
  const outcome = (
    result: WhatsAppSendOutcomeResult,
    code?: string,
  ): ClaimResult => ({
    kind: "settled",
    outcome: { jobId: job.id, messageId: msg.id, result, code },
  });
  const settleJob = (status: "done" | "failed", lastError?: string) =>
    tx
      .update(whatsappSendJob)
      .set({
        status,
        lastError: lastError ?? null,
        completedAt: sql`now()`,
      })
      .where(eq(whatsappSendJob.id, job.id));

  // A job may only act on a message of its own workspace.
  if (conv.workspaceId !== job.workspaceId) {
    logger.error(
      { jobId: job.id },
      "WhatsApp send job workspace does not match its message; refused",
    );
    await settleJob("failed", "tenant_mismatch");
    return outcome("failed", "tenant_mismatch");
  }
  // Already sent, reconciled by a webhook, or not an outbound message.
  if (
    msg.deliveryStatus !== "pending" ||
    msg.providerMessageId !== null ||
    !(OUTBOUND_SENDER_TYPES as readonly string[]).includes(msg.senderType) ||
    conv.channel !== "whatsapp"
  ) {
    await settleJob("done");
    return outcome("skipped");
  }

  const target = {
    workspaceId: conv.workspaceId,
    conversationId: conv.id,
    messageId: msg.id,
  };
  const fail = async (failure: WhatsAppSendFailure) => {
    await failMessage(tx, target, deliveryError(failure, "system"));
    await settleJob("failed", failure.code);
    return outcome("failed", failure.code);
  };

  const threadKey = THREAD_KEY.exec(conv.visitorId);
  const [conn] = threadKey
    ? await tx
        .select()
        .from(channelConnection)
        .where(
          and(
            eq(channelConnection.id, threadKey[1] ?? ""),
            eq(channelConnection.workspaceId, conv.workspaceId),
            eq(channelConnection.type, "whatsapp"),
          ),
        )
        .limit(1)
    : [];
  if (!conn) {
    return fail(
      permanent("connection_not_found", "The WhatsApp connection is gone"),
    );
  }
  if (conn.status === "disabled") {
    return fail(
      permanent("connection_disabled", "The WhatsApp connection is disabled"),
    );
  }

  const [recipient] = conv.contactId
    ? await tx
        .select({ phone: contact.phone })
        .from(contact)
        .where(
          and(
            eq(contact.id, conv.contactId),
            eq(contact.workspaceId, conv.workspaceId),
          ),
        )
        .limit(1)
    : [];
  if (!recipient?.phone) {
    return fail(
      permanent("invalid_recipient", "The contact has no WhatsApp number"),
    );
  }

  // Meta's window and opt-out rules, re-checked at send time.
  const template = templatePayloadOf(msg.metadata);
  const policy = await checkWhatsAppSendPolicy(tx, {
    workspaceId: conv.workspaceId,
    conversationId: conv.id,
    kind: template ? "template" : "text",
  });
  if (policy) return fail(permanent(policy, POLICY_MESSAGES[policy]));
  // The template must still exist, be approved, belong to this number and
  // match what was queued (name, language, number of values).
  if (template) {
    const [current] = await tx
      .select({
        name: whatsappTemplate.name,
        languageCode: whatsappTemplate.languageCode,
        variableCount: whatsappTemplate.variableCount,
      })
      .from(whatsappTemplate)
      .where(
        and(
          eq(whatsappTemplate.id, template.templateId),
          eq(whatsappTemplate.workspaceId, conv.workspaceId),
          eq(whatsappTemplate.connectionId, conn.id),
          eq(whatsappTemplate.status, "approved"),
        ),
      )
      .limit(1);
    if (
      !current ||
      current.name !== template.name ||
      current.languageCode !== template.languageCode ||
      current.variableCount !== template.parameters.length
    ) {
      return fail(
        permanent(
          "template_unavailable",
          "The template was changed, removed or is no longer approved",
        ),
      );
    }
  }

  const provider = (
    deps.resolveProvider ??
    ((c: ConnectionRow) => selectWhatsAppProvider(c, env.NODE_ENV))
  )(conn);
  if ("ok" in provider) return fail(provider);

  const accessToken = decryptAccessToken(conn);
  if (provider.name === "graph" && !accessToken) {
    return fail(
      permanent(
        "access_token_missing",
        "The WhatsApp connection has no usable access token",
      ),
    );
  }

  const limit = await (
    deps.consumeSendRateLimit ?? consumePostgresSendRateLimit
  )(conn.id);
  if (!limit.allowed) {
    // Not an attempt: wait for the window, keep the attempt budget.
    await tx
      .update(whatsappSendJob)
      .set({
        nextAttemptAt: afterMs(limit.retryAfterMs),
        lastError: "rate_limited",
      })
      .where(eq(whatsappSendJob.id, job.id));
    return outcome("rate_limited", "rate_limited");
  }

  // The idempotency marker: once committed, no claim or retry re-sends.
  await tx
    .update(whatsappSendJob)
    .set({
      status: "sending",
      attempts: job.attempts + 1,
      startedAt: sql`now()`,
      lastError: null,
    })
    .where(eq(whatsappSendJob.id, job.id));

  // How the choices go out (issue #510): a typed number is a choice only
  // after a reply that numbered them.
  const choices = template ? null : whatsappChoicesOf(msg.metadata);
  const form = choices
    ? whatsappChoicesForm(msg.content, choices.buttons, {
        asList: choices.asList,
      })
    : null;
  if (form) {
    await tx
      .update(message)
      .set({
        metadata: sql`coalesce(${message.metadata}, '{}'::jsonb) || ${JSON.stringify({ [CHOICES_SENT_AS_KEY]: form })}::jsonb`,
      })
      .where(eq(message.id, msg.id));
  }

  return {
    kind: "send",
    send: {
      jobId: job.id,
      callbackId: job.callbackId,
      attempts: job.attempts + 1,
      ...target,
      provider,
      phoneNumberId: conn.phoneNumberId,
      accessToken: accessToken ?? "",
      to: recipient.phone,
      text: msg.content,
      template,
      ...(choices ?? { buttons: [], asList: false }),
    },
  };
}

/**
 * A reply's choices as WhatsApp sends them: a flow's quick replies, or an AI
 * reply's buttons, list or cards (issue #510), a card's price and second
 * line joined on its row.
 */
function whatsappChoicesOf(
  metadata: Record<string, unknown> | null,
): Pick<ClaimedSend, "buttons" | "asList"> {
  const interactive = interactiveOf(metadata);
  if (!interactive) {
    return { buttons: quickRepliesOf(metadata), asList: false };
  }
  return {
    buttons: interactive.items.map((item) => {
      const description = [item.price, item.description]
        .filter(Boolean)
        .join(" · ");
      return {
        id: item.id,
        label: item.label,
        ...(description ? { description } : {}),
      };
    }),
    asList: interactive.type !== "buttons",
  };
}

async function recordSendResult(
  send: ClaimedSend,
  result: WhatsAppSendResult,
): Promise<WhatsAppSendOutcome> {
  const base = { jobId: send.jobId, messageId: send.messageId };
  return db.transaction(async (tx) => {
    const [job] = await tx
      .select({ id: whatsappSendJob.id })
      .from(whatsappSendJob)
      .where(
        and(
          eq(whatsappSendJob.id, send.jobId),
          eq(whatsappSendJob.status, "sending"),
          // Same attempt only: a retry re-queued meanwhile has a new id.
          eq(whatsappSendJob.callbackId, send.callbackId),
        ),
      )
      .limit(1)
      .for("update");
    // Settled or re-queued meanwhile (webhook, sweeper, retry): drop it.
    if (!job) return { ...base, result: "skipped" as const };

    if (result.ok) {
      await tx
        .update(message)
        .set({
          providerMessageId: sql`coalesce(${message.providerMessageId}, ${result.providerMessageId})`,
          deliveryStatus: sql`case when ${message.deliveryStatus} = 'pending' then 'sent'::message_delivery_status else ${message.deliveryStatus} end`,
        })
        .where(eq(message.id, send.messageId));
      await tx
        .update(whatsappSendJob)
        .set({ status: "done", completedAt: sql`now()` })
        .where(eq(whatsappSendJob.id, send.jobId));
      return { ...base, result: "sent" as const };
    }

    if (result.kind === "ambiguous") {
      // Never re-sent: a status webhook or the sweeper settles it.
      await tx
        .update(whatsappSendJob)
        .set({ lastError: `ambiguous:${result.code}` })
        .where(eq(whatsappSendJob.id, send.jobId));
      return { ...base, result: "unconfirmed" as const, code: result.code };
    }

    if (result.kind === "retryable" && send.attempts < MAX_SEND_ATTEMPTS) {
      await tx
        .update(whatsappSendJob)
        .set({
          status: "queued",
          nextAttemptAt: afterMs(backoffMs(send.attempts, result.retryAfterMs)),
          lastError: result.code,
          startedAt: null,
        })
        .where(eq(whatsappSendJob.id, send.jobId));
      return { ...base, result: "retry_scheduled" as const, code: result.code };
    }

    const failure =
      result.kind === "retryable"
        ? {
            ...result,
            message: `Gave up after ${send.attempts} attempts: ${result.message}`,
          }
        : result;
    await failMessage(tx, send, deliveryError(failure, "send"));
    await tx
      .update(whatsappSendJob)
      .set({
        status: "failed",
        lastError: result.code,
        completedAt: sql`now()`,
      })
      .where(eq(whatsappSendJob.id, send.jobId));
    return { ...base, result: "failed" as const, code: result.code };
  });
}

/**
 * Claims the next due send job and processes it: due non-bulk jobs first
 * (replies, staff sends), oldest first; campaign (`bulk`) jobs only when none
 * is due. Returns null when nothing is due. `options.workspaceId` scopes the
 * claim (tests, targeted drains).
 */
export async function processNextWhatsAppSendJob(
  deps: WhatsAppOutboxDependencies = {},
  options: { workspaceId?: string; jobId?: string } = {},
): Promise<WhatsAppSendOutcome | null> {
  const claim = await db.transaction(async (tx) => {
    const [next] = await tx
      .select({ id: whatsappSendJob.id })
      .from(whatsappSendJob)
      .where(
        and(
          eq(whatsappSendJob.status, "queued"),
          sql`${whatsappSendJob.nextAttemptAt} <= now()`,
          options.workspaceId
            ? eq(whatsappSendJob.workspaceId, options.workspaceId)
            : undefined,
          options.jobId ? eq(whatsappSendJob.id, options.jobId) : undefined,
        ),
      )
      .orderBy(
        whatsappSendJob.bulk,
        whatsappSendJob.nextAttemptAt,
        whatsappSendJob.id,
      )
      .limit(1)
      .for("update", { skipLocked: true });
    if (!next) return null;
    return claimJob(tx, next.id, deps);
  });
  if (!claim) return null;
  if (claim.kind === "settled") return claim.outcome;

  const { send } = claim;
  await deps.afterClaim?.();
  // A STOP (or the window closing) may have committed since the claim: check
  // once more right before the request. Only a change that lands while the
  // request itself is in flight can still miss it.
  let result: WhatsAppSendResult;
  try {
    const policy = await checkWhatsAppSendPolicy(db, {
      workspaceId: send.workspaceId,
      conversationId: send.conversationId,
      kind: send.template ? "template" : "text",
    });
    // Mission messages (#533): cancelled, finished, quiet hours or stale.
    const blocked = policy ? null : await missionSendBlock(send.messageId);
    result = policy
      ? permanent(policy, POLICY_MESSAGES[policy])
      : blocked
        ? permanent(blocked, MISSION_BLOCK_MESSAGES[blocked])
        : await dispatch(send);
  } catch {
    // Nothing was sent (dispatch never throws): back off and try again.
    result = {
      ok: false,
      kind: "retryable",
      code: "policy_check_failed",
      message: "Could not check the WhatsApp send rules; will retry",
    };
  }
  const outcome = await recordSendResult(send, result);
  if (outcome.result !== "sent") {
    logger.warn(
      {
        jobId: send.jobId,
        messageId: send.messageId,
        result: outcome.result,
        code: outcome.code ?? null,
        provider: send.provider.name,
      },
      "WhatsApp send did not complete",
    );
  }
  return outcome;
}

async function dispatch(send: ClaimedSend): Promise<WhatsAppSendResult> {
  try {
    const target = {
      phoneNumberId: send.phoneNumberId,
      accessToken: send.accessToken,
      to: send.to,
      callbackData: send.callbackId,
    };
    return send.template
      ? await send.provider.sendTemplate({
          ...target,
          name: send.template.name,
          languageCode: send.template.languageCode,
          parameters: send.template.parameters,
        })
      : await send.provider.sendText({
          ...target,
          text: send.text,
          ...(send.buttons.length > 0
            ? { buttons: send.buttons, asList: send.asList }
            : {}),
        });
  } catch {
    // A provider bug: the request may have left, so treat it as ambiguous.
    return {
      ok: false,
      kind: "ambiguous",
      code: "provider_error",
      message: "The WhatsApp provider failed unexpectedly",
    };
  }
}

// ---------------------------------------------------------------------------
// Sweeper: backfill and unconfirmed sends
// ---------------------------------------------------------------------------

/**
 * Run at worker start (deploy) and periodically:
 * 1. queues recent `pending` WhatsApp agent/staff messages that have no job
 *    (stored before this outbox existed); older ones are marked failed
 *    (`stale_pending`) instead of being sent late;
 * 2. settles `sending` jobs with no result after `unconfirmedAfterMs`: done
 *    when a webhook already advanced the message, otherwise the message
 *    fails as `delivery_unconfirmed` (it is never re-sent automatically).
 */
export async function sweepWhatsAppOutbox(
  options: { unconfirmedAfterMs?: number; workspaceId?: string } = {},
): Promise<{ enqueued: number; expired: number; unconfirmed: number }> {
  const unconfirmedAfterMs = options.unconfirmedAfterMs ?? UNCONFIRMED_AFTER_MS;
  const wsFilter = options.workspaceId
    ? sql`and c.workspace_id = ${options.workspaceId}`
    : sql``;

  const enqueued = await db.execute(sql`
    insert into whatsapp_send_job (id, workspace_id, message_id, callback_id)
    select 'wsj_' || replace(gen_random_uuid()::text, '-', ''), c.workspace_id, m.id,
      replace(gen_random_uuid()::text, '-', '')
    from message m
    join conversation c on c.id = m.conversation_id
    where m.delivery_status = 'pending'
      and m.sender_type in ('agent', 'human')
      and c.channel = 'whatsapp'
      and m.created_at > ${beforeMs(BACKFILL_MAX_AGE_MS)}
      and not exists (select 1 from whatsapp_send_job j where j.message_id = m.id)
      ${wsFilter}
    limit ${SWEEP_BATCH}
    on conflict (message_id) do nothing
    returning id
  `);

  const expiredError = deliveryError(
    permanent(
      "stale_pending",
      "Queued before WhatsApp sending was available and too old to send",
    ),
    "system",
  );
  // Expiry and its notifications commit together: a crash cannot leave a
  // failed message nobody was told about.
  const expired = await db.transaction(async (tx) => {
    const rows = await tx.execute(sql`
      update message m
      set delivery_status = 'failed',
          metadata = coalesce(m.metadata, '{}'::jsonb) || jsonb_build_object('deliveryError', ${JSON.stringify(expiredError)}::jsonb)
      where m.id in (
          select m2.id from message m2
          join conversation c on c.id = m2.conversation_id
          where m2.delivery_status = 'pending'
            and m2.sender_type in ('agent', 'human')
            and c.channel = 'whatsapp'
            and m2.created_at <= ${beforeMs(BACKFILL_MAX_AGE_MS)}
            and not exists (select 1 from whatsapp_send_job j where j.message_id = m2.id)
            ${wsFilter}
          limit ${SWEEP_BATCH}
        )
      returning m.id, m.conversation_id
    `);
    // One notification per affected thread, so staff see what was not sent.
    const expiredConversations = [
      ...new Set(
        rows.map((row) =>
          String((row as { conversation_id: unknown }).conversation_id),
        ),
      ),
    ];
    if (expiredConversations.length > 0) {
      const threads = await tx
        .select({ id: conversation.id, workspaceId: conversation.workspaceId })
        .from(conversation)
        .where(inArray(conversation.id, expiredConversations));
      await tx.insert(notification).values(
        threads.map((thread) => ({
          workspaceId: thread.workspaceId,
          type: "system" as const,
          title: "A WhatsApp message could not be sent",
          body: `${expiredError.code}: ${expiredError.message}`,
          resourceRef: thread.id,
        })),
      );
    }
    return rows;
  });

  const unconfirmed = await db.transaction(async (tx) => {
    const stale = await tx
      .select({
        jobId: whatsappSendJob.id,
        messageId: message.id,
        deliveryStatus: message.deliveryStatus,
        conversationId: conversation.id,
        workspaceId: conversation.workspaceId,
      })
      .from(whatsappSendJob)
      .innerJoin(message, eq(message.id, whatsappSendJob.messageId))
      .innerJoin(conversation, eq(conversation.id, message.conversationId))
      .where(
        and(
          eq(whatsappSendJob.status, "sending"),
          lt(whatsappSendJob.startedAt, beforeMs(unconfirmedAfterMs)),
          options.workspaceId
            ? eq(whatsappSendJob.workspaceId, options.workspaceId)
            : undefined,
        ),
      )
      .limit(SWEEP_BATCH)
      .for("update", { of: [whatsappSendJob, message], skipLocked: true });

    let count = 0;
    for (const row of stale) {
      const failed =
        row.deliveryStatus === "pending" &&
        (await failMessage(
          tx,
          row,
          deliveryError(
            permanent(
              "delivery_unconfirmed",
              "WhatsApp did not confirm this message; check before retrying",
            ),
            "system",
          ),
        ));
      if (failed) count += 1;
      await tx
        .update(whatsappSendJob)
        .set({
          status: failed ? "failed" : "done",
          lastError: failed ? "delivery_unconfirmed" : null,
          completedAt: sql`now()`,
        })
        .where(eq(whatsappSendJob.id, row.jobId));
    }
    return count;
  });

  return {
    enqueued: enqueued.length,
    expired: expired.length,
    unconfirmed,
  };
}

// ---------------------------------------------------------------------------
// Status webhooks
// ---------------------------------------------------------------------------

export interface WhatsAppStatusEvent {
  providerMessageId: string;
  status: "sent" | "delivered" | "read" | "failed";
  /** `biz_opaque_callback_data`: the send job's current `callback_id`. */
  callbackData: string | null;
  error: { code: number | null; title: string } | null;
}

const STATUS_RANK: Record<Exclude<DeliveryStatus, "failed">, number> = {
  pending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
};

/**
 * Monotonic transition: statuses only move forward (an out-of-order `sent`
 * after `delivered` is dropped). `failed` applies only to a message not yet
 * delivered. A failure that was our own guess (`delivery_unconfirmed`) is
 * replaced by any status from Meta.
 */
export function nextDeliveryStatus(
  current: DeliveryStatus,
  incoming: WhatsAppStatusEvent["status"],
  currentErrorCode: string | null,
): DeliveryStatus | null {
  if (current === "failed") {
    // Our own guess yields to Meta's verdict, positive or negative.
    return currentErrorCode === "delivery_unconfirmed" ? incoming : null;
  }
  if (incoming === "failed") {
    return current === "pending" || current === "sent" ? "failed" : null;
  }
  return STATUS_RANK[incoming] > STATUS_RANK[current] ? incoming : null;
}

/**
 * Applies one status event for `conn` (whose signature already verified).
 * Matches only outbound messages in that connection's threads of its
 * workspace: by provider id, or by our callback id for a send whose result
 * was lost. Unknown ids are ignored. Returns whether anything changed.
 */
export async function applyWhatsAppStatus(
  conn: Pick<ConnectionRow, "id" | "workspaceId">,
  event: WhatsAppStatusEvent,
): Promise<"applied" | "ignored" | "unknown"> {
  const threadPrefix = `wa:${conn.id}:`;
  // Outbound messages of this connection's threads in its workspace, by
  // provider id or (send result lost) by the CURRENT attempt's callback id.
  const matches = and(
    eq(conversation.workspaceId, conn.workspaceId),
    eq(conversation.channel, "whatsapp"),
    sql`left(${conversation.visitorId}, ${threadPrefix.length}) = ${threadPrefix}`,
    inArray(message.senderType, [...OUTBOUND_SENDER_TYPES]),
    or(
      eq(message.providerMessageId, event.providerMessageId),
      event.callbackData
        ? and(
            eq(whatsappSendJob.callbackId, event.callbackData),
            isNull(message.providerMessageId),
          )
        : undefined,
    ),
  );
  const findMessage = (executor: AuditTx | typeof db, messageId?: string) =>
    executor
      .select({
        id: message.id,
        conversationId: message.conversationId,
        deliveryStatus: message.deliveryStatus,
        providerMessageId: message.providerMessageId,
        errorCode: sql<
          string | null
        >`${message.metadata} -> 'deliveryError' ->> 'code'`,
      })
      .from(message)
      .innerJoin(conversation, eq(conversation.id, message.conversationId))
      .leftJoin(whatsappSendJob, eq(whatsappSendJob.messageId, message.id))
      .where(and(matches, messageId ? eq(message.id, messageId) : undefined))
      .limit(1);

  const [candidate] = await findMessage(db);
  if (!candidate) return "unknown";

  return db.transaction(async (tx) => {
    // Lock order everywhere: send job, then message (as the worker does).
    await tx
      .select({ id: whatsappSendJob.id })
      .from(whatsappSendJob)
      .where(eq(whatsappSendJob.messageId, candidate.id))
      .for("update");
    const [row] = await findMessage(tx, candidate.id).for("update", {
      of: message,
    });
    if (!row) return "unknown";

    const next = nextDeliveryStatus(
      row.deliveryStatus,
      event.status,
      row.errorCode,
    );
    const needsId = row.providerMessageId === null;
    if (!next && !needsId) return "ignored";

    if (next === "failed") {
      const error: WhatsAppDeliveryError = {
        // Same reason as a refused send, so both paths agree.
        code:
          event.error?.code === META_OUTSIDE_WINDOW_CODE
            ? "outside_service_window"
            : "provider_failed",
        message: event.error?.title || "WhatsApp reported the message failed",
        providerCode: event.error?.code ?? null,
        source: "webhook",
        at: new Date().toISOString(),
      };
      // Replacing our "unconfirmed" guess: staff were already notified.
      const replacesGuess = row.deliveryStatus === "failed";
      await failMessage(
        tx,
        { workspaceId: conn.workspaceId, ...row, messageId: row.id },
        error,
        {
          from: replacesGuess ? ["failed"] : ["pending", "sent"],
          notify: !replacesGuess,
        },
      );
    }
    const advances = next !== null && next !== "failed";
    if (needsId || advances) {
      await tx
        .update(message)
        .set({
          ...(needsId ? { providerMessageId: event.providerMessageId } : {}),
          ...(advances ? { deliveryStatus: next } : {}),
          // Meta's positive verdict replaces our "unconfirmed" guess.
          ...(advances && row.deliveryStatus === "failed"
            ? { metadata: sql`${message.metadata} - 'deliveryError'` }
            : {}),
        })
        .where(eq(message.id, row.id));
    }

    // The message has a provider verdict: its job must never send again.
    if (next) {
      await tx
        .update(whatsappSendJob)
        .set({
          status: next === "failed" ? "failed" : "done",
          completedAt: sql`now()`,
          ...(next === "failed" ? { lastError: "provider_failed" } : {}),
        })
        .where(
          and(
            eq(whatsappSendJob.messageId, row.id),
            inArray(whatsappSendJob.status, ["queued", "sending"]),
          ),
        );
    }
    return next ? "applied" : "ignored";
  });
}
