import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import * as z from "zod";

import { and, desc, eq } from "@workspace/db";
import { agent, message } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { localize, validate } from "../../middleware";
import { onError } from "../../utils/on-error";
import {
  checkAndConsumeRateLimits,
  extractClientIpFromContext,
  rateLimitIpKey,
  throwRateLimitExceeded,
} from "../abuse/rate-limiter";
import { enforceWorkspaceSessionAndQuotaRateLimits } from "../abuse/service";
import {
  executeGroundedChatTurn,
  PUBLIC_MESSAGE_MAX_CHARS,
  requestWaitUntil,
} from "../chat/service";
import { enqueueWebhookEvent } from "../webhooks/outbox";
import { authenticateApiKey, hasApiKeyScope } from "./api-keys";
import { PUBLIC_V1_OPENAPI } from "./openapi";

import type { RateLimitBucketSpec } from "../abuse/rate-limiter";
import type { AuthenticatedApiKey } from "./api-keys";

/** Per client IP and per key: 30 requests a minute. */
export const PUBLIC_V1_REQUESTS_PER_MINUTE = 30;
const WINDOW_MS = 60_000;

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
 * Per-IP limit first (so bad keys are throttled too), then the key. Shared
 * by `/messages` and the MCP server: one budget per key and per IP.
 */
export const enforceApiKey = createMiddleware<{
  Variables: { apiKey: AuthenticatedApiKey };
}>(async (c, next) => {
  const ipKey = rateLimitIpKey(extractClientIpFromContext(c));
  if (ipKey) {
    await consumeOrThrow([
      {
        scope: "ip",
        key: `public-v1:ip:${ipKey}`,
        limit: PUBLIC_V1_REQUESTS_PER_MINUTE,
        windowMs: WINDOW_MS,
      },
    ]);
  }
  const key = await authenticateApiKey(c.req.header("authorization"));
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
  .get("/openapi.json", (c) => c.json(PUBLIC_V1_OPENAPI))
  .post(
    "/messages",
    enforceApiKey,
    validate("json", sendMessageInputSchema),
    async (c) => {
      const key = c.var.apiKey;
      if (!hasApiKeyScope(key.scopes, "messages:send")) {
        throw new HttpException(HttpStatusCode.FORBIDDEN, {
          code: "api.forbidden",
          message: "This API key lacks the messages:send scope",
        });
      }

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
