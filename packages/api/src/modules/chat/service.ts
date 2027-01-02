import { createHmac, timingSafeEqual } from "node:crypto";
import * as z from "zod";

import { and, asc, desc, eq, gte, inArray, isNull, sql } from "@workspace/db";
import {
  agent,
  agentRelease,
  agentVersion,
  aiCostEvent,
  allowedDomain,
  chatwootMapping,
  conversation,
  dataSource,
  documentChunk,
  message,
  messageAttachment,
  messageFeedback,
  messageSource,
  organization,
  unresolvedInquiry,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { getTranslation } from "@workspace/i18n/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import {
  generateId,
  helpCenterPath,
  HttpException,
  resolveTimeZone,
} from "@workspace/shared/utils";
import { getSignedUrl } from "@workspace/storage/server";

import { env } from "../../env";
import { assertWorkspaceSpendCap } from "../abuse/service";
import { legacyInquiryKey, normalizeInquiryQuestion } from "../agents/inquiry";
import { cascadeModelFor } from "../ai/model-cascade";
import {
  agentChatModel,
  creditMultiplier,
  fallbackChatModel,
} from "../ai/model-catalog";
import {
  aiConfig,
  assertChatConfigured,
  assistantNotConfiguredError,
} from "../ai/provider";
import {
  checkWorkspaceChatQuota,
  getWebLookupQuota,
} from "../billing/entitlements";
import { notifyQuotaThresholds } from "../billing/quota-notice";
import { loadPromptMemory } from "../contacts/memory";
import { createTraceProvider } from "../core/adapters/trace-adapter";
import { createChatwootEscalationAdapter } from "../escalation/chatwoot-adapter";
import {
  AGENT_NOT_LIVE_REASON,
  aiMayAnswer,
  beginVisitorRetryTurn,
  handOffToStaff,
  HandoffTransitionError,
  isAiTurnCurrent,
  recordVisitorMessage,
  transitionConversation,
  watchAiTurn,
  withAiTurnGuard,
} from "../escalation/handoff";
import {
  findHelpdeskForwardTarget,
  openHandoff,
  resolveWorkspaceEscalationProvider,
} from "../escalation/helpdesk-service";
import {
  customerLocale,
  OUT_OF_HOURS_REASON,
  outOfHoursText,
  storeEscalationNotice,
  teammateWillReplyText,
} from "../escalation/notice";
import {
  answerOrderStatus,
  ORDER_LOOKUP_METADATA_KEY,
} from "../integrations/salla/order-reply";
import { publishedSlugOf } from "../knowledge/help-center";
import { upsertConversationLead } from "../leads/service";
import { saveTypedContactDetails } from "../leads/typed-details";
import { lockChatAfterContact } from "../privacy/contact-links";
import {
  DEFAULT_CALIBRATED_THRESHOLD,
  DEFAULT_RETRIEVAL_LIMIT,
  retrieveWorkspaceChunks,
} from "../retrieval/retrieval-service";
import {
  createDefaultWebSearchProvider,
  webLookupCostUsd,
} from "../tools/web-search";
import { enqueueConversationCreated } from "../webhooks/outbox";
import { sendWhatsAppMessage } from "../whatsapp/outbox";
import {
  buildChatActionToolSet,
  CHAT_ACTION_MAX_STEPS,
  loadChatActionTools,
  loadConversationToolCalls,
} from "./action-tools";
import { downloadAttachmentFromStorage } from "./attachments";
import { evaluateBusinessHours } from "./business-hours";
import {
  CLARIFY_METADATA_KEY,
  clarifyModeFor,
  isClarifyReply,
  isUnderspecifiedMessage,
  isWeakClarifyTurn,
  spentTurnOverride,
  wasClarifyReply,
  weakTurnOverride,
} from "./clarify";
import { deterministicClarify } from "./clarify-options";
import {
  customerLanguage,
  isThankYouMessage,
  thankYouLanguage,
  refusalPhraseFor,
} from "./customer-language";
import { degradedMetadata } from "./degraded";
import { applyChatDirectives, createReplyResolver } from "./directive-actions";
import {
  isDirectiveTurn,
  neutralizeDirectiveTokens,
  parseDirectives,
} from "./directives";
import { executeFlowTurn } from "./flow-turn";
import {
  FOLLOW_UP_METADATA_KEY,
  followUpSuggestionsFor,
  wantsFollowUpSuggestions,
} from "./follow-ups";
import {
  detectVisitorInjection,
  screenRetrievedChunks,
  screenVisitorHistory,
} from "./injection-guard";
import {
  buildInteractiveToolSet,
  interactiveReplyFor,
  recordToolResults,
  SHOW_CHOICES_TOOL,
  wantsInteractiveChoices,
} from "./interactive";
import { firstConversationId, webMessageId } from "./message-key";
import {
  createDefaultModelGateway,
  createStaticStreamResponse,
  isPricedModel,
  keepAlive,
  resolveHeldReply,
  contextualFollowUpQuery,
  rewriteMultiTurnQuery,
} from "./model-gateway";
import {
  buildProcedureToolSet,
  createProcedureTracker,
  PROCEDURE_EXTRA_STEPS,
  procedureCallWindow,
} from "./procedures";
import {
  estimatePromptTokens,
  fitPromptBudget,
  PUBLIC_PROMPT_TOKEN_BUDGET,
} from "./prompt-budget";
import {
  buildGroundedSystemPrompt,
  escapeXmlText,
  extractPromptVariables,
  findUnknownPromptVariables,
  interpolatePromptVariables,
} from "./prompt-builder";
import {
  isSelfContainedFollowUp,
  retrieveWithRewrite,
  groundedFirstTurnCheck,
  rewriteFirstTurnQuery,
} from "./query-rewrite";
import { INTERACTIVE_METADATA_KEY } from "./quick-replies";
import {
  createGroundingRefusalGuard,
  DEFAULT_REFUSAL_PHRASE,
  hasGroundedChunks,
  isRefusalReply,
} from "./refusal-guard";
import { createReplyMeter } from "./reply-budget";
import {
  createReplyContactAllowlist,
  createReplyScreen,
  createSystemPromptLeakCheck,
} from "./reply-guard";
import { createTurnTaint } from "./tool-call-policy";
import { shapeAttachmentSummary } from "./untrusted-data";
import { buildWebToolSet, citedWebSources, webReplyFooter } from "./web-tools";

import type { AgentLanguage } from "../agents/defaults";
import type { AuditTx } from "../audit/service";
import type { PromptMemory } from "../contacts/memory";
import type { VectorSearchResult } from "../core/contracts";
import type {
  EscalationAttachment,
  IEscalationProvider,
  TraceSpanInput,
} from "../core/contracts";
import type { ChatActionCall } from "./action-tools";
import type { DirectiveAcknowledgements } from "./directives";
import type { RewriteUsage } from "./query-rewrite";
import type { InteractiveReply } from "./quick-replies";
import type { WebLookupCall, WebTurnSources } from "./web-tools";
import type { SQL } from "@workspace/db";
import type {
  AgentBusinessHours,
  ConversationFlowState,
  ConversationProcedureState,
} from "@workspace/db/schema";

type AgentRow = typeof agent.$inferSelect;

export const messagePartSchema = z.object({
  type: z.string().max(64),
  text: z.string().max(8000).optional(),
});

export const incomingMessageSchema = z.object({
  role: z.enum(["user", "assistant", "system"]),
  content: z.string().max(8000).optional(),
  parts: z.array(messagePartSchema).max(20).optional(),
});

/**
 * Max characters for a visitor message on public surfaces (widget, hosted
 * chat). ~1,000 tokens, leaving most of the 4,096-token prompt budget for
 * the system prompt, retrieved context and server-stored history.
 */
export const PUBLIC_MESSAGE_MAX_CHARS = 4000;

/** Public surfaces accept only the single new visitor turn. */
export const publicIncomingMessageSchema = z.object({
  role: z.literal("user"),
  content: z.string().max(PUBLIC_MESSAGE_MAX_CHARS).optional(),
  parts: z
    .array(
      messagePartSchema.extend({
        text: z.string().max(PUBLIC_MESSAGE_MAX_CHARS).optional(),
      }),
    )
    .max(20)
    .optional(),
});

export const chatStreamRequestSchema = z.object({
  conversationId: z.string().min(1).max(128).optional(),
  visitorId: z.string().min(1).max(128).optional(),
  channel: z.enum(["playground", "widget", "hosted", "api"]).optional(),
  messages: z.array(incomingMessageSchema).min(1).max(50),
  attachmentIds: z.array(z.string().min(1).max(128)).max(3).optional(),
  minScoreThreshold: z.number().min(0).max(1).optional(),
  /** Test chat only: answer with the newest version, published or not. */
  draft: z.boolean().optional(),
  /** The page's UI language (the locale cookie may be another tab's). */
  locale: z.enum(["ar", "en"]).optional().catch(undefined),
});

export const escalateRequestSchema = z.object({
  reason: z
    .enum(["user_request", "frustration_detected", "unsupported_query"])
    .default("user_request"),
  visitorEmail: z.string().email().optional(),
  visitorName: z.string().trim().max(120).optional(),
  simulateOffline: z.boolean().optional(),
});

export interface EnrichedCitationSource {
  id: string;
  citationIndex: number;
  quotedContent: string;
  similarityScore: number;
  sourceName: string | null;
  pageNumber: number | null;
  /** The cited source's help center page, while it is published (#520). */
  articlePath: string | null;
}

export interface EnrichedMessageAttachment {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  visionSummary: string | null;
  forwardedToChatwootAt: Date | null;
  downloadUrl: string;
}

/**
 * The runtime's `waitUntil` for work that outlives the response (usage of a
 * disconnected stream); undefined where the runtime has none (plain Node).
 */
export function requestWaitUntil(c: {
  executionCtx: { waitUntil: (task: Promise<unknown>) => void };
}): ((task: Promise<unknown>) => void) | undefined {
  try {
    const ctx = c.executionCtx;
    return (task) => ctx.waitUntil(task);
  } catch {
    return undefined;
  }
}

export async function assertAgentInWorkspace(
  workspaceId: string,
  agentId: string,
) {
  const [found] = await db
    .select()
    .from(agent)
    .where(and(eq(agent.id, agentId), eq(agent.workspaceId, workspaceId)))
    .limit(1);

  if (!found) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Agent not found",
    });
  }
  return found;
}

export function createDefaultChatwootAdapter(availableAgents?: number) {
  return createChatwootEscalationAdapter({
    liveSyncEnabled: true,
    availableAgents,
    baseUrl: env.CHATWOOT_BASE_URL,
    apiToken: env.CHATWOOT_API_TOKEN,
    accountId: env.CHATWOOT_ACCOUNT_ID,
    inboxId: env.CHATWOOT_INBOX_ID,
  });
}

/**
 * Acknowledgements for directive-only replies (issue #200), in the agent's
 * configured language (`branding.language`), else the request locale, else
 * the platform default locale. The agent language comes first: it is the
 * language the agent is set up to answer in, and WhatsApp turns carry no
 * request locale at all.
 */
async function directiveAcknowledgements(
  agentLanguage: string | undefined,
  requestLocale: string | undefined,
): Promise<DirectiveAcknowledgements> {
  const { t } = await getTranslation({
    locale: agentLanguage ?? requestLocale,
    ns: "common",
  });
  return {
    lead: t("directiveAck.lead"),
    appointment: t("directiveAck.appointment"),
    escalate: t("handoff.teammateWillReply"),
    generic: t("directiveAck.generic"),
    unconfirmedTime: t("directiveAck.unconfirmedTime"),
  };
}

/**
 * What the visitor reads when the model stops responding (issue #229) or
 * the turn fails. Unlike replies, an error notice sits in the client's own
 * UI, so the request locale (the widget's or page's language) comes first;
 * WhatsApp turns carry none and get the agent language.
 */
async function turnErrorTexts(
  agentLanguage: string | undefined,
  requestLocale: string | undefined,
): Promise<{ timeoutMessage: string; errorMessage: string }> {
  const { t } = await getTranslation({
    locale: requestLocale ?? agentLanguage,
    ns: "common",
  });
  return {
    timeoutMessage: t("chatTurn.timedOut"),
    errorMessage: t("error.general"),
  };
}

/** The reply to a bare thank-you, in the customer's language. */
async function youreWelcomeText(language: AgentLanguage): Promise<string> {
  const { t } = await getTranslation({ locale: language, ns: "common" });
  return t("chatTurn.youreWelcome");
}

/**
 * What an end customer reads when the workspace is over its monthly message
 * limit. The merchant's upgrade prompt stays in the playground; public
 * channels get neutral copy in the agent language, like any reply.
 */
async function quotaNoticeText(input: {
  channel: string;
  merchantNotice: string;
  agentLanguage: string | undefined;
  requestLocale: string | undefined;
}): Promise<string> {
  if (input.channel === "playground") return input.merchantNotice;
  const { t } = await getTranslation({
    locale: input.agentLanguage ?? input.requestLocale,
    ns: "common",
  });
  return t("chatTurn.quotaReached");
}

/** The line that lists the web pages a reply used, in the reply's language. */
async function webSourcesLabel(
  agentLanguage: string | undefined,
  requestLocale: string | undefined,
): Promise<string> {
  const { t } = await getTranslation({
    locale: agentLanguage ?? requestLocale,
    ns: "common",
  });
  return t("chatTurn.webSources");
}

/** The web pages the stored reply cites (`message.metadata.webSources`). */
function webSourcesMetadata(
  text: string,
  sources: WebTurnSources,
): { webSources?: Array<{ url: string; title: string }> } {
  const cited = citedWebSources(text, sources);
  return cited.length > 0 ? { webSources: cited } : {};
}

/** The reply already stored for a visitor message (`metadata.replyTo`). */
async function findStoredReply(
  conversationId: string,
  visitorMessageId: string,
): Promise<string | undefined> {
  const [answered] = await db
    .select({ content: message.content })
    .from(message)
    .where(
      and(
        eq(message.conversationId, conversationId),
        inArray(message.senderType, ["agent", "human"]),
        sql`${message.metadata}->>'replyTo' = ${visitorMessageId}`,
      ),
    )
    .orderBy(asc(message.createdAt), asc(message.id))
    .limit(1);
  return answered?.content;
}

/** Reply while a human owns the conversation: no model, same stream contract. */
async function createHumanHandledResponse(input: {
  conversationId: string;
  visitorToken: string;
  locale?: string;
}): Promise<Response> {
  const res = createStaticStreamResponse(
    await teammateWillReplyText(input.locale),
  );
  res.headers.set("X-Conversation-Id", input.conversationId);
  res.headers.set("X-Visitor-Token", input.visitorToken);
  res.headers.set("X-Escalated", "true");
  return res;
}

/**
 * Where the reply link allowlist comes from (issue #677): the widget's
 * allowed domains and the sites the knowledge sources were read from (the
 * store's hosts), and which of the turn's sources the owner wrote in the
 * dashboard (text and Q&A: their contacts are configured ones, unlike a
 * file's or a crawled page's). A failed load allows none: contacts are
 * removed, the reply still goes out.
 */
async function loadReplyAllowlistSources(input: {
  workspaceId: string;
  agentId: string;
  chunkSourceIds: readonly string[];
}): Promise<{ hosts: string[]; ownerSourceIds: Set<string> }> {
  try {
    const [domains, sources] = await Promise.all([
      db
        .select({ domain: allowedDomain.domain })
        .from(allowedDomain)
        .where(eq(allowedDomain.agentId, input.agentId)),
      db
        .select({
          id: dataSource.id,
          type: dataSource.type,
          name: dataSource.name,
        })
        .from(dataSource)
        .where(
          and(
            eq(dataSource.workspaceId, input.workspaceId),
            eq(dataSource.agentId, input.agentId),
            inArray(dataSource.type, ["url", "text", "qa"]),
          ),
        ),
    ]);
    const chunkSources = new Set(input.chunkSourceIds);
    return {
      hosts: [
        ...domains.map((row) => row.domain),
        ...sources
          .filter((row) => row.type === "url" && /^https?:\/\//i.test(row.name))
          .map((row) => row.name),
      ],
      ownerSourceIds: new Set(
        sources
          .filter((row) => row.type !== "url" && chunkSources.has(row.id))
          .map((row) => row.id),
      ),
    };
  } catch (error) {
    logger.error(
      { error, workspaceId: input.workspaceId, agentId: input.agentId },
      "Loading the reply link allowlist failed",
    );
    return { hosts: [], ownerSourceIds: new Set() };
  }
}

export function createVisitorToken(
  agentId: string,
  conversationId: string,
  visitorId: string,
): string {
  const sig = createHmac("sha256", env.BETTER_AUTH_SECRET)
    .update(`vis:${agentId}:${conversationId}:${visitorId}`)
    .digest("hex");
  return `${visitorId}:${sig}`;
}

export function verifyVisitorToken(
  agentId: string,
  conversationId: string,
  token: string | undefined,
): string | null {
  if (!token) return null;
  const sep = token.lastIndexOf(":");
  if (sep <= 0) return null;
  const visitorId = token.slice(0, sep);
  const providedSig = token.slice(sep + 1);
  const expectedSig = createHmac("sha256", env.BETTER_AUTH_SECRET)
    .update(`vis:${agentId}:${conversationId}:${visitorId}`)
    .digest("hex");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  const actualBuf = Buffer.from(providedSig, "utf8");
  if (expectedBuf.length !== actualBuf.length) return null;
  return timingSafeEqual(expectedBuf, actualBuf) ? visitorId : null;
}

function extractText(msg: z.infer<typeof incomingMessageSchema>): string {
  if (msg.content && msg.content.trim().length > 0) return msg.content.trim();
  if (msg.parts) {
    return msg.parts
      .filter((p) => p.type === "text" && typeof p.text === "string")
      .map((p) => p.text ?? "")
      .join("")
      .trim();
  }
  return "";
}

export function extractCitedIndices(text: string, maxIndex: number): number[] {
  const seen = new Set<number>();
  const regex = /\[(\d+)\]/g;
  let match = regex.exec(text);
  while (match !== null) {
    const idx = Number.parseInt(match[1] ?? "", 10);
    if (idx >= 1 && idx <= maxIndex) {
      seen.add(idx);
    }
    match = regex.exec(text);
  }
  return Array.from(seen).sort((a, b) => a - b);
}

function dispatchSpanNonBlocking(
  traceProvider: ReturnType<typeof createTraceProvider>,
  span: TraceSpanInput,
): void {
  void traceProvider.recordSpan(span).catch(() => undefined);
}

export async function resolveActiveVersion(foundAgent: AgentRow) {
  if (foundAgent.currentReleaseId) {
    const [rel] = await db
      .select()
      .from(agentRelease)
      .where(eq(agentRelease.id, foundAgent.currentReleaseId))
      .limit(1);
    if (rel) {
      const [ver] = await db
        .select()
        .from(agentVersion)
        .where(eq(agentVersion.id, rel.versionId))
        .limit(1);
      if (ver) return ver;
    }
  }

  const [latest] = await db
    .select()
    .from(agentVersion)
    .where(eq(agentVersion.agentId, foundAgent.id))
    .orderBy(desc(agentVersion.versionNumber))
    .limit(1);
  return latest ?? null;
}

// `note` (internal staff note) and `system` (state events) never reach the
// visitor-facing chat surfaces, the model prompt, or the Chatwoot transcript.
export const VISITOR_VISIBLE_SENDER_TYPES = [
  "visitor",
  "agent",
  "human",
] as const;

/** Server-stored history fed to the model on public surfaces (last 20 turns). */
export async function loadStoredChatHistory(
  conversationId: string,
  /**
   * A turn on an already-stored visitor message: that message and later
   * visitor messages are left out; replies stored since (to earlier messages
   * of the same batch) stay in, so the model knows what it already said.
   */
  answeringMessageId?: string,
): Promise<Array<{ role: "user" | "assistant"; content: string }>> {
  const rows = await db
    .select({
      senderType: message.senderType,
      content: message.content,
    })
    .from(message)
    .where(
      and(
        eq(message.conversationId, conversationId),
        inArray(message.senderType, [...VISITOR_VISIBLE_SENDER_TYPES]),
        // Quota-exceeded notices are not model answers: keep them out of
        // the history so the model does not repeat them after a reset.
        sql`(${message.senderType} <> 'agent' or (${message.metadata}->>'quotaExceeded') is distinct from 'true')`,
        answeringMessageId
          ? sql`${message.id} <> ${answeringMessageId} and (${message.senderType} <> 'visitor' or ${message.createdAt} < (select m.created_at from message m where m.id = ${answeringMessageId}))`
          : undefined,
      ),
    )
    .orderBy(asc(message.createdAt), asc(message.id));

  return rows
    .filter((m) => m.content.trim().length > 0)
    .slice(-20)
    .map((m) => ({
      role: m.senderType === "visitor" ? "user" : "assistant",
      content: m.content,
    }));
}

/**
 * The last reply the visitor saw (from the AI or a teammate) was an AI
 * clarifying question (issue #622): this turn may not ask another.
 */
export async function loadLastReplyClarified(
  conversationId: string,
): Promise<boolean> {
  const [last] = await db
    .select({ metadata: message.metadata })
    .from(message)
    .where(
      and(
        eq(message.conversationId, conversationId),
        inArray(message.senderType, ["agent", "human"]),
      ),
    )
    .orderBy(desc(message.createdAt), desc(message.id))
    .limit(1);
  return wasClarifyReply(last?.metadata);
}

/**
 * Most rows one cursor read returns: the oldest rows after the cursor (the
 * client resumes from the last id). A read without a cursor returns the whole
 * conversation, since hosted chat and the playground have no "load older"
 * yet; pass `limit` to get only the newest rows, oldest first.
 */
export const CONVERSATION_PAGE_LIMIT = 200;

export async function getEnrichedConversationMessages(input: {
  conversationId: string;
  workspaceId?: string;
  /** Cursor: rows after this message by (created_at, id). Unknown → newest. */
  afterMessageId?: string;
  /** Staff (workspace-member) reads only: include `note`/`system` rows. */
  includeInternal?: boolean;
  limit?: number;
}) {
  const [cursor] = input.afterMessageId
    ? await db
        .select({ id: message.id })
        .from(message)
        .where(
          and(
            eq(message.id, input.afterMessageId),
            eq(message.conversationId, input.conversationId),
          ),
        )
        .limit(1)
    : [];

  const filter = and(
    eq(message.conversationId, input.conversationId),
    input.includeInternal
      ? undefined
      : inArray(message.senderType, [...VISITOR_VISIBLE_SENDER_TYPES]),
    // The cursor row is compared in SQL, not through a JS Date, so the
    // microsecond created_at is kept exactly.
    cursor
      ? sql`(${message.createdAt}, ${message.id}) > (select c.created_at, c.id from message c where c.id = ${cursor.id})`
      : undefined,
  );
  const msgs = await readConversationRows(filter, {
    hasCursor: Boolean(cursor),
    limit: input.limit,
  });

  return enrichConversationMessages(msgs, input);
}

async function readConversationRows(
  filter: SQL | undefined,
  options: { hasCursor: boolean; limit?: number },
) {
  if (options.hasCursor) {
    return db
      .select()
      .from(message)
      .where(filter)
      .orderBy(asc(message.createdAt), asc(message.id))
      .limit(options.limit ?? CONVERSATION_PAGE_LIMIT);
  }
  if (options.limit === undefined) {
    return db
      .select()
      .from(message)
      .where(filter)
      .orderBy(asc(message.createdAt), asc(message.id));
  }
  const newest = await db
    .select()
    .from(message)
    .where(filter)
    .orderBy(desc(message.createdAt), desc(message.id))
    .limit(options.limit);
  return newest.reverse();
}

/** Attaches citation sources and attachments to already-loaded messages. */
export async function enrichConversationMessages(
  msgs: (typeof message.$inferSelect)[],
  input: { conversationId: string; workspaceId?: string },
) {
  const messageIds = msgs.map((m) => m.id);
  const sourcesByMessageId = new Map<string, EnrichedCitationSource[]>();
  const attachmentsByMessageId = new Map<string, EnrichedMessageAttachment[]>();

  if (messageIds.length > 0) {
    const attachmentConditions = [
      eq(messageAttachment.conversationId, input.conversationId),
      inArray(messageAttachment.messageId, messageIds),
    ];
    if (input.workspaceId) {
      attachmentConditions.push(
        eq(messageAttachment.workspaceId, input.workspaceId),
      );
    }

    const [sourceRows, attachmentRows] = await Promise.all([
      db
        .select({
          id: messageSource.id,
          messageId: messageSource.messageId,
          citationIndex: messageSource.citationIndex,
          quotedContent: messageSource.quotedContent,
          similarityScore: messageSource.similarityScore,
          sourceName: dataSource.name,
          pageNumber: documentChunk.pageNumber,
          articleSlug: publishedSlugOf(),
          workspaceSlug: organization.slug,
        })
        .from(messageSource)
        .leftJoin(documentChunk, eq(documentChunk.id, messageSource.chunkId))
        .leftJoin(dataSource, eq(dataSource.id, documentChunk.sourceId))
        .leftJoin(organization, eq(organization.id, dataSource.workspaceId))
        .where(inArray(messageSource.messageId, messageIds)),
      db
        .select()
        .from(messageAttachment)
        .where(and(...attachmentConditions))
        .orderBy(asc(messageAttachment.createdAt)),
    ]);

    for (const row of sourceRows) {
      const list = sourcesByMessageId.get(row.messageId) ?? [];
      list.push({
        id: row.id,
        citationIndex: row.citationIndex,
        quotedContent: row.quotedContent,
        similarityScore: row.similarityScore,
        sourceName: row.sourceName,
        pageNumber: row.pageNumber,
        articlePath:
          row.articleSlug && row.workspaceSlug
            ? helpCenterPath(row.workspaceSlug, row.articleSlug)
            : null,
      });
      sourcesByMessageId.set(row.messageId, list);
    }

    const downloadUrls = await Promise.all(
      attachmentRows.map(async (row) =>
        row.messageId
          ? (await getSignedUrl({ path: row.storagePath })).url
          : null,
      ),
    );

    for (const [i, row] of attachmentRows.entries()) {
      if (!row.messageId) continue;
      const downloadUrl = downloadUrls[i] ?? "";
      const list = attachmentsByMessageId.get(row.messageId) ?? [];
      list.push({
        id: row.id,
        filename: row.filename,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        visionSummary: row.visionSummary,
        forwardedToChatwootAt: row.forwardedToChatwootAt,
        downloadUrl,
      });
      attachmentsByMessageId.set(row.messageId, list);
    }
  }

  return msgs.map((m) => ({
    ...m,
    sources: (sourcesByMessageId.get(m.id) ?? []).sort(
      (a, b) => a.citationIndex - b.citationIndex,
    ),
    attachments: attachmentsByMessageId.get(m.id) ?? [],
  }));
}

export {
  evaluateBusinessHours,
  extractPromptVariables,
  findUnknownPromptVariables,
  interpolatePromptVariables,
};

/**
 * The agent's business-hours zone when valid, else the workspace zone
 * (issue #213), else Asia/Riyadh.
 */
export function resolveWorkspaceTimeZone(
  businessHours: AgentBusinessHours | null | undefined,
  workspaceTimeZone?: string | null,
): string {
  return resolveTimeZone(businessHours?.timezone, workspaceTimeZone);
}

export async function recordUnresolvedInquiry(input: {
  workspaceId: string;
  agentId: string;
  conversationId: string;
  question: string;
}): Promise<void> {
  const trimmed = input.question.trim();
  const normalizedQuestion = normalizeInquiryQuestion(trimmed);
  if (normalizedQuestion.length === 0) return;

  const sampleQuestion = trimmed.slice(0, 1000);
  const now = new Date();

  await adoptLegacyInquiry(input.agentId, trimmed, normalizedQuestion);

  await db
    .insert(unresolvedInquiry)
    .values({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      normalizedQuestion,
      sampleQuestion,
      occurrenceCount: 1,
      lastConversationId: input.conversationId,
      status: "open",
      lastSeenAt: now,
    })
    .onConflictDoUpdate({
      target: [unresolvedInquiry.agentId, unresolvedInquiry.normalizedQuestion],
      set: {
        occurrenceCount: sql`${unresolvedInquiry.occurrenceCount} + 1`,
        sampleQuestion,
        lastConversationId: input.conversationId,
        // The sample is this asker's now (#1027).
        contactId: null,
        // Ignored stays ignored; a resolved question asked again reopens.
        status: sql`case when ${unresolvedInquiry.status} = 'dismissed' then 'dismissed'::unresolved_inquiry_status else 'open'::unresolved_inquiry_status end`,
        resolvedSourceId: sql`case when ${unresolvedInquiry.status} = 'dismissed' then ${unresolvedInquiry.resolvedSourceId} else null end`,
        lastSeenAt: now,
      },
    });
}

/**
 * Re-keys a row stored under the pre-#90 key so the upsert lands on it and
 * keeps its count and status (an ignored question stays ignored). Skipped
 * when a row with the new key already exists.
 */
async function adoptLegacyInquiry(
  agentId: string,
  question: string,
  normalizedQuestion: string,
): Promise<void> {
  const legacyKey = legacyInquiryKey(question);
  if (legacyKey === normalizedQuestion) return;

  const [current] = await db
    .select({ id: unresolvedInquiry.id })
    .from(unresolvedInquiry)
    .where(
      and(
        eq(unresolvedInquiry.agentId, agentId),
        eq(unresolvedInquiry.normalizedQuestion, normalizedQuestion),
      ),
    )
    .limit(1);
  if (current) return;

  try {
    await db
      .update(unresolvedInquiry)
      .set({ normalizedQuestion })
      .where(
        and(
          eq(unresolvedInquiry.agentId, agentId),
          eq(unresolvedInquiry.normalizedQuestion, legacyKey),
        ),
      );
  } catch (error) {
    // A concurrent insert took the new key first; the upsert updates that row.
    if (!isUniqueViolation(error)) throw error;
  }
}

export function isUniqueViolation(error: unknown): boolean {
  for (const candidate of [
    error,
    (error as { cause?: unknown } | null)?.cause,
  ]) {
    if ((candidate as { code?: unknown } | null)?.code === "23505") return true;
  }
  return false;
}

export const messageFeedbackInputSchema = z.object({
  rating: z.enum(["up", "down"]),
  comment: z.string().trim().max(1000).optional(),
});

export async function submitMessageFeedback(input: {
  workspaceId: string;
  agentId: string;
  conversationId: string;
  messageId: string;
  rating: "up" | "down";
  comment?: string;
}) {
  const [msg] = await db
    .select({ id: message.id })
    .from(message)
    .innerJoin(conversation, eq(conversation.id, message.conversationId))
    .where(
      and(
        eq(message.id, input.messageId),
        eq(conversation.id, input.conversationId),
        eq(conversation.workspaceId, input.workspaceId),
        eq(conversation.agentId, input.agentId),
        inArray(message.senderType, ["agent", "human"]),
      ),
    )
    .limit(1);

  if (!msg) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Message not found",
    });
  }

  const [saved] = await db
    .insert(messageFeedback)
    .values({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      conversationId: input.conversationId,
      messageId: input.messageId,
      rating: input.rating,
      comment: input.comment ?? null,
    })
    .onConflictDoUpdate({
      target: [messageFeedback.messageId],
      set: {
        rating: input.rating,
        comment: input.comment ?? null,
      },
    })
    .returning();

  return saved;
}

/**
 * Channels whose customer never reads the stream: every reply a turn stores
 * (notices included) is `pending` and pushed to them by a channel sender
 * (WhatsApp's outbox; Telegram's push after the turn, see #522; Messenger
 * and Instagram the same way, see #107).
 */
function isPushChannel(channel: string): boolean {
  return (
    channel === "whatsapp" ||
    channel === "telegram" ||
    channel === "messenger" ||
    channel === "instagram" ||
    // Voice replies are spoken by the call after the turn (issue #526).
    channel === "voice"
  );
}

/**
 * Queues a stored `pending` reply for its channel sender in the same
 * transaction. Only WhatsApp has an outbox; a send its rules refuse (24h
 * window closed) is stored `failed` with the reason instead. Telegram
 * pushes the conversation's pending replies once the turn has ended.
 */
async function queueChannelReply(
  tx: AuditTx,
  input: { channel: string; workspaceId: string },
  messageId: string | undefined,
): Promise<void> {
  if (input.channel !== "whatsapp" || !messageId) return;
  await sendWhatsAppMessage(tx, { workspaceId: input.workspaceId, messageId });
}

/**
 * Fits a public chat prompt into PUBLIC_PROMPT_TOKEN_BUDGET (see
 * `fitPromptBudget`); attachment summaries go last, the visitor's own text
 * never. A system prompt and message that alone exceed the budget are
 * refused (400) rather than sent over it or truncated.
 */
export function fitPublicPrompt<
  Chunk,
  Message extends { role: "user" | "assistant"; content: string },
  Memory = never,
>(input: {
  buildSystem: (chunks: Chunk[], memory: Memory[]) => string;
  chunks: Chunk[];
  /** The contact's memory (issue #603), newest first. */
  memory?: Memory[];
  history: Message[];
  newMessage: string;
  /** The new message without attachment summaries. */
  plainMessage: string;
  workspaceId: string;
  agentId: string;
}): {
  system: string;
  chunks: Chunk[];
  history: Message[];
  newMessage: string;
} {
  const fit = (newMessage: string) => {
    const fitted = fitPromptBudget({
      budget: PUBLIC_PROMPT_TOKEN_BUDGET,
      buildSystem: input.buildSystem,
      chunks: input.chunks,
      memory: input.memory,
      history: input.history,
      newMessage,
    });
    return fitted && { ...fitted, newMessage };
  };
  const withAttachments = fit(input.newMessage);
  // Attachment summaries never crowd out every source: the summaries go
  // instead of the last retrieved chunk.
  if (
    withAttachments &&
    (withAttachments.chunks.length > 0 || input.chunks.length === 0)
  ) {
    return withAttachments;
  }
  const plain =
    input.plainMessage === input.newMessage ? null : fit(input.plainMessage);
  // Dropping the summaries only pays off when it restores a source.
  const chosen =
    plain && (plain.chunks.length > 0 || !withAttachments)
      ? plain
      : withAttachments;
  if (chosen) return chosen;
  logger.warn(
    {
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      systemTokens: estimatePromptTokens(input.buildSystem([], [])),
      messageTokens: estimatePromptTokens(input.plainMessage),
      budget: PUBLIC_PROMPT_TOKEN_BUDGET,
    },
    "Public chat prompt exceeds the token budget without context or history",
  );
  throw new HttpException(HttpStatusCode.BAD_REQUEST, {
    code: "chat.message_too_long",
    message: "Message is too long for this assistant",
  });
}

/**
 * One chat turn. A generation claim it took (#399) ends with the turn, or
 * with the model's stream once that started (its `onFinish` / `onIncomplete`).
 */
export async function executeGroundedChatTurn(
  input: GroundedChatTurnInput,
): Promise<Response> {
  const lease: AiTurnLease = { claim: null, streaming: false };
  try {
    return await runGroundedChatTurn(input, lease);
  } finally {
    if (lease.claim && !lease.streaming) await releaseAiTurn(lease.claim);
  }
}

interface GroundedChatTurnInput {
  /** Start a hosted visitor session for an explicit handoff request. */
  requestHandoff?: boolean;
  /**
   * The goal of an outbound call campaign (#530): the owner's words, added
   * to the agent's instructions for this call so it pursues them.
   */
  outboundGoal?: string;
  foundAgent: AgentRow;
  /** Test chat only: the newest version answers, published or not. */
  draft?: boolean;
  workspaceId: string;
  visitorId: string;
  visitorToken?: string;
  requireVisitorToken?: boolean;
  channel:
    | "playground"
    | "widget"
    | "hosted"
    | "api"
    | "whatsapp"
    | "email"
    | "telegram"
    | "messenger"
    | "instagram"
    | "chatwoot"
    | "voice";
  conversationId?: string;
  /** Names the visitor message, so a repeat is not stored again. */
  messageKey?: string;
  /**
   * Channel webhooks (WhatsApp) store the visitor message themselves, with
   * the provider message id, before the turn runs. History then comes from
   * the stored conversation, up to that message.
   */
  recordedVisitorMessage?: Awaited<ReturnType<typeof recordVisitorMessage>> & {
    /** A retry turn starts after this message (see `AiTurn`). */
    startedAfterMessageId?: string;
  };
  attachmentIds?: string[];
  minScoreThreshold?: number;
  messages: Array<z.infer<typeof incomingMessageSchema>>;
  abortSignal?: AbortSignal;
  /** The request's `waitUntil` (see `requestWaitUntil`). */
  waitUntil?: (task: Promise<unknown>) => void;
  currentTime?: Date;
  /** Locale for the localized "a teammate will reply" notice. */
  locale?: string;
  chatwootAdapter?: IEscalationProvider;
  downloadAttachmentBuffer?: (
    storagePath: string,
  ) => Promise<Buffer | undefined>;
  /** Called with the stored visitor message id once this turn is recorded. */
  onVisitorMessageStored?: (messageId: string) => void;
  /**
   * Runs once the conversation exists, before the contact's memory is read
   * (issue #603): the widget links a verified identity here, so a new
   * conversation's first reply already knows the returning contact. A
   * failure answers without memory.
   */
  beforeMemoryLoad?: (conversationId: string) => Promise<void>;
}

/**
 * An escalated conversation whose handoff target is gone: resumes the AI
 * (audited, system actor) and answers the stored visitor message as a retry
 * turn would. A message that is no longer the latest, or a conversation a
 * person took meanwhile, is a lost turn.
 */
async function resumeUnreachableHandoff(
  input: GroundedChatTurnInput,
  lease: AiTurnLease,
  turn: {
    conversationId: string;
    visitorMessageId: string;
    content: string;
    lostTurn: () => Promise<Response>;
  },
): Promise<Response> {
  try {
    await transitionConversation({
      workspaceId: input.workspaceId,
      conversationId: turn.conversationId,
      event: "resume_ai",
      onlyFrom: ["escalated"],
      actor: { type: "system" },
      reason: "handoff_target_missing",
    });
  } catch (error) {
    if (!(error instanceof HandoffTransitionError)) throw error;
  }
  let retry: Awaited<ReturnType<typeof beginVisitorRetryTurn>>;
  try {
    retry = await beginVisitorRetryTurn({
      workspaceId: input.workspaceId,
      conversationId: turn.conversationId,
      visitorMessageId: turn.visitorMessageId,
    });
  } catch (error) {
    // A later message is the latest turn now (`chat.retry_stale`).
    if (error instanceof HttpException && error.status === 409) {
      return turn.lostTurn();
    }
    throw error;
  }
  if (!retry.aiAnswers) return turn.lostTurn();
  return runGroundedChatTurn(
    {
      ...input,
      conversationId: turn.conversationId,
      attachmentIds: undefined,
      recordedVisitorMessage: {
        messageId: turn.visitorMessageId,
        status: retry.status,
        aiAnswers: true,
        startedAfterMessageId: retry.startedAfterMessageId,
      },
      messages: [{ role: "user", content: turn.content }],
    },
    lease,
  );
}

async function runGroundedChatTurn(
  input: GroundedChatTurnInput,
  lease: AiTurnLease,
): Promise<Response> {
  const start = Date.now();
  // Without a release the newest version answers: that is the draft.
  const activeVersion = await resolveActiveVersion(
    input.draft
      ? { ...input.foundAgent, currentReleaseId: null }
      : input.foundAgent,
  );
  // A test chat with the draft, also the only version before the first
  // release: its refusals say nothing about the live agent.
  const isDraftTest =
    input.draft ||
    (input.channel === "playground" && !input.foundAgent.currentReleaseId);
  const uniqueAttachmentIds = input.attachmentIds
    ? [...new Set(input.attachmentIds)]
    : [];

  const recorded = input.recordedVisitorMessage;
  // Replies on provider channels are queued for the channel sender (email
  // replies wait as drafts or are sent by the email channel, see #108;
  // the Chatwoot bot bridge posts them after the turn, see #525).
  const agentReplyDelivery =
    isPushChannel(input.channel) ||
    input.channel === "email" ||
    input.channel === "chatwoot"
      ? "pending"
      : "sent";

  if ((uniqueAttachmentIds.length > 0 || recorded) && !input.conversationId) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Conversation is required when referencing uploaded attachments",
    });
  }

  // Public surfaces: the server-stored conversation is the only source of
  // history. Only the final client message (the new visitor turn) is used.
  const isPublicSurface = input.requireVisitorToken === true;
  const clientMessages = isPublicSurface
    ? input.messages.slice(-1)
    : input.messages;

  const normalizedHistory = clientMessages
    .map((m) => ({
      role: m.role,
      content: extractText(m),
    }))
    .filter((m) => m.content.length > 0);

  const latestUserMessage = [...normalizedHistory]
    .reverse()
    .find((m) => m.role === "user");

  if (!latestUserMessage) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "chat.empty_message",
      message: "At least one non-empty user message is required",
    });
  }

  if (
    isPublicSurface &&
    latestUserMessage.content.length > PUBLIC_MESSAGE_MAX_CHARS
  ) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "chat.message_too_long",
      message: `Message must be at most ${PUBLIC_MESSAGE_MAX_CHARS} characters`,
    });
  }

  let priorHistory: Array<{ role: "user" | "assistant"; content: string }> =
    isPublicSurface
      ? []
      : normalizedHistory
          .slice(0, -1)
          .filter(
            (m): m is { role: "user" | "assistant"; content: string } =>
              m.role === "user" || m.role === "assistant",
          );

  let convId: string;
  let effectiveVisitorId: string;
  // Pre-lock read: only decides whether to run the spend-cap gate early. The
  // authoritative "does the AI answer" decision is `recordVisitorMessage`.
  // Customers of a paused agent wait for the team; its owner can still test it.
  const isPaused =
    input.foundAgent.status === "paused" && input.channel !== "playground";
  let aiExpected = !isPaused;
  let matchedAttachments: Array<typeof messageAttachment.$inferSelect> = [];
  // The procedure this conversation follows (issue #476), if any.
  let storedProcedure: ConversationProcedureState | null = null;
  // The flow this conversation runs (issue #494), if any.
  let storedFlow: ConversationFlowState | null = null;

  if (input.conversationId) {
    const [existingConv] = await db
      .select({
        id: conversation.id,
        workspaceId: conversation.workspaceId,
        agentId: conversation.agentId,
        status: conversation.status,
        handlingMode: conversation.handlingMode,
        channel: conversation.channel,
        visitorId: conversation.visitorId,
        metadata: conversation.metadata,
        mergedIntoId: conversation.mergedIntoId,
      })
      .from(conversation)
      .where(eq(conversation.id, input.conversationId))
      .limit(1);

    if (
      !existingConv ||
      existingConv.workspaceId !== input.workspaceId ||
      existingConv.agentId !== input.foundAgent.id ||
      // The test chat only continues test chats.
      (input.channel === "playground" && existingConv.channel !== "playground")
    ) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "error.not_found",
        message: "Conversation not found",
      });
    }

    if (input.requireVisitorToken) {
      if (existingConv.channel === "playground") {
        throw new HttpException(HttpStatusCode.FORBIDDEN, {
          code: "widget.channel_forbidden",
          message: "Internal playground conversations are not public",
        });
      }
      const verifiedVisitorId = verifyVisitorToken(
        input.foundAgent.id,
        existingConv.id,
        input.visitorToken,
      );
      if (!verifiedVisitorId || verifiedVisitorId !== existingConv.visitorId) {
        throw new HttpException(HttpStatusCode.UNAUTHORIZED, {
          code: "widget.invalid_visitor_token",
          message: "Invalid or missing visitor session token",
        });
      }

      // Load authoritative conversation history from Postgres so public visitors cannot forge prior assistant turns.
      priorHistory = await loadStoredChatHistory(existingConv.id);
    }
    if (recorded) {
      priorHistory = await loadStoredChatHistory(
        existingConv.id,
        recorded.messageId,
      );
      // A retried turn: the files already linked to that stored message.
      if (uniqueAttachmentIds.length === 0) {
        matchedAttachments = await db
          .select()
          .from(messageAttachment)
          .where(
            and(
              eq(messageAttachment.workspaceId, input.workspaceId),
              eq(messageAttachment.conversationId, existingConv.id),
              eq(messageAttachment.messageId, recorded.messageId),
            ),
          );
      }
    }

    if (uniqueAttachmentIds.length > 0) {
      matchedAttachments = await db
        .select()
        .from(messageAttachment)
        .where(
          and(
            inArray(messageAttachment.id, uniqueAttachmentIds),
            eq(messageAttachment.workspaceId, input.workspaceId),
            eq(messageAttachment.agentId, input.foundAgent.id),
            eq(messageAttachment.conversationId, existingConv.id),
          ),
        );
      if (matchedAttachments.length !== uniqueAttachmentIds.length) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "One or more attachments do not belong to this conversation",
        });
      }
      if (matchedAttachments.some((att) => att.messageId !== null)) {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "attachment.already_linked",
          message:
            "One or more attachments are already linked to another message",
        });
      }
    }

    convId = existingConv.id;
    effectiveVisitorId = existingConv.visitorId;
    storedProcedure = existingConv.metadata?.procedure ?? null;
    storedFlow = existingConv.metadata?.flow ?? null;
    // A closed conversation reopens in AI mode on this message (a merged
    // one waits for staff, #518).
    aiExpected =
      !isPaused &&
      (recorded
        ? recorded.aiAnswers
        : (existingConv.status === "closed" && !existingConv.mergedIntoId) ||
          aiMayAnswer(existingConv));
  } else {
    convId =
      input.messageKey && input.visitorId
        ? firstConversationId(
            input.foundAgent.id,
            input.visitorId,
            input.messageKey,
          )
        : generateId();
    effectiveVisitorId = input.visitorId || `vis_${generateId()}`;
  }

  const refusalPhrase = activeVersion?.refusalPhrase ?? DEFAULT_REFUSAL_PHRASE;
  // What the code itself says is in the customer's language (issue #1250);
  // the model translates the configured phrase on its own.
  const replyLanguage = customerLanguage({
    messages: [
      latestUserMessage.content,
      ...priorHistory
        .filter((m) => m.role === "user")
        .map((m) => m.content)
        .reverse(),
    ],
    locale: input.locale,
  });
  const sentRefusal = await refusalPhraseFor(replyLanguage, refusalPhrase);
  const [orgRow] = await db
    .select({ name: organization.name, timeZone: organization.timeZone })
    .from(organization)
    .where(eq(organization.id, input.workspaceId))
    .limit(1);

  const customVars = Object.fromEntries(
    Object.entries(input.foundAgent.promptVariables ?? {}).filter(
      ([, val]) => typeof val === "string" && val.trim().length > 0,
    ),
  );

  const mergedVariables: Record<string, string | undefined> = {
    ...customVars,
    company_name: orgRow?.name ?? "our company",
  };

  const agentInstructions = interpolatePromptVariables(
    activeVersion?.systemPrompt ??
      "You are a helpful customer support assistant.",
    mergedVariables,
  );
  // An outbound campaign call (#530): the agent placed the call for the
  // owner's goal. Angle brackets are escaped so it cannot close the tag.
  const interpolatedBaseInstructions = input.outboundGoal
    ? `${agentInstructions}\n\nYou placed this phone call on behalf of the business. Politely work toward this goal, never pressure the customer, and stop at once if they ask not to be called:\n<call_goal>${input.outboundGoal.replace(/</g, "&lt;").replace(/>/g, "&gt;")}</call_goal>`
    : agentInstructions;

  const timeZone = resolveWorkspaceTimeZone(
    input.foundAgent.businessHours,
    orgRow?.timeZone,
  );
  const now = input.currentTime ?? new Date();
  // The agent's enabled HTTP actions (#364) and MCP tools (#45), offered to
  // the model as tools.
  // A failed load (issue #45) answers without tools rather than failing.
  const actionTools = await loadChatActionTools({
    workspaceId: input.workspaceId,
    agentId: input.foundAgent.id,
  }).catch((error: unknown) => {
    logger.error(
      { error, workspaceId: input.workspaceId, agentId: input.foundAgent.id },
      "Loading chat action tools failed",
    );
    return [];
  });
  const calibratedThreshold = Math.max(
    input.minScoreThreshold ?? DEFAULT_CALIBRATED_THRESHOLD,
    DEFAULT_CALIBRATED_THRESHOLD,
  );
  // Web search (issue #509): only for an agent that has it on, on a server
  // with a search backend, while the workspace has lookups left this month.
  // It is offered only when the knowledge base has no grounded answer.
  const webProvider = input.foundAgent.webSearchEnabled
    ? createDefaultWebSearchProvider()
    : null;
  const webRemaining = webProvider
    ? await getWebLookupQuota(input.workspaceId)
        .then((quota) => quota.remaining)
        .catch((error: unknown) => {
          logger.error(
            { error, workspaceId: input.workspaceId },
            "Reading the web lookup quota failed",
          );
          return 0;
        })
    : 0;
  const webAvailable = webProvider !== null && webRemaining > 0;
  // Follow-up suggestions (issue #101): asked for in the same generation,
  // only where the visitor sees chips and the agent's toggle is on.
  const followUpsOn = wantsFollowUpSuggestions(
    input.foundAgent.followUpSuggestions,
    input.channel,
  );
  // Tappable choices (issue #510): on channels where the customer can tap.
  const interactiveOn = wantsInteractiveChoices(input.channel);
  // Clarifying questions (issue #622): one at most, then answer, refuse or
  // hand off. A failed read never allows a second question.
  const clarifyMode = clarifyModeFor({
    enabled: input.foundAgent.clarifyingQuestions,
    previousReplyClarified: input.foundAgent.clarifyingQuestions
      ? await loadLastReplyClarified(convId).catch((error: unknown) => {
          logger.error(
            { error, workspaceId: input.workspaceId, conversationId: convId },
            "Reading the last clarifying question failed",
          );
          return true;
        })
      : false,
  });
  // An underspecified first message ("كم السعر؟") may get a clarifying
  // question even when retrieval finds nothing (issue #926). A follow-up
  // ("how much is it?") refers to earlier turns. The history is the stored
  // one on public surfaces: their requests carry only the latest message.
  const underspecifiedTurn =
    clarifyMode === "allowed" &&
    !priorHistory.some((m) => m.role === "user") &&
    isUnderspecifiedMessage(latestUserMessage.content);
  // Procedures (issue #476): the model picks at most one per turn and
  // reports its steps through two tools; the tracker enforces the order.
  const procedures = activeVersion?.procedures ?? [];
  // A step tool that already ran in an earlier turn (the step was not
  // reported, or that reply was discarded) is never called twice.
  const callWindow = procedureCallWindow({
    procedures,
    stored: storedProcedure,
    tools: actionTools,
  });
  const priorToolIds = callWindow
    ? await loadConversationToolCalls({
        workspaceId: input.workspaceId,
        conversationId: convId,
        ...callWindow,
      }).catch((error: unknown) => {
        logger.error(
          { error, workspaceId: input.workspaceId, conversationId: convId },
          "Loading earlier procedure tool calls failed",
        );
        return [];
      })
    : [];
  const procedureTracker = createProcedureTracker({
    procedures,
    stored: storedProcedure,
    tools: actionTools,
    priorToolIds,
  });
  // Per-contact memory (issue #603): loaded once the conversation exists,
  // below; the budget check before it needs none.
  let promptMemory: PromptMemory[] = [];
  // The last 3 visitor turns count: "book a cleaning" then "tomorrow at 4".
  const directiveIntent = [
    ...priorHistory
      .filter((m) => m.role === "user")
      .slice(-2)
      .map((m) => m.content),
    latestUserMessage.content,
  ].some((text) => isDirectiveTurn(text));
  const buildSystem = (
    chunks: VectorSearchResult[],
    memory: PromptMemory[] = promptMemory,
  ) =>
    buildGroundedSystemPrompt({
      contactMemory: memory,
      baseInstructions: interpolatedBaseInstructions,
      refusalPhrase,
      chunks,
      directives: { timeZone, now },
      replyStyle: activeVersion?.replyStyle,
      hasActionTools: actionTools.length > 0,
      hasWebSearch:
        webAvailable && !hasGroundedChunks(chunks, calibratedThreshold),
      followUpSuggestions: followUpsOn,
      procedures: procedureTracker.view(),
      interactiveChoices: interactiveOn,
      spokenReplies: input.channel === "voice",
      clarify:
        clarifyMode === "off"
          ? undefined
          : {
              mode: clarifyMode,
              weakContext:
                chunks.length > 0 &&
                !hasGroundedChunks(chunks, calibratedThreshold),
              underspecified: underspecifiedTurn,
              // Only where nothing else may answer: a directive, an action,
              // the web or a procedure step still goes ahead.
              emptyContext:
                chunks.length === 0 &&
                !directiveIntent &&
                actionTools.length === 0 &&
                !webAvailable &&
                procedures.length === 0,
            },
    });
  // Public chat (issue #147): a system prompt and visitor message that alone
  // exceed the token budget are refused like the spend cap: before anything
  // is stored, or under the ingest lock for an existing conversation.
  // One business-hours decision for the whole turn. Out of hours or paused no
  // model runs (a fixed reply goes out), so no budget applies.
  const businessHoursCheck = evaluateBusinessHours(
    input.foundAgent.businessHours,
    input.currentTime,
    input.foundAgent.branding?.language,
  );
  let budgetError: unknown = null;
  if (isPublicSurface && businessHoursCheck.isOpen && !isPaused) {
    try {
      const plain = neutralizeDirectiveTokens(latestUserMessage.content);
      fitPublicPrompt({
        buildSystem,
        chunks: [],
        history: [],
        newMessage: plain,
        plainMessage: plain,
        workspaceId: input.workspaceId,
        agentId: input.foundAgent.id,
      });
    } catch (error) {
      budgetError = error;
    }
  }
  if (aiExpected && budgetError && !input.conversationId) throw budgetError;

  // Enforce spend cap BEFORE creating conversations, visitor messages, or linking attachments.
  // For an existing conversation the rejection is applied under the ingest
  // row lock, so a takeover that commits meanwhile still gets the message.
  let spendCapError: unknown = null;
  // Production without a model provider: a translated 503 whenever the AI
  // would answer, never a canned reply. Handoff conversations (waiting /
  // human_handling) still store the visitor message for staff.
  const providerError =
    aiConfig.chatProvider === "unconfigured" && !isPaused
      ? assistantNotConfiguredError()
      : null;
  if (aiExpected && providerError) {
    if (!input.conversationId) throw providerError;
    spendCapError = providerError;
  } else if (aiExpected) {
    try {
      await assertWorkspaceSpendCap({
        workspaceId: input.workspaceId,
        agentId: input.foundAgent.id,
        channel: input.channel,
        now: input.currentTime,
      });
    } catch (error) {
      if (!input.conversationId) throw error;
      spendCapError = error;
    }
  }

  if (!input.conversationId) {
    await db.transaction(async (tx) => {
      const [started] = await tx
        .insert(conversation)
        .values({
          id: convId,
          workspaceId: input.workspaceId,
          agentId: input.foundAgent.id,
          visitorId: effectiveVisitorId,
          channel: input.channel,
          status: "active",
        })
        .onConflictDoNothing({ target: conversation.id })
        .returning({ id: conversation.id });
      // The same first message, sent twice at once, started it just now.
      if (!started) return;
      await enqueueConversationCreated(tx, {
        workspaceId: input.workspaceId,
        conversationId: convId,
        agentId: input.foundAgent.id,
        channel: input.channel,
      });
    });
  }

  const visitorToken = createVisitorToken(
    input.foundAgent.id,
    convId,
    effectiveVisitorId,
  );

  // Stores the message and decides, under the conversation row lock, whether
  // the AI answers (handoff state machine; reopens a closed conversation).
  if (recorded?.aiAnswers && (providerError ?? spendCapError)) {
    throw providerError ?? spendCapError;
  }
  const ingest =
    recorded ??
    (await recordVisitorMessage({
      workspaceId: input.workspaceId,
      conversationId: convId,
      content: latestUserMessage.content,
      providerMessageId: input.messageKey
        ? webMessageId(input.foundAgent.id, convId, input.messageKey)
        : undefined,
      beforeAiTurn: () => {
        // Under the row lock: also covers an AI resume since the pre-read.
        if (providerError) throw providerError;
        if (spendCapError) throw spendCapError;
        if (budgetError) throw budgetError;
      },
    }));
  const savedVisitorMsg = { id: ingest.messageId };
  input.onVisitorMessageStored?.(ingest.messageId);

  if (uniqueAttachmentIds.length > 0) {
    const linked = await db
      .update(messageAttachment)
      .set({ messageId: savedVisitorMsg.id })
      .where(
        and(
          eq(messageAttachment.workspaceId, input.workspaceId),
          eq(messageAttachment.conversationId, convId),
          inArray(messageAttachment.id, uniqueAttachmentIds),
          isNull(messageAttachment.messageId),
        ),
      )
      .returning({ id: messageAttachment.id });

    if (linked.length !== uniqueAttachmentIds.length) {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "attachment.already_linked",
        message:
          "One or more attachments are already linked to another message",
      });
    }
  }

  const aiTurn = {
    workspaceId: input.workspaceId,
    conversationId: convId,
    visitorMessageId: ingest.messageId,
    startedAfterMessageId: recorded?.startedAfterMessageId,
  };
  // Every reply stored for this turn names the visitor message it answers,
  // so clients can match a reply to its turn without relying on ordering.
  const replyMetadata = { replyTo: ingest.messageId };
  const humanHandled = () =>
    createHumanHandledResponse({
      conversationId: convId,
      visitorToken,
      locale: input.locale,
    });
  const saveTypedDetails = () =>
    saveTypedContactDetails({
      workspaceId: input.workspaceId,
      agentId: input.foundAgent.id,
      conversationId: convId,
      content: latestUserMessage.content,
    });
  // A lost turn: another turn already answered this message (a retry racing
  // the original), else a person took the conversation over.
  const lostTurn = async () => {
    const reply = await findStoredReply(convId, ingest.messageId);
    if (reply === undefined) return humanHandled();
    const res = createStaticStreamResponse(reply);
    res.headers.set("X-Conversation-Id", convId);
    res.headers.set("X-Visitor-Token", visitorToken);
    return res;
  };

  // The workspace plan, known once the quota is checked (model choice).
  let workspacePlan: string | undefined;
  if (ingest.aiAnswers) {
    if (!aiExpected && !isPaused) {
      // Resumed between the pre-read and the locked decision.
      assertChatConfigured();
      await assertWorkspaceSpendCap({
        workspaceId: input.workspaceId,
        agentId: input.foundAgent.id,
        channel: input.channel,
        now: input.currentTime,
      });
    }

    if (!businessHoursCheck.isOpen || isPaused) {
      const isClosed = !businessHoursCheck.isOpen;
      const locale = customerLocale({
        text: latestUserMessage.content,
        agentLanguage: input.foundAgent.branding?.language,
        requestLocale: input.locale,
      });
      // The business's own text goes out as written.
      const awayText = isClosed
        ? input.foundAgent.businessHours?.outOfHoursMessage?.trim() ||
          (await outOfHoursText(locale))
        : await teammateWillReplyText(locale);
      const isTest = input.channel === "playground";
      const stored = await withAiTurnGuard(aiTurn, async (tx) => {
        const [saved] = await tx
          .insert(message)
          .values({
            conversationId: convId,
            senderType: "agent",
            metadata: replyMetadata,
            deliveryStatus: agentReplyDelivery,
            content: awayText,
          })
          .returning({ id: message.id });
        await queueChannelReply(tx, input, saved?.id);
        // The reply promises a follow-up: the chat waits for a person (#1061).
        if (!isTest) {
          await handOffToStaff(tx, {
            workspaceId: input.workspaceId,
            conversationId: convId,
            channel: input.channel,
            reason: isClosed ? OUT_OF_HOURS_REASON : AGENT_NOT_LIVE_REASON,
          });
        }
        return saved;
      });
      if (stored === null) return lostTurn();
      await saveTypedDetails();
      const res = createStaticStreamResponse(awayText);
      res.headers.set("X-Conversation-Id", convId);
      res.headers.set("X-Visitor-Token", visitorToken);
      if (isClosed) res.headers.set("X-Out-Of-Hours", "true");
      if (!isTest) res.headers.set("X-Escalated", "true");
      return res;
    }

    const quota = await checkWorkspaceChatQuota(
      input.workspaceId,
      undefined,
      undefined,
      convId,
    );
    workspacePlan = quota.plan;
    // 80% / 100% owner emails (#414): best effort, never blocks the turn. The
    // runtime waits for them (#1138): they are claimed before they are sent,
    // so one cut off half way would never be sent again.
    keepAlive(
      input.waitUntil,
      notifyQuotaThresholds({
        workspaceId: input.workspaceId,
        quota,
      }).catch((error: unknown) =>
        logger.error(error, `[billing] quota notice for ${input.workspaceId}`),
      ),
    );
    if (!quota.allowed) {
      const noticeText = await quotaNoticeText({
        channel: input.channel,
        merchantNotice: quota.notice,
        agentLanguage: input.foundAgent.branding?.language,
        requestLocale: input.locale,
      });
      if (isPushChannel(input.channel) || input.channel === "chatwoot") {
        // A WhatsApp / Telegram / Chatwoot customer never sees the streamed
        // response: the notice is stored and sent like any agent reply, at
        // most once per conversation per UTC month (the row lock in
        // withAiTurnGuard serialises concurrent turns).
        const stored = await withAiTurnGuard(aiTurn, async (tx) => {
          const monthStart = new Date(
            Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
          );
          const [alreadySent] = await tx
            .select({ id: message.id })
            .from(message)
            .where(
              and(
                eq(message.conversationId, convId),
                eq(message.senderType, "agent"),
                gte(message.createdAt, monthStart),
                sql`(${message.metadata}->>'quotaExceeded') = 'true'`,
              ),
            )
            .limit(1);
          if (alreadySent) return alreadySent;
          const [saved] = await tx
            .insert(message)
            .values({
              conversationId: convId,
              senderType: "agent",
              metadata: { ...replyMetadata, quotaExceeded: true },
              deliveryStatus: agentReplyDelivery,
              content: noticeText,
            })
            .returning({ id: message.id });
          await queueChannelReply(tx, input, saved?.id);
          return saved;
        });
        if (stored === null) return humanHandled();
      }
      const res = createStaticStreamResponse(noticeText);
      res.headers.set("X-Conversation-Id", convId);
      res.headers.set("X-Visitor-Token", visitorToken);
      res.headers.set("X-Quota-Exceeded", "true");
      return res;
    }
  }

  // The authenticated escalation request that follows owns the handoff and
  // its confirmation. Do not generate a competing answer to the button text.
  if (
    input.requestHandoff &&
    input.channel === "hosted" &&
    // A repeat of that first message comes with its conversation.
    (!input.conversationId || recorded) &&
    ingest.aiAnswers
  ) {
    const res = createStaticStreamResponse("");
    res.headers.set("X-Conversation-Id", convId);
    res.headers.set("X-Visitor-Token", visitorToken);
    return res;
  }

  if (!ingest.aiAnswers && ingest.status !== "escalated") {
    // Built-in handoff (waiting / human_handling): store only, no AI work.
    if (ingest.status === "waiting") await saveTypedDetails();
    return humanHandled();
  }

  if (ingest.status === "escalated") {
    const [mapping] = await db
      .select()
      .from(chatwootMapping)
      .where(
        and(
          eq(chatwootMapping.conversationId, convId),
          eq(chatwootMapping.workspaceId, input.workspaceId),
        ),
      )
      .limit(1);
    // Chatwoot, else the workspace helpdesk ticket (#524).
    const target = mapping
      ? {
          adapter: input.chatwootAdapter ?? createDefaultChatwootAdapter(),
          externalConversationId: mapping.chatwootConversationId,
        }
      : await findHelpdeskForwardTarget(input.workspaceId, convId);

    // Nothing carries the message to a person (the helpdesk was turned off
    // or removed meanwhile, or its credentials no longer open): the AI takes
    // the conversation back and answers it, rather than acknowledging a
    // forward that never happens.
    if (!target) {
      return resumeUnreachableHandoff(input, lease, {
        conversationId: convId,
        visitorMessageId: ingest.messageId,
        content: latestUserMessage.content,
        lostTurn,
      });
    }

    // The forward state lives on the visitor message (#400): claimed here,
    // marked forwarded only once the send succeeds and released if it fails,
    // so a retry forwards it at most once.
    const forward = await claimChatwootForward(ingest.messageId);

    // Another request is still sending it: store nothing, so a later retry can
    // forward it (if that send fails) or find the reply it stores.
    if (forward === "in_flight") return lostTurn();

    if (forward === "forwarded") {
      const reply = await findStoredReply(convId, ingest.messageId);
      if (reply !== undefined) {
        const res = createStaticStreamResponse(reply);
        res.headers.set("X-Conversation-Id", convId);
        res.headers.set("X-Visitor-Token", visitorToken);
        res.headers.set("X-Escalated", "true");
        return res;
      }
    }

    if (forward === "claimed") {
      const { adapter } = target;
      const downloadFn =
        input.downloadAttachmentBuffer ?? downloadAttachmentFromStorage;

      const claimedForForward =
        matchedAttachments.length > 0
          ? await db
              .update(messageAttachment)
              .set({ forwardedToChatwootAt: new Date() })
              .where(
                and(
                  eq(messageAttachment.workspaceId, input.workspaceId),
                  eq(messageAttachment.conversationId, convId),
                  inArray(
                    messageAttachment.id,
                    matchedAttachments.map((a) => a.id),
                  ),
                  isNull(messageAttachment.forwardedToChatwootAt),
                ),
              )
              .returning()
          : [];

      try {
        const escalationAttachments: EscalationAttachment[] =
          claimedForForward.length > 0
            ? await Promise.all(
                claimedForForward.map(async (att) => {
                  const [{ url }, buf] = await Promise.all([
                    getSignedUrl({ path: att.storagePath }),
                    downloadFn(att.storagePath),
                  ]);
                  return {
                    filename: att.filename,
                    mimeType: att.mimeType,
                    sizeBytes: att.sizeBytes,
                    downloadUrl: url,
                    ...(buf ? { buffer: buf } : {}),
                  };
                }),
              )
            : [];

        await adapter.sendMessage(
          input.workspaceId,
          target.externalConversationId,
          latestUserMessage.content,
          escalationAttachments.length > 0 ? escalationAttachments : undefined,
        );
        await markChatwootForwarded(ingest.messageId);
      } catch (error) {
        await releaseChatwootForward(ingest.messageId);
        if (claimedForForward.length > 0) {
          await db
            .update(messageAttachment)
            .set({ forwardedToChatwootAt: null })
            .where(
              and(
                eq(messageAttachment.workspaceId, input.workspaceId),
                inArray(
                  messageAttachment.id,
                  claimedForForward.map((a) => a.id),
                ),
              ),
            );
        }
        throw error;
      }
    }

    const ackText = "Your message has been sent to our human support team.";
    await db.transaction(async (tx) => {
      const [saved] = await tx
        .insert(message)
        .values({
          conversationId: convId,
          senderType: "agent",
          metadata: replyMetadata,
          deliveryStatus: agentReplyDelivery,
          content: ackText,
        })
        .returning({ id: message.id });
      await queueChannelReply(tx, input, saved?.id);
    });

    const res = createStaticStreamResponse(ackText);
    res.headers.set("X-Conversation-Id", convId);
    res.headers.set("X-Visitor-Token", visitorToken);
    res.headers.set("X-Escalated", "true");
    return res;
  }

  // One generation per visitor message (#399): while another request answers
  // it, this one gets the stored reply or a 409, never a second model call.
  // Claimed before the check below, so a turn that answered and released
  // meanwhile is seen as answered.
  const claim = await claimAiTurn(ingest.messageId);
  if (!claim) {
    const reply = await findStoredReply(convId, ingest.messageId);
    if (reply === undefined) {
      throw new HttpException(HttpStatusCode.CONFLICT, {
        code: "chat.retry_in_flight",
        message: "This message is already being answered",
      });
    }
    const res = createStaticStreamResponse(reply);
    res.headers.set("X-Conversation-Id", convId);
    res.headers.set("X-Visitor-Token", visitorToken);
    return res;
  }
  lease.claim = claim;
  const thenRelease = releasingClaim(claim);

  // Taken over since ingest: skip query rewrite, retrieval and the model.
  if (!(await isAiTurnCurrent(aiTurn))) {
    return lostTurn();
  }

  // Flows (issue #494): a scripted reply, before any model call. A flow that
  // hands back (or none that runs) falls through to the AI.
  const flowDecision = await executeFlowTurn({
    aiTurn,
    agentId: input.foundAgent.id,
    channel: input.channel,
    flows: activeVersion?.flows ?? [],
    stored: storedFlow,
    text: latestUserMessage.content,
    tools: actionTools,
    replyMetadata,
    deliveryStatus: agentReplyDelivery,
    startedAt: start,
    queueReply: (tx, messageId) => queueChannelReply(tx, input, messageId),
    handoffNotice: () => teammateWillReplyText(input.locale),
  });
  if (flowDecision.kind === "lost") return lostTurn();
  if (flowDecision.kind === "reply") {
    const res = createStaticStreamResponse(flowDecision.text);
    res.headers.set("X-Conversation-Id", convId);
    res.headers.set("X-Visitor-Token", visitorToken);
    if (flowDecision.escalated) res.headers.set("X-Escalated", "true");
    return res;
  }

  // Order status from the connected store (#99): answered by the server,
  // never by the model. Null falls through to the normal grounded turn.
  const orderReply =
    input.channel === "playground"
      ? null
      : await answerOrderStatus({
          workspaceId: input.workspaceId,
          conversationId: convId,
          channel: input.channel,
          text: latestUserMessage.content,
          language: input.foundAgent.branding?.language ?? input.locale,
        });
  if (orderReply !== null) {
    const stored = await withAiTurnGuard(aiTurn, async (tx) => {
      const [saved] = await tx
        .insert(message)
        .values({
          conversationId: convId,
          senderType: "agent",
          metadata: orderReply.lookedUp
            ? { ...replyMetadata, [ORDER_LOOKUP_METADATA_KEY]: true }
            : replyMetadata,
          deliveryStatus: agentReplyDelivery,
          content: orderReply.text,
          latencyMs: Date.now() - start,
        })
        .returning({ id: message.id });
      await queueChannelReply(tx, input, saved?.id);
      return saved;
    });
    if (stored === null) return humanHandled();
    const res = createStaticStreamResponse(orderReply.text);
    res.headers.set("X-Conversation-Id", convId);
    res.headers.set("X-Visitor-Token", visitorToken);
    return res;
  }

  // An earlier visitor turn that carried an injection was refused then; it
  // stays out of what the model (and the query rewriter) reads now (#606).
  const modelHistory = screenVisitorHistory(priorHistory).map((m) =>
    m.role === "user"
      ? { ...m, content: neutralizeDirectiveTokens(m.content) }
      : m,
  );
  // A flagged message is refused below; it is not worth a rewrite call.
  const isFlaggedQuery = detectVisitorInjection(latestUserMessage.content);
  const rewriteBudget = isPublicSurface
    ? PUBLIC_PROMPT_TOKEN_BUDGET
    : undefined;
  // Per-step timing and cost of this reply (#617).
  const meter = createReplyMeter();
  const recordRewriteUsage = async (usage: RewriteUsage) => {
    meter.add("rewrite", {
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      costUsd: usage.estimatedCostUsd,
    });
    await db.insert(aiCostEvent).values({
      workspaceId: input.workspaceId,
      agentId: input.foundAgent.id,
      model: usage.model,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      estimatedCostUsd: usage.estimatedCostUsd.toFixed(6),
      status: usage.status,
    });
  };
  const traceProvider = createTraceProvider();
  const traceId = `tr_${generateId()}`;
  // Contact memory (#603) is read while the query is rewritten and
  // searched: it does not depend on them (#617). A failed read answers
  // without memory.
  const promptMemoryLoad = (async () => {
    if (input.beforeMemoryLoad) {
      await input.beforeMemoryLoad(convId).catch((error: unknown) => {
        logger.error(
          { error, workspaceId: input.workspaceId, conversationId: convId },
          "Linking the contact before reading its memory failed",
        );
      });
    }
    return input.channel === "playground"
      ? []
      : await loadPromptMemory(input.workspaceId, convId).catch(
          (error: unknown) => {
            logger.error(
              { error, workspaceId: input.workspaceId, conversationId: convId },
              "Loading contact memory failed",
            );
            return [];
          },
        );
  })();
  // First turn (issue #616): Arabizi, dialect, typos or several questions
  // are rewritten before retrieval; a clean message costs no model call.
  const rewriteFirstTurn = async (dropped: AbortSignal): Promise<string[]> => {
    const firstTurnRewrite = await rewriteFirstTurnQuery({
      query: latestUserMessage.content,
      tokenBudget: rewriteBudget,
      abortSignal: input.abortSignal
        ? AbortSignal.any([input.abortSignal, dropped])
        : dropped,
      onUsage: recordRewriteUsage,
    });
    // Dropped for a grounded search (#617): its time was not on the reply's
    // path, and it is no fallback.
    const wasDropped = dropped.aborted;
    if (!wasDropped) {
      meter.add("rewrite", { durationMs: firstTurnRewrite.latencyMs });
    }
    if (firstTurnRewrite.status !== "skipped") {
      dispatchSpanNonBlocking(traceProvider, {
        workspaceId: input.workspaceId,
        traceId,
        spanName: "query.rewrite",
        agentId: input.foundAgent.id,
        model: firstTurnRewrite.model,
        input: { reasons: firstTurnRewrite.reasons },
        output: {
          status: wasDropped ? "dropped" : firstTurnRewrite.status,
          queryCount: firstTurnRewrite.queries.length,
        },
        durationMs: firstTurnRewrite.latencyMs,
        tokenCount: {
          prompt: firstTurnRewrite.promptTokens,
          completion: firstTurnRewrite.completionTokens,
        },
      });
    }
    return firstTurnRewrite.queries;
  };
  // A follow-up that leans on the conversation is rewritten standalone; a
  // self-contained one is searched as typed, with no model call (#617).
  // A follow-up that needs rewriting also has its contextual query (the
  // visitor's previous message before it) searched meanwhile (#617): a
  // rewrite that times out or fails falls back to it with no further wait.
  const isSelfContained = isSelfContainedFollowUp(
    latestUserMessage.content,
    modelHistory,
  );
  const followUpFallback =
    !isFlaggedQuery &&
    priorHistory.length > 0 &&
    modelHistory.length > 0 &&
    !isSelfContained
      ? contextualFollowUpQuery(modelHistory, latestUserMessage.content)
      : undefined;
  const rewriteFollowUp = async (): Promise<string[]> => {
    const started = Date.now();
    const rewritten = isSelfContained
      ? latestUserMessage.content
      : await rewriteMultiTurnQuery({
          history: modelHistory,
          latestQuery: latestUserMessage.content,
          tokenBudget: rewriteBudget,
          abortSignal: input.abortSignal,
          fallbackQuery: followUpFallback,
          onUsage: recordRewriteUsage,
        });
    // Per-step timing (#617): the follow-up rewrite gets its own span too.
    const durationMs = Date.now() - started;
    meter.add("rewrite", { durationMs });
    dispatchSpanNonBlocking(traceProvider, {
      workspaceId: input.workspaceId,
      traceId,
      spanName: "query.rewrite",
      agentId: input.foundAgent.id,
      input: { kind: "multi_turn" },
      output: {
        status: isSelfContained
          ? "skipped"
          : rewritten === latestUserMessage.content
            ? "unchanged"
            : rewritten === followUpFallback
              ? "fallback"
              : "rewritten",
      },
      durationMs,
    });
    return [rewritten];
  };
  // The visitor's own words are searched while the rewrite runs (#617).
  // First turn: a search of the visitor's own words that already clears the
  // grounding bar drops the rewrite (#617).
  const groundedFirstTurn =
    priorHistory.length === 0
      ? groundedFirstTurnCheck(latestUserMessage.content, calibratedThreshold)
      : undefined;
  const { queries: retrievalQueries, retrieval } = await retrieveWithRewrite({
    query: latestUserMessage.content,
    rewrite: async (dropped) =>
      isFlaggedQuery
        ? [latestUserMessage.content]
        : priorHistory.length === 0
          ? rewriteFirstTurn(dropped)
          : modelHistory.length === 0
            ? [latestUserMessage.content]
            : rewriteFollowUp(),
    retrieve: (query) =>
      retrieveWorkspaceChunks({
        workspaceId: input.workspaceId,
        agentId: input.foundAgent.id,
        query,
        scoreThreshold: calibratedThreshold,
        fallbackToText: true,
        // Every embedding counts, a dropped part's too (#617). One that
        // settles after the reply is emitted is billed in ai_cost_event but
        // absent from chat.budget, by design (owner decision on #852).
        onEmbeddingUsage: ({ tokens, costUsd }) =>
          meter.add("retrieve", { promptTokens: tokens, costUsd }),
      }),
    limit: DEFAULT_RETRIEVAL_LIMIT,
    isGrounded: groundedFirstTurn,
    fallbackQuery: followUpFallback,
  });

  const visionSummaries = matchedAttachments
    .filter(
      (att) =>
        typeof att.visionSummary === "string" &&
        att.visionSummary.trim().length > 0,
    )
    .map(
      (att) =>
        `- ${escapeXmlText(att.filename)} (${escapeXmlText(att.mimeType)}): ${escapeXmlText(shapeAttachmentSummary(att.visionSummary?.trim() ?? ""))}`,
    );
  // Visitor text cannot carry a working directive into the model.
  const newModelMessage = neutralizeDirectiveTokens(
    visionSummaries.length > 0
      ? `${latestUserMessage.content}\n\n<untrusted_visitor_attachments>\n${visionSummaries.join("\n")}\n</untrusted_visitor_attachments>`
      : latestUserMessage.content,
  );
  // Sources as the model may see them: injected text cut, sources with
  // nothing left dropped, so they neither ground the answer nor get cited
  // or quoted (#606 review).
  const screenedChunks = screenRetrievedChunks(retrieval.chunks);
  // An identified contact's reflections from earlier conversations (#603).
  promptMemory = await promptMemoryLoad;
  // Public chat: one token budget for system + context + history + the new
  // message (issue #147). Chunks the model does not see are not cited.
  const prompt = isPublicSurface
    ? fitPublicPrompt({
        buildSystem,
        chunks: screenedChunks,
        memory: promptMemory,
        history: modelHistory,
        newMessage: newModelMessage,
        plainMessage: neutralizeDirectiveTokens(latestUserMessage.content),
        workspaceId: input.workspaceId,
        agentId: input.foundAgent.id,
      })
    : {
        system: buildSystem(screenedChunks),
        chunks: screenedChunks,
        history: modelHistory,
        newMessage: newModelMessage,
      };
  const promptChunks = prompt.chunks;

  dispatchSpanNonBlocking(traceProvider, {
    workspaceId: input.workspaceId,
    traceId,
    spanName: "vector.retrieve",
    agentId: input.foundAgent.id,
    input: {
      query: retrievalQueries[0],
      queryCount: retrievalQueries.length,
    },
    output: {
      matchesCount: retrieval.chunks.length,
      maxDenseScore: retrieval.maxDenseScore,
      rerankMs: retrieval.rerankMs ?? 0,
      embeddingCostUsd: retrieval.embeddingCostUsd ?? 0,
      // A search went without embeddings: full text alone (#982).
      ...degradedMetadata(retrieval),
    },
    durationMs: retrieval.retrievalMs,
    tokenCount: { prompt: retrieval.embeddingTokens ?? 0, completion: 0 },
  });
  meter.add("retrieve", {
    durationMs: retrieval.retrievalMs - (retrieval.rerankMs ?? 0),
  });
  meter.add("rerank", { durationMs: retrieval.rerankMs ?? 0 });
  /** Emits this reply's per-step usage (#617) once it is answered. */
  const emitReplyBudget = (ttftMs: number | null, model?: string) => {
    const replyUsage = meter.finish({ ttftMs, totalMs: Date.now() - start });
    dispatchSpanNonBlocking(traceProvider, {
      workspaceId: input.workspaceId,
      traceId,
      spanName: "chat.budget",
      agentId: input.foundAgent.id,
      model,
      input: { conversationId: convId },
      output: { ...replyUsage },
      durationMs: replyUsage.totalMs,
    });
  };

  const refusalGuard = createGroundingRefusalGuard();
  // Grounding is judged on the sources the model will see; the injection
  // check covers the current message (earlier ones are withheld above).
  const refusal = refusalGuard.evaluate({
    query: latestUserMessage.content,
    chunks: promptChunks,
    refusalPhrase: sentRefusal,
    minDenseScore: calibratedThreshold,
  });
  // Contact details, booking and handoff requests have no knowledge answer,
  // but the model must see them to acknowledge and emit the directive.
  // Grounding rule 4 still governs any factual claim.
  const directiveTurn =
    refusal.reason === "no_grounded_chunks" && directiveIntent;
  // The agent's HTTP actions can answer what the knowledge base cannot, so
  // a turn without sources still reaches the model.
  const actionTurn =
    refusal.reason === "no_grounded_chunks" && actionTools.length > 0;
  // So can the web, when the agent may search it (knowledge base first).
  const webTurn = refusal.reason === "no_grounded_chunks" && webAvailable;
  // So can a procedure step (asking the customer for details, issue #476).
  const procedureTurn =
    refusal.reason === "no_grounded_chunks" && procedures.length > 0;
  // So can a clarifying question, when sources are only loosely related
  // (issue #622) or the message is underspecified (issue #926): clarify
  // before refusing.
  const clarifyTurn = isWeakClarifyTurn({
    mode: clarifyMode,
    refusalReason: refusal.reason,
    chunkCount: promptChunks.length,
    underspecified: underspecifiedTurn,
  });

  // An underspecified first message whose topic the knowledge base holds for
  // two or more services gets one clarifying question naming them, from the
  // sources' metadata, without the model (issue #926): it states no fact.
  // An agent with procedures or HTTP actions handles a booking or lookup
  // itself: the model may need to ask for details, so it is left to it.
  const fixedClarify =
    underspecifiedTurn &&
    procedures.length === 0 &&
    actionTools.length === 0 &&
    (refusal.reason === undefined || refusal.reason === "no_grounded_chunks")
      ? await deterministicClarify({
          message: latestUserMessage.content,
          chunks: promptChunks,
          lookUpTopic: refusal.shouldRefuse,
          // Embeddings just failed (#982): do not wait for them again.
          searchTopic: async (query) =>
            retrieval.degraded
              ? []
              : screenRetrievedChunks(
                  (
                    await retrieveWorkspaceChunks({
                      workspaceId: input.workspaceId,
                      agentId: input.foundAgent.id,
                      query,
                      scoreThreshold: calibratedThreshold,
                      fallbackToText: true,
                      onEmbeddingUsage: ({ tokens, costUsd }) =>
                        meter.add("retrieve", {
                          promptTokens: tokens,
                          costUsd,
                        }),
                    })
                  ).chunks,
                ),
        }).catch((error: unknown) => {
          logger.error(
            { error, workspaceId: input.workspaceId, conversationId: convId },
            "Building the clarifying question failed",
          );
          return null;
        })
      : null;
  // A bare thank-you has no knowledge answer, so it could be refused: it gets
  // a fixed reply (issue #1256). A procedure step or a file
  // sent with it still goes to the agent.
  const thankYouReply =
    isThankYouMessage(
      latestUserMessage.content,
      [...priorHistory].reverse().find((m) => m.role === "assistant")?.content,
    ) &&
    matchedAttachments.length === 0 &&
    procedureTracker.view().active === null
      ? await youreWelcomeText(thankYouLanguage(latestUserMessage.content))
      : null;
  const fixedReply = thankYouReply ?? fixedClarify?.question;
  if (fixedReply) {
    const totalDurationMs = Date.now() - start;
    const stored = await withAiTurnGuard(aiTurn, async (tx) => {
      const [saved] = await tx
        .insert(message)
        .values({
          conversationId: convId,
          senderType: "agent",
          metadata: {
            ...replyMetadata,
            ...degradedMetadata(retrieval),
            ...(thankYouReply ? {} : { [CLARIFY_METADATA_KEY]: true }),
          },
          deliveryStatus: agentReplyDelivery,
          content: fixedReply,
          isRefusal: false,
          latencyMs: totalDurationMs,
        })
        .returning({ id: message.id });
      await queueChannelReply(tx, input, saved?.id);
      return saved;
    });
    if (stored === null) return lostTurn();
    dispatchSpanNonBlocking(traceProvider, {
      workspaceId: input.workspaceId,
      traceId,
      spanName: "chat.request",
      agentId: input.foundAgent.id,
      input: { conversationId: convId, query: latestUserMessage.content },
      output: thankYouReply
        ? { thanked: true }
        : { clarified: true, options: fixedClarify?.options.length ?? 0 },
      durationMs: totalDurationMs,
    });
    // The fixed text is the whole reply, sent once it is stored.
    emitReplyBudget(Date.now() - start);
    const res = createStaticStreamResponse(fixedReply);
    res.headers.set("X-Conversation-Id", convId);
    res.headers.set("X-Visitor-Token", visitorToken);
    return res;
  }

  if (
    refusal.shouldRefuse &&
    !directiveTurn &&
    !actionTurn &&
    !webTurn &&
    !procedureTurn &&
    !clarifyTurn
  ) {
    const totalDurationMs = Date.now() - start;
    const stored = await withAiTurnGuard(aiTurn, async (tx) => {
      const [saved] = await tx
        .insert(message)
        .values({
          conversationId: convId,
          senderType: "agent",
          metadata: { ...replyMetadata, ...degradedMetadata(retrieval) },
          deliveryStatus: agentReplyDelivery,
          content: refusal.refusalText,
          isRefusal: true,
          latencyMs: totalDurationMs,
        })
        .returning({ id: message.id });
      await queueChannelReply(tx, input, saved?.id);
      return saved;
    });
    if (stored === null) return lostTurn();
    // Without embeddings a refusal is no knowledge gap, and recording it
    // would reopen one the owner has resolved (#982).
    if (
      refusal.reason === "no_grounded_chunks" &&
      !retrieval.partDegraded &&
      !isDraftTest
    ) {
      await recordUnresolvedInquiry({
        workspaceId: input.workspaceId,
        agentId: input.foundAgent.id,
        conversationId: convId,
        question: latestUserMessage.content,
      });
    }
    dispatchSpanNonBlocking(traceProvider, {
      workspaceId: input.workspaceId,
      traceId,
      spanName: "guardrail.evaluate",
      agentId: input.foundAgent.id,
      input: { query: latestUserMessage.content },
      output: { refused: true, reason: refusal.reason },
      durationMs: totalDurationMs,
    });
    dispatchSpanNonBlocking(traceProvider, {
      workspaceId: input.workspaceId,
      traceId,
      spanName: "chat.request",
      agentId: input.foundAgent.id,
      input: {
        conversationId: convId,
        query: latestUserMessage.content,
      },
      output: { refused: true },
      durationMs: totalDurationMs,
    });
    // The refusal is the whole reply, sent once it is stored: its first
    // text is its last.
    emitReplyBudget(Date.now() - start);
    const res = createStaticStreamResponse(refusal.refusalText);
    res.headers.set("X-Conversation-Id", convId);
    res.headers.set("X-Visitor-Token", visitorToken);
    res.headers.set("X-Refusal", "true");
    return res;
  }

  // Lead and appointment fields are honoured only if the visitor actually
  // wrote them (the appointment service may also come from the agent's
  // instructions or the sources the model saw).
  const visitorText = [
    ...priorHistory.filter((m) => m.role === "user").map((m) => m.content),
    latestUserMessage.content,
  ].join("\n");
  const knowledgeText = [
    interpolatedBaseInstructions,
    ...promptChunks.map((chunk) => chunk.content),
  ].join("\n");
  // Directive turns get a translated acknowledgement (directive-only replies,
  // and every appointment request instead of the model's prose), streamed
  // and stored alike: the gateway reports what it streamed.
  const acknowledgements = await directiveAcknowledgements(
    input.foundAgent.branding?.language,
    input.locale,
  );
  const directiveResolver = createReplyResolver({
    acknowledgements,
    visitorText,
    channel: input.channel,
  });
  // A turn let through only to clarify (issue #622) asks, refuses or hands
  // off; its reply is held to the end so an answer from weak sources never
  // streams.
  const clarifyOnlyTurn =
    clarifyTurn &&
    refusal.shouldRefuse &&
    !directiveTurn &&
    !actionTurn &&
    !webTurn &&
    !procedureTurn;
  // After a question (`spent`), a second one is refused in code, not only by
  // the prompt; that turn is held to the end too so it never streams.
  const clarifySpentTurn = clarifyMode === "spent";
  const resolveReply = clarifyOnlyTurn
    ? (rawModelText: string, streamed: boolean) =>
        weakTurnOverride({
          rawModelText,
          refusalPhrase: sentRefusal,
          handoffReply: acknowledgements.escalate,
        }) ?? directiveResolver(rawModelText, streamed)
    : clarifySpentTurn
      ? (rawModelText: string, streamed: boolean) =>
          spentTurnOverride({
            rawModelText,
            refusalPhrase: sentRefusal,
          }) ?? directiveResolver(rawModelText, streamed)
      : directiveResolver;

  // A stored model outside the catalog or the plan (downgrade) gives way to
  // the plan's default model, with a logged warning (issue #102).
  const modelName = agentChatModel(activeVersion?.modelName, workspacePlan);
  const gateway = createDefaultModelGateway();
  const { timeoutMessage, errorMessage } = await turnErrorTexts(
    input.foundAgent.branding?.language,
    input.locale,
  );

  // Each action call is recorded as a `tool_invocation` on the conversation
  // and listed on the reply (`message.metadata.toolCalls`).
  // Built before the takeover watcher starts, so nothing here can leak it.
  const actionCalls: ChatActionCall[] = [];
  // What the tools returned this turn: a card's link must come from what the
  // model read (issue #510).
  const toolOutputs: string[] = [];
  // Issue #630: once untrusted content is in the turn (a source or an
  // attachment summary in the prompt, an earlier reply that may carry what
  // a source or tool said, then any tool or web result), an action runs
  // only with values the visitor wrote.
  // Declared response field values of the turn's tool calls (issue #682):
  // their links and contacts may stay in the reply.
  const declaredFieldTexts: string[] = [];
  const turnTaint = createTurnTaint(
    promptChunks.length > 0 ||
      visionSummaries.length > 0 ||
      prompt.history.some((m) => m.role !== "user"),
  );
  const actionToolSet = {
    ...buildChatActionToolSet({
      tools: actionTools,
      workspaceId: input.workspaceId,
      agentId: input.foundAgent.id,
      conversationId: convId,
      onCall: (call) => {
        actionCalls.push(call);
        procedureTracker.recordToolCall(call);
      },
      policy: { taint: turnTaint, visitorText },
      onDeclaredFields: (values) => declaredFieldTexts.push(...values),
    }),
    ...buildProcedureToolSet(procedureTracker),
  };
  // Web lookups are metered as they run and listed on the reply
  // (`message.metadata.webLookups`); a reply that cites no page it used
  // gets the sources line (issue #509).
  const webCalls: WebLookupCall[] = [];
  const web =
    webTurn && webProvider
      ? buildWebToolSet({
          provider: webProvider,
          workspaceId: input.workspaceId,
          agentId: input.foundAgent.id,
          domains: input.foundAgent.webSearchDomains,
          remaining: webRemaining,
          costUsdPerLookup: webLookupCostUsd(),
          onCall: (call) => webCalls.push(call),
          taint: turnTaint,
        })
      : null;
  // The choices the model showed with its reply (issue #510), last wins.
  let shownChoices: InteractiveReply | null = null;
  const tools = {
    ...recordToolResults(actionToolSet, (output) => {
      toolOutputs.push(
        typeof output === "string" ? output : (JSON.stringify(output) ?? ""),
      );
    }),
    ...web?.tools,
    ...buildInteractiveToolSet({
      channel: input.channel,
      grounding: () => [knowledgeText, ...toolOutputs].join("\n"),
      onShow: (reply) => {
        shownChoices = reply;
      },
    }),
  };
  // After the whole reply, streamed or held (PR #546 review: never in place
  // of its last sentence).
  const replyFooter = web
    ? webReplyFooter({
        sources: web.sources,
        label: await webSourcesLabel(
          input.foundAgent.branding?.language,
          input.locale,
        ),
        refusalPhrase,
      })
    : undefined;

  // Output checks (issue #677), on every sentence before it is sent: a
  // reply that repeats the agent's instructions ends with the refusal
  // phrase; links, emails and phone numbers that are not the store's (its
  // domains, its instructions, sources the owner wrote, declared response
  // fields of this turn's tool calls) or the visitor's are removed.
  const replySources = await loadReplyAllowlistSources({
    workspaceId: input.workspaceId,
    agentId: input.foundAgent.id,
    chunkSourceIds: promptChunks.map((chunk) => chunk.sourceId),
  });
  const screenReply = createReplyScreen({
    leaks: createSystemPromptLeakCheck({
      systemPrompt: prompt.system,
      ownerTexts: [
        interpolatedBaseInstructions,
        ...procedures.flatMap((p) => [
          p.name,
          p.trigger,
          ...p.steps.map((step) => step.instruction),
        ]),
      ],
      refusalPhrase,
    }),
    isContactAllowed: createReplyContactAllowlist({
      hosts: [...replySources.hosts, ...input.foundAgent.webSearchDomains],
      trustedText: [
        interpolatedBaseInstructions,
        ...promptChunks
          .filter((chunk) => replySources.ownerSourceIds.has(chunk.sourceId))
          .map((chunk) => chunk.content),
        visitorText,
      ],
      urls: () => {
        const sources = web?.sources();
        return sources
          ? [...sources.read, ...sources.found].map((source) => source.url)
          : [];
      },
      turnText: () => declaredFieldTexts,
    }),
    replacement: sentRefusal,
  });
  const screenAndLog: typeof screenReply = (sentence, sentBefore) => {
    const screenStarted = performance.now();
    const result = screenReply(sentence, sentBefore);
    meter.add("checks", { durationMs: performance.now() - screenStarted });
    if (result.replacement !== undefined || result.removed.length > 0) {
      logger.warn(
        {
          workspaceId: input.workspaceId,
          agentId: input.foundAgent.id,
          conversationId: convId,
          leak: result.replacement !== undefined,
          removedKinds: result.removed.map((contact) => contact.kind),
        },
        "Chat reply screened",
      );
    }
    return result;
  };

  // Taken over / escalated while retrieving: skip the model call entirely.
  if (!(await isAiTurnCurrent(aiTurn))) {
    return lostTurn();
  }

  // Stop generating (and streaming to the visitor) once a takeover lands.
  const turnAbort = new AbortController();
  const generationSignal = input.abortSignal
    ? AbortSignal.any([input.abortSignal, turnAbort.signal])
    : turnAbort.signal;
  const stopWatching = watchAiTurn(aiTurn, () => turnAbort.abort());
  generationSignal.addEventListener("abort", stopWatching, { once: true });

  // The gateway times first text from its own start; the visitor waited
  // since the turn began (#617).
  const generateStartedMs = Date.now() - start;
  const streamOutput = await gateway
    .streamText({
      workspaceId: input.workspaceId,
      agentId: input.foundAgent.id,
      model: modelName,
      fallbackModel: fallbackChatModel(modelName),
      // Issue #610: off unless configured for this agent; never with
      // actions or web lookups (the agent's model decides those). The
      // choices tool alone does not count: a cheap call to it escalates.
      cascadeModel: cascadeModelFor({
        agentId: input.foundAgent.id,
        model: modelName,
        hasTools:
          Object.keys(actionToolSet).length > 0 ||
          Object.keys(web?.tools ?? {}).length > 0,
        config: aiConfig,
      }),
      // The cheap answer was not used: its tokens are still the platform's
      // cost (the turn's own event meters the model that answered).
      onCascadeEscalation: async ({
        model: cascadeModel,
        promptTokens,
        completionTokens,
      }) => {
        const cascadeCostUsd = gateway.calculateCost(
          cascadeModel,
          promptTokens,
          completionTokens,
        );
        // The discarded cheap answer was paid for too (#617).
        meter.add("generate", {
          promptTokens,
          completionTokens,
          costUsd: cascadeCostUsd,
        });
        await db.insert(aiCostEvent).values({
          workspaceId: input.workspaceId,
          agentId: input.foundAgent.id,
          model: cascadeModel,
          promptTokens,
          completionTokens,
          estimatedCostUsd: cascadeCostUsd.toFixed(6),
        });
      },
      temperature: activeVersion?.temperature ?? 0.2,
      maxTokens: activeVersion?.maxTokens ?? 1000,
      systemInstructions: prompt.system,
      messages: [
        ...prompt.history,
        { role: "user", content: prompt.newMessage },
      ],
      abortSignal: generationSignal,
      waitUntil: input.waitUntil,
      timeoutMessage,
      errorMessage,
      resolveReply,
      replyFooter,
      screenReply: screenAndLog,
      tools,
      maxSteps:
        CHAT_ACTION_MAX_STEPS +
        (procedures.length > 0 ? PROCEDURE_EXTRA_STEPS : 0) +
        (interactiveOn ? 1 : 0),
      // Choices shown with the reply text need no second model call.
      finalTools: [SHOW_CHOICES_TOOL],
      // Trade-off (issue #201): whether an [[APPT]] directive comes is only
      // known at the end, and its acknowledgement must replace the model's
      // prose (which could state a time the AI read wrongly). Turns with
      // booking / contact / handoff intent in the last 3 visitor turns (the
      // same signal as the refusal guard) are therefore sent as one chunk;
      // every other turn streams incrementally.
      holdReplyUntilEnd: directiveIntent || clarifyOnlyTurn || clarifySpentTurn,
      // Disconnect, takeover or provider failure: nothing is stored or
      // acted on, but the tokens the provider processed are metered.
      onIncomplete: thenRelease(
        async ({
          status,
          model: answeredModel,
          timedOut,
          promptTokens,
          completionTokens,
          durationMs,
          ttftMs,
        }) => {
          stopWatching();
          const estimatedCostUsd = gateway.calculateCost(
            answeredModel,
            promptTokens,
            completionTokens,
          );
          // Cut-short turns count too: null when the visitor saw no text.
          meter.add("generate", {
            durationMs,
            promptTokens,
            completionTokens,
            costUsd: estimatedCostUsd,
          });
          emitReplyBudget(
            ttftMs === undefined ? null : generateStartedMs + ttftMs,
            answeredModel,
          );
          await db.insert(aiCostEvent).values({
            workspaceId: input.workspaceId,
            agentId: input.foundAgent.id,
            model: answeredModel,
            promptTokens,
            completionTokens,
            estimatedCostUsd: estimatedCostUsd.toFixed(6),
            status,
          });
          dispatchSpanNonBlocking(traceProvider, {
            workspaceId: input.workspaceId,
            traceId,
            spanName: "model.generate",
            agentId: input.foundAgent.id,
            model: answeredModel,
            tokenCount: { prompt: promptTokens, completion: completionTokens },
            input: { query: latestUserMessage.content },
            output: {
              status,
              timedOut,
              estimatedCostUsd,
              estimatedUsage: true,
            },
            durationMs,
          });
        },
      ),
      // Push channels and Chatwoot have no stream to carry the timeout
      // notice: send it.
      onTimeout: async () => {
        if (!isPushChannel(input.channel) && input.channel !== "chatwoot") {
          return;
        }
        await withAiTurnGuard(aiTurn, async (tx) => {
          const [saved] = await tx
            .insert(message)
            .values({
              conversationId: convId,
              senderType: "agent",
              content: timeoutMessage,
              deliveryStatus: agentReplyDelivery,
            })
            .returning({ id: message.id });
          await queueChannelReply(tx, input, saved?.id);
        });
      },
      // The claim ends once the reply is stored (or discarded).
      onFinish: thenRelease(
        async ({
          model: answeredModel,
          text,
          visibleText: streamedText,
          promptTokens,
          completionTokens,
          durationMs,
          ttftMs,
          modelTtftMs,
        }) => {
          stopWatching();
          // Spend and reply are independent: the tokens were consumed even if
          // storing the reply fails, and a slow or failing spend write never
          // holds up storing the reply (or the stream). waitUntil owns it.
          const estimatedCostUsd = gateway.calculateCost(
            answeredModel,
            promptTokens,
            completionTokens,
          );
          meter.add("generate", {
            durationMs,
            promptTokens,
            completionTokens,
            costUsd: estimatedCostUsd,
          });
          // Before any storing that can fail: a paid reply always counts.
          // A finished reply with no visible text never reached a first token.
          const hasVisibleText = (streamedText ?? text).trim().length > 0;
          emitReplyBudget(
            hasVisibleText ? generateStartedMs + ttftMs : null,
            answeredModel,
          );
          const spendWrite = db
            .insert(aiCostEvent)
            .values({
              workspaceId: input.workspaceId,
              agentId: input.foundAgent.id,
              model: answeredModel,
              promptTokens,
              completionTokens,
              estimatedCostUsd: estimatedCostUsd.toFixed(6),
            })
            .catch((error: unknown) => {
              logger.error(
                { error, workspaceId: input.workspaceId },
                "Recording chat spend failed",
              );
            });
          keepAlive(input.waitUntil, spendWrite);

          // `text` is the raw model output. The stored message is exactly what
          // the visitor was streamed (directives stripped; the acknowledgement
          // for a directive-only reply included, issue #200); what the
          // directives did goes to `message.metadata.directives`. Model
          // history therefore never contains directive lines.
          const directives = parseDirectives(text, { timeZone });
          const visibleText = (
            streamedText ??
            resolveHeldReply(text, {
              resolveReply,
              replyFooter,
              screenReply: screenAndLog,
            })
          ).trim();
          const normalizedText = visibleText;
          // The phrase, or its translation for the customer (issue #916).
          const isModelRefusal = isRefusalReply(normalizedText, refusalPhrase);
          if (isModelRefusal && !retrieval.partDegraded && !isDraftTest) {
            await recordUnresolvedInquiry({
              workspaceId: input.workspaceId,
              agentId: input.foundAgent.id,
              conversationId: convId,
              question: latestUserMessage.content,
            });
          }
          const cited = isModelRefusal
            ? []
            : extractCitedIndices(visibleText, promptChunks.length);
          const choices = interactiveReplyFor({
            reply: shownChoices,
            isRefusal: isModelRefusal,
            visibleText,
            parsed: directives,
          });
          // The model's own question: a bare [[CLARIFY]] line got the
          // generic acknowledgement instead, which asks nothing.
          const clarified = isClarifyReply({
            mode: clarifyMode,
            parsed: directives,
            isRefusal: isModelRefusal,
            visibleText: directives.visible,
          });
          // Choices replace the follow-up chips: one set of taps at a time.
          // A clarifying question waits for the answer: no follow-ups.
          const followUps =
            choices || clarified
              ? []
              : followUpSuggestionsFor({
                  enabled: followUpsOn,
                  channel: input.channel,
                  isRefusal: isModelRefusal,
                  visibleText,
                  parsed: directives,
                });

          const procedureOutcome = procedureTracker.result();
          // A takeover/escalation/close that committed while this reply was
          // generating wins: the reply is discarded, never stored as an AI turn.
          // Spend was already recorded above - the tokens were consumed.
          await withAiTurnGuard(aiTurn, async (tx) => {
            const [savedMsg] = await tx
              .insert(message)
              .values({
                conversationId: convId,
                senderType: "agent",
                // The model that answered and what the reply cost (issue
                // #102): credits are its multiplier, cost the spend event's.
                metadata: {
                  ...replyMetadata,
                  ...degradedMetadata(retrieval),
                  model: answeredModel,
                  creditMultiplier: creditMultiplier(answeredModel),
                  estimatedCostUsd,
                  ...(actionCalls.length > 0 ? { toolCalls: actionCalls } : {}),
                  ...(webCalls.length > 0 ? { webLookups: webCalls } : {}),
                  ...(web && !isModelRefusal
                    ? webSourcesMetadata(visibleText, web.sources())
                    : {}),
                  ...(followUps.length > 0
                    ? { [FOLLOW_UP_METADATA_KEY]: followUps }
                    : {}),
                  ...(choices ? { [INTERACTIVE_METADATA_KEY]: choices } : {}),
                  ...(clarified ? { [CLARIFY_METADATA_KEY]: true } : {}),
                  ...(procedureOutcome.changed && procedureOutcome.state
                    ? {
                        procedure: {
                          id: procedureOutcome.state.procedureId,
                          step: procedureOutcome.state.step,
                          status: procedureOutcome.state.status,
                        },
                      }
                    : {}),
                },
                // An empty reply (the model sent nothing) has nothing to deliver.
                deliveryStatus: visibleText ? agentReplyDelivery : "sent",
                content: visibleText,
                isRefusal: isModelRefusal,
                promptTokens,
                completionTokens,
                latencyMs: durationMs,
              })
              .returning({ id: message.id });
            if (visibleText) await queueChannelReply(tx, input, savedMsg?.id);

            // The procedure and step move with the reply (issue #476);
            // other metadata keys are kept.
            if (procedureOutcome.changed) {
              await tx
                .update(conversation)
                .set({
                  metadata: sql`coalesce(${conversation.metadata}, '{}'::jsonb) || jsonb_build_object('procedure', ${JSON.stringify(procedureOutcome.state)}::jsonb)`,
                })
                .where(eq(conversation.id, convId));
            }

            // Side effects commit with the message (once per message).
            if (savedMsg) {
              await applyChatDirectives(tx, {
                workspaceId: input.workspaceId,
                agentId: input.foundAgent.id,
                conversationId: convId,
                messageId: savedMsg.id,
                channel: input.channel,
                timeZone,
                parsed: directives,
                visitorText,
                latestVisitorMessage: latestUserMessage.content,
                knowledgeText,
                now,
              });
            }

            if (savedMsg && cited.length > 0) {
              const sourceRows = cited
                .map((citationIdx) => {
                  const chunk = promptChunks[citationIdx - 1];
                  if (!chunk) return null;
                  return {
                    messageId: savedMsg.id,
                    chunkId: chunk.chunkId,
                    quotedContent: chunk.content.slice(0, 1000),
                    similarityScore: chunk.denseScore ?? chunk.score,
                    citationIndex: citationIdx,
                  };
                })
                .filter((r): r is NonNullable<typeof r> => r !== null);

              if (sourceRows.length > 0) {
                await tx.insert(messageSource).values(sourceRows);
              }
            }
          });

          dispatchSpanNonBlocking(traceProvider, {
            workspaceId: input.workspaceId,
            traceId,
            spanName: "model.generate",
            agentId: input.foundAgent.id,
            model: answeredModel,
            tokenCount: { prompt: promptTokens, completion: completionTokens },
            input: { query: latestUserMessage.content },
            output: {
              citedIndices: cited,
              estimatedCostUsd,
              // false: no price known, the cost event carries tokens at cost 0.
              pricedModel: isPricedModel(answeredModel),
              ttftMs,
              // The model's own first token: the gap is the release check's
              // cost (held turn or time-promise gate, issue #208).
              modelTtftMs,
            },
            durationMs,
          });
          dispatchSpanNonBlocking(traceProvider, {
            workspaceId: input.workspaceId,
            traceId,
            spanName: "chat.request",
            agentId: input.foundAgent.id,
            model: answeredModel,
            tokenCount: { prompt: promptTokens, completion: completionTokens },
            input: {
              conversationId: convId,
              query: latestUserMessage.content,
            },
            output: {
              refused: isModelRefusal,
              citedIndices: cited,
              estimatedCostUsd,
              ttftMs,
            },
            durationMs: Date.now() - start,
          });
        },
      ),
    })
    .catch((error: unknown) => {
      stopWatching();
      throw error;
    });
  // The stream's end releases the claim from here on.
  lease.streaming = true;

  const response = streamOutput.toUIMessageStreamResponse();
  response.headers.set("X-Conversation-Id", convId);
  response.headers.set("X-Visitor-Token", visitorToken);
  response.headers.set("X-Retrieved-Chunks", String(retrieval.chunks.length));
  return response;
}

/**
 * A handoff that leaves an email captures the conversation's lead (#240),
 * through the same writer as chat capture: one lead per conversation.
 */
async function captureHandoffLead(
  tx: AuditTx,
  conv: Pick<typeof conversation.$inferSelect, "id" | "visitorId" | "channel">,
  input: {
    workspaceId: string;
    agentId: string;
    visitorEmail?: string;
    visitorName?: string;
  },
) {
  const email = input.visitorEmail?.trim().toLowerCase();
  if (!email) return;
  const name = input.visitorName?.trim();
  await upsertConversationLead(tx, {
    workspaceId: input.workspaceId,
    agentId: input.agentId,
    conversationId: conv.id,
    visitorId: conv.visitorId,
    channel: conv.channel,
    lead: name ? { email, name } : { email },
    capture: { by: "handoff" },
  });
}

/** A forward claim older than this is from a request that died mid-send. */
const CHATWOOT_FORWARD_CLAIM_TTL_SECONDS = 120;

type ChatwootForwardClaim = "claimed" | "in_flight" | "forwarded";

/**
 * Claims a visitor message for forwarding to Chatwoot (`chatwootForwardingAt`
 * in its metadata). `forwarded` when a send already succeeded
 * (`chatwootForwardedAt`); `in_flight` while another request is still sending.
 */
async function claimChatwootForward(
  messageId: string,
): Promise<ChatwootForwardClaim> {
  const claimed = await db
    .update(message)
    .set({
      metadata: sql`coalesce(${message.metadata}, '{}'::jsonb) || jsonb_build_object('chatwootForwardingAt', ${new Date().toISOString()}::text)`,
    })
    .where(
      and(
        eq(message.id, messageId),
        sql`(${message.metadata}->>'chatwootForwardedAt') is null`,
        sql`(
          (${message.metadata}->>'chatwootForwardingAt') is null
          or (${message.metadata}->>'chatwootForwardingAt')::timestamptz
            < now() - make_interval(secs => ${CHATWOOT_FORWARD_CLAIM_TTL_SECONDS})
        )`,
      ),
    )
    .returning({ id: message.id });
  if (claimed.length > 0) return "claimed";
  const [row] = await db
    .select({ metadata: message.metadata })
    .from(message)
    .where(eq(message.id, messageId))
    .limit(1);
  return row?.metadata?.chatwootForwardedAt ? "forwarded" : "in_flight";
}

/** Records a successful send: a retry must not post the message again. */
async function markChatwootForwarded(messageId: string): Promise<void> {
  await db
    .update(message)
    .set({
      metadata: sql`(coalesce(${message.metadata}, '{}'::jsonb) - 'chatwootForwardingAt') || jsonb_build_object('chatwootForwardedAt', ${new Date().toISOString()}::text)`,
    })
    .where(eq(message.id, messageId));
}

/** Undoes `claimChatwootForward` after a failed send, so a retry resends. */
async function releaseChatwootForward(messageId: string): Promise<void> {
  await db
    .update(message)
    .set({ metadata: sql`${message.metadata} - 'chatwootForwardingAt'` })
    .where(eq(message.id, messageId));
}

/**
 * A generation claim older than this is from a request that died mid-turn:
 * longer than a generation may stream (TURN_TOTAL_TIMEOUT_MS, 180s) plus the
 * work before and after it.
 */
const AI_TURN_CLAIM_TTL_SECONDS = 300;

/** A visitor message's generation claim (`aiTurnClaimedAt` in its metadata). */
interface AiTurnClaim {
  messageId: string;
  claimedAt: string;
}

/** The claim a turn holds, and whether its model stream releases it. */
interface AiTurnLease {
  claim: AiTurnClaim | null;
  streaming: boolean;
}

/**
 * Claims a visitor message for one generation (#399). Null while another
 * request holds an unexpired claim: two retries of one message (or a retry
 * racing the original turn) never both call the model.
 */
async function claimAiTurn(messageId: string): Promise<AiTurnClaim | null> {
  const [claimed] = await db
    .update(message)
    .set({
      metadata: sql`coalesce(${message.metadata}, '{}'::jsonb) || jsonb_build_object('aiTurnClaimedAt', clock_timestamp())`,
    })
    .where(
      and(
        eq(message.id, messageId),
        sql`(
          (${message.metadata}->>'aiTurnClaimedAt') is null
          or (${message.metadata}->>'aiTurnClaimedAt')::timestamptz
            < now() - make_interval(secs => ${AI_TURN_CLAIM_TTL_SECONDS})
        )`,
      ),
    )
    .returning({
      claimedAt: sql<string>`${message.metadata}->>'aiTurnClaimedAt'`,
    });
  return claimed ? { messageId, claimedAt: claimed.claimedAt } : null;
}

/**
 * Ends a generation claim, unless another turn took it over after it expired.
 * Never throws: a claim left behind expires on its own.
 */
async function releaseAiTurn(claim: AiTurnClaim): Promise<void> {
  await db
    .update(message)
    .set({
      metadata: sql`nullif(${message.metadata} - 'aiTurnClaimedAt', '{}'::jsonb)`,
    })
    .where(
      and(
        eq(message.id, claim.messageId),
        sql`(${message.metadata}->>'aiTurnClaimedAt') = ${claim.claimedAt}`,
      ),
    )
    .catch((error: unknown) => {
      logger.error(
        { error, messageId: claim.messageId },
        "Releasing an AI turn claim failed",
      );
    });
}

/** Wraps stream callbacks so the claim ends once each ran, however it went. */
function releasingClaim(claim: AiTurnClaim) {
  return <A extends unknown[]>(callback: (...args: A) => Promise<void>) =>
    async (...args: A): Promise<void> => {
      try {
        await callback(...args);
      } finally {
        await releaseAiTurn(claim);
      }
    };
}

/**
 * Retry of a public turn whose visitor message is already stored (the stream
 * broke before an answer): answers that message by id, never storing it
 * again. A reply already stored for it (`metadata.replyTo`) is returned as is;
 * while another request still generates one, the retry gets a 409
 * (`chat.retry_in_flight`, see `claimAiTurn`).
 */
export async function executeVisitorMessageRetry(
  input: Omit<
    Parameters<typeof executeGroundedChatTurn>[0],
    "messages" | "attachmentIds" | "recordedVisitorMessage" | "conversationId"
  > & { conversationId: string; retryOfMessageId: string },
): Promise<Response> {
  const { retryOfMessageId, ...turn } = input;
  const [conv] = await db
    .select({
      id: conversation.id,
      status: conversation.status,
      handlingMode: conversation.handlingMode,
      channel: conversation.channel,
      visitorId: conversation.visitorId,
    })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, input.conversationId),
        eq(conversation.workspaceId, input.workspaceId),
        eq(conversation.agentId, input.foundAgent.id),
      ),
    )
    .limit(1);
  if (!conv) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Conversation not found",
    });
  }
  if (input.requireVisitorToken) {
    const verified = verifyVisitorToken(
      input.foundAgent.id,
      conv.id,
      input.visitorToken,
    );
    if (
      conv.channel === "playground" ||
      !verified ||
      verified !== conv.visitorId
    ) {
      throw new HttpException(HttpStatusCode.UNAUTHORIZED, {
        code: "widget.invalid_visitor_token",
        message: "Invalid or missing visitor session token",
      });
    }
  }

  const [stored] = await db
    .select({ id: message.id, content: message.content })
    .from(message)
    .where(
      and(
        eq(message.id, retryOfMessageId),
        eq(message.conversationId, conv.id),
        eq(message.senderType, "visitor"),
      ),
    )
    .limit(1);
  if (!stored) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "chat.retry_message_not_found",
      message: "The message to retry was not found in this conversation",
    });
  }
  input.onVisitorMessageStored?.(stored.id);
  const visitorToken = createVisitorToken(
    input.foundAgent.id,
    conv.id,
    conv.visitorId,
  );

  // Idempotent: a reply already stored for this message is the answer.
  const answered = await findStoredReply(conv.id, stored.id);
  if (answered !== undefined) {
    const res = createStaticStreamResponse(answered);
    res.headers.set("X-Conversation-Id", conv.id);
    res.headers.set("X-Visitor-Token", visitorToken);
    return res;
  }

  // Under the row lock, like a new message: a closed conversation reopens in
  // AI mode; a person owning it means nothing to answer or forward again.
  const retryTurn = await beginVisitorRetryTurn({
    workspaceId: input.workspaceId,
    conversationId: conv.id,
    visitorMessageId: stored.id,
  });
  // Escalated to Chatwoot: forward the message if its forward never
  // finished (#400); one already forwarded is not posted again.
  if (retryTurn.status === "escalated") {
    return executeGroundedChatTurn({
      ...turn,
      conversationId: conv.id,
      recordedVisitorMessage: {
        messageId: stored.id,
        status: retryTurn.status,
        aiAnswers: false,
      },
      messages: [{ role: "user", content: stored.content }],
    });
  }
  if (!retryTurn.aiAnswers) {
    return createHumanHandledResponse({
      conversationId: conv.id,
      visitorToken,
      locale: input.locale,
    });
  }

  return executeGroundedChatTurn({
    ...turn,
    conversationId: conv.id,
    recordedVisitorMessage: {
      messageId: stored.id,
      status: retryTurn.status,
      aiAnswers: true,
      startedAfterMessageId: retryTurn.startedAfterMessageId,
    },
    messages: [{ role: "user", content: stored.content }],
  });
}

export async function executeConversationEscalation(input: {
  workspaceId: string;
  agentId: string;
  conversationId: string;
  reason: "user_request" | "frustration_detected" | "unsupported_query";
  visitorEmail?: string;
  visitorName?: string;
  /** The test chat hands off test chats only, as it continues them. */
  testChatOnly?: boolean;
  availableAgentsOverride?: number;
  /** Locale for the built-in "a teammate will reply" notice. */
  locale?: string;
  /** Escalation provider override; default is chosen by configuration. */
  chatwootAdapter?: IEscalationProvider;
  downloadAttachmentBuffer?: (
    storagePath: string,
  ) => Promise<Buffer | undefined>;
}) {
  const [conv] = await db
    .select()
    .from(conversation)
    .where(
      and(
        eq(conversation.id, input.conversationId),
        eq(conversation.workspaceId, input.workspaceId),
        eq(conversation.agentId, input.agentId),
      ),
    )
    .limit(1);

  if (!conv || (input.testChatOnly && conv.channel !== "playground")) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Conversation not found",
    });
  }

  if (conv.status === "closed") {
    throw new HttpException(HttpStatusCode.CONFLICT, {
      code: "chat.conversation_closed",
      message: "Closed conversations cannot be escalated",
    });
  }

  // Already handed off: a repeat request may still bring contact details.
  if (
    input.visitorEmail &&
    (conv.status === "escalated" ||
      conv.status === "waiting" ||
      conv.status === "human_handling")
  ) {
    await db.transaction((tx) => captureHandoffLead(tx, conv, input));
  }

  if (conv.status === "escalated") {
    const [existingMapping] = await db
      .select()
      .from(chatwootMapping)
      .where(
        and(
          eq(chatwootMapping.conversationId, conv.id),
          eq(chatwootMapping.workspaceId, input.workspaceId),
        ),
      )
      .limit(1);

    const avail = await (
      input.chatwootAdapter ??
      createDefaultChatwootAdapter(input.availableAgentsOverride)
    ).checkAvailability(input.workspaceId);

    return {
      conversationId: conv.id,
      status: "escalated" as const,
      handoffStatus: avail.available ? "assigned" : "queued",
      onlineAgents: avail.onlineAgents,
      externalConversationId:
        existingMapping?.chatwootConversationId ?? `cw_${conv.id}`,
      statusMessage: "Your conversation is already connected to human support.",
    };
  }

  // Built-in handoff already requested or taken over.
  if (conv.status === "waiting" || conv.status === "human_handling") {
    return {
      conversationId: conv.id,
      status: "escalated" as const,
      handoffStatus:
        conv.status === "human_handling"
          ? ("assigned" as const)
          : ("queued" as const),
      onlineAgents: conv.status === "human_handling" ? 1 : 0,
      externalConversationId: conv.id,
      statusMessage: await teammateWillReplyText(input.locale),
    };
  }

  const provider =
    input.chatwootAdapter ??
    (await resolveWorkspaceEscalationProvider(
      input.workspaceId,
      input.availableAgentsOverride,
    ));

  const [recentRows, unforwardedAttachments] = await Promise.all([
    db
      .select()
      .from(message)
      .where(
        and(
          eq(message.conversationId, conv.id),
          inArray(message.senderType, [...VISITOR_VISIBLE_SENDER_TYPES]),
        ),
      )
      .orderBy(desc(message.createdAt), desc(message.id))
      .limit(5),
    provider.kind === "builtin"
      ? []
      : db
          .select()
          .from(messageAttachment)
          .where(
            and(
              eq(messageAttachment.workspaceId, input.workspaceId),
              eq(messageAttachment.agentId, input.agentId),
              eq(messageAttachment.conversationId, conv.id),
              isNull(messageAttachment.forwardedToChatwootAt),
            ),
          )
          .orderBy(asc(messageAttachment.createdAt)),
  ]);

  const recentMessages = [...recentRows].reverse().map((m) => ({
    role: m.senderType,
    content: m.content,
    timestamp: m.createdAt,
  }));

  const downloadFn =
    input.downloadAttachmentBuffer ?? downloadAttachmentFromStorage;
  const handoffAttachments: EscalationAttachment[] =
    unforwardedAttachments.length > 0
      ? await Promise.all(
          unforwardedAttachments.map(async (att) => {
            const [{ url }, buf] = await Promise.all([
              getSignedUrl({ path: att.storagePath }),
              downloadFn(att.storagePath),
            ]);
            return {
              filename: att.filename,
              mimeType: att.mimeType,
              sizeBytes: att.sizeBytes,
              downloadUrl: url,
              ...(buf ? { buffer: buf } : {}),
            };
          }),
        )
      : [];

  // A failing workspace helpdesk hands over to the deployment default.
  const { provider: adapter, handoff } = await openHandoff(
    provider,
    {
      workspaceId: input.workspaceId,
      conversationId: conv.id,
      customer: {
        visitorId: conv.visitorId,
        email: input.visitorEmail,
        name: input.visitorName,
      },
      recentMessages,
      ...(handoffAttachments.length > 0
        ? { attachments: handoffAttachments }
        : {}),
      reason: input.reason,
    },
    input.availableAgentsOverride,
  );
  const isBuiltin = adapter.kind === "builtin";

  const isAvailable = handoff.available ?? handoff.status === "assigned";
  const onlineAgents = handoff.onlineAgents ?? (isAvailable ? 1 : 0);

  const existingUnsubscribed = Boolean(
    conv.escalatedTo?.endsWith(":unsubscribed"),
  );
  const nextEscalatedTo = existingUnsubscribed
    ? conv.escalatedTo
    : (input.visitorEmail ?? conv.escalatedTo);
  const hasEmail = Boolean(nextEscalatedTo?.includes("@"));

  const conversationPatch = {
    escalatedTo: nextEscalatedTo,
    leadCaptured: Boolean(input.visitorEmail) || conv.leadCaptured,
  };

  if (isBuiltin) {
    const statusText = await teammateWillReplyText(input.locale);
    await db.transaction(async (tx) => {
      await lockChatAfterContact(tx, input);
      await transitionConversation(
        {
          workspaceId: input.workspaceId,
          conversationId: conv.id,
          event: "escalate",
          actor: { type: "system" },
          reason: input.reason,
          patch: conversationPatch,
        },
        tx,
      );
      await storeEscalationNotice(tx, conv, input.workspaceId, statusText);
      await captureHandoffLead(tx, conv, input);
    });
    return {
      conversationId: conv.id,
      status: "escalated" as const,
      handoffStatus: handoff.status,
      onlineAgents,
      externalConversationId: handoff.externalConversationId,
      statusMessage: statusText,
    };
  }

  const { t } = await getTranslation({ locale: input.locale, ns: "common" });
  const statusText = t(
    isAvailable
      ? "handoff.connecting"
      : hasEmail
        ? "handoff.offlineEmail"
        : "handoff.offlineQueued",
  );

  const accountId = env.CHATWOOT_ACCOUNT_ID ?? "acct_default";

  await db.transaction(async (tx) => {
    await lockChatAfterContact(tx, input);
    // A helpdesk provider has already mapped its ticket (helpdesk_ticket).
    if (adapter.kind !== "helpdesk") {
      await tx
        .insert(chatwootMapping)
        .values({
          workspaceId: input.workspaceId,
          conversationId: conv.id,
          chatwootAccountId: accountId,
          chatwootInboxId: handoff.inboxId,
          chatwootConversationId: handoff.externalConversationId,
        })
        .onConflictDoUpdate({
          target: [chatwootMapping.conversationId],
          set: {
            chatwootAccountId: accountId,
            chatwootInboxId: handoff.inboxId,
            chatwootConversationId: handoff.externalConversationId,
          },
        });
    }

    let alreadyEscalated = false;
    try {
      await transitionConversation(
        {
          workspaceId: input.workspaceId,
          conversationId: conv.id,
          event: "external_escalate",
          actor: { type: "system" },
          reason: input.reason,
          patch: conversationPatch,
        },
        tx,
      );
    } catch (error) {
      // A concurrent request already escalated it: idempotent, as before.
      if (
        !(error instanceof HandoffTransitionError) ||
        error.from !== "escalated"
      ) {
        throw error;
      }
      alreadyEscalated = true;
      // Add contact details this request brings, merged against the locked
      // row: only fill an empty escalated_to (keeps an existing address and
      // its ":unsubscribed" marker), never clear anything.
      if (conversationPatch.escalatedTo || conversationPatch.leadCaptured) {
        await tx
          .update(conversation)
          .set({
            ...(conversationPatch.escalatedTo
              ? {
                  escalatedTo: sql`coalesce(${conversation.escalatedTo}, ${conversationPatch.escalatedTo})`,
                }
              : {}),
            ...(conversationPatch.leadCaptured ? { leadCaptured: true } : {}),
          })
          .where(eq(conversation.id, conv.id));
      }
    }

    // The request that escalated stored (and, on push channels, sent) the
    // acknowledgement; a concurrent duplicate must not send it again.
    if (!alreadyEscalated || !isPushChannel(conv.channel)) {
      await storeEscalationNotice(tx, conv, input.workspaceId, statusText);
    }

    await captureHandoffLead(tx, conv, input);

    if (unforwardedAttachments.length > 0) {
      await tx
        .update(messageAttachment)
        .set({ forwardedToChatwootAt: new Date() })
        .where(
          and(
            eq(messageAttachment.workspaceId, input.workspaceId),
            inArray(
              messageAttachment.id,
              unforwardedAttachments.map((a) => a.id),
            ),
          ),
        );
    }
  });

  return {
    conversationId: conv.id,
    status: "escalated" as const,
    handoffStatus: handoff.status,
    onlineAgents,
    externalConversationId: handoff.externalConversationId,
    statusMessage: statusText,
  };
}
