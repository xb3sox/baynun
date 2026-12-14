import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import * as z from "zod";

import { and, asc, desc, eq, ne } from "@workspace/db";
import { agent, message, organization } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import {
  HttpStatusCode,
  KNOWLEDGE_MAX_INLINE_CHARS,
  KNOWLEDGE_MAX_NAME_CHARS,
} from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { localize, validate } from "../../middleware";
import { onError } from "../../utils/on-error";
import {
  checkAndConsumeRateLimits,
  checkRateLimits,
  extractClientIpFromContext,
  rateLimitIpKey,
  throwRateLimitExceeded,
} from "../abuse/rate-limiter";
import { enforceWorkspaceSessionAndQuotaRateLimits } from "../abuse/service";
import { extractRequestAuditMeta } from "../audit/service";
import {
  executeGroundedChatTurn,
  PUBLIC_MESSAGE_MAX_CHARS,
  requestWaitUntil,
} from "../chat/service";
import {
  enqueueInlineSource,
  inlineSourceInputSchema,
} from "../knowledge/router";
import {
  createWebhookEndpoint,
  deleteWebhookEndpoint,
} from "../webhooks/endpoints";
import { sampleWebhookEvent } from "../webhooks/events";
import {
  enqueueWebhookEvent,
  SUBSCRIBABLE_WEBHOOK_EVENT_TYPES,
} from "../webhooks/outbox";
import { authenticateApiKey, hasApiKeyScope } from "./api-keys";
import { PUBLIC_V1_OPENAPI } from "./openapi";
import {
  isZapierEnabled,
  requireZapierEnabled,
  ZAPIER_API_PATHS,
} from "./zapier-flag";

import type { RateLimitBucketSpec } from "../abuse/rate-limiter";
import type { WebhookEndpointActor } from "../webhooks/endpoints";
import type { ApiKeyScope, AuthenticatedApiKey } from "./api-keys";
import type { Context } from "hono";

/** Per client IP and per key: 30 requests a minute. */
export const PUBLIC_V1_REQUESTS_PER_MINUTE = 30;
const WINDOW_MS = 60_000;
/** Enough for an integration's agent picker. */
const MAX_LISTED_AGENTS = 100;

export const sendMessageInputSchema = z.strictObject({
  publicId: z.string().trim().min(1).max(64),
  message: z.string().trim().min(1).max(PUBLIC_MESSAGE_MAX_CHARS),
  visitorId: z.string().min(8).max(64).optional(),
  language: z.enum(["ar", "en"]).optional(),
});

interface CollectedTurn {
  answer: string;
  errorText: string | null;
}

/** Reads a UI-message SSE body into the reply text (text parts only). */
export async function collectChatTurn(
  response: Response,
): Promise<CollectedTurn> {
  const raw = await response.text();
  const collected: CollectedTurn = {
    answer: "",
    errorText: null,
  };
  for (const event of raw.replaceAll(/\r\n?/g, "\n").split("\n\n")) {
    const data = event
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(line.startsWith("data: ") ? 6 : 5))
      .join("\n");
    if (!data || data === "[DONE]") continue;
    let frame: unknown;
    try {
      frame = JSON.parse(data);
    } catch {
      continue;
    }
    if (!frame || typeof frame !== "object") continue;
    const { type, delta, errorText } = frame as Record<string, unknown>;
    if (type === "text-delta" && typeof delta === "string") {
      collected.answer += delta;
    } else if (type === "error") {
      collected.errorText =
        typeof errorText === "string" ? errorText : "AI provider error";
    }
  }
  return collected;
}

async function consumeOrThrow(buckets: RateLimitBucketSpec[]): Promise<void> {
  // Spends AI budget: fail closed when the limiter is unavailable.
  const outcome = await checkAndConsumeRateLimits(buckets);
  if (!outcome.allowed && outcome.exceeded) {
    throwRateLimitExceeded(outcome.exceeded);
  }
}

/**
 * Valid keys are limited per key only: Zapier and other integrations call
 * for every customer from a few shared addresses, so a per-IP budget would
 * let one customer's traffic throttle another's (issue #495). Failed
 * attempts are limited per IP: the bucket is checked before the key is
 * looked up (an address out of attempts gets 429 even with a valid key, and
 * costs no database lookup) and charged only when the key is rejected.
 * Shared by the v1 routes and the MCP server: one budget per key.
 */
export const enforceApiKey = createMiddleware<{
  Variables: { apiKey: AuthenticatedApiKey };
}>(async (c, next) => {
  const ipKey = rateLimitIpKey(extractClientIpFromContext(c));
  const failedAttempts: RateLimitBucketSpec[] = ipKey
    ? [
        {
          scope: "ip",
          key: `public-v1:ip:${ipKey}`,
          limit: PUBLIC_V1_REQUESTS_PER_MINUTE,
          windowMs: WINDOW_MS,
        },
      ]
    : [];
  if (failedAttempts.length > 0) {
    const outcome = await checkRateLimits(failedAttempts);
    if (!outcome.allowed && outcome.exceeded) {
      throwRateLimitExceeded(outcome.exceeded);
    }
  }
  let key: AuthenticatedApiKey;
  try {
    key = await authenticateApiKey(c.req.header("authorization"));
  } catch (error) {
    const rejected =
      error instanceof HttpException &&
      error.status === HttpStatusCode.UNAUTHORIZED;
    if (rejected && failedAttempts.length > 0) {
      await consumeOrThrow(failedAttempts);
    }
    throw error;
  }
  await consumeOrThrow([
    {
      scope: "session",
      key: `public-v1:key:${key.id}`,
      limit: PUBLIC_V1_REQUESTS_PER_MINUTE,
      windowMs: WINDOW_MS,
    },
  ]);
  c.set("apiKey", key);
  await next();
});

function requireScope(key: AuthenticatedApiKey, scope: ApiKeyScope): void {
  if (!hasApiKeyScope(key.scopes, scope)) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "api.forbidden",
      message: `This API key lacks the ${scope} scope`,
    });
  }
}

/** Who acts in audit entries written for an API key. */
function apiKeyActor(
  c: Context,
  key: AuthenticatedApiKey,
): WebhookEndpointActor {
  return {
    type: "system",
    id: `apikey:${key.id}`,
    userId: null,
    origin: "api",
    auditMeta: extractRequestAuditMeta(c),
  };
}

export const subscribeHookInputSchema = z.strictObject({
  url: z.string().trim().url().max(2048),
  events: z
    .array(z.enum(SUBSCRIBABLE_WEBHOOK_EVENT_TYPES))
    .min(1)
    .max(SUBSCRIBABLE_WEBHOOK_EVENT_TYPES.length)
    .transform((events) => [...new Set(events)]),
  description: z.string().trim().max(200).optional(),
});

const sampleHookQuerySchema = z.object({
  event: z.enum(SUBSCRIBABLE_WEBHOOK_EVENT_TYPES),
});

export const addKnowledgeTextInputSchema = z.strictObject({
  agentId: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(KNOWLEDGE_MAX_NAME_CHARS),
  text: z.string().trim().min(1).max(KNOWLEDGE_MAX_INLINE_CHARS),
});

/** The stored AI reply of this turn (null when persistence was skipped). */
async function findReplyMessageId(
  conversationId: string | null,
): Promise<string | null> {
  if (!conversationId) return null;
  const [row] = await db
    .select({ id: message.id })
    .from(message)
    .where(
      and(
        eq(message.conversationId, conversationId),
        eq(message.senderType, "agent"),
      ),
    )
    .orderBy(desc(message.createdAt))
    .limit(1);
  return row?.id ?? null;
}

/**
 * Public API v1 (issue #75), under `/api/v1`. Authenticated with a workspace
 * API key (`Authorization: Bearer wasil_…`), not a session or cookies.
 * Contract: `GET /api/v1/openapi.json` (mirrors docs/api/public-v1.yaml).
 */
export const publicV1Router = new Hono()
  .use(localize)
  .onError(onError)
  .get("/openapi.json", (c) =>
    c.json(
      isZapierEnabled()
        ? PUBLIC_V1_OPENAPI
        : {
            ...PUBLIC_V1_OPENAPI,
            paths: Object.fromEntries(
              Object.entries(PUBLIC_V1_OPENAPI.paths).filter(
                ([path]) => !ZAPIER_API_PATHS.has(path),
              ),
            ),
          },
    ),
  )
  // Connection test for integrations (Zapier "test auth", Make, n8n).
  .get("/me", requireZapierEnabled, enforceApiKey, async (c) => {
    const key = c.var.apiKey;
    const [workspace] = await db
      .select({ id: organization.id, name: organization.name })
      .from(organization)
      .where(eq(organization.id, key.workspaceId))
      .limit(1);
    return c.json({
      workspace: workspace ?? { id: key.workspaceId, name: "" },
      scopes: key.scopes.length === 0 ? ["messages:send"] : key.scopes,
    });
  })
  .get("/agents", requireZapierEnabled, enforceApiKey, async (c) => {
    const agents = await db
      .select({ id: agent.id, name: agent.name, status: agent.status })
      .from(agent)
      .where(
        and(
          eq(agent.workspaceId, c.var.apiKey.workspaceId),
          ne(agent.status, "archived"),
        ),
      )
      .orderBy(asc(agent.name))
      .limit(MAX_LISTED_AGENTS);
    return c.json({ agents });
  })
  // REST hooks: Zapier subscribes when a Zap turns on and unsubscribes when
  // it turns off, so triggers fire on the event instead of by polling.
  .post(
    "/hooks",
    requireZapierEnabled,
    enforceApiKey,
    validate("json", subscribeHookInputSchema),
    async (c) => {
      const key = c.var.apiKey;
      requireScope(key, "webhooks:manage");
      const body = c.req.valid("json");
      const { endpoint, secret } = await createWebhookEndpoint({
        workspaceId: key.workspaceId,
        url: body.url,
        description: body.description ?? "Added over the public API",
        events: body.events,
        actor: apiKeyActor(c, key),
      });
      return c.json(
        {
          id: endpoint.id,
          url: endpoint.url,
          events: endpoint.events,
          secret,
        },
        201,
      );
    },
  )
  // Ungated: turning a Zap off must always remove its hook, flag or not.
  .delete("/hooks/:hookId", enforceApiKey, async (c) => {
    const key = c.var.apiKey;
    requireScope(key, "webhooks:manage");
    await deleteWebhookEndpoint({
      workspaceId: key.workspaceId,
      endpointId: c.req.param("hookId"),
      actor: apiKeyActor(c, key),
      onlyApiCreated: true,
    });
    return c.json({ deleted: true });
  })
  .get(
    "/hooks/sample",
    requireZapierEnabled,
    enforceApiKey,
    validate("query", sampleHookQuerySchema),
    (c) => c.json([sampleWebhookEvent(c.req.valid("query").event)]),
  )
  .post(
    "/knowledge/text",
    requireZapierEnabled,
    enforceApiKey,
    validate("json", addKnowledgeTextInputSchema),
    async (c) => {
      const key = c.var.apiKey;
      requireScope(key, "knowledge:write");
      const body = c.req.valid("json");
      const actor = apiKeyActor(c, key);
      const queued = await enqueueInlineSource({
        workspaceId: key.workspaceId,
        agentId: body.agentId,
        actor: { type: actor.type, id: actor.id },
        auditMeta: actor.auditMeta,
        body: inlineSourceInputSchema.parse({
          name: body.name,
          content: body.text,
          type: "text",
        }),
      });
      return c.json(
        { sourceId: queued.sourceId, jobId: queued.jobId, status: "queued" },
        202,
      );
    },
  )
  .post(
    "/messages",
    enforceApiKey,
    validate("json", sendMessageInputSchema),
    async (c) => {
      const key = c.var.apiKey;
      requireScope(key, "messages:send");

      const body = c.req.valid("json");
      const [found] = await db
        .select()
        .from(agent)
        .where(
          and(
            eq(agent.id, body.publicId),
            eq(agent.workspaceId, key.workspaceId),
          ),
        )
        .limit(1);
      if (!found) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "No agent with that publicId in this workspace",
        });
      }
      if (found.status !== "active") {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: found.status === "paused" ? "AGENT_PAUSED" : "AGENT_ARCHIVED",
          message: "This agent is not accepting messages",
        });
      }

      await enforceWorkspaceSessionAndQuotaRateLimits({
        workspaceId: key.workspaceId,
        sessionKey: `apikey:${key.id}`,
      });

      const turn = await executeGroundedChatTurn({
        foundAgent: found,
        workspaceId: key.workspaceId,
        visitorId: body.visitorId ?? `api:${key.id}`,
        channel: "api",
        messages: [{ role: "user", content: body.message }],
        abortSignal: c.req.raw.signal,
        waitUntil: requestWaitUntil(c),
        locale: body.language ?? c.var.locale,
      });

      const contentType = turn.headers.get("content-type") ?? "";
      if (!turn.ok || !contentType.includes("text/event-stream")) {
        // Engine refusals (quota, handoff, ...) keep their status and body.
        return new Response(turn.body, {
          status: turn.ok ? 502 : turn.status,
          headers: { "Content-Type": "application/json" },
        });
      }

      const conversationId = turn.headers.get("X-Conversation-Id");
      const collected = await collectChatTurn(turn);
      const messageId = await findReplyMessageId(conversationId);
      if (collected.errorText !== null && !collected.answer) {
        throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
          code: "AI_PROVIDER",
          message: "The AI provider failed to answer",
        });
      }

      try {
        await enqueueWebhookEvent(db, {
          workspaceId: key.workspaceId,
          type: "message.created",
          data: {
            agentId: found.id,
            conversationId,
            messageId,
            channel: "api",
            text: collected.answer,
          },
        });
      } catch (error) {
        // A webhook outage never fails the API answer.
        logger.error(
          { errorName: error instanceof Error ? error.name : "Error" },
          "Webhook event not queued",
        );
      }

      return c.json({
        conversationId,
        messageId,
        answer: collected.answer,
        citations: [],
      });
    },
  );
