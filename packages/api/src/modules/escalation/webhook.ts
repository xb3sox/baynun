import { Hono } from "hono";
import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import * as z from "zod";

import { and, desc, eq } from "@workspace/db";
import {
  agent,
  chatwootMapping,
  conversation,
  message,
  organization,
  webhookDelivery,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { EmailTemplate } from "@workspace/email";
import { sendEmail } from "@workspace/email/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { env } from "../../env";
import { localize } from "../../middleware";
import { onError } from "../../utils/on-error";
import {
  extractRequestAuditMeta,
  recordAuditEvent,
  recordCommittedAuditEvent,
} from "../audit/service";
import { customerLanguage } from "../chat/customer-language";
import { pushAgentReply, storeAgentReply } from "./agent-reply";
import { createChatwootEscalationAdapter } from "./chatwoot-adapter";
import { HandoffTransitionError, transitionConversation } from "./handoff";
import { helpdeskWebhookRouter } from "./helpdesk-webhook";
import { renderUnsubscribePage } from "./unsubscribe-page";

import type { Context } from "hono";

const chatwootStatusSchema = z.enum(["open", "resolved", "pending", "snoozed"]);

const chatwootPayloadSchema = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  event: z.string().min(1),
  status: chatwootStatusSchema.optional(),
  private: z.boolean().optional(),
  account: z.object({
    id: z.union([z.string(), z.number()]).transform(String),
  }),
  inbox: z
    .object({
      id: z.union([z.string(), z.number()]).transform(String),
    })
    .optional(),
  conversation: z.object({
    id: z.union([z.string(), z.number()]).transform(String),
    status: chatwootStatusSchema.optional(),
  }),
  content: z.string().optional(),
  message_type: z.string().optional(),
});

/** Their customer gets the reply itself there, not an email about it. */
const DELIVERED_CHANNELS = new Set<
  (typeof conversation.$inferSelect)["channel"]
>(["email", "whatsapp", "telegram", "messenger", "instagram"]);

/** How many of the customer's last messages may tell their language. */
const LANGUAGE_LOOKBACK = 20;

function isSubscribedEmail(
  escalatedTo: string | null | undefined,
): escalatedTo is string {
  return Boolean(
    escalatedTo &&
    escalatedTo.includes("@") &&
    !escalatedTo.endsWith(":unsubscribed"),
  );
}

/**
 * Unsubscribe links are signed with a key of their own, derived from
 * BETTER_AUTH_SECRET with HKDF under a dedicated label (#47), so they share a
 * key with neither the auth layer, visitor tokens nor the Chatwoot webhook.
 * Changing the labels invalidates every unsubscribe link already emailed.
 */
const UNSUBSCRIBE_KEY_SALT = "baynun-unsubscribe-token";
const UNSUBSCRIBE_KEY_INFO = "baynun-unsubscribe-v1";

let unsubscribeKey: Buffer | null = null;

function getUnsubscribeKey(): Buffer {
  unsubscribeKey ??= Buffer.from(
    hkdfSync(
      "sha256",
      env.BETTER_AUTH_SECRET,
      UNSUBSCRIBE_KEY_SALT,
      UNSUBSCRIBE_KEY_INFO,
      32,
    ),
  );
  return unsubscribeKey;
}

/**
 * Links emailed before #47 were signed with the Chatwoot webhook secret (or
 * BETTER_AUTH_SECRET when it is unset). Verification keeps accepting that key
 * until this date so links already sent still let recipients opt out; signing
 * never uses it. Delete the legacy path once the date has passed.
 */
export const LEGACY_UNSUBSCRIBE_KEY_ACCEPTED_UNTIL = new Date(
  "2027-02-03T00:00:00Z",
);

interface VerifyUnsubscribeTokenOptions {
  /** Pre-#47 signing key; accepted only before the legacy cutoff. */
  legacyKey?: string;
  now?: Date;
}

function signUnsubscribe(key: string | Buffer, conversationId: string): string {
  return createHmac("sha256", key)
    .update(`unsub:${conversationId}`)
    .digest("hex");
}

function isSameToken(expectedHex: string, actual: string): boolean {
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  const actualBuf = Buffer.from(actual, "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;
  return timingSafeEqual(expectedBuf, actualBuf);
}

export function createUnsubscribeToken(conversationId: string): string {
  return signUnsubscribe(getUnsubscribeKey(), conversationId);
}

export function verifyUnsubscribeToken(
  conversationId: string,
  token: string | undefined,
  options: VerifyUnsubscribeTokenOptions = {},
): boolean {
  if (!token || !token.trim()) return false;
  const actual = token.trim();
  if (isSameToken(createUnsubscribeToken(conversationId), actual)) return true;

  const { legacyKey, now = new Date() } = options;
  if (!legacyKey || now >= LEGACY_UNSUBSCRIBE_KEY_ACCEPTED_UNTIL) return false;
  return isSameToken(signUnsubscribe(legacyKey, conversationId), actual);
}

/**
 * The signature covers only the id, so it is checked first: without a valid
 * link nobody learns whether a conversation exists.
 */
async function findUnsubscribableConversation(
  conversationId: string,
  token: string | undefined,
  legacyKey: string,
) {
  if (!verifyUnsubscribeToken(conversationId, token, { legacyKey })) {
    throw new HttpException(HttpStatusCode.UNAUTHORIZED, {
      code: "escalation.invalid_unsubscribe_token",
      message: "Invalid or missing unsubscribe token",
    });
  }

  const [conv] = await db
    .select({
      id: conversation.id,
      escalatedTo: conversation.escalatedTo,
      branding: agent.branding,
    })
    .from(conversation)
    .leftJoin(
      agent,
      and(
        eq(agent.id, conversation.agentId),
        eq(agent.workspaceId, conversation.workspaceId),
      ),
    )
    .where(eq(conversation.id, conversationId))
    .limit(1);

  if (!conv) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Conversation not found",
    });
  }

  return conv;
}

async function handleUnsubscribe(
  conversationId: string,
  token: string | undefined,
  legacyKey: string,
) {
  const conv = await findUnsubscribableConversation(
    conversationId,
    token,
    legacyKey,
  );

  if (conv.escalatedTo && !conv.escalatedTo.endsWith(":unsubscribed")) {
    await db
      .update(conversation)
      .set({ escalatedTo: `${conv.escalatedTo}:unsubscribed` })
      .where(eq(conversation.id, conv.id));
  }

  return conv;
}

/**
 * A person with a dead link gets a page, with the status an API client gets.
 * Always in the request's language: the conversation's own would tell a
 * stranger about it.
 */
async function invalidLinkPage(
  error: unknown,
  c: Context<{ Variables: { locale: string } }>,
) {
  const response = await onError(error, c);
  if (response.status >= HttpStatusCode.INTERNAL_SERVER_ERROR) return response;
  return new Response(
    renderUnsubscribePage({ state: "invalid", lang: c.get("locale") }),
    {
      status: response.status,
      headers: { "Content-Type": "text/html; charset=UTF-8" },
    },
  );
}

export function createEscalationRouter(webhookSecret?: string) {
  const activeWebhookSecret =
    webhookSecret ?? env.CHATWOOT_WEBHOOK_SECRET ?? "";
  // The key pre-#47 unsubscribe links were signed with (see the cutoff above).
  const legacyUnsubscribeKey = activeWebhookSecret || env.BETTER_AUTH_SECRET;

  const adapter = createChatwootEscalationAdapter({
    webhookSecret: activeWebhookSecret,
    liveSyncEnabled: true,
    baseUrl: env.CHATWOOT_BASE_URL,
    apiToken: env.CHATWOOT_API_TOKEN,
    accountId: env.CHATWOOT_ACCOUNT_ID,
    inboxId: env.CHATWOOT_INBOX_ID,
  });

  return new Hono()
    .use(localize)
    .onError(onError)
    .route("/webhooks/helpdesk", helpdeskWebhookRouter)
    .get("/unsubscribe/:conversationId", async (c) => {
      const conversationId = c.req.param("conversationId") ?? "";
      const token = c.req.query("token") ?? "";
      try {
        const { branding } = await findUnsubscribableConversation(
          conversationId,
          token,
          legacyUnsubscribeKey,
        );
        return c.html(
          renderUnsubscribePage({
            state: "ask",
            lang: branding?.language ?? c.get("locale"),
            token: token.trim(),
          }),
          200,
        );
      } catch (error) {
        return invalidLinkPage(error, c);
      }
    })
    .post("/unsubscribe/:conversationId", async (c) => {
      const conversationId = c.req.param("conversationId") ?? "";
      const token = c.req.query("token");
      // The confirm page's form gets a page back; API clients get JSON.
      const isForm = c.req.header("content-type")?.includes("form") ?? false;
      try {
        const { id, branding } = await handleUnsubscribe(
          conversationId,
          token,
          legacyUnsubscribeKey,
        );
        if (isForm) {
          return c.html(
            renderUnsubscribePage({
              state: "unsubscribed",
              lang: branding?.language ?? c.get("locale"),
            }),
            200,
          );
        }
        return c.json({ unsubscribed: true, conversationId: id }, 200);
      } catch (error) {
        if (!isForm) throw error;
        return invalidLinkPage(error, c);
      }
    })
    .post("/webhooks/chatwoot", async (c) => {
      const rawBody = await c.req.text();
      const signature = c.req.header("x-chatwoot-signature") ?? "";
      const timestamp = c.req.header("x-chatwoot-timestamp");

      if (!adapter.verifyWebhookSignature(signature, rawBody, timestamp)) {
        throw new HttpException(HttpStatusCode.UNAUTHORIZED, {
          code: "escalation.invalid_signature",
          message: "Invalid or expired Chatwoot webhook signature",
        });
      }

      let rawJson: unknown;
      try {
        rawJson = JSON.parse(rawBody);
      } catch {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "escalation.invalid_payload",
          message: "Malformed Chatwoot webhook JSON",
        });
      }

      const parsed = chatwootPayloadSchema.safeParse(rawJson);
      if (!parsed.success) {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "escalation.invalid_payload",
          message: "Invalid Chatwoot webhook payload",
        });
      }

      const data = parsed.data;
      const [mapping] = await db
        .select()
        .from(chatwootMapping)
        .where(
          and(
            eq(chatwootMapping.chatwootAccountId, data.account.id),
            eq(chatwootMapping.chatwootConversationId, data.conversation.id),
          ),
        )
        .limit(1);

      if (
        !mapping ||
        (data.inbox?.id && data.inbox.id !== mapping.chatwootInboxId)
      ) {
        return c.json({ ignored: true, reason: "unmapped_conversation" }, 202);
      }

      const payloadHash = createHash("sha256").update(rawBody).digest("hex");
      const effectiveDeliveryId =
        data.event === "conversation_status_changed"
          ? `status:${data.id}:${data.status ?? data.conversation.status ?? "unknown"}:${payloadHash.slice(0, 12)}`
          : data.id;

      const txResult = await db.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(webhookDelivery)
          .values({
            workspaceId: mapping.workspaceId,
            provider: "chatwoot",
            deliveryId: effectiveDeliveryId,
            status: "processed",
            payloadHash,
          })
          .onConflictDoNothing({
            target: [
              webhookDelivery.workspaceId,
              webhookDelivery.provider,
              webhookDelivery.deliveryId,
            ],
          })
          .returning({ id: webhookDelivery.id });

        if (!inserted) {
          return { deduplicated: true as const };
        }

        // Lock order shared with the handoff state machine and the inbox:
        // the conversation row first, then the workspace audit-chain lock
        // (taken by recordAuditEvent). Auditing first left a deadlock window
        // against a staff transition that holds the row and then audits.
        const [locked] = await tx
          .select({
            id: conversation.id,
            channel: conversation.channel,
            escalatedTo: conversation.escalatedTo,
          })
          .from(conversation)
          .where(
            and(
              eq(conversation.id, mapping.conversationId),
              eq(conversation.workspaceId, mapping.workspaceId),
            ),
          )
          .for("update");
        // Never touch a conversation of another workspace.
        if (!locked) return { unmapped: true as const };

        await recordAuditEvent(
          {
            workspaceId: mapping.workspaceId,
            actorType: "webhook",
            action: "escalation.webhook_received",
            resourceType: "webhook_delivery",
            resourceId: inserted.id,
            ...extractRequestAuditMeta(c),
            diff: { deliveryId: effectiveDeliveryId, event: data.event },
          },
          tx,
        );

        let emailNotification: {
          convId: string;
          workspaceId: string;
          deliveryId: string;
          recipientEmail: string;
          messageContent: string;
          store: string;
          locale: string;
        } | null = null;

        let hasReply = false;
        const trimmedContent = data.content?.trim();
        if (
          data.event === "message_created" &&
          data.message_type === "outgoing" &&
          !data.private &&
          trimmedContent
        ) {
          hasReply = true;
          await storeAgentReply(tx, {
            workspaceId: mapping.workspaceId,
            conversation: locked,
            content: trimmedContent,
          });

          if (
            !DELIVERED_CHANNELS.has(locked.channel) &&
            isSubscribedEmail(locked.escalatedTo)
          ) {
            const [sender] = await tx
              .select({
                store: organization.name,
                branding: agent.branding,
              })
              .from(conversation)
              .innerJoin(
                organization,
                eq(organization.id, conversation.workspaceId),
              )
              .innerJoin(
                agent,
                and(
                  eq(agent.id, conversation.agentId),
                  eq(agent.workspaceId, mapping.workspaceId),
                ),
              )
              .where(
                and(
                  eq(conversation.id, locked.id),
                  eq(conversation.workspaceId, mapping.workspaceId),
                ),
              )
              .limit(1);
            if (sender) {
              const visitorMessages = await tx
                .select({ content: message.content })
                .from(message)
                .where(
                  and(
                    eq(message.conversationId, locked.id),
                    eq(message.senderType, "visitor"),
                  ),
                )
                .orderBy(desc(message.createdAt), desc(message.id))
                .limit(LANGUAGE_LOOKBACK);
              emailNotification = {
                convId: locked.id,
                workspaceId: mapping.workspaceId,
                deliveryId: effectiveDeliveryId,
                recipientEmail: locked.escalatedTo,
                messageContent: trimmedContent,
                store: sender.store,
                // The customer's own language, else the agent's.
                locale:
                  customerLanguage({
                    messages: visitorMessages.map(({ content }) => content),
                  }) ??
                  sender.branding?.language ??
                  "ar",
              };
            }
          }
        }

        if (data.event === "conversation_status_changed") {
          const newChatwootStatus = data.status ?? data.conversation.status;
          const event =
            newChatwootStatus === "resolved"
              ? ("resume_ai" as const)
              : newChatwootStatus === "open"
                ? ("external_escalate" as const)
                : null;
          if (event) {
            try {
              await transitionConversation(
                {
                  workspaceId: mapping.workspaceId,
                  conversationId: mapping.conversationId,
                  event,
                  // Chatwoot may only hand back what Chatwoot owns, never a
                  // built-in waiting / human_handling session.
                  onlyFrom: event === "resume_ai" ? ["escalated"] : undefined,
                  actor: { type: "webhook" },
                  reason: `chatwoot:${newChatwootStatus}`,
                },
                tx,
              );
            } catch (error) {
              // Already in the target state (repeat delivery) or not a legal
              // move from here (e.g. resolved in-app): nothing to change.
              if (!(error instanceof HandoffTransitionError)) throw error;
            }
          }

          await recordAuditEvent(
            {
              workspaceId: mapping.workspaceId,
              actorType: "webhook",
              action: "escalation.status_changed",
              resourceType: "conversation",
              resourceId: mapping.conversationId,
              ...extractRequestAuditMeta(c),
              diff: {
                deliveryId: effectiveDeliveryId,
                chatwootStatus: newChatwootStatus ?? null,
                resumedAi: newChatwootStatus === "resolved",
              },
            },
            tx,
          );
        }

        return {
          deduplicated: false as const,
          emailNotification,
          hasReply,
        };
      });

      if ("unmapped" in txResult) {
        return c.json({ ignored: true, reason: "unmapped_conversation" }, 202);
      }
      if (txResult.deduplicated) {
        return c.json({ deduplicated: true, deliveryId: data.id }, 200);
      }

      if (txResult.hasReply) {
        await pushAgentReply({
          workspaceId: mapping.workspaceId,
          conversationId: mapping.conversationId,
        });
      }

      if (txResult.emailNotification) {
        const {
          convId,
          workspaceId,
          deliveryId,
          recipientEmail,
          messageContent,
          store,
          locale,
        } = txResult.emailNotification;
        const baseUrl = (env.URL ?? "http://localhost:3000").replace(
          /\/+$/,
          "",
        );
        const unsubToken = createUnsubscribeToken(convId);
        const unsubUrl = `${baseUrl}/api/escalation/unsubscribe/${encodeURIComponent(convId)}?token=${encodeURIComponent(unsubToken)}`;

        let smtpDelivered = true;
        try {
          await sendEmail({
            to: recipientEmail,
            template: EmailTemplate.VISITOR_REPLY,
            locale,
            variables: {
              store,
              message: messageContent,
              unsubscribeUrl: unsubUrl,
            },
          });
        } catch (error) {
          smtpDelivered = false;
          logger.warn(
            { error, conversationId: convId },
            "Email fallback SMTP delivery failed after webhook commit",
          );
        }

        await recordCommittedAuditEvent({
          workspaceId,
          actorType: "system",
          action: "escalation.email_fallback_sent",
          resourceType: "conversation",
          resourceId: convId,
          diff: {
            deliveryId,
            emailNotified: true,
            smtpDelivered,
          },
        });
      }

      logger.info(
        {
          action: "escalation.webhook_received",
          workspaceId: mapping.workspaceId,
          deliveryId: data.id,
        },
        "Chatwoot webhook recorded",
      );

      return c.json({ accepted: true, deliveryId: data.id }, 200);
    });
}

export const escalationRouter = createEscalationRouter();
