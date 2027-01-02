import { Hono } from "hono";
import { cors } from "hono/cors";
import * as z from "zod";

import { and, desc, eq, inArray, lt, ne, or, sql } from "@workspace/db";
import {
  agent,
  agentWidgetEmbed,
  allowedDomain,
  conversation,
  lead,
  message,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode, NodeEnv } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { env } from "../../env";
import { localize, validate } from "../../middleware";
import { onError } from "../../utils/on-error";
import { assertCountryAllowed } from "../abuse/country";
import { extractClientIpFromContext } from "../abuse/rate-limiter";
import {
  enforceWorkspaceIpRateLimit,
  enforceWorkspaceSessionAndQuotaRateLimits,
  mergeRateLimitHeaders,
} from "../abuse/service";
import { publicBranding, resolveAllowHidePoweredBy } from "../agents/branding";
import { REACHABLE_AGENT_STATUSES } from "../agents/status";
import { isAiOffline } from "../ai/provider";
import { recordAuditEvent } from "../audit/service";
import { resolveWorkspaceEntitlements } from "../billing/entitlements";
import {
  parseIncomingAttachmentPayload,
  uploadConversationAttachment,
} from "../chat/attachments";
import { withFlowStarters } from "../chat/flows";
import {
  findKeyedMessageId,
  findStartedConversation,
  MESSAGE_KEY_PATTERN,
} from "../chat/message-key";
import {
  createVisitorToken,
  evaluateBusinessHours,
  executeConversationEscalation,
  executeGroundedChatTurn,
  requestWaitUntil,
  getEnrichedConversationMessages,
  executeVisitorMessageRetry,
  isUniqueViolation,
  messageFeedbackInputSchema,
  publicIncomingMessageSchema,
  resolveActiveVersion,
  submitMessageFeedback,
  verifyVisitorToken,
} from "../chat/service";
import { isDemoWorkspace } from "../demo/config";
import { assertDemoAgentLive, consumeDemoChatTurn } from "../demo/service";
import { outOfHoursText } from "../escalation/notice";
import { lockChatAfterContact } from "../privacy/contact-links";
import { getVoiceProviders } from "../voice/providers";
import { voiceLanguageOf } from "../voice/service";
import {
  isWebVoiceAvailable,
  MAX_WEB_UTTERANCE_BYTES,
  synthesizeWebReply,
  endWebCall,
  meterWebCallTurn,
  transcribeWebUtterance,
  WEB_CALL_ID_PATTERN,
  WEB_VOICE_AUDIO_TYPE,
  webUtteranceType,
  webVoiceLanguage,
} from "../voice/web";
import { leadCreatedEventData } from "../webhooks/events";
import { enqueueWebhookEvent } from "../webhooks/outbox";
import { matchesAllowedDomain } from "./allowed-origin";
import {
  assertConversationIdentity,
  identityMismatch,
  linkVerifiedIdentity,
  resolveWidgetIdentity,
  widgetIdentityFromHeaders,
  widgetIdentitySchema,
} from "./identity";
import {
  checkPreChatSubmission,
  preChatSubmissionSchema,
  publicPreChatForm,
  savePreChatDetails,
} from "./pre-chat";
import {
  serializePublicAttachment,
  serializePublicConversationRead,
  serializePublicLead,
  serializePublicMessageFeedback,
  serializePublicUnread,
  toPublicChatResponse,
} from "./public-serializers";
import { countUnseenStaffReplies, markStaffRepliesSeen } from "./staff-replies";
import {
  issueVisitorToken,
  shouldRefreshVisitorToken,
  verifyIssuedVisitorToken,
} from "./visitor-token";

import type { WidgetIdentity } from "./identity";
import type { Context } from "hono";

const widgetChatStreamSchema = z
  .object({
    conversationId: z.string().min(1).max(128).optional(),
    /**
     * Retry of a turn whose visitor message is already stored (its
     * `X-Visitor-Message-Id`): answered by id, never stored again.
     */
    retryOfMessageId: z.string().min(1).max(128).optional(),
    /** The browser's random name for this message; a repeat sends it again. */
    messageKey: z.string().regex(MESSAGE_KEY_PATTERN).optional(),
    visitorId: z.string().min(1).max(128).optional(),
    channel: z.enum(["widget", "hosted"]).default("widget"),
    requestHandoff: z.boolean().optional(),
    // Legacy clients may still send the full transcript. History comes from the
    // server-stored conversation, so earlier entries are opaque and discarded;
    // only the final user turn is validated and kept.
    messages: z
      .array(z.unknown())
      .min(1)
      .max(50)
      .transform((msgs, ctx) => {
        const latest = publicIncomingMessageSchema.safeParse(msgs.at(-1));
        if (!latest.success) {
          ctx.addIssue({
            code: "custom",
            path: [msgs.length - 1],
            message:
              "The last message must be a user message within the size limit",
          });
          return z.NEVER;
        }
        return [latest.data];
      }),
    attachmentIds: z.array(z.string().min(1).max(128)).max(3).optional(),
    /** The page's UI language (the locale cookie may be another tab's). */
    locale: z.enum(["ar", "en"]).optional().catch(undefined),
    // Pre-chat form answers: checked when this turn starts a conversation,
    // stored then (or on a later turn if that save failed).
    visitor: preChatSubmissionSchema,
    // Signed website user (#514): verified per turn; bad or missing = anonymous.
    identity: widgetIdentitySchema,
  })
  .refine((body) => !body.retryOfMessageId || !!body.conversationId, {
    path: ["conversationId"],
    message: "A retry needs its conversation",
  });

const widgetEscalateSchema = z.object({
  reason: z
    .enum(["user_request", "frustration_detected", "unsupported_query"])
    .default("user_request"),
  visitorEmail: z.string().email().optional(),
  visitorName: z.string().trim().max(120).optional(),
});

const widgetCsatSchema = z.object({
  rating: z.enum(["up", "down"]),
});

const widgetLeadSchema = z.object({
  email: z.string().trim().email(),
  name: z.string().trim().min(1).max(120).optional(),
  phone: z.string().trim().max(40).optional(),
  company: z.string().trim().max(120).optional(),
  metadata: z
    .record(
      z.string().max(64),
      z.union([z.string().max(500), z.number(), z.boolean(), z.null()]),
    )
    .refine((obj) => Object.keys(obj).length <= 20, "Maximum 20 metadata keys")
    .optional(),
});

function getAppOrigin(): string | null {
  const raw =
    env.URL ??
    (env.NODE_ENV === NodeEnv.PRODUCTION ? undefined : "http://localhost:3000");
  if (!raw) return null;
  try {
    return new URL(raw).origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Throws 403 unless the caller's origin may load this agent's widget.
 * Resolves to the external embedding origin, or null for the app's own
 * origin (hosted page / preview), which is not an embed.
 */
export async function assertWidgetOriginAllowed(
  agentId: string,
  method: string,
  originHeader?: string,
  refererHeader?: string,
): Promise<string | null> {
  const candidate =
    method.toUpperCase() === "POST"
      ? originHeader
      : (originHeader ?? refererHeader);

  if (!candidate) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "widget.origin_not_allowed",
      message: "Origin header is required",
    });
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(candidate);
  } catch {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "widget.origin_not_allowed",
      message: "Origin is not valid",
    });
  }

  if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "widget.origin_not_allowed",
      message: "Origin protocol must be HTTP or HTTPS",
    });
  }

  const appOrigin = getAppOrigin();
  if (appOrigin && parsedUrl.origin.toLowerCase() === appOrigin) {
    return null;
  }

  const domains = await db
    .select({ domain: allowedDomain.domain })
    .from(allowedDomain)
    .where(eq(allowedDomain.agentId, agentId));

  if (domains.length === 0) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "widget.origin_not_allowed",
      message: "No allowed domains configured for external embedding",
    });
  }

  const host = parsedUrl.host.toLowerCase();
  const hostnameWithoutPort =
    parsedUrl.port.length > 0 ? null : parsedUrl.hostname.toLowerCase();

  const allowed = domains.some((entry) =>
    matchesAllowedDomain(entry.domain, host, hostnameWithoutPort),
  );

  if (!allowed) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "widget.origin_not_allowed",
      message: "Origin is not in the agent domain allowlist",
    });
  }

  return parsedUrl.origin.toLowerCase();
}

const EMBED_TOUCH_INTERVAL_MS = 60_000;

/**
 * Upserts where the widget was last embedded (issue #171). Same-origin
 * reloads within a minute skip the write, so page views do not each hit
 * the row.
 */
async function recordWidgetEmbed(agentId: string, origin: string) {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - EMBED_TOUCH_INTERVAL_MS);
  await db
    .insert(agentWidgetEmbed)
    .values({ agentId, origin, lastSeenAt: now })
    .onConflictDoUpdate({
      target: agentWidgetEmbed.agentId,
      set: { origin, lastSeenAt: now },
      setWhere: or(
        ne(agentWidgetEmbed.origin, origin),
        lt(agentWidgetEmbed.lastSeenAt, staleBefore),
      ),
    });
}

async function getReachableAgentOrThrow(agentId: string) {
  const [found] = await db
    .select()
    .from(agent)
    .where(
      and(
        eq(agent.id, agentId),
        inArray(agent.status, REACHABLE_AGENT_STATUSES),
      ),
    )
    .limit(1);

  if (!found) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Agent not found",
    });
  }

  await assertPublicAgentLive(found);
  return found;
}

/** A demo agent (issue #580) answers on no public route once it expired. */
async function assertPublicAgentLive(found: {
  id: string;
  workspaceId: string;
}) {
  if (isDemoWorkspace(found.workspaceId)) await assertDemoAgentLive(found.id);
}

async function requireWidgetConversationAuth(input: {
  foundAgent: typeof agent.$inferSelect;
  conversationId: string;
  visitorToken?: string;
  /** The signed website user (#514); a verified conversation requires it. */
  identity: WidgetIdentity;
}) {
  const [conv] = await db
    .select()
    .from(conversation)
    .where(
      and(
        eq(conversation.id, input.conversationId),
        eq(conversation.agentId, input.foundAgent.id),
        eq(conversation.workspaceId, input.foundAgent.workspaceId),
      ),
    )
    .limit(1);

  if (!conv) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Conversation not found",
    });
  }

  if (conv.channel === "playground") {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "widget.channel_forbidden",
      message: "Internal playground conversations are not public",
    });
  }

  // Expired, tampered, out-of-scope and pre-#47 tokens all fail here; the
  // widget answers a 401 by starting a new conversation.
  const verified = verifyIssuedVisitorToken(
    {
      workspaceId: input.foundAgent.workspaceId,
      agentId: input.foundAgent.id,
      conversationId: conv.id,
    },
    input.visitorToken,
  );
  if (!verified || verified.visitorId !== conv.visitorId) {
    throw new HttpException(HttpStatusCode.UNAUTHORIZED, {
      code: "widget.invalid_visitor_token",
      message: "Invalid or missing visitor session token",
    });
  }
  await assertConversationIdentity({
    workspaceId: input.foundAgent.workspaceId,
    contactId: conv.contactId,
    identity: input.identity,
  });

  return Object.assign(conv, { tokenExp: verified.exp });
}

/**
 * The conversation a repeated first message already started, whose answer
 * never reached the browser. Only for the visitor and the signed-in user it
 * belongs to; anyone else's message starts a new one.
 */
async function resolveRepeatedFirstMessage(input: {
  foundAgent: typeof agent.$inferSelect;
  visitorId: string;
  messageKey: string;
  identity: WidgetIdentity;
}): Promise<{ conversationId?: string; messageKey?: string }> {
  const { foundAgent, visitorId, messageKey, identity } = input;
  const started = await findStartedConversation({
    workspaceId: foundAgent.workspaceId,
    agentId: foundAgent.id,
    visitorId,
    messageKey,
  });
  if (!started) return { messageKey };
  try {
    await assertConversationIdentity({
      workspaceId: foundAgent.workspaceId,
      contactId: started.contactId,
      identity,
    });
  } catch (error) {
    if (error instanceof HttpException) return {};
    throw error;
  }
  return { conversationId: started.id, messageKey };
}

/**
 * A repeat that gets no answer now (409: it is being answered, or others
 * were written since) still names its conversation, so a browser that never
 * learnt it can read the answer there.
 */
function withConversationHeaders(
  error: unknown,
  headers: Record<string, string>,
): unknown {
  return error instanceof HttpException &&
    error.status === HttpStatusCode.CONFLICT
    ? new HttpException(error.status, {
        code: error.code,
        message: error.message,
        headers: { ...error.headers, ...headers },
      })
    : error;
}

/** The conversation a visitor may read: its agent, origin, token and identity. */
async function authorizeConversationRead(c: Context) {
  const found = await getReachableAgentOrThrow(c.req.param("agentId") ?? "");
  await assertWidgetOriginAllowed(
    found.id,
    c.req.method,
    c.req.header("origin"),
    c.req.header("referer"),
  );
  const conv = await requireWidgetConversationAuth({
    foundAgent: found,
    conversationId: c.req.param("conversationId") ?? "",
    visitorToken: c.req.header("x-visitor-token"),
    identity: widgetIdentityFromHeaders(c.req.raw.headers),
  });
  return { found, conv };
}

/**
 * The chat service still stamps its internal token on the stream response;
 * swap it for an expiring one so only issued tokens ever reach a visitor.
 */
function reissueVisitorTokenHeader(
  response: Response,
  found: typeof agent.$inferSelect,
) {
  const conversationId = response.headers.get("X-Conversation-Id");
  const internal = response.headers.get("X-Visitor-Token") ?? undefined;
  response.headers.delete("X-Visitor-Token");
  if (!conversationId) return;
  const visitorId = verifyVisitorToken(found.id, conversationId, internal);
  if (!visitorId) return;
  response.headers.set(
    "X-Visitor-Token",
    issueVisitorToken(
      {
        workspaceId: found.workspaceId,
        agentId: found.id,
        conversationId,
      },
      visitorId,
    ),
  );
}

/** The agent's country rule (issue #515), before any limit, store or model work. */
function assertWidgetCountryAllowed(
  found: typeof agent.$inferSelect,
  headers: Headers,
) {
  assertCountryAllowed({
    access: found.countryAccess,
    headers,
    workspaceId: found.workspaceId,
    agentId: found.id,
  });
}

async function guardAuthenticatedWidgetAction(input: {
  agentId: string;
  conversationId: string;
  method: string;
  originHeader?: string;
  refererHeader?: string;
  visitorToken?: string;
  clientIp: string | null;
  headers: Headers;
}) {
  const found = await getReachableAgentOrThrow(input.agentId);

  await assertWidgetOriginAllowed(
    found.id,
    input.method,
    input.originHeader,
    input.refererHeader,
  );
  assertWidgetCountryAllowed(found, input.headers);

  const ipHeaders = await enforceWorkspaceIpRateLimit({
    workspaceId: found.workspaceId,
    clientIp: input.clientIp,
  });

  const conv = await requireWidgetConversationAuth({
    foundAgent: found,
    conversationId: input.conversationId,
    visitorToken: input.visitorToken,
    identity: widgetIdentityFromHeaders(input.headers),
  });

  const sessionHeaders = await enforceWorkspaceSessionAndQuotaRateLimits({
    workspaceId: found.workspaceId,
    sessionKey: `visitor:${conv.visitorId}`,
  });

  return {
    found,
    conv,
    rateLimitHeaders: mergeRateLimitHeaders(ipHeaders, sessionHeaders),
  };
}

/** Open or closed now; the built-in closed text is in the reader's language. */
async function publicBusinessHours(
  found: typeof agent.$inferSelect,
  locale: string,
) {
  const status = evaluateBusinessHours(found.businessHours);
  return status.isOpen || found.businessHours?.outOfHoursMessage?.trim()
    ? status
    : // The words of the reply, so a chat that has it can hide the line.
      { ...status, outOfHoursMessage: await outOfHoursText(locale) };
}

/** The hosted page opens in the agent's language when it has one. */
const hostedLocale = (
  found: typeof agent.$inferSelect,
  c: { var: { locale: string } },
) => found.branding?.language ?? c.var.locale;

/** `locale`: the language of the page or widget that shows the agent. */
async function serializePublicAgent(
  found: typeof agent.$inferSelect,
  locale: string,
) {
  const [allowHidePoweredBy, activeVersion, voice, businessHoursStatus] =
    await Promise.all([
      resolveAllowHidePoweredBy(
        async () =>
          (await resolveWorkspaceEntitlements(found.workspaceId)).limits
            .allowHidePoweredBy,
      ),
      resolveActiveVersion(found),
      // Demo bots (#580) take no calls: speech is paid per use. Nobody
      // answers a call to a paused agent.
      isDemoWorkspace(found.workspaceId) || found.status !== "active"
        ? false
        : isWebVoiceAvailable(found.workspaceId),
      publicBusinessHours(found, locale),
    ]);
  return {
    id: found.id,
    name: found.name,
    slug: found.slug,
    description: found.description,
    visionEnabled: found.visionEnabled,
    // No primaryColor fallback: clients use their own default (the widget's
    // is the Baynun indigo token). The badge follows the plan, not just the
    // saved value.
    branding: publicBranding(found.branding, allowHidePoweredBy),
    // Flow starter buttons (issue #494) lead: a tap starts that flow.
    suggestedPrompts: withFlowStarters(
      found.suggestedPrompts ?? [],
      activeVersion?.flows ?? [],
    ),
    // Only the enabled fields (null when the form is off).
    preChatForm: publicPreChatForm(found.preChatForm),
    businessHoursStatus,
    // Web call button (issue #527): off until speech providers exist (#481).
    voice,
  };
}

/**
 * The deployment's speech providers for a widget call, or a 503. Plan
 * minutes are checked per call by `meterWebCallTurn` (#755): a live call
 * keeps its own reservation even when the plan has none left to give.
 */
function requireWebVoice(found: typeof agent.$inferSelect) {
  const providers = getVoiceProviders();
  if (
    !providers ||
    isDemoWorkspace(found.workspaceId) ||
    found.status !== "active"
  ) {
    throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
      code: "voice.unavailable",
      message: "Voice calls are not available for this agent",
    });
  }
  return providers;
}

const audioTooLarge = () =>
  new HttpException(HttpStatusCode.PAYLOAD_TOO_LARGE, {
    code: "voice.audio_too_large",
    message: "The recording is too long",
  });

/** The widget's call id from the query (`callId`), or a 400. */
function requireCallId(value: string | undefined): string {
  if (!value || !WEB_CALL_ID_PATTERN.test(value)) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "voice.invalid_call",
      message: "A call id is required",
    });
  }
  return value;
}

/** One recorded utterance from the request body, size-checked. */
async function readUtterance(request: Request): Promise<Uint8Array> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_WEB_UTTERANCE_BYTES) throw audioTooLarge();
  const audio = new Uint8Array(await request.arrayBuffer());
  if (audio.byteLength > MAX_WEB_UTTERANCE_BYTES) throw audioTooLarge();
  if (audio.byteLength === 0) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "voice.audio_empty",
      message: "Nothing was recorded",
    });
  }
  return audio;
}

/**
 * Public customer-facing surface: intentionally NOT behind the verified-user
 * gate. Visitors are protected by signed visitor tokens, domain allowlists,
 * rate limits and spend caps.
 */
export const widgetRouter = new Hono()
  .use(
    cors({
      origin: "*",
      allowHeaders: [
        "Content-Type",
        "Last-Event-ID",
        "X-Visitor-Token",
        // Signed website user (#514).
        "X-Widget-User-Id",
        "X-Widget-User-Signature",
      ],
      exposeHeaders: [
        "X-Conversation-Id",
        "X-Visitor-Token",
        "X-Visitor-Message-Id",
        "X-Escalated",
        "X-Refusal",
        "X-Out-Of-Hours",
        "X-Quota-Exceeded",
        "X-Retrieved-Chunks",
        "Retry-After",
        "X-RateLimit-Scope",
        "X-RateLimit-Limit",
        "X-RateLimit-Remaining",
        "X-RateLimit-Reset",
        "X-Spend-Cap-Exceeded",
        "X-Pre-Chat-Stored",
        "X-Identity-Verified",
      ],
      maxAge: 3600,
      credentials: false,
    }),
  )
  .use(localize)
  .onError(onError)
  .get("/by-slug/:slug", async (c) => {
    const slug = c.req.param("slug") ?? "";
    const workspaceSlug = c.req.query("workspace")?.trim();

    // Agent slugs are unique per workspace only, so a bare slug never
    // resolves: one tenant must not be able to take over another's link (#47).
    const [match] = workspaceSlug
      ? await db
          .select({ found: agent })
          .from(agent)
          .innerJoin(organization, eq(organization.id, agent.workspaceId))
          .where(
            and(
              eq(agent.slug, slug),
              eq(organization.slug, workspaceSlug),
              inArray(agent.status, REACHABLE_AGENT_STATUSES),
            ),
          )
          .limit(1)
      : [];

    const found = match?.found;
    if (!found) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "error.not_found",
        message: "Agent not found",
      });
    }
    await assertPublicAgentLive(found);

    return c.json({
      agent: await serializePublicAgent(found, hostedLocale(found, c)),
    });
  })
  .get("/by-workspace/:workspaceSlug/:agentSlug", async (c) => {
    const workspaceSlug = c.req.param("workspaceSlug") ?? "";
    const agentSlug = c.req.param("agentSlug") ?? "";

    const [match] = await db
      .select({ found: agent, workspaceName: organization.name })
      .from(agent)
      .innerJoin(organization, eq(organization.id, agent.workspaceId))
      .where(
        and(
          eq(organization.slug, workspaceSlug),
          eq(agent.slug, agentSlug),
          inArray(agent.status, REACHABLE_AGENT_STATUSES),
        ),
      )
      .limit(1);

    if (!match) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "error.not_found",
        message: "Agent not found",
      });
    }
    await assertPublicAgentLive(match.found);

    // The business, by the name its help center shows. A demo bot (#580) lives
    // in Baynun's own workspace, whose name means nothing to the shop.
    const workspaceName = isDemoWorkspace(match.found.workspaceId)
      ? undefined
      : match.workspaceName;
    return c.json({
      agent: {
        ...(await serializePublicAgent(
          match.found,
          hostedLocale(match.found, c),
        )),
        workspaceName,
      },
    });
  })
  .get("/:agentId/config", async (c) => {
    const agentId = c.req.param("agentId") ?? "";
    const found = await getReachableAgentOrThrow(agentId);

    const embedOrigin = await assertWidgetOriginAllowed(
      found.id,
      c.req.method,
      c.req.header("origin"),
      c.req.header("referer"),
    );
    if (embedOrigin) await recordWidgetEmbed(found.id, embedOrigin);

    // The load-test probe reads it here, so it never spends a chat turn.
    if (isAiOffline()) c.header("X-Ai-Offline", "true");
    return c.json({ agent: await serializePublicAgent(found, c.var.locale) });
  })
  // A closed widget's poll (#1025): how many staff replies wait. No message
  // text, nothing marked as seen, and the visitor token is not renewed.
  .get("/:agentId/conversations/:conversationId/unread", async (c) => {
    const { conv } = await authorizeConversationRead(c);
    return c.json(
      serializePublicUnread({
        status: conv.status,
        unread: await countUnseenStaffReplies(conv.id),
      }),
    );
  })
  .get("/:agentId/conversations/:conversationId/messages", async (c) => {
    const { found, conv } = await authorizeConversationRead(c);

    if (shouldRefreshVisitorToken(conv.tokenExp)) {
      c.header(
        "X-Visitor-Token",
        issueVisitorToken(
          {
            workspaceId: found.workspaceId,
            agentId: found.id,
            conversationId: conv.id,
          },
          conv.visitorId,
        ),
      );
    }

    const afterMessageId =
      c.req.query("afterMessageId") ?? c.req.header("last-event-id");

    const messages = await getEnrichedConversationMessages({
      conversationId: conv.id,
      workspaceId: found.workspaceId,
      afterMessageId: afterMessageId ?? undefined,
    });

    // The visitor has these on screen, unless the chat says it is hidden
    // (`seen=0`): the inbox shows staff which replies were seen (#1025).
    const seenThrough = messages.at(-1)?.id ?? afterMessageId;
    if (seenThrough && c.req.query("seen") !== "0") {
      await markStaffRepliesSeen(conv.id, seenThrough);
    }

    // Allowlisted fields only: no staff ids, token counts or raw metadata.
    return c.json(
      serializePublicConversationRead({
        conversation: conv,
        messages,
        followUpSuggestions: found.followUpSuggestions,
      }),
    );
  })
  .post(
    "/:agentId/chat/stream",
    validate("json", widgetChatStreamSchema),
    async (c) => {
      const agentId = c.req.param("agentId") ?? "";
      const body = c.req.valid("json");
      const found = await getReachableAgentOrThrow(agentId);

      await assertWidgetOriginAllowed(
        found.id,
        c.req.method,
        c.req.header("origin"),
        c.req.header("referer"),
      );
      assertWidgetCountryAllowed(found, c.req.raw.headers);

      const clientIp = extractClientIpFromContext(c);
      // A demo bot (#580): refused once expired, capped per bot, per IP and
      // in total, and its first chat recorded for the funnel.
      if (isDemoWorkspace(found.workspaceId)) {
        await consumeDemoChatTurn({ agentId: found.id, clientIp });
      }
      let visitorToken = c.req.header("x-visitor-token");
      const ipHeaders = await enforceWorkspaceIpRateLimit({
        workspaceId: found.workspaceId,
        clientIp,
      });

      let verifiedSessionKey: string | null = clientIp
        ? `anon:${clientIp}`
        : null;
      // Signed website user (#514): body, or headers for older snippets.
      const identity =
        body.identity ?? widgetIdentityFromHeaders(c.req.raw.headers);
      // Also set for a repeated first message that does not know it.
      let conversationId = body.conversationId;
      let visitorId = body.visitorId ?? "";
      let messageKey = body.messageKey;
      if (conversationId) {
        const conv = await requireWidgetConversationAuth({
          foundAgent: found,
          conversationId,
          visitorToken,
          identity,
        });
        visitorId = conv.visitorId;
        verifiedSessionKey = `visitor:${visitorId}`;
        // The chat service checks its own internal token: hand it one only
        // after the visitor's issued token passed above.
        visitorToken = createVisitorToken(found.id, conv.id, visitorId);
      } else if (messageKey && visitorId) {
        ({ conversationId, messageKey } = await resolveRepeatedFirstMessage({
          foundAgent: found,
          visitorId,
          messageKey,
          identity,
        }));
        if (conversationId) {
          verifiedSessionKey = `visitor:${visitorId}`;
          visitorToken = createVisitorToken(
            found.id,
            conversationId,
            visitorId,
          );
        }
      }

      // A conversation verified as another user was refused above; bind this
      // one before the turn (under the row lock, so an overlapping turn of a
      // different user is refused too) so details it captures land here.
      const verifiedUserId = await resolveWidgetIdentity(
        found.workspaceId,
        identity,
      );
      let isIdentityLinked = false;
      if (conversationId && verifiedUserId) {
        const link = await linkVerifiedIdentity({
          workspaceId: found.workspaceId,
          agentId: found.id,
          conversationId,
          externalId: verifiedUserId,
        });
        if (link === "conflict") throw identityMismatch();
        isIdentityLinked = link === "linked";
      }

      const sessionHeaders = await enforceWorkspaceSessionAndQuotaRateLimits({
        workspaceId: found.workspaceId,
        sessionKey: verifiedSessionKey,
      });
      const rateLimitHeaders = mergeRateLimitHeaders(ipHeaders, sessionHeaders);
      // Pre-chat answers, checked against the owner's current form. A new
      // conversation with a problem: 422 before anything is stored, carrying
      // the current form so the client shows exactly that. A later turn (a
      // retry for a save that failed) is never refused; problems store nothing.
      const check = checkPreChatSubmission(found.preChatForm, body.visitor);
      const hasErrors = Object.keys(check.errors).length > 0;
      if (hasErrors && !conversationId) {
        return c.json(
          {
            code: "widget.prechat_invalid",
            message: "The pre-chat form needs attention",
            form: check.form,
            errors: check.errors,
          },
          422,
        );
      }
      const preChat = hasErrors ? null : check.details;

      let visitorMessageId: string | undefined;
      const turn = {
        foundAgent: found,
        workspaceId: found.workspaceId,
        visitorId,
        visitorToken,
        requireVisitorToken: true,
        requestHandoff: body.requestHandoff,
        channel: body.channel,
        abortSignal: c.req.raw.signal,
        waitUntil: requestWaitUntil(c),
        locale: body.locale ?? c.var.locale,
        onVisitorMessageStored: (id: string) => {
          visitorMessageId = id;
        },
      };
      const retryStored = (input: {
        conversationId: string;
        visitorToken: string | undefined;
        retryOfMessageId: string;
      }) =>
        executeVisitorMessageRetry({ ...turn, ...input }).catch(
          (error: unknown) => {
            throw messageKey && input.visitorToken
              ? withConversationHeaders(error, {
                  "X-Conversation-Id": input.conversationId,
                  "X-Visitor-Token": issueVisitorToken(
                    {
                      workspaceId: found.workspaceId,
                      agentId: found.id,
                      conversationId: input.conversationId,
                    },
                    visitorId,
                  ),
                  "X-Visitor-Message-Id": input.retryOfMessageId,
                })
              : error;
          },
        );
      const runTurn = async (): Promise<Response> => {
        const retryOfMessageId =
          body.retryOfMessageId ??
          (conversationId && messageKey
            ? await findKeyedMessageId(found.id, conversationId, messageKey)
            : undefined);
        if (retryOfMessageId && conversationId) {
          return retryStored({
            conversationId,
            visitorToken,
            retryOfMessageId,
          });
        }
        try {
          return await executeGroundedChatTurn({
            ...turn,
            messageKey,
            conversationId,
            attachmentIds: body.attachmentIds,
            messages: body.messages,
            // A new conversation is linked before its first prompt, so a
            // returning verified user's memory is read (issue #603).
            beforeMemoryLoad:
              verifiedUserId && !conversationId
                ? async (newConversationId) => {
                    isIdentityLinked =
                      (await linkVerifiedIdentity({
                        workspaceId: found.workspaceId,
                        agentId: found.id,
                        conversationId: newConversationId,
                        externalId: verifiedUserId,
                      })) === "linked";
                  }
                : undefined,
          });
        } catch (error) {
          if (!messageKey || !isUniqueViolation(error)) throw error;
          // The same message arrived twice at once and the other one was
          // stored first: this one gets its answer.
          conversationId ??= (
            await resolveRepeatedFirstMessage({
              foundAgent: found,
              visitorId,
              messageKey,
              identity,
            })
          ).conversationId;
          const storedId =
            conversationId &&
            (await findKeyedMessageId(found.id, conversationId, messageKey));
          if (!conversationId || !storedId) throw error;
          return retryStored({
            conversationId,
            visitorToken: createVisitorToken(
              found.id,
              conversationId,
              visitorId,
            ),
            retryOfMessageId: storedId,
          });
        }
      };
      const turnResponse = await runTurn();
      // Text parts only: reasoning, tool and metadata parts stay server-side.
      const response = toPublicChatResponse(turnResponse);

      for (const [header, value] of Object.entries(rateLimitHeaders)) {
        response.headers.set(header, value);
      }
      // Lets the staging load test prove no turn reaches a paid model.
      if (isAiOffline()) response.headers.set("X-Ai-Offline", "true");
      reissueVisitorTokenHeader(response, found);
      const turnConversationId = response.headers.get("X-Conversation-Id");
      // A new conversation exists only now; before the pre-chat save, so its
      // details fill the verified contact.
      if (verifiedUserId && turnConversationId && !conversationId) {
        isIdentityLinked =
          (await linkVerifiedIdentity({
            workspaceId: found.workspaceId,
            agentId: found.id,
            conversationId: turnConversationId,
            externalId: verifiedUserId,
          })) === "linked";
      }
      if (isIdentityLinked) response.headers.set("X-Identity-Verified", "true");
      if (preChat && turnConversationId) {
        const stored = await savePreChatDetails({
          workspaceId: found.workspaceId,
          agentId: found.id,
          conversationId: turnConversationId,
          details: preChat,
          onlyIfNoLead: !!conversationId,
        });
        // Clients stop sending their answers once this is set.
        if (stored) response.headers.set("X-Pre-Chat-Stored", "true");
      }
      // Lets the widget tell whether this exact turn was stored and answered
      // when the stream breaks (no text matching across tabs).
      if (visitorMessageId) {
        response.headers.set("X-Visitor-Message-Id", visitorMessageId);
      }

      return response;
    },
  )
  // Web call (issue #527): one recorded utterance → its words. The widget
  // sends them as a normal chat turn, so calls get the same agent, knowledge,
  // tools and limits as typed messages.
  .post("/:agentId/voice/transcribe", async (c) => {
    const conversationId = c.req.query("conversationId");
    const clientIp = extractClientIpFromContext(c);
    let found: typeof agent.$inferSelect;
    let rateLimitHeaders: Record<string, string>;
    if (conversationId) {
      ({ found, rateLimitHeaders } = await guardAuthenticatedWidgetAction({
        agentId: c.req.param("agentId") ?? "",
        conversationId,
        method: c.req.method,
        originHeader: c.req.header("origin"),
        refererHeader: c.req.header("referer"),
        visitorToken: c.req.header("x-visitor-token") ?? undefined,
        clientIp,
        headers: c.req.raw.headers,
      }));
    } else {
      // Before the first turn there is no conversation: limits per IP.
      found = await getReachableAgentOrThrow(c.req.param("agentId") ?? "");
      await assertWidgetOriginAllowed(
        found.id,
        c.req.method,
        c.req.header("origin"),
        c.req.header("referer"),
      );
      assertWidgetCountryAllowed(found, c.req.raw.headers);
      rateLimitHeaders = mergeRateLimitHeaders(
        await enforceWorkspaceIpRateLimit({
          workspaceId: found.workspaceId,
          clientIp,
        }),
        await enforceWorkspaceSessionAndQuotaRateLimits({
          workspaceId: found.workspaceId,
          sessionKey: clientIp ? `anon:${clientIp}` : null,
        }),
      );
    }
    const callId = requireCallId(c.req.query("callId"));
    const providers = requireWebVoice(found);
    const mimeType = webUtteranceType(c.req.header("content-type"));
    if (!mimeType) {
      throw new HttpException(HttpStatusCode.UNSUPPORTED_MEDIA_TYPE, {
        code: "voice.audio_unsupported",
        message: "Record as WebM, Ogg or MP4 audio",
      });
    }
    const audio = await readUtterance(c.req.raw);
    // Plan minutes (#755): metered before any paid speech work.
    await meterWebCallTurn({
      workspaceId: found.workspaceId,
      callId,
      conversationId: conversationId ?? null,
      clientIp,
    });
    const text = await transcribeWebUtterance(providers, audio, {
      language: webVoiceLanguage(c.req.query("lang"), voiceLanguageOf(found)),
      mimeType,
      signal: c.req.raw.signal,
    });
    for (const [header, value] of Object.entries(rateLimitHeaders)) {
      c.header(header, value);
    }
    return c.json({ text });
  })
  // Web call: the stored reply `messageId`, spoken. Only the conversation's
  // own agent or teammate replies are read, never arbitrary text.
  .post(
    "/:agentId/conversations/:conversationId/messages/:messageId/speech",
    async (c) => {
      const { found, conv, rateLimitHeaders } =
        await guardAuthenticatedWidgetAction({
          agentId: c.req.param("agentId") ?? "",
          conversationId: c.req.param("conversationId") ?? "",
          method: c.req.method,
          originHeader: c.req.header("origin"),
          refererHeader: c.req.header("referer"),
          visitorToken: c.req.header("x-visitor-token") ?? undefined,
          clientIp: extractClientIpFromContext(c),
          headers: c.req.raw.headers,
        });
      const callId = requireCallId(c.req.query("callId"));
      const providers = requireWebVoice(found);
      const [reply] = await db
        .select({ content: message.content })
        .from(message)
        .where(
          and(
            eq(message.id, c.req.param("messageId") ?? ""),
            eq(message.conversationId, conv.id),
            or(
              eq(message.senderType, "agent"),
              eq(message.senderType, "human"),
            ),
          ),
        )
        .limit(1);
      if (!reply) {
        throw new HttpException(HttpStatusCode.NOT_FOUND, {
          code: "error.not_found",
          message: "Reply not found",
        });
      }
      await meterWebCallTurn({
        workspaceId: found.workspaceId,
        callId,
        conversationId: conv.id,
        clientIp: extractClientIpFromContext(c),
      });
      const audio = synthesizeWebReply(providers, reply.content, {
        language: webVoiceLanguage(c.req.query("lang"), voiceLanguageOf(found)),
        signal: c.req.raw.signal,
      });
      for (const [header, value] of Object.entries(rateLimitHeaders)) {
        c.header(header, value);
      }
      if (!audio) return c.body(null, 204);
      return c.body(audio, 200, {
        "Content-Type": WEB_VOICE_AUDIO_TYPE,
        "Cache-Control": "no-store",
      });
    },
  )
  // Hang-up (#755): bills the call to now. Sent as a beacon on hang-up or
  // page exit, so no token: the random call id is the capability.
  .post("/:agentId/voice/calls/:callId/end", async (c) => {
    const found = await getReachableAgentOrThrow(c.req.param("agentId") ?? "");
    await assertWidgetOriginAllowed(
      found.id,
      c.req.method,
      c.req.header("origin"),
      c.req.header("referer"),
    );
    await enforceWorkspaceIpRateLimit({
      workspaceId: found.workspaceId,
      clientIp: extractClientIpFromContext(c),
    });
    const callId = requireCallId(c.req.param("callId"));
    const ended = await endWebCall(found.workspaceId, callId);
    return c.json({ ended });
  })
  .post("/:agentId/conversations/:conversationId/attachments", async (c) => {
    const { found, conv, rateLimitHeaders } =
      await guardAuthenticatedWidgetAction({
        agentId: c.req.param("agentId") ?? "",
        conversationId: c.req.param("conversationId") ?? "",
        method: c.req.method,
        originHeader: c.req.header("origin"),
        refererHeader: c.req.header("referer"),
        visitorToken: c.req.header("x-visitor-token") ?? undefined,
        clientIp: extractClientIpFromContext(c),
        headers: c.req.raw.headers,
      });

    // Demo bots (#580) take no files: nothing to keep from strangers.
    if (isDemoWorkspace(found.workspaceId)) {
      throw new HttpException(HttpStatusCode.FORBIDDEN, {
        code: "demo.attachments_disabled",
        message: "Demo bots do not accept attachments",
      });
    }
    const payload = await parseIncomingAttachmentPayload(c);
    const result = await uploadConversationAttachment({
      workspaceId: found.workspaceId,
      agentId: found.id,
      conversationId: conv.id,
      conversationStatus: conv.status,
      filename: payload.filename,
      claimedContentType: payload.claimedContentType,
      buffer: payload.buffer,
      visionEnabled: found.visionEnabled,
      actorType: "system",
    });

    for (const [header, value] of Object.entries(rateLimitHeaders)) {
      c.header(header, value);
    }

    return c.json(
      { attachment: serializePublicAttachment(result.attachment) },
      201,
    );
  })
  .post(
    "/:agentId/conversations/:conversationId/escalate",
    validate("json", widgetEscalateSchema),
    async (c) => {
      const body = c.req.valid("json");
      const { found, conv, rateLimitHeaders } =
        await guardAuthenticatedWidgetAction({
          agentId: c.req.param("agentId") ?? "",
          conversationId: c.req.param("conversationId") ?? "",
          method: c.req.method,
          originHeader: c.req.header("origin"),
          refererHeader: c.req.header("referer"),
          visitorToken: c.req.header("x-visitor-token") ?? undefined,
          clientIp: extractClientIpFromContext(c),
          headers: c.req.raw.headers,
        });

      let availableAgentsOverride: number | undefined;
      if (env.NODE_ENV !== NodeEnv.PRODUCTION) {
        const rawOverride = c.req.header("x-test-available-agents");
        if (rawOverride !== undefined && /^\d+$/.test(rawOverride)) {
          availableAgentsOverride = Number.parseInt(rawOverride, 10);
        }
      }

      const result = await executeConversationEscalation({
        workspaceId: found.workspaceId,
        agentId: found.id,
        conversationId: conv.id,
        reason: body.reason,
        visitorEmail: body.visitorEmail,
        visitorName: body.visitorName,
        availableAgentsOverride,
        locale: c.var.locale,
      });

      for (const [header, value] of Object.entries(rateLimitHeaders)) {
        c.header(header, value);
      }

      return c.json(result, 200);
    },
  )
  .post(
    "/:agentId/conversations/:conversationId/leads",
    validate("json", widgetLeadSchema),
    async (c) => {
      const body = c.req.valid("json");
      const { found, conv, rateLimitHeaders } =
        await guardAuthenticatedWidgetAction({
          agentId: c.req.param("agentId") ?? "",
          conversationId: c.req.param("conversationId") ?? "",
          method: c.req.method,
          originHeader: c.req.header("origin"),
          refererHeader: c.req.header("referer"),
          visitorToken: c.req.header("x-visitor-token") ?? undefined,
          clientIp: extractClientIpFromContext(c),
          headers: c.req.raw.headers,
        });

      if (conv.status === "closed") {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "chat.conversation_closed",
          message: "Conversation is closed",
        });
      }

      const normalizedEmail = body.email.toLowerCase();

      const { savedLead, isUpdate } = await db.transaction(async (tx) => {
        // Same lock as the chat turn's lead capture: serialises the two
        // writers so a conversation never gets two leads for one visitor.
        const chat = await lockChatAfterContact(tx, {
          workspaceId: found.workspaceId,
          conversationId: conv.id,
        });
        if (!chat) {
          throw new HttpException(HttpStatusCode.NOT_FOUND, {
            code: "error.not_found",
            message: "Conversation not found",
          });
        }
        // The chat's contact, when it has one, shows this lead's details.
        const { contactId } = chat;
        const [existingLead] = await tx
          .select()
          .from(lead)
          .where(
            and(
              eq(lead.workspaceId, found.workspaceId),
              eq(lead.conversationId, conv.id),
            ),
          )
          // One lead per conversation, shared with chat capture: prefer the
          // row with this email, else the newest.
          .orderBy(
            sql`${lead.email} = ${normalizedEmail} desc nulls last`,
            desc(lead.createdAt),
          )
          .limit(1)
          .for("update");

        if (existingLead) {
          const [updated] = await tx
            .update(lead)
            .set({
              email: normalizedEmail,
              name: body.name ?? existingLead.name,
              phone: body.phone ?? existingLead.phone,
              company: body.company ?? existingLead.company,
              metadata: body.metadata ?? existingLead.metadata,
              contactId: existingLead.contactId ?? contactId,
            })
            .where(eq(lead.id, existingLead.id))
            .returning();
          return { savedLead: updated, isUpdate: true };
        }

        const [inserted] = await tx
          .insert(lead)
          .values({
            workspaceId: found.workspaceId,
            agentId: found.id,
            conversationId: conv.id,
            contactId,
            visitorId: conv.visitorId,
            email: normalizedEmail,
            name: body.name,
            phone: body.phone,
            company: body.company,
            metadata: body.metadata,
          })
          .returning();

        await tx
          .update(conversation)
          .set({ leadCaptured: true })
          .where(eq(conversation.id, conv.id));

        if (inserted) {
          await recordAuditEvent(
            {
              workspaceId: found.workspaceId,
              actorType: "system",
              action: "lead.captured",
              resourceType: "lead",
              resourceId: inserted.id,
              // No IP address or browser: they are the visitor's, and the
              // audit log outlives a contact erase (#1027).
              diff: {
                conversationId: conv.id,
                hasCompany: Boolean(body.company),
              },
            },
            tx,
          );
          await enqueueWebhookEvent(tx, {
            workspaceId: found.workspaceId,
            type: "lead.created",
            data: { ...leadCreatedEventData(inserted) },
          });
        }

        return { savedLead: inserted, isUpdate: false };
      });

      for (const [header, value] of Object.entries(rateLimitHeaders)) {
        c.header(header, value);
      }

      if (!savedLead) {
        throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
          code: "error.general",
          message: "Lead was not saved",
        });
      }

      return c.json(
        { lead: serializePublicLead(savedLead) },
        isUpdate ? 200 : 201,
      );
    },
  )
  .post(
    "/:agentId/conversations/:conversationId/csat",
    validate("json", widgetCsatSchema),
    async (c) => {
      const body = c.req.valid("json");
      const { found, conv, rateLimitHeaders } =
        await guardAuthenticatedWidgetAction({
          agentId: c.req.param("agentId") ?? "",
          conversationId: c.req.param("conversationId") ?? "",
          method: c.req.method,
          originHeader: c.req.header("origin"),
          refererHeader: c.req.header("referer"),
          visitorToken: c.req.header("x-visitor-token") ?? undefined,
          clientIp: extractClientIpFromContext(c),
          headers: c.req.raw.headers,
        });

      // Only a resolved conversation is rated. One statement, so a visitor
      // message reopening it meanwhile makes this a 409, never a stray rating.
      const [rated] = await db
        .update(conversation)
        .set({ csatRating: body.rating, csatAt: sql`now()` })
        .where(
          and(
            eq(conversation.id, conv.id),
            eq(conversation.workspaceId, found.workspaceId),
            eq(conversation.agentId, found.id),
            eq(conversation.status, "closed"),
          ),
        )
        .returning({ csat: conversation.csatRating });

      for (const [header, value] of Object.entries(rateLimitHeaders)) {
        c.header(header, value);
      }

      if (!rated) {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "chat.conversation_not_resolved",
          message: "Only a resolved conversation can be rated",
        });
      }

      return c.json({ csat: rated.csat }, 200);
    },
  )
  .post(
    "/:agentId/conversations/:conversationId/messages/:messageId/feedback",
    validate("json", messageFeedbackInputSchema),
    async (c) => {
      const messageId = c.req.param("messageId") ?? "";
      const body = c.req.valid("json");
      const { found, conv, rateLimitHeaders } =
        await guardAuthenticatedWidgetAction({
          agentId: c.req.param("agentId") ?? "",
          conversationId: c.req.param("conversationId") ?? "",
          method: c.req.method,
          originHeader: c.req.header("origin"),
          refererHeader: c.req.header("referer"),
          visitorToken: c.req.header("x-visitor-token") ?? undefined,
          clientIp: extractClientIpFromContext(c),
          headers: c.req.raw.headers,
        });

      const saved = await submitMessageFeedback({
        workspaceId: found.workspaceId,
        agentId: found.id,
        conversationId: conv.id,
        messageId,
        rating: body.rating,
        comment: body.comment,
      });

      for (const [header, value] of Object.entries(rateLimitHeaders)) {
        c.header(header, value);
      }

      if (!saved) {
        throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
          code: "error.general",
          message: "Feedback was not saved",
        });
      }

      return c.json({ feedback: serializePublicMessageFeedback(saved) }, 200);
    },
  );
