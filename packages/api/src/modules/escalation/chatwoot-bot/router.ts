import { Hono } from "hono";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import * as z from "zod";

import { MemberRole } from "@workspace/auth";
import { and, desc, eq } from "@workspace/db";
import { chatwootBotConnection, webhookDelivery } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { generateId, HttpException } from "@workspace/shared/utils";

import {
  enforceAuth,
  enforceMembership,
  enforceVerifiedUserOnWrites,
  localize,
  validate,
} from "../../../middleware";
import { onError } from "../../../utils/on-error";
import {
  checkAndConsumeRateLimits,
  throwRateLimitExceeded,
} from "../../abuse/rate-limiter";
import { extractRequestAuditMeta, recordAuditEvent } from "../../audit/service";
import { assertAgentInWorkspace } from "../../chat/service";
import { isPrivateOrReservedIp } from "../../core/safe-http";
import {
  defaultChatwootHttp,
  parseChatwootBotEvent,
  verifyChatwootSignature,
} from "./client";
import {
  decryptChatwootBotSecret,
  encryptChatwootBotSecret,
  findBotByWebhookToken,
  generateWebhookToken,
  handleChatwootBotEvent,
  hashWebhookToken,
} from "./service";

import type { ChatwootHttp } from "./client";
import type { ChatwootBotRow } from "./service";
import type { User } from "@workspace/auth";
import type { Context, Next } from "hono";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const DELIVERY_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const REQUESTS_PER_BOT_PER_MINUTE = 600;
const DELIVERY_PROVIDER = "chatwoot_bot";

/** Runs post-ack work (AI turns). Tests inject one they can await. */
export type ChatwootBotScheduler = (task: () => Promise<void>) => void;

function logTurnFailure(error: unknown): void {
  logger.error({ error: (error as Error)?.name }, "Chatwoot bot turn failed");
}

const runDetached: ChatwootBotScheduler = (task) => {
  void task().catch(logTurnFailure);
};

/**
 * Keeps the AI turn alive after the ack through the runtime's `waitUntil`
 * (Next.js maps it to `after`); false when there is no execution context.
 */
function scheduleWithContext(c: Context, task: () => Promise<void>): boolean {
  let executionCtx: Context["executionCtx"] | null = null;
  try {
    executionCtx = c.executionCtx;
  } catch {
    // Node / test runtime: no execution context.
  }
  if (!executionCtx) return false;
  executionCtx.waitUntil(task().catch(logTurnFailure));
  return true;
}

function notFound(message = "Not found"): HttpException {
  return new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "error.not_found",
    message,
  });
}

const BOT_TOKEN_IN_PATH = /(\/channels\/chatwoot\/bot\/)[^/?#\s]+/g;

/** Request-log redaction: the webhook token in the URL is a credential. */
export function redactChatwootBotToken(line: string): string {
  return line.replace(BOT_TOKEN_IN_PATH, "$1[REDACTED]");
}

/** Signed bots must sign; unsigned (pre-4.13) bots rely on the URL token. */
function isAuthentic(
  conn: ChatwootBotRow,
  c: Context,
  rawBody: Buffer,
): boolean {
  if (!conn.webhookSecretEncrypted) return true;
  const secret = decryptChatwootBotSecret(conn, "webhook_secret");
  return (
    secret !== null &&
    verifyChatwootSignature({
      secret,
      rawBody,
      signature: c.req.header("x-chatwoot-signature"),
      timestamp: c.req.header("x-chatwoot-timestamp"),
    })
  );
}

/**
 * Public Agent Bot webhook: `POST /bot/:token`. The token in the URL picks
 * the connection; a configured webhook secret must also sign the body. The
 * 200 ack goes out once the event is applied; the AI turn runs after it.
 * `X-Chatwoot-Delivery` (stable across Chatwoot's retries) is recorded only
 * after success, so a failed delivery is retried and a processed one is not.
 */
export function createChatwootBotWebhookRouter(
  options: { schedule?: ChatwootBotScheduler; http?: ChatwootHttp } = {},
) {
  const http = options.http ?? defaultChatwootHttp;
  return new Hono()
    .use(localize)
    .onError(onError)
    .post("/bot/:token", async (c) => {
      const token = c.req.param("token");
      if (!TOKEN_PATTERN.test(token)) throw notFound();
      const conn = await findBotByWebhookToken(token);
      if (!conn) throw notFound();
      if (conn.status === "disabled") {
        throw new HttpException(HttpStatusCode.FORBIDDEN, {
          code: "chatwoot_bot.disabled",
          message: "This Chatwoot bot is disabled",
        });
      }

      const outcome = await checkAndConsumeRateLimits([
        {
          scope: "workspace",
          key: `chatwoot:bot:${conn.id}`,
          limit: REQUESTS_PER_BOT_PER_MINUTE,
          windowMs: 60_000,
        },
      ]);
      if (!outcome.allowed && outcome.exceeded) {
        throwRateLimitExceeded(outcome.exceeded);
      }

      const rawBody = Buffer.from(await c.req.arrayBuffer());
      if (!isAuthentic(conn, c, rawBody)) {
        throw new HttpException(HttpStatusCode.UNAUTHORIZED, {
          code: "chatwoot_bot.invalid_signature",
          message: "Invalid or expired Chatwoot webhook signature",
        });
      }

      let payload: unknown;
      try {
        payload = JSON.parse(rawBody.toString("utf8"));
      } catch {
        throw new HttpException(HttpStatusCode.BAD_REQUEST, {
          code: "chatwoot_bot.invalid_payload",
          message: "Malformed Chatwoot webhook JSON",
        });
      }

      const deliveryHeader = c.req.header("x-chatwoot-delivery")?.trim();
      const deliveryId =
        deliveryHeader && DELIVERY_ID_PATTERN.test(deliveryHeader)
          ? deliveryHeader
          : null;
      if (deliveryId) {
        const [seen] = await db
          .select({ id: webhookDelivery.id })
          .from(webhookDelivery)
          .where(
            and(
              eq(webhookDelivery.workspaceId, conn.workspaceId),
              eq(webhookDelivery.provider, DELIVERY_PROVIDER),
              eq(webhookDelivery.deliveryId, deliveryId),
            ),
          )
          .limit(1);
        if (seen) return c.json({ received: true, deduplicated: true }, 200);
      }

      const event = parseChatwootBotEvent(payload);
      // The token names one Chatwoot account; another account's event is a
      // misconfigured bot, never processed.
      if (event.accountId && event.accountId !== conn.chatwootAccountId) {
        return c.json({ received: true, ignored: "account_mismatch" }, 200);
      }

      const receipt = await handleChatwootBotEvent(conn, event, { http });

      if (deliveryId) {
        await db
          .insert(webhookDelivery)
          .values({
            workspaceId: conn.workspaceId,
            provider: DELIVERY_PROVIDER,
            deliveryId,
            payloadHash: createHash("sha256").update(rawBody).digest("hex"),
          })
          .onConflictDoNothing();
      }

      const turn = receipt.turn;
      if (turn) {
        const task = async () => {
          // Post-stream work (usage writes) stays inside the turn's lifetime.
          const pending: Array<Promise<unknown>> = [];
          try {
            await turn((work) => {
              pending.push(work);
            });
          } finally {
            await Promise.allSettled(pending);
          }
        };
        if (options.schedule) options.schedule(task);
        else if (!scheduleWithContext(c, task)) runDetached(task);
      }

      return c.json(
        {
          received: true,
          stored: receipt.stored,
          ...(receipt.ignored ? { ignored: receipt.ignored } : {}),
        },
        200,
      );
    });
}

export const chatwootBotWebhookRouter = createChatwootBotWebhookRouter();

// ---------------------------------------------------------------------------
// Staff API: /api/organizations/:id/channels/chatwoot
// ---------------------------------------------------------------------------

function invalidBaseUrl(message: string): HttpException {
  return new HttpException(HttpStatusCode.BAD_REQUEST, {
    code: "chatwoot_bot.invalid_url",
    message,
  });
}

/**
 * The Chatwoot origin (plus an install path, if any) the bot token is sent
 * to: HTTPS, no credentials, query or fragment, never a local hostname or a
 * private IP literal. Every call re-checks DNS through the SSRF-safe client.
 */
export function normalizeChatwootBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw invalidBaseUrl(
      "Enter your Chatwoot address, e.g. https://app.chatwoot.com",
    );
  }
  if (url.protocol !== "https:") {
    throw invalidBaseUrl("The Chatwoot address must use HTTPS");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw invalidBaseUrl("Enter only the Chatwoot address");
  }
  const host = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    (isIP(host) !== 0 && isPrivateOrReservedIp(host))
  ) {
    throw invalidBaseUrl("The Chatwoot address must be a public host");
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

// Same limits as the WhatsApp credentials (and the web form).
const secretField = z
  .string()
  .trim()
  .min(8)
  .max(4096)
  .refine((value) => !/[\r\n\0]/.test(value), "No control characters");

const createBotSchema = z.object({
  agentId: z.string().trim().min(1).max(128),
  baseUrl: z.string().trim().min(1).max(2048),
  chatwootAccountId: z
    .string()
    .trim()
    .regex(/^\d{1,20}$/),
  accessToken: secretField,
  webhookSecret: secretField.optional(),
});

const updateBotSchema = z
  .object({
    agentId: z.string().trim().min(1).max(128).optional(),
    status: z.enum(["connected", "disabled"]).optional(),
    accessToken: secretField.optional(),
    // `null` removes the secret (Chatwoot before 4.13 does not sign).
    webhookSecret: secretField.nullable().optional(),
    regenerateWebhookToken: z.literal(true).optional(),
  })
  .refine((v) => Object.values(v).some((field) => field !== undefined), {
    message: "Nothing to update",
  });

const adminOnly = <P extends string>(
  c: Context<{ Variables: { user: User } }, P>,
  next: Next,
) =>
  enforceMembership({
    organizationId: c.req.param("id") ?? "",
    role: MemberRole.ADMIN,
  })(c, next);

/** Never exposes credentials or the webhook token: only what is set. */
function serializeBot(row: ChatwootBotRow) {
  return {
    id: row.id,
    agentId: row.agentId,
    status: row.status,
    baseUrl: row.baseUrl,
    chatwootAccountId: row.chatwootAccountId,
    hasWebhookSecret: row.webhookSecretEncrypted !== null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function rethrowConflict(error: unknown): never {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  if (cause?.code !== "23505") throw error;
  throw new HttpException(HttpStatusCode.CONFLICT, {
    code: "chatwoot_bot.account_taken",
    message: "A bot is already connected for this Chatwoot account",
  });
}

export function createChatwootBotRouter() {
  return new Hono<{ Variables: { user: User } }>()
    .use(enforceAuth, enforceVerifiedUserOnWrites)
    .get("/bots", adminOnly, async (c) => {
      const rows = await db
        .select()
        .from(chatwootBotConnection)
        .where(eq(chatwootBotConnection.workspaceId, c.req.param("id") ?? ""))
        .orderBy(desc(chatwootBotConnection.createdAt));
      return c.json({ bots: rows.map(serializeBot) });
    })
    .post("/bots", adminOnly, validate("json", createBotSchema), async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const userId = c.var.user.id;
      const body = c.req.valid("json");
      const baseUrl = normalizeChatwootBaseUrl(body.baseUrl);
      await assertAgentInWorkspace(workspaceId, body.agentId);

      const id = generateId();
      const webhookToken = generateWebhookToken();
      const created = await db
        .transaction(async (tx) => {
          const [row] = await tx
            .insert(chatwootBotConnection)
            .values({
              id,
              workspaceId,
              agentId: body.agentId,
              baseUrl,
              chatwootAccountId: body.chatwootAccountId,
              inboundTokenHash: hashWebhookToken(webhookToken),
              accessTokenEncrypted: encryptChatwootBotSecret(
                workspaceId,
                id,
                "access_token",
                body.accessToken,
              ),
              webhookSecretEncrypted: body.webhookSecret
                ? encryptChatwootBotSecret(
                    workspaceId,
                    id,
                    "webhook_secret",
                    body.webhookSecret,
                  )
                : null,
              createdBy: userId,
            })
            .returning();
          if (!row) throw new Error("Failed to create Chatwoot bot");
          await recordAuditEvent(
            {
              workspaceId,
              actorType: "user",
              actorId: userId,
              action: "chatwoot_bot.created",
              resourceType: "chatwoot_bot_connection",
              resourceId: row.id,
              ...extractRequestAuditMeta(c),
              diff: {
                agentId: row.agentId,
                baseUrl: row.baseUrl,
                chatwootAccountId: row.chatwootAccountId,
                hasWebhookSecret: row.webhookSecretEncrypted !== null,
              },
            },
            tx,
          );
          return row;
        })
        .catch(rethrowConflict);

      return c.json(
        {
          bot: serializeBot(created),
          // Shown once: the bot's webhook URL is
          // /api/channels/chatwoot/bot/<webhookToken>.
          webhookToken,
        },
        201,
      );
    })
    .patch(
      "/bots/:botId",
      adminOnly,
      validate("json", updateBotSchema),
      async (c) => {
        const workspaceId = c.req.param("id") ?? "";
        const userId = c.var.user.id;
        const body = c.req.valid("json");
        const [existing] = await db
          .select()
          .from(chatwootBotConnection)
          .where(
            and(
              eq(chatwootBotConnection.id, c.req.param("botId")),
              eq(chatwootBotConnection.workspaceId, workspaceId),
            ),
          )
          .limit(1);
        if (!existing) throw notFound("Chatwoot bot not found");
        if (body.agentId) {
          await assertAgentInWorkspace(workspaceId, body.agentId);
        }

        const webhookToken = body.regenerateWebhookToken
          ? generateWebhookToken()
          : undefined;
        const updated = await db.transaction(async (tx) => {
          const [row] = await tx
            .update(chatwootBotConnection)
            .set({
              ...(body.agentId ? { agentId: body.agentId } : {}),
              ...(body.status ? { status: body.status } : {}),
              ...(webhookToken
                ? { inboundTokenHash: hashWebhookToken(webhookToken) }
                : {}),
              ...(body.accessToken
                ? {
                    accessTokenEncrypted: encryptChatwootBotSecret(
                      workspaceId,
                      existing.id,
                      "access_token",
                      body.accessToken,
                    ),
                  }
                : {}),
              ...(body.webhookSecret
                ? {
                    webhookSecretEncrypted: encryptChatwootBotSecret(
                      workspaceId,
                      existing.id,
                      "webhook_secret",
                      body.webhookSecret,
                    ),
                  }
                : body.webhookSecret === null
                  ? { webhookSecretEncrypted: null }
                  : {}),
            })
            .where(
              and(
                eq(chatwootBotConnection.id, existing.id),
                eq(chatwootBotConnection.workspaceId, workspaceId),
              ),
            )
            .returning();
          if (!row) throw notFound("Chatwoot bot not found");
          await recordAuditEvent(
            {
              workspaceId,
              actorType: "user",
              actorId: userId,
              action:
                body.status === "disabled" && existing.status !== "disabled"
                  ? "chatwoot_bot.disabled"
                  : "chatwoot_bot.updated",
              resourceType: "chatwoot_bot_connection",
              resourceId: row.id,
              ...extractRequestAuditMeta(c),
              diff: {
                from: { agentId: existing.agentId, status: existing.status },
                to: { agentId: row.agentId, status: row.status },
                accessTokenRotated: Boolean(body.accessToken),
                webhookSecretRotated: Boolean(body.webhookSecret),
                webhookSecretRemoved:
                  body.webhookSecret === null &&
                  existing.webhookSecretEncrypted !== null,
                webhookTokenRotated: Boolean(webhookToken),
              },
            },
            tx,
          );
          return row;
        });

        return c.json({
          bot: serializeBot(updated),
          ...(webhookToken ? { webhookToken } : {}),
        });
      },
    );
}

export const chatwootBotRouter = createChatwootBotRouter();
