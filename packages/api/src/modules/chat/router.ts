import { Hono } from "hono";

import { and, desc, eq } from "@workspace/db";
import { conversation, lead, messageFeedback } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { getLocaleFromRequest } from "@workspace/i18n/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import {
  enforceAuth,
  enforceVerifiedUserOnWrites,
  enforceMembership,
  validate,
} from "../../middleware";
import { extractClientIpFromContext } from "../abuse/rate-limiter";
import { enforceWorkspaceRateLimits } from "../abuse/service";
import {
  listConversationAttachments,
  parseIncomingAttachmentPayload,
  uploadConversationAttachment,
} from "./attachments";
import {
  assertAgentInWorkspace,
  chatStreamRequestSchema,
  escalateRequestSchema,
  executeConversationEscalation,
  executeGroundedChatTurn,
  requestWaitUntil,
  extractCitedIndices,
  getEnrichedConversationMessages,
  messageFeedbackInputSchema,
  submitMessageFeedback,
} from "./service";

export { extractCitedIndices };

export const chatRouter = new Hono()
  .use(enforceAuth, enforceVerifiedUserOnWrites)
  .get(
    "/conversations",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      await assertAgentInWorkspace(workspaceId, agentId);

      const rows = await db
        .select()
        .from(conversation)
        .where(
          and(
            eq(conversation.workspaceId, workspaceId),
            eq(conversation.agentId, agentId),
          ),
        )
        .orderBy(desc(conversation.updatedAt))
        .limit(50);

      return c.json({ conversations: rows });
    },
  )
  .get(
    "/conversations/:conversationId",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const conversationId = c.req.param("conversationId") ?? "";

      const [conv] = await db
        .select()
        .from(conversation)
        .where(
          and(
            eq(conversation.id, conversationId),
            eq(conversation.workspaceId, workspaceId),
            eq(conversation.agentId, agentId),
          ),
        )
        .limit(1);

      if (!conv) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "Conversation not found",
        });
      }

      const enrichedMessages = await getEnrichedConversationMessages({
        conversationId: conv.id,
        workspaceId,
        includeInternal: true,
      });

      return c.json({ conversation: conv, messages: enrichedMessages });
    },
  )
  .post(
    "/conversations/:conversationId/escalate",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    validate("json", escalateRequestSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const conversationId = c.req.param("conversationId") ?? "";
      const body = c.req.valid("json");

      const availableAgentsOverride =
        body.simulateOffline === true
          ? 0
          : body.simulateOffline === false
            ? 1
            : undefined;

      const result = await executeConversationEscalation({
        workspaceId,
        agentId,
        conversationId,
        reason: body.reason,
        visitorEmail: body.visitorEmail,
        visitorName: body.visitorName,
        availableAgentsOverride,
        locale: getLocaleFromRequest(c.req.raw),
      });

      return c.json(result, 200);
    },
  )
  .post(
    "/stream",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    validate("json", chatStreamRequestSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const userId = c.var.user.id;
      const body = c.req.valid("json");

      const foundAgent = await assertAgentInWorkspace(workspaceId, agentId);
      const rateLimitHeaders = await enforceWorkspaceRateLimits({
        workspaceId,
        clientIp: extractClientIpFromContext(c),
        sessionKey: `user:${userId}`,
      });

      const response = await executeGroundedChatTurn({
        // Without a release the newest version answers: that is the draft.
        foundAgent: body.draft
          ? { ...foundAgent, currentReleaseId: null }
          : foundAgent,
        workspaceId,
        visitorId: userId,
        channel: "playground",
        conversationId: body.conversationId,
        attachmentIds: body.attachmentIds,
        minScoreThreshold: body.minScoreThreshold,
        messages: body.messages,
        abortSignal: c.req.raw.signal,
        waitUntil: requestWaitUntil(c),
        locale: body.locale ?? getLocaleFromRequest(c.req.raw),
      });

      for (const [header, value] of Object.entries(rateLimitHeaders)) {
        response.headers.set(header, value);
      }

      return response;
    },
  )
  .get(
    "/conversations/:conversationId/attachments",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const conversationId = c.req.param("conversationId") ?? "";

      await assertAgentInWorkspace(workspaceId, agentId);
      const [conv] = await db
        .select({ id: conversation.id })
        .from(conversation)
        .where(
          and(
            eq(conversation.id, conversationId),
            eq(conversation.workspaceId, workspaceId),
            eq(conversation.agentId, agentId),
          ),
        )
        .limit(1);

      if (!conv) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "Conversation not found",
        });
      }

      const attachments = await listConversationAttachments({
        workspaceId,
        agentId,
        conversationId: conv.id,
      });

      return c.json({ attachments });
    },
  )
  .post(
    "/conversations/:conversationId/attachments",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const conversationId = c.req.param("conversationId") ?? "";
      const userId = c.var.user.id;

      const foundAgent = await assertAgentInWorkspace(workspaceId, agentId);
      const rateLimitHeaders = await enforceWorkspaceRateLimits({
        workspaceId,
        clientIp: extractClientIpFromContext(c),
        sessionKey: `user:${userId}`,
      });

      const [conv] = await db
        .select({ id: conversation.id, status: conversation.status })
        .from(conversation)
        .where(
          and(
            eq(conversation.id, conversationId),
            eq(conversation.workspaceId, workspaceId),
            eq(conversation.agentId, agentId),
          ),
        )
        .limit(1);

      if (!conv) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "Conversation not found",
        });
      }

      const payload = await parseIncomingAttachmentPayload(c);
      const result = await uploadConversationAttachment({
        workspaceId,
        agentId: foundAgent.id,
        conversationId: conv.id,
        conversationStatus: conv.status,
        filename: payload.filename,
        claimedContentType: payload.claimedContentType,
        buffer: payload.buffer,
        visionEnabled: foundAgent.visionEnabled,
        actorType: "user",
        actorId: userId,
      });

      for (const [header, value] of Object.entries(rateLimitHeaders)) {
        c.header(header, value);
      }

      return c.json(result, 201);
    },
  )
  .get(
    "/leads",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      await assertAgentInWorkspace(workspaceId, agentId);

      const rows = await db
        .select()
        .from(lead)
        .where(
          and(eq(lead.workspaceId, workspaceId), eq(lead.agentId, agentId)),
        )
        .orderBy(desc(lead.createdAt))
        .limit(100);

      return c.json({ leads: rows });
    },
  )
  .get(
    "/feedback",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      await assertAgentInWorkspace(workspaceId, agentId);

      const rows = await db
        .select()
        .from(messageFeedback)
        .where(
          and(
            eq(messageFeedback.workspaceId, workspaceId),
            eq(messageFeedback.agentId, agentId),
          ),
        )
        .orderBy(desc(messageFeedback.createdAt))
        .limit(100);

      return c.json({ feedback: rows });
    },
  )
  .post(
    "/conversations/:conversationId/messages/:messageId/feedback",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
      })(c, next),
    validate("json", messageFeedbackInputSchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const agentId = c.req.param("agentId") ?? "";
      const conversationId = c.req.param("conversationId") ?? "";
      const messageId = c.req.param("messageId") ?? "";
      const body = c.req.valid("json");

      const saved = await submitMessageFeedback({
        workspaceId,
        agentId,
        conversationId,
        messageId,
        rating: body.rating,
        comment: body.comment,
      });

      return c.json({ feedback: saved }, 200);
    },
  );
