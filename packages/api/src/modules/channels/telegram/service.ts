/**
 * Telegram channel (issue #522).
 *
 * Connect: the owner pastes a BotFather token. `getMe` proves it, the row is
 * stored with the token as a vault envelope, then `setWebhook` points the
 * bot at `/api/channels/telegram/webhook/:id` with a random secret token
 * (only its SHA-256 is stored). Disconnect deletes the webhook at Telegram,
 * then the row, token and secret with it.
 *
 * Inbound: a delivery is routed ONLY by the channel id in its URL and is
 * accepted only when `X-Telegram-Bot-Api-Secret-Token` matches that
 * channel's secret (constant-time, same 401 for an unknown channel). Each
 * update is stored once: its provider id is `tg:<channel>:<update_id>`,
 * unique, so a redelivery stores and answers nothing. Conversations are one
 * per (bot, private chat) and go through the shared handoff state machine.
 * Outbound replies are pushed by `outbound.ts`.
 */
import { timingSafeEqual } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import { and, desc, eq, gt, inArray, ne, or, sql } from "@workspace/db";
import {
  agent,
  contact,
  conversation,
  message,
  telegramChannel,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { generateId, HttpException } from "@workspace/shared/utils";

import { env } from "../../../env";
import { REACHABLE_AGENT_STATUSES } from "../../agents/status";
import { recordAuditEvent } from "../../audit/service";
import {
  assertAgentInWorkspace,
  executeGroundedChatTurn,
} from "../../chat/service";
import {
  AGENT_NOT_LIVE_REASON,
  handOffUnanswered,
  recordVisitorMessage,
} from "../../escalation/handoff";
import { handOffMediaOnly } from "../../escalation/notice";
import { recordMissionReply } from "../../missions/service";
import { encryptWorkspaceSecret } from "../../tools/secrets-vault";
import { enqueueConversationCreated } from "../../webhooks/outbox";
import { safeErrorInfo, THREAD_CONTINUITY_MS } from "../../whatsapp/service";
import { applyStoredChannelKeyword, contactOfChat } from "../opt-out";
import { getTelegramClient } from "./client";
import { deliverPendingTelegramReplies } from "./outbound";
import { TELEGRAM_ALLOWED_UPDATES, TELEGRAM_IMAGE_TYPES } from "./parse";
import {
  decryptBotToken,
  generateWebhookSecret,
  hashWebhookSecret,
  telegramTokenAad,
} from "./secrets";

import type { InboundTelegramUpdate } from "./parse";
import type { TelegramChannelRow } from "./secrets";
type RecordedVisitorMessage = Awaited<ReturnType<typeof recordVisitorMessage>>;

/** BotFather tokens: `<bot id>:<secret>`. */
export const BOT_TOKEN_PATTERN = /^\d{5,20}:[A-Za-z0-9_-]{30,100}$/;
/** Images staff may open from the inbox (Telegram's own bot cap is 20 MB). */
export const MAX_TELEGRAM_IMAGE_BYTES = 10 * 1024 * 1024;

const START_GREETING = {
  ar: "مرحبًا، كيف يمكننا مساعدتك؟",
  en: "Hello, how can we help you?",
} as const;

export interface TelegramActor {
  workspaceId: string;
  userId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

/** Telegram's webhook URL for a channel; null without a public app URL. */
export function telegramWebhookUrl(channelId: string): string | null {
  const base = env.URL?.trim().replace(/\/+$/, "");
  return base ? `${base}/api/channels/telegram/webhook/${channelId}` : null;
}

// Compared against when the channel is unknown, so both cases take as long.
const UNKNOWN_CHANNEL_HASH = hashWebhookSecret(generateWebhookSecret());

/**
 * The channel a webhook delivery is for, when its secret header matches
 * that channel's secret (constant-time); null for anything else, unknown
 * channels included.
 */
export async function authenticateTelegramWebhook(
  channelId: string,
  secretHeader: string | undefined,
): Promise<TelegramChannelRow | null> {
  if (!secretHeader || secretHeader.length > 256) return null;
  const [row] = /^[A-Za-z0-9_-]{1,128}$/.test(channelId)
    ? await db
        .select()
        .from(telegramChannel)
        .where(eq(telegramChannel.id, channelId))
        .limit(1)
    : [];
  const presented = Buffer.from(hashWebhookSecret(secretHeader), "hex");
  const expected = Buffer.from(
    row?.webhookSecretHash ?? UNKNOWN_CHANNEL_HASH,
    "hex",
  );
  const matches =
    presented.length === expected.length &&
    timingSafeEqual(presented, expected);
  if (!row || !matches || row.status === "disabled") return null;
  return row;
}

// ---------------------------------------------------------------------------
// Connection management
// ---------------------------------------------------------------------------

/** Never exposes the token or the webhook secret. */
export function serializeTelegramChannel(row: TelegramChannelRow) {
  return {
    id: row.id,
    status: row.status,
    agentId: row.agentId,
    botId: row.botId,
    botUsername: row.botUsername,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function listTelegramChannels(workspaceId: string) {
  return db
    .select()
    .from(telegramChannel)
    .where(eq(telegramChannel.workspaceId, workspaceId))
    .orderBy(desc(telegramChannel.createdAt));
}

function isUniqueViolation(error: unknown): boolean {
  const code =
    (error as { code?: unknown; cause?: { code?: unknown } } | null)?.cause
      ?.code ?? (error as { code?: unknown } | null)?.code;
  return code === "23505";
}

function auditMeta(actor: TelegramActor) {
  return {
    workspaceId: actor.workspaceId,
    actorType: "user" as const,
    actorId: actor.userId,
    resourceType: "telegram_channel",
    ipAddress: actor.ipAddress ?? null,
    userAgent: actor.userAgent ?? null,
  };
}

/**
 * Connects a bot: `getMe` → stored `pending` → `setWebhook` → `connected`.
 * A bot connected anywhere else is refused before its webhook is touched;
 * a failed webhook keeps nothing.
 */
export async function connectTelegramBot(
  actor: TelegramActor,
  input: { agentId: string; botToken: string },
): Promise<TelegramChannelRow> {
  await assertAgentInWorkspace(actor.workspaceId, input.agentId);
  const id = generateId();
  const webhookUrl = telegramWebhookUrl(id);
  if (!webhookUrl) {
    throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
      code: "telegram.not_configured",
      message: "This deployment has no public URL for the Telegram webhook",
    });
  }

  const client = getTelegramClient();
  const me = await client.getMe(input.botToken);
  if (!me.ok) {
    if (me.kind === "permanent") {
      throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
        code: "telegram.invalid_token",
        message: "Telegram did not accept this bot token",
      });
    }
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "telegram.unreachable",
      message: "Telegram could not be reached; try again",
    });
  }

  const secret = generateWebhookSecret();
  try {
    await db.insert(telegramChannel).values({
      id,
      workspaceId: actor.workspaceId,
      agentId: input.agentId,
      botId: me.value.id,
      botUsername: me.value.username,
      botTokenEncrypted: encryptWorkspaceSecret(
        actor.workspaceId,
        telegramTokenAad(id),
        input.botToken,
      ),
      webhookSecretHash: hashWebhookSecret(secret),
      status: "pending",
      createdBy: actor.userId,
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    throw new HttpException(HttpStatusCode.CONFLICT, {
      code: "telegram.bot_taken",
      message: "This Telegram bot is already connected",
    });
  }

  const hooked = await client.setWebhook(input.botToken, {
    url: webhookUrl,
    secretToken: secret,
    allowedUpdates: TELEGRAM_ALLOWED_UPDATES,
  });
  if (!hooked.ok) {
    await db.delete(telegramChannel).where(eq(telegramChannel.id, id));
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "telegram.webhook_failed",
      message: `Telegram did not register the webhook: ${hooked.message}`,
    });
  }

  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(telegramChannel)
      .set({ status: "connected" })
      .where(eq(telegramChannel.id, id))
      .returning();
    if (!row) throw new Error("Telegram channel vanished while connecting");
    await recordAuditEvent(
      {
        ...auditMeta(actor),
        action: "telegram.bot_connected",
        resourceId: row.id,
        diff: {
          agentId: row.agentId,
          botId: row.botId,
          botUsername: row.botUsername,
        },
      },
      tx,
    );
    return row;
  });
}

/**
 * Disconnects a bot: deletes its webhook at Telegram (a revoked token has
 * none left), then the row with the token and secret. The row goes even
 * when Telegram cannot be reached: `webhookRemoved` says so, and the old
 * webhook can no longer authenticate.
 */
export async function disconnectTelegramBot(
  actor: TelegramActor,
  channelId: string,
): Promise<{ webhookRemoved: boolean }> {
  const [row] = await db
    .select()
    .from(telegramChannel)
    .where(
      and(
        eq(telegramChannel.id, channelId),
        eq(telegramChannel.workspaceId, actor.workspaceId),
      ),
    )
    .limit(1);
  if (!row) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Telegram bot not found",
    });
  }

  const token = decryptBotToken(row);
  let webhookRemoved = false;
  if (token) {
    const removed = await getTelegramClient().deleteWebhook(token);
    webhookRemoved = removed.ok || removed.code === "unauthorized";
  }

  await db.transaction(async (tx) => {
    await tx
      .delete(telegramChannel)
      .where(
        and(
          eq(telegramChannel.id, row.id),
          eq(telegramChannel.workspaceId, actor.workspaceId),
        ),
      );
    await recordAuditEvent(
      {
        ...auditMeta(actor),
        action: "telegram.bot_disconnected",
        resourceId: row.id,
        diff: {
          botId: row.botId,
          botUsername: row.botUsername,
          webhookRemoved,
        },
      },
      tx,
    );
  });
  return { webhookRemoved };
}

// ---------------------------------------------------------------------------
// Inbound
// ---------------------------------------------------------------------------

/** Provider id of a stored update (unique: a redelivery fails on it). */
export function telegramProviderKey(channelId: string, updateId: number) {
  return `tg:${channelId}:${updateId}`;
}

/** One thread per (bot, private chat). */
export function telegramThreadKey(channelId: string, chatId: string) {
  return `tg:${channelId}:${chatId}`;
}

async function findOrCreateContact(
  workspaceId: string,
  channelId: string,
  update: InboundTelegramUpdate,
): Promise<string> {
  // Telegram user ids are global: one contact per user per workspace.
  const visitorId = `tg:${update.userId}`;
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`tg-contact:${workspaceId}:${update.userId}`}))`,
    );
    const chatContactId = await contactOfChat(tx, {
      workspaceId,
      channel: "telegram",
      threadKey: telegramThreadKey(channelId, update.chatId),
    });
    const [found] = await tx
      .select({ id: contact.id, name: contact.name })
      .from(contact)
      .where(
        and(
          eq(contact.workspaceId, workspaceId),
          chatContactId
            ? eq(contact.id, chatContactId)
            : and(
                eq(contact.channel, "telegram"),
                eq(contact.visitorId, visitorId),
              ),
        ),
      )
      .limit(1);
    if (found) {
      if (!found.name && update.name) {
        await tx
          .update(contact)
          .set({ name: update.name })
          .where(eq(contact.id, found.id));
      }
      return found.id;
    }
    const [created] = await tx
      .insert(contact)
      .values({
        workspaceId,
        name: update.name,
        visitorId,
        channel: "telegram",
      })
      .returning({ id: contact.id });
    if (!created) throw new Error("Telegram contact could not be created");
    return created.id;
  });
}

/**
 * The chat's thread on this bot and its agent: the latest one still open,
 * or closed less than 24h ago (it reopens on ingest); otherwise a new one.
 */
async function findOrCreateConversation(
  channel: TelegramChannelRow,
  contactId: string,
  chatId: string,
): Promise<string> {
  const threadKey = telegramThreadKey(channel.id, chatId);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${threadKey}))`);
    const continuityStart = new Date(Date.now() - THREAD_CONTINUITY_MS);
    const [open] = await tx
      .select({ id: conversation.id })
      .from(conversation)
      .where(
        and(
          eq(conversation.workspaceId, channel.workspaceId),
          eq(conversation.contactId, contactId),
          eq(conversation.visitorId, threadKey),
          eq(conversation.agentId, channel.agentId),
          eq(conversation.channel, "telegram"),
          or(
            ne(conversation.status, "closed"),
            gt(conversation.lastMessageAt, continuityStart),
          ),
        ),
      )
      // A conversation merged into another (#518) only takes the message
      // when no unmerged one qualifies.
      .orderBy(
        desc(sql`${conversation.mergedIntoId} is null`),
        desc(conversation.lastMessageAt),
      )
      .limit(1);
    if (open) return open.id;

    const [created] = await tx
      .insert(conversation)
      .values({
        workspaceId: channel.workspaceId,
        agentId: channel.agentId,
        contactId,
        visitorId: threadKey,
        channel: "telegram",
        status: "active",
        handlingMode: "ai",
      })
      .returning({ id: conversation.id });
    if (!created) throw new Error("Telegram conversation could not be created");
    // Webhook event (#495), committed with the new conversation.
    await enqueueConversationCreated(tx, {
      workspaceId: channel.workspaceId,
      conversationId: created.id,
      agentId: channel.agentId,
      channel: "telegram",
    });
    return created.id;
  });
}

export interface StoredTelegramUpdate {
  conversationId: string;
  recorded: RecordedVisitorMessage;
  update: InboundTelegramUpdate;
}

/** Stores one update for `channel`'s workspace; null for a redelivery. */
export async function storeTelegramUpdate(
  channel: TelegramChannelRow,
  update: InboundTelegramUpdate,
): Promise<StoredTelegramUpdate | null> {
  const providerMessageId = telegramProviderKey(channel.id, update.updateId);
  const [dupe] = await db
    .select({ id: message.id })
    .from(message)
    .where(eq(message.providerMessageId, providerMessageId))
    .limit(1);
  const applyKeyword = (messageId: string) =>
    applyStoredChannelKeyword({
      workspaceId: channel.workspaceId,
      channel: "telegram",
      channelId: channel.id,
      messageId,
    });
  if (dupe) {
    // Delivered again when the consent write failed after the message was
    // stored: applied now, a no-op otherwise.
    await applyKeyword(dupe.id);
    return null;
  }

  const contactId = await findOrCreateContact(
    channel.workspaceId,
    channel.id,
    update,
  );
  const conversationId = await findOrCreateConversation(
    channel,
    contactId,
    update.chatId,
  );
  try {
    const recorded = await recordVisitorMessage({
      workspaceId: channel.workspaceId,
      conversationId,
      content: update.content,
      providerMessageId,
      metadata: {
        channel: "telegram",
        type: update.type,
        ...(update.sentAt
          ? { providerSentAt: update.sentAt.toISOString() }
          : {}),
        telegram: {
          ...update.details,
          // Words the AI answers, not our placeholder for a photo.
          hasText: update.aiText !== null,
          channelId: channel.id,
          chatId: update.chatId,
          userId: update.userId,
          username: update.username,
        },
      },
    });
    // A STOP or START keyword sets the chat's consent on this bot (#648).
    await applyKeyword(recorded.messageId);
    // Makes the chat's open missions on this bot judge the reply (#648).
    await recordMissionReply({
      workspaceId: channel.workspaceId,
      channel: "telegram",
      targetId: channel.id,
      contactId,
    });
    return { conversationId, recorded, update };
  } catch (error) {
    // A concurrent redelivery of the same update won the unique index.
    if (isUniqueViolation(error)) return null;
    throw error;
  }
}

const ALBUM_CAPTION_WAIT_MS = 3_000;

/**
 * Whether another photo of this message's album came with a caption. The
 * photos arrive as separate updates, in any order, so a caption not stored
 * yet gets a moment to arrive.
 */
async function hasAlbumCaption(stored: StoredTelegramUpdate): Promise<boolean> {
  const { albumId } = stored.update.details;
  if (typeof albumId !== "string") return false;
  const isCaptionStored = async () => {
    const [captioned] = await db
      .select({ id: message.id })
      .from(message)
      .where(
        and(
          eq(message.conversationId, stored.conversationId),
          eq(message.senderType, "visitor"),
          sql`${message.metadata}->'telegram'->>'albumId' = ${albumId}`,
          sql`${message.metadata}->'telegram'->>'hasText' = 'true'`,
        ),
      )
      .limit(1);
    return captioned !== undefined;
  };
  if (await isCaptionStored()) return true;
  await sleep(ALBUM_CAPTION_WAIT_MS);
  return isCaptionStored();
}

/**
 * Post-ack work for a stored update: stops a pressed button's spinner,
 * greets `/start` (when the AI handles the chat), runs the AI on readable
 * content (the chat pipeline applies the handoff state), then pushes every
 * pending reply of the conversation.
 */
export async function runTelegramTurn(
  channel: TelegramChannelRow,
  stored: StoredTelegramUpdate,
  /** Collects work that outlives the turn (usage writes). */
  waitUntil?: (task: Promise<unknown>) => void,
): Promise<void> {
  const { update } = stored;
  try {
    if (update.callbackQueryId) {
      const token = decryptBotToken(channel);
      const answered = token
        ? await getTelegramClient().answerCallbackQuery(
            token,
            update.callbackQueryId,
          )
        : null;
      if (answered && !answered.ok) {
        logger.warn(
          { channelId: channel.id, code: answered.code },
          "Telegram callback query could not be answered",
        );
      }
    }

    const [foundAgent] = await db
      .select()
      .from(agent)
      .where(
        and(
          eq(agent.id, channel.agentId),
          eq(agent.workspaceId, channel.workspaceId),
          inArray(agent.status, REACHABLE_AGENT_STATUSES),
        ),
      )
      .limit(1);
    // Paused: the chat turn tells the customer the team will reply.
    if (
      !foundAgent ||
      (foundAgent.status === "paused" &&
        (update.type === "start" || !update.aiText))
    ) {
      if (update.type === "start") return;
      await handOffUnanswered({
        workspaceId: channel.workspaceId,
        conversationId: stored.conversationId,
        channel: "telegram",
        recorded: stored.recorded,
        reason: AGENT_NOT_LIVE_REASON,
      });
      return;
    }

    if (update.type === "start") {
      if (stored.recorded.aiAnswers) {
        const language = foundAgent.branding?.language === "en" ? "en" : "ar";
        await db.insert(message).values({
          conversationId: stored.conversationId,
          senderType: "agent",
          content: START_GREETING[language],
          deliveryStatus: "pending",
          createdAt: sql`clock_timestamp()`,
        });
      }
      return;
    }
    if (!update.aiText) {
      // The album's caption is the question the AI answers.
      if (await hasAlbumCaption(stored)) return;
      await handOffMediaOnly({
        workspaceId: channel.workspaceId,
        conversationId: stored.conversationId,
        channel: "telegram",
        recorded: stored.recorded,
        agentLanguage: foundAgent.branding?.language,
      });
      return;
    }

    const res = await executeGroundedChatTurn({
      foundAgent,
      workspaceId: channel.workspaceId,
      visitorId: "",
      channel: "telegram",
      conversationId: stored.conversationId,
      recordedVisitorMessage: stored.recorded,
      messages: [{ role: "user", content: update.aiText }],
      waitUntil,
    });
    // The reply is stored (`pending`) when the stream completes.
    await res.text();
  } finally {
    await deliverPendingTelegramReplies({
      workspaceId: channel.workspaceId,
      conversationId: stored.conversationId,
    }).catch((error: unknown) => {
      logger.error(
        { ...safeErrorInfo(error), channelId: channel.id },
        "Telegram replies could not be delivered",
      );
    });
  }
}

// ---------------------------------------------------------------------------
// Inbound images (staff view)
// ---------------------------------------------------------------------------

function imageNotFound(): HttpException {
  return new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "error.not_found",
    message: "Image not found",
  });
}

/**
 * The bytes of an image a customer sent, fetched from Telegram through the
 * bot that received it. Only a visitor image message of a Telegram
 * conversation in `workspaceId`, through that workspace's own bot.
 */
export async function readTelegramImage(
  workspaceId: string,
  messageId: string,
): Promise<{ bytes: Uint8Array; mimeType: string }> {
  const [row] = await db
    .select({ metadata: message.metadata })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(
      and(
        eq(message.id, messageId),
        eq(message.senderType, "visitor"),
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.channel, "telegram"),
      ),
    )
    .limit(1);
  const details = row?.metadata?.telegram as
    | Record<string, unknown>
    | undefined;
  const fileId = details?.fileId;
  const channelId = details?.channelId;
  const mimeType = details?.mimeType;
  if (
    row?.metadata?.type !== "image" ||
    typeof fileId !== "string" ||
    typeof channelId !== "string" ||
    typeof mimeType !== "string" ||
    !TELEGRAM_IMAGE_TYPES.has(mimeType)
  ) {
    throw imageNotFound();
  }

  const [channel] = await db
    .select()
    .from(telegramChannel)
    .where(
      and(
        eq(telegramChannel.id, channelId),
        eq(telegramChannel.workspaceId, workspaceId),
      ),
    )
    .limit(1);
  const token = channel ? decryptBotToken(channel) : null;
  // The bot was disconnected: Telegram files are only reachable through it.
  if (!token) throw imageNotFound();

  const file = await getTelegramClient().downloadFile(
    token,
    fileId,
    MAX_TELEGRAM_IMAGE_BYTES,
  );
  if (!file.ok) {
    if (file.kind === "permanent") throw imageNotFound();
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "telegram.unreachable",
      message: "Telegram could not be reached; try again",
    });
  }
  return { bytes: file.value.bytes, mimeType };
}
