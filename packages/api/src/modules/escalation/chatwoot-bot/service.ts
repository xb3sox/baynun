/**
 * Chatwoot Agent Bot bridge (issue #525): the agent answers in any Chatwoot
 * inbox (Line, TikTok, SMS, ...) the workspace's bot is connected to.
 *
 * Inbound: each Chatwoot conversation maps to one `chatwoot` conversation
 * (`visitorId` = `cw:<connection>:<chatwoot conversation>`). A customer
 * message is stored as a visitor message whose provider id is
 * `chatwoot:<connection>:<chatwoot message>` (a redelivery stores nothing).
 *
 * Who answers follows Chatwoot: `pending` means the bot owns the
 * conversation; `open` / `snoozed` mean a person does (the AI stays silent,
 * `escalated`); `resolved` closes it. A model handoff (`[[ESCALATE]]`)
 * moves the conversation to `escalated` and toggles it `open` in Chatwoot,
 * which queues it for the account's agents.
 *
 * Outbound: the AI turn stores its reply `pending`; the bridge posts it with
 * the bot's access token and records `sent` (or `failed`, never retried).
 */
import { createHash, randomBytes } from "node:crypto";

import { and, asc, desc, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  chatwootBotConnection,
  contact,
  conversation,
  message,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import { REACHABLE_AGENT_STATUSES } from "../../agents/status";
import { executeGroundedChatTurn } from "../../chat/service";
import {
  decryptWorkspaceSecret,
  encryptWorkspaceSecret,
} from "../../tools/secrets-vault";
import { enqueueConversationCreated } from "../../webhooks/outbox";
import {
  AGENT_NOT_LIVE_REASON,
  handOffUnanswered,
  HandoffTransitionError,
  recordVisitorMessage,
  transitionConversation,
} from "../handoff";
import { handOffMediaOnly } from "../notice";
import { handOffChatwootConversation, sendChatwootBotMessage } from "./client";

import type { HandoffEvent } from "../handoff";
import type { ChatwootBotEvent, ChatwootHttp } from "./client";

export type ChatwootBotRow = typeof chatwootBotConnection.$inferSelect;
export type ChatwootBotSecretName = "access_token" | "webhook_secret";
type RecordedVisitorMessage = Awaited<ReturnType<typeof recordVisitorMessage>>;
type ConversationStatus = (typeof conversation.$inferSelect)["status"];

// ---------------------------------------------------------------------------
// Credentials and keys
// ---------------------------------------------------------------------------

/** Vault AAD name of a bot credential (bound to the connection). */
export function chatwootBotSecretAad(
  connectionId: string,
  name: ChatwootBotSecretName,
): string {
  return `chatwoot_bot:${connectionId}:${name}`;
}

export function encryptChatwootBotSecret(
  workspaceId: string,
  connectionId: string,
  name: ChatwootBotSecretName,
  value: string,
): string {
  return encryptWorkspaceSecret(
    workspaceId,
    chatwootBotSecretAad(connectionId, name),
    value,
  );
}

/** The decrypted credential; null when unset or undecryptable. */
export function decryptChatwootBotSecret(
  row: ChatwootBotRow,
  name: ChatwootBotSecretName,
): string | null {
  const encoded =
    name === "access_token"
      ? row.accessTokenEncrypted
      : row.webhookSecretEncrypted;
  if (!encoded) return null;
  try {
    return decryptWorkspaceSecret(
      row.workspaceId,
      chatwootBotSecretAad(row.id, name),
      encoded,
    );
  } catch {
    logger.warn(
      { connectionId: row.id, secret: name },
      "Chatwoot bot credential could not be decrypted",
    );
    return null;
  }
}

export function hashWebhookToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function generateWebhookToken(): string {
  return randomBytes(24).toString("base64url");
}

export async function findBotByWebhookToken(
  token: string,
): Promise<ChatwootBotRow | null> {
  const [row] = await db
    .select()
    .from(chatwootBotConnection)
    .where(eq(chatwootBotConnection.inboundTokenHash, hashWebhookToken(token)))
    .limit(1);
  return row ?? null;
}

/** One Baynun conversation per Chatwoot conversation of a connection. */
export function chatwootThreadKey(
  connectionId: string,
  chatwootConversationId: string,
): string {
  return `cw:${connectionId}:${chatwootConversationId}`;
}

/** Provider id of a Chatwoot message (unique: replays store nothing). */
export function chatwootProviderKey(
  connectionId: string,
  chatwootMessageId: string,
): string {
  return `chatwoot:${connectionId}:${chatwootMessageId}`;
}

function isUniqueViolation(error: unknown): boolean {
  const code =
    (error as { code?: unknown; cause?: { code?: unknown } } | null)?.cause
      ?.code ?? (error as { code?: unknown } | null)?.code;
  return code === "23505";
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

async function findOrCreateContact(
  conn: ChatwootBotRow,
  event: Extract<ChatwootBotEvent, { kind: "incoming" }>,
): Promise<string | null> {
  if (!event.contactId) return null;
  const key = `cw:${conn.id}:contact:${event.contactId}`;
  return db.transaction(async (tx) => {
    // No unique index on visitor ids: serialise find-or-create per contact.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
    const [found] = await tx
      .select({ id: contact.id })
      .from(contact)
      .where(
        and(
          eq(contact.workspaceId, conn.workspaceId),
          eq(contact.visitorId, key),
        ),
      )
      .limit(1);
    if (found) return found.id;
    const [created] = await tx
      .insert(contact)
      .values({
        workspaceId: conn.workspaceId,
        visitorId: key,
        name: event.contactName,
        channel: "chatwoot",
      })
      .returning({ id: contact.id });
    if (!created) throw new Error("Chatwoot contact could not be created");
    return created.id;
  });
}

async function findConversation(
  conn: ChatwootBotRow,
  chatwootConversationId: string,
): Promise<{ id: string; status: ConversationStatus } | null> {
  const [row] = await db
    .select({ id: conversation.id, status: conversation.status })
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, conn.workspaceId),
        eq(
          conversation.visitorId,
          chatwootThreadKey(conn.id, chatwootConversationId),
        ),
        eq(conversation.channel, "chatwoot"),
      ),
    )
    .orderBy(desc(conversation.lastMessageAt))
    .limit(1);
  return row ?? null;
}

/**
 * The conversation of a Chatwoot conversation and this connection's agent;
 * a new one otherwise. An advisory lock serialises concurrent deliveries.
 */
async function findOrCreateConversation(
  conn: ChatwootBotRow,
  chatwootConversationId: string,
  contactId: string | null,
): Promise<{ id: string; status: ConversationStatus }> {
  const threadKey = chatwootThreadKey(conn.id, chatwootConversationId);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${threadKey}))`);
    const [found] = await tx
      .select({ id: conversation.id, status: conversation.status })
      .from(conversation)
      .where(
        and(
          eq(conversation.workspaceId, conn.workspaceId),
          eq(conversation.visitorId, threadKey),
          eq(conversation.agentId, conn.agentId),
          eq(conversation.channel, "chatwoot"),
        ),
      )
      .orderBy(desc(conversation.lastMessageAt))
      .limit(1);
    if (found) return found;
    const [created] = await tx
      .insert(conversation)
      .values({
        workspaceId: conn.workspaceId,
        agentId: conn.agentId,
        contactId,
        visitorId: threadKey,
        channel: "chatwoot",
        status: "active",
        handlingMode: "ai",
      })
      .returning({ id: conversation.id, status: conversation.status });
    if (!created) throw new Error("Chatwoot conversation could not be created");
    // Webhook event (#495), committed with the new conversation.
    await enqueueConversationCreated(tx, {
      workspaceId: conn.workspaceId,
      conversationId: created.id,
      agentId: conn.agentId,
      channel: "chatwoot",
    });
    return created;
  });
}

/** Applies a Chatwoot-driven move; a no-op when it is not legal from here. */
async function followChatwoot(
  conn: ChatwootBotRow,
  conversationId: string,
  event: HandoffEvent,
  chatwootStatus: string,
  onlyFrom?: readonly ConversationStatus[],
): Promise<void> {
  try {
    await transitionConversation({
      workspaceId: conn.workspaceId,
      conversationId,
      event,
      onlyFrom,
      actor: { type: "webhook" },
      reason: `chatwoot:${chatwootStatus}`,
    });
  } catch (error) {
    // Already there (repeat delivery) or not a legal move from here.
    if (!(error instanceof HandoffTransitionError)) throw error;
  }
}

// ---------------------------------------------------------------------------
// Event handling
// ---------------------------------------------------------------------------

export interface ChatwootBotDeps {
  http: ChatwootHttp;
}

export interface ChatwootBotReceipt {
  stored: boolean;
  conversationId?: string;
  ignored?: string;
  /** The AI turn to run after the ack, when the AI answers. */
  turn?: (waitUntil?: (task: Promise<unknown>) => void) => Promise<void>;
}

async function handleIncoming(
  conn: ChatwootBotRow,
  event: Extract<ChatwootBotEvent, { kind: "incoming" }>,
  deps: ChatwootBotDeps,
): Promise<ChatwootBotReceipt> {
  const providerMessageId = chatwootProviderKey(conn.id, event.messageId);
  const [dupe] = await db
    .select({ id: message.id })
    .from(message)
    .where(eq(message.providerMessageId, providerMessageId))
    .limit(1);
  if (dupe) return { stored: false };

  const contactId = await findOrCreateContact(conn, event);
  const conv = await findOrCreateConversation(
    conn,
    event.conversationId,
    contactId,
  );
  const chatwootStatus = event.conversationStatus;
  // `pending` in Chatwoot: a person handed the conversation back to the bot.
  if (chatwootStatus === "pending" && conv.status === "escalated") {
    await followChatwoot(conn, conv.id, "resume_ai", "pending", ["escalated"]);
  }

  let recorded: RecordedVisitorMessage;
  try {
    recorded = await recordVisitorMessage({
      workspaceId: conn.workspaceId,
      conversationId: conv.id,
      content: event.content,
      providerMessageId,
      metadata: {
        chatwoot: {
          connectionId: conn.id,
          conversationId: event.conversationId,
          messageId: event.messageId,
        },
      },
    });
  } catch (error) {
    // A concurrent redelivery of the same message won the unique index.
    if (isUniqueViolation(error)) return { stored: false };
    throw error;
  }

  // A person owns it in Chatwoot (open / snoozed): the AI stays silent.
  if (chatwootStatus !== null && chatwootStatus !== "pending") {
    if (recorded.status === "active") {
      await followChatwoot(conn, conv.id, "external_escalate", chatwootStatus);
    }
    return { stored: true, conversationId: conv.id };
  }
  if (!recorded.aiAnswers) {
    return { stored: true, conversationId: conv.id };
  }

  const aiText = event.aiText;
  return {
    stored: true,
    conversationId: conv.id,
    turn: (waitUntil) =>
      runChatwootAiTurn(
        conn,
        {
          conversationId: conv.id,
          chatwootConversationId: event.conversationId,
          recorded,
          aiText,
        },
        deps,
        waitUntil,
      ),
  };
}

/** A person's reply in Chatwoot, kept so the AI sees it after a handback. */
async function handleAgentReply(
  conn: ChatwootBotRow,
  event: Extract<ChatwootBotEvent, { kind: "agent_reply" }>,
): Promise<ChatwootBotReceipt> {
  const conv = await findConversation(conn, event.conversationId);
  if (!conv) return { stored: false, ignored: "unknown_conversation" };
  const saved = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(message)
      .values({
        conversationId: conv.id,
        senderType: "human",
        content: event.content,
        providerMessageId: chatwootProviderKey(conn.id, event.messageId),
        metadata: {
          chatwoot: {
            connectionId: conn.id,
            conversationId: event.conversationId,
            messageId: event.messageId,
          },
        },
        createdAt: sql`clock_timestamp()`,
      })
      .onConflictDoNothing()
      .returning({ id: message.id });
    if (row) {
      await tx
        .update(conversation)
        .set({ lastMessageAt: sql`clock_timestamp()` })
        .where(eq(conversation.id, conv.id));
    }
    return row;
  });
  return { stored: Boolean(saved), conversationId: conv.id };
}

async function handleStatus(
  conn: ChatwootBotRow,
  event: Extract<ChatwootBotEvent, { kind: "status" }>,
): Promise<ChatwootBotReceipt> {
  const conv = await findConversation(conn, event.conversationId);
  if (!conv) return { stored: false, ignored: "unknown_conversation" };
  if (event.status === "resolved") {
    await followChatwoot(conn, conv.id, "close", event.status);
  } else if (event.status === "pending") {
    await followChatwoot(conn, conv.id, "resume_ai", event.status, [
      "escalated",
    ]);
  } else {
    await followChatwoot(conn, conv.id, "external_escalate", event.status);
  }
  return { stored: false, conversationId: conv.id };
}

/**
 * Applies one parsed bot event for `conn`. Returns the AI turn to run after
 * the ack, if any. Throws on storage errors (Chatwoot then retries).
 */
export async function handleChatwootBotEvent(
  conn: ChatwootBotRow,
  event: ChatwootBotEvent,
  deps: ChatwootBotDeps,
): Promise<ChatwootBotReceipt> {
  switch (event.kind) {
    case "incoming":
      return handleIncoming(conn, event, deps);
    case "agent_reply":
      return handleAgentReply(conn, event);
    case "status":
      return handleStatus(conn, event);
    default:
      return { stored: false, ignored: event.reason };
  }
}

// ---------------------------------------------------------------------------
// AI turn, replies and handoff
// ---------------------------------------------------------------------------

interface ChatwootTurnInput {
  conversationId: string;
  chatwootConversationId: string;
  recorded: RecordedVisitorMessage;
  /** Null for a photo, voice note or other file without text. */
  aiText: string | null;
}

/**
 * Runs the chat pipeline on a stored customer message, then posts the
 * stored reply to Chatwoot and, when the model handed off, opens the
 * conversation for the Chatwoot agents.
 */
export async function runChatwootAiTurn(
  conn: ChatwootBotRow,
  input: ChatwootTurnInput,
  deps: ChatwootBotDeps,
  waitUntil?: (task: Promise<unknown>) => void,
): Promise<void> {
  const [foundAgent] = await db
    .select()
    .from(agent)
    .where(
      and(
        eq(agent.id, conn.agentId),
        eq(agent.workspaceId, conn.workspaceId),
        inArray(agent.status, REACHABLE_AGENT_STATUSES),
      ),
    )
    .limit(1);
  // Paused: the chat turn tells the customer the team will reply.
  if (!foundAgent || (foundAgent.status === "paused" && !input.aiText)) {
    await handOffUnanswered({
      workspaceId: conn.workspaceId,
      conversationId: input.conversationId,
      channel: "chatwoot",
      recorded: input.recorded,
      reason: AGENT_NOT_LIVE_REASON,
    });
    await syncModelHandoff(
      conn,
      input.conversationId,
      input.chatwootConversationId,
      deps,
    );
    return;
  }

  if (input.aiText) {
    const res = await executeGroundedChatTurn({
      foundAgent,
      workspaceId: conn.workspaceId,
      visitorId: "",
      channel: "chatwoot",
      conversationId: input.conversationId,
      recordedVisitorMessage: input.recorded,
      messages: [{ role: "user", content: input.aiText }],
      waitUntil,
    });
    // The reply is persisted when the stream completes.
    await res.text();
  } else {
    await handOffMediaOnly({
      workspaceId: conn.workspaceId,
      conversationId: input.conversationId,
      channel: "chatwoot",
      recorded: input.recorded,
      agentLanguage: foundAgent.branding?.language,
    });
  }

  await deliverPendingReplies(
    conn,
    input.conversationId,
    input.chatwootConversationId,
    deps,
  );
  await syncModelHandoff(
    conn,
    input.conversationId,
    input.chatwootConversationId,
    deps,
  );
}

function credentialsOf(conn: ChatwootBotRow) {
  const accessToken = decryptChatwootBotSecret(conn, "access_token");
  return accessToken
    ? {
        baseUrl: conn.baseUrl,
        accountId: conn.chatwootAccountId,
        accessToken,
      }
    : null;
}

/**
 * Posts the AI's `pending` replies in the conversation to Chatwoot, oldest
 * first. Each is claimed (`metadata.chatwoot.state = "sending"`) before the
 * call, so concurrent turns never post one twice; a failed post is stored
 * `failed` and not retried (it may have reached Chatwoot).
 */
export async function deliverPendingReplies(
  conn: ChatwootBotRow,
  conversationId: string,
  chatwootConversationId: string,
  deps: ChatwootBotDeps,
): Promise<void> {
  const pending = await db
    .select({ id: message.id, content: message.content })
    .from(message)
    .where(
      and(
        eq(message.conversationId, conversationId),
        eq(message.senderType, "agent"),
        eq(message.deliveryStatus, "pending"),
        sql`(${message.metadata} -> 'chatwoot') is null`,
      ),
    )
    .orderBy(asc(message.createdAt), asc(message.id));
  if (pending.length === 0) return;
  const creds = credentialsOf(conn);

  for (const reply of pending) {
    const claim = {
      chatwoot: {
        state: "sending",
        connectionId: conn.id,
        conversationId: chatwootConversationId,
      },
    };
    const [claimed] = await db
      .update(message)
      .set({
        metadata: sql`coalesce(${message.metadata}, '{}'::jsonb) || ${JSON.stringify(claim)}::jsonb`,
      })
      .where(
        and(
          eq(message.id, reply.id),
          eq(message.deliveryStatus, "pending"),
          sql`(${message.metadata} -> 'chatwoot') is null`,
        ),
      )
      .returning({ id: message.id });
    if (!claimed) continue;

    const sent = creds
      ? await sendChatwootBotMessage(
          deps.http,
          creds,
          chatwootConversationId,
          reply.content,
        )
      : ({ ok: false, code: "credentials_unavailable", status: null } as const);

    if (sent.ok) {
      await db
        .update(message)
        .set({
          deliveryStatus: "sent",
          providerMessageId: chatwootProviderKey(conn.id, sent.messageId),
          metadata: sql`jsonb_set(jsonb_set(${message.metadata}, '{chatwoot,state}', '"sent"'::jsonb), '{chatwoot,messageId}', ${JSON.stringify(sent.messageId)}::jsonb)`,
        })
        .where(eq(message.id, reply.id));
      continue;
    }
    logger.warn(
      { connectionId: conn.id, code: sent.code, status: sent.status },
      "Chatwoot bot reply could not be posted",
    );
    const failure = { state: "failed", error: sent.code, status: sent.status };
    await db
      .update(message)
      .set({
        deliveryStatus: "failed",
        metadata: sql`jsonb_set(${message.metadata}, '{chatwoot}', (${message.metadata} -> 'chatwoot') || ${JSON.stringify(failure)}::jsonb)`,
      })
      .where(eq(message.id, reply.id));
  }
}

/**
 * The model handed off (`escalated` by a `model:` reason): open the
 * conversation in Chatwoot so a person picks it up. A Chatwoot-driven
 * escalation is already open there.
 */
async function syncModelHandoff(
  conn: ChatwootBotRow,
  conversationId: string,
  chatwootConversationId: string,
  deps: ChatwootBotDeps,
): Promise<void> {
  const [conv] = await db
    .select({
      status: conversation.status,
      escalationReason: conversation.escalationReason,
    })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, conversationId),
        eq(conversation.workspaceId, conn.workspaceId),
      ),
    )
    .limit(1);
  if (
    conv?.status !== "escalated" ||
    conv.escalationReason?.startsWith("chatwoot:")
  ) {
    return;
  }
  const creds = credentialsOf(conn);
  const result = creds
    ? await handOffChatwootConversation(
        deps.http,
        creds,
        chatwootConversationId,
      )
    : ({ ok: false, code: "credentials_unavailable", status: null } as const);
  if (!result.ok) {
    logger.error(
      {
        connectionId: conn.id,
        conversationId,
        code: result.code,
        status: result.status,
      },
      "Chatwoot handoff failed: the conversation is still with the bot",
    );
  }
}
