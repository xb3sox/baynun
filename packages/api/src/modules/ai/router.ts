import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  streamText,
  toUIMessageStream,
} from "ai";
import { Hono } from "hono";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { and, eq } from "@workspace/db";
import { aiCostEvent, member } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger, safeErrorSummary } from "@workspace/shared/logger";
import { generateId, HttpException } from "@workspace/shared/utils";

import {
  assertOrganizationTwoFactor,
  enforceAuth,
  enforceVerifiedUser,
  validate,
} from "../../middleware";
import {
  checkAndConsumeRateLimits,
  extractClientIpFromContext,
  rateLimitIpKey,
  throwRateLimitExceeded,
} from "../abuse/rate-limiter";
import {
  assertWorkspaceSpendCap,
  enforceWorkspaceRateLimits,
  mergeRateLimitHeaders,
  RATE_LIMIT_WINDOW_MS,
} from "../abuse/service";
import { calculateModelCostUsd } from "../chat/model-gateway";
import { incomingMessageSchema } from "../chat/service";
import { reportModelFailure } from "./outage";
import {
  aiConfig,
  assistantNotConfiguredError,
  isChatLive,
  resolveLanguageModel,
} from "./provider";

import type { RateLimitBucketSpec } from "../abuse/rate-limiter";
import type { UIMessage } from "ai";

const AI_CHAT_REQUESTS_PER_MINUTE = 20;

const aiChatMessageSchema = incomingMessageSchema.extend({
  id: z.string().min(1).max(128).optional(),
});

const aiChatRequestSchema = z.object({
  id: z.string().min(1).max(128).optional(),
  trigger: z.string().max(64).optional(),
  messageId: z.string().min(1).max(128).optional(),
  messages: z.array(aiChatMessageSchema).min(1).max(50),
});

function toValidatedUiMessages(
  messages: z.infer<typeof aiChatMessageSchema>[],
): UIMessage[] {
  const normalized: UIMessage[] = [];
  for (const msg of messages) {
    const parts: Array<{ type: "text"; text: string }> = [];
    if (Array.isArray(msg.parts)) {
      for (const part of msg.parts) {
        if (
          part.type === "text" &&
          typeof part.text === "string" &&
          part.text.trim().length > 0
        ) {
          parts.push({ type: "text", text: part.text });
        }
      }
    }
    if (
      parts.length === 0 &&
      typeof msg.content === "string" &&
      msg.content.trim().length > 0
    ) {
      parts.push({ type: "text", text: msg.content });
    }
    if (parts.length > 0) {
      normalized.push({
        id: msg.id ?? generateId(),
        role: msg.role,
        parts,
      });
    }
  }
  return normalized;
}

export const aiRouter = new Hono().post(
  "/chat",
  enforceAuth,
  enforceVerifiedUser,
  validate("json", aiChatRequestSchema),
  async (c) => {
    const userId = c.var.user.id;
    const clientIp = extractClientIpFromContext(c);

    const specs: RateLimitBucketSpec[] = [];
    const ipKey = rateLimitIpKey(clientIp);
    if (ipKey) {
      specs.push({
        scope: "ip",
        key: `ai:ip:${ipKey}`,
        limit: AI_CHAT_REQUESTS_PER_MINUTE,
        windowMs: RATE_LIMIT_WINDOW_MS,
      });
    }
    specs.push({
      scope: "session",
      key: `ai:user:${userId}`,
      limit: AI_CHAT_REQUESTS_PER_MINUTE,
      windowMs: RATE_LIMIT_WINDOW_MS,
    });

    // AI spend: fail closed (the default) if the limiter store is down.
    const outcome = await checkAndConsumeRateLimits(specs);
    if (!outcome.allowed && outcome.exceeded) {
      throwRateLimitExceeded(outcome.exceeded);
    }

    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    const activeOrganizationId = session?.session?.activeOrganizationId;
    if (!activeOrganizationId) {
      throw new HttpException(HttpStatusCode.FORBIDDEN, {
        code: "organization.required",
        message: "An active workspace organization is required to use AI chat",
      });
    }

    const [membershipRow] = await db
      .select({ id: member.id })
      .from(member)
      .where(
        and(
          eq(member.organizationId, activeOrganizationId),
          eq(member.userId, userId),
        ),
      )
      .limit(1);

    if (!membershipRow) {
      throw new HttpException(HttpStatusCode.FORBIDDEN, {
        code: "error.forbidden",
        message: "You do not have access to the active organization",
      });
    }

    // Issue #151: the active workspace's 2FA policy applies here too.
    await assertOrganizationTwoFactor({
      organizationId: activeOrganizationId,
      userId,
    });

    const wsHeaders = await enforceWorkspaceRateLimits({
      workspaceId: activeOrganizationId,
      clientIp,
      sessionKey: `user:${userId}`,
    });
    await assertWorkspaceSpendCap({
      workspaceId: activeOrganizationId,
      agentId: null,
      channel: "api_ai",
    });

    const body = c.req.valid("json");
    const messages = toValidatedUiMessages(body.messages);
    if (messages.length === 0) {
      throw new HttpException(HttpStatusCode.BAD_REQUEST, {
        code: "ai.empty_messages",
        message: "At least one non-empty message is required",
      });
    }

    // No offline stand-in here: without a live provider this route refuses.
    if (!isChatLive()) {
      throw assistantNotConfiguredError();
    }
    const modelName = aiConfig.utilityModel;

    const result = streamText({
      model: resolveLanguageModel(modelName),
      messages: await convertToModelMessages(messages),
      abortSignal: c.req.raw.signal,
      onError: async ({ error }) => {
        logger.warn(safeErrorSummary(error), "Assistant chat failed");
        await reportModelFailure(error, {
          model: modelName,
          callerSignal: c.req.raw.signal,
        });
      },
      onFinish: async ({ usage }) => {
        const promptTokens = usage.inputTokens ?? 0;
        const completionTokens = usage.outputTokens ?? 0;
        if (promptTokens <= 0 && completionTokens <= 0) {
          return;
        }
        const estimatedCostUsd = calculateModelCostUsd(
          modelName,
          promptTokens,
          completionTokens,
        );
        try {
          await db.insert(aiCostEvent).values({
            workspaceId: activeOrganizationId,
            agentId: null,
            model: modelName,
            promptTokens,
            completionTokens,
            estimatedCostUsd: estimatedCostUsd.toFixed(6),
          });
        } catch (error) {
          logger.warn(
            {
              workspaceId: activeOrganizationId,
              model: modelName,
              error: error instanceof Error ? error.message : String(error),
            },
            "Failed to record /api/ai/chat cost event",
          );
        }
      },
    });

    const stream = toUIMessageStream({
      stream: result.stream,
      originalMessages: messages,
    });

    const response = createUIMessageStreamResponse({ stream });
    const mergedHeaders = mergeRateLimitHeaders(outcome.headers, wsHeaders);
    for (const [header, value] of Object.entries(mergedHeaders)) {
      response.headers.set(header, value);
    }

    return response;
  },
);
