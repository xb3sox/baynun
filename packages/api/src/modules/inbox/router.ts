import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import * as z from "zod";

import { MemberRole } from "@workspace/auth";
import {
  conversationChannelEnum,
  conversationHandlingModeEnum,
  conversationPriorityEnum,
  conversationStatusEnum,
} from "@workspace/db/schema";

import {
  enforceAuth,
  enforceMembership,
  enforceVerifiedUserOnWrites,
  validate,
} from "../../middleware";
import { extractRequestAuditMeta } from "../audit/service";
import {
  MAX_TELEGRAM_BUTTON_CHARS,
  MAX_TELEGRAM_BUTTONS,
} from "../channels/telegram/outbound";
import { MAX_TELEGRAM_CAPTION_CHARS } from "../channels/telegram/parse";
import { templateParameterSchema } from "../whatsapp/templates";
import { applyBulkAction, BULK_MAX_CONVERSATIONS } from "./bulk";
import { replyCollisionShape } from "./collision";
import {
  announcePresence,
  PRESENCE_STATES,
  subscribePresence,
} from "./presence";
import {
  addConversationLabel,
  addInternalNote,
  applyHandoffAction,
  assignConversation,
  createCannedResponse,
  createLabel,
  deleteCannedResponse,
  deleteLabel,
  exportConversation,
  getConversation,
  getInboxTeams,
  getQueueCounts,
  listConversationMessages,
  listCannedResponses,
  listConversations,
  listLabels,
  listNotifications,
  markConversationRead,
  markNotificationsRead,
  pushChannelReply,
  removeConversationLabel,
  retryMessageSend,
  sendStaffReply,
  sendTemplateMessage,
  setAgentDefaultTeam,
  setConversationTeam,
  setInboxAvailability,
  setMemberCapacity,
  updateCannedResponse,
  updateConversationFlags,
  updateLabel,
} from "./service";
import {
  createChildTicket,
  createCustomStatus,
  deleteCustomStatus,
  listCustomStatuses,
  listMergeCandidates,
  mergeConversations,
  setConversationCustomStatus,
  updateCustomStatus,
} from "./tickets";
import {
  getTranslationSettings,
  MAX_TRANSLATION_BATCH,
  setStaffLanguage,
  setWorkspaceTranslation,
  translateMessages,
  translationLanguageSchema,
} from "./translation";

import type { InboxActor } from "./service";
import type { User } from "@workspace/auth";
import type { Context, Next } from "hono";

const id = z.string().trim().min(1).max(128);

const listConversationsQuerySchema = z.object({
  status: z.enum([...conversationStatusEnum.enumValues, "open"]).optional(),
  handlingMode: z.enum(conversationHandlingModeEnum.enumValues).optional(),
  assignee: z.union([z.enum(["me", "unassigned"]), id]).optional(),
  labelId: id.optional(),
  teamId: id.optional(),
  customStatusId: id.optional(),
  channel: z.enum(conversationChannelEnum.enumValues).optional(),
  agentId: id.optional(),
  unread: z.stringbool().optional(),
  q: z.string().trim().min(1).max(120).optional(),
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

const listMessagesQuerySchema = z.object({
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

// Null: the thread was opened with no message in it (a new child ticket).
const readBodySchema = z.object({ throughMessageId: id.nullable() });

const messageBodySchema = z
  .object({
    content: z.string().trim().min(1).max(4000),
    // Optional while clients from before #1283 are still open.
    draftId: z.uuid().toLowerCase().optional(),
    // Telegram extras (refused on other channels): a photo Telegram fetches
    // itself, captioned with the content, and inline keyboard buttons.
    imageUrl: z
      .url({ protocol: /^https$/ })
      .max(2048)
      .optional(),
    buttons: z
      .array(z.string().trim().min(1).max(MAX_TELEGRAM_BUTTON_CHARS))
      .min(1)
      .max(MAX_TELEGRAM_BUTTONS)
      .optional(),
  })
  .refine(
    (v) => !v.imageUrl || v.content.length <= MAX_TELEGRAM_CAPTION_CHARS,
    {
      message: `A photo caption is at most ${MAX_TELEGRAM_CAPTION_CHARS} characters`,
      path: ["content"],
    },
  );

/**
 * Issue #517: what the sender had seen, for the reply collision check.
 * `translate`: send it in the customer's language (issue #516).
 */
const replyBodySchema = messageBodySchema.extend({
  ...replyCollisionShape,
  translate: z.boolean().optional(),
});

const presenceBodySchema = z.object({
  conversationId: id,
  state: z.enum(PRESENCE_STATES),
});

const bulkBodySchema = z.object({
  conversationIds: z.array(id).min(1).max(BULK_MAX_CONVERSATIONS),
  action: z.discriminatedUnion("type", [
    z.object({ type: z.literal("assign"), userId: id.nullable() }),
    z.object({ type: z.literal("team"), teamId: id.nullable() }),
    z.object({
      type: z.enum(["label_add", "label_remove"]),
      labelId: id,
    }),
    z.object({ type: z.enum(["resolve", "reopen"]) }),
  ]),
});

/** Keeps proxies from closing an idle presence stream. */
const PRESENCE_PING_MS = 20_000;
/**
 * A presence stream ends after this long and the browser reconnects, so the
 * session and membership are checked again (EventSource retries by itself).
 */
const PRESENCE_STREAM_MAX_MS = 5 * 60_000;
const STREAM_HEADERS = [
  ["cache-control", "no-cache, no-transform"],
  ["x-accel-buffering", "no"],
] as const;

const translateBodySchema = z.object({
  messageIds: z.array(id).min(1).max(MAX_TRANSLATION_BATCH),
});

const translationToggleSchema = z.object({ enabled: z.boolean() });

const languageBodySchema = z.object({
  language: translationLanguageSchema.nullable(),
});

const retryBodySchema = z.object({
  acceptDuplicateRisk: z.boolean().optional(),
});

const templateMessageSchema = z.object({
  templateId: id,
  parameters: z.array(templateParameterSchema).max(50).default([]),
  // A template is a reply too: same collision check (issue #517).
  ...replyCollisionShape,
});

const assignBodySchema = z.object({ userId: id.nullable() });

const teamBodySchema = z.object({ teamId: id.nullable() });

const availabilityBodySchema = z.object({ online: z.boolean() });

/** Null: no cap. Zero keeps auto-assignment from picking the member. */
const capacityBodySchema = z.object({
  maxOpenConversations: z.number().int().min(0).max(500).nullable(),
});

const flagsBodySchema = z
  .object({
    pinned: z.boolean().optional(),
    priority: z.enum(conversationPriorityEnum.enumValues).optional(),
    // Issue #611: the workspace's good (up) / bad (down) mark; null clears it.
    ownerRating: z.enum(["up", "down"]).nullable().optional(),
  })
  .refine(
    (v) =>
      v.pinned !== undefined ||
      v.priority !== undefined ||
      v.ownerRating !== undefined,
    { message: "Nothing to update" },
  );

const labelColor = z
  .string()
  .regex(/^(primary|destructive|warning|success|chart-[1-5])$/);

const createLabelSchema = z.object({
  name: z.string().trim().min(1).max(50),
  color: labelColor.optional(),
});

const updateLabelSchema = createLabelSchema
  .partial()
  .refine((v) => v.name !== undefined || v.color !== undefined, {
    message: "Nothing to update",
  });

const createCannedSchema = z.object({
  title: z.string().trim().min(1).max(100),
  body: z.string().trim().min(1).max(4000),
});

const updateCannedSchema = createCannedSchema
  .partial()
  .refine((v) => v.title !== undefined || v.body !== undefined, {
    message: "Nothing to update",
  });

const createStatusSchema = z.object({
  name: z.string().trim().min(1).max(50),
  color: labelColor.optional(),
});

const updateStatusSchema = createStatusSchema
  .partial()
  .refine((v) => v.name !== undefined || v.color !== undefined, {
    message: "Nothing to update",
  });

const customStatusBodySchema = z.object({ customStatusId: id.nullable() });

const childTicketSchema = z.object({
  title: z.string().trim().min(1).max(200),
  note: z.string().trim().min(1).max(4000).optional(),
  assigneeId: id.nullable().optional(),
  teamId: id.nullable().optional(),
});

const mergeBodySchema = z.object({ sourceConversationId: id });

const exportQuerySchema = z.object({
  format: z.enum(["json", "csv"]).default("json"),
  /** Internal notes are staff-only and left out unless asked for. */
  notes: z.stringbool().default(false),
});

const listNotificationsQuerySchema = z.object({
  unread: z.stringbool().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** Any workspace member works the inbox; admins manage workspace labels. */
const member =
  (role: MemberRole = MemberRole.MEMBER) =>
  <P extends string>(
    c: Context<{ Variables: { user: User } }, P>,
    next: Next,
  ) =>
    enforceMembership({ organizationId: c.req.param("id") ?? "", role })(
      c,
      next,
    );

function actorOf(c: Context<{ Variables: { user: User } }>): InboxActor {
  return {
    workspaceId: c.req.param("id") ?? "",
    userId: c.var.user.id,
    ...extractRequestAuditMeta(c),
  };
}

const conversationPath = "/conversations/:conversationId";

export const inboxRouter = new Hono<{ Variables: { user: User } }>()
  .use(enforceAuth, enforceVerifiedUserOnWrites)
  .get(
    "/conversations",
    member(),
    validate("query", listConversationsQuerySchema),
    async (c) => {
      const { unread, ...query } = c.req.valid("query");
      return c.json(
        await listConversations({
          ...query,
          unreadOnly: unread,
          workspaceId: c.req.param("id") ?? "",
          userId: c.var.user.id,
        }),
      );
    },
  )
  .get("/counts", member(), async (c) =>
    c.json({
      counts: await getQueueCounts(c.req.param("id") ?? "", c.var.user.id),
    }),
  )
  .get(
    `${conversationPath}/export`,
    member(),
    validate("query", exportQuerySchema),
    async (c) => {
      const { format, notes } = c.req.valid("query");
      const file = await exportConversation(
        actorOf(c),
        c.req.param("conversationId"),
        { format, includeNotes: notes },
      );
      return c.body(file.body, 200, {
        "content-type": file.contentType,
        "content-disposition": `attachment; filename="${file.filename}"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
    },
  )
  .get(conversationPath, member(), async (c) =>
    c.json({
      conversation: await getConversation(
        actorOf(c),
        c.req.param("conversationId"),
      ),
    }),
  )
  .get(
    `${conversationPath}/messages`,
    member(),
    validate("query", listMessagesQuerySchema),
    async (c) =>
      c.json(
        await listConversationMessages({
          workspaceId: c.req.param("id") ?? "",
          conversationId: c.req.param("conversationId"),
          viewerId: c.var.user.id,
          ...c.req.valid("query"),
        }),
      ),
  )
  .post(
    `${conversationPath}/messages`,
    member(),
    validate("json", replyBodySchema),
    async (c) => {
      const actor = actorOf(c);
      // Collision fields (issue #517) and `translate` (issue #516).
      const { content, draftId, imageUrl, buttons, ...options } =
        c.req.valid("json");
      const { saved, replayed } = await sendStaffReply(
        actor,
        c.req.param("conversationId"),
        { content, draftId, imageUrl, buttons },
        options,
      );
      const message = replayed ? saved : await pushChannelReply(actor, saved);
      return c.json({ message }, 201);
    },
  )
  .post(
    `${conversationPath}/translations`,
    member(),
    validate("json", translateBodySchema),
    async (c) =>
      c.json(
        await translateMessages(
          actorOf(c),
          c.req.param("conversationId"),
          c.req.valid("json").messageIds,
        ),
      ),
  )
  .post(
    `${conversationPath}/messages/:messageId/retry`,
    member(),
    validate("json", retryBodySchema),
    async (c) => {
      const actor = actorOf(c);
      const updated = await retryMessageSend(
        actor,
        c.req.param("conversationId"),
        c.req.param("messageId"),
        c.req.valid("json"),
      );
      return c.json({ message: await pushChannelReply(actor, updated) });
    },
  )
  .post(
    `${conversationPath}/template-messages`,
    member(),
    validate("json", templateMessageSchema),
    async (c) => {
      const { templateId, parameters, ...collision } = c.req.valid("json");
      return c.json(
        {
          message: await sendTemplateMessage(
            actorOf(c),
            c.req.param("conversationId"),
            { templateId, parameters },
            collision,
          ),
        },
        201,
      );
    },
  )
  .post(
    `${conversationPath}/notes`,
    member(),
    validate("json", messageBodySchema),
    async (c) =>
      c.json(
        {
          message: await addInternalNote(
            actorOf(c),
            c.req.param("conversationId"),
            c.req.valid("json").content,
            c.req.valid("json").draftId,
          ),
        },
        201,
      ),
  )
  .post(
    `${conversationPath}/read`,
    member(),
    validate("json", readBodySchema),
    async (c) => {
      await markConversationRead(
        actorOf(c),
        c.req.param("conversationId"),
        c.req.valid("json").throughMessageId,
      );
      return c.json({ success: true });
    },
  )
  .post(`${conversationPath}/takeover`, member(), async (c) =>
    c.json({
      conversation: await applyHandoffAction(
        actorOf(c),
        c.req.param("conversationId"),
        "takeover",
      ),
    }),
  )
  .post(`${conversationPath}/resume-ai`, member(), async (c) =>
    c.json({
      conversation: await applyHandoffAction(
        actorOf(c),
        c.req.param("conversationId"),
        "resume_ai",
      ),
    }),
  )
  .post(`${conversationPath}/resolve`, member(), async (c) =>
    c.json({
      conversation: await applyHandoffAction(
        actorOf(c),
        c.req.param("conversationId"),
        "close",
      ),
    }),
  )
  .post(`${conversationPath}/reopen`, member(), async (c) =>
    c.json({
      conversation: await applyHandoffAction(
        actorOf(c),
        c.req.param("conversationId"),
        "reopen",
      ),
    }),
  )
  .post(
    `${conversationPath}/assign`,
    member(),
    validate("json", assignBodySchema),
    async (c) =>
      c.json({
        conversation: await assignConversation(
          actorOf(c),
          c.req.param("conversationId"),
          c.req.valid("json").userId,
        ),
      }),
  )
  .post(
    `${conversationPath}/team`,
    member(),
    validate("json", teamBodySchema),
    async (c) =>
      c.json({
        conversation: await setConversationTeam(
          actorOf(c),
          c.req.param("conversationId"),
          c.req.valid("json").teamId,
        ),
      }),
  )
  .get("/translation", member(), async (c) =>
    c.json(
      await getTranslationSettings(c.req.param("id") ?? "", c.var.user.id),
    ),
  )
  .put(
    "/translation",
    member(MemberRole.ADMIN),
    validate("json", translationToggleSchema),
    async (c) =>
      c.json(
        await setWorkspaceTranslation(actorOf(c), c.req.valid("json").enabled),
      ),
  )
  .put(
    "/translation/language",
    member(),
    validate("json", languageBodySchema),
    async (c) =>
      c.json(await setStaffLanguage(actorOf(c), c.req.valid("json").language)),
  )
  .post(
    "/conversations/bulk",
    member(),
    validate("json", bulkBodySchema),
    async (c) => {
      const { conversationIds, action } = c.req.valid("json");
      return c.json(await applyBulkAction(actorOf(c), conversationIds, action));
    },
  )
  // Presence (issue #517): who views or types where, live over SSE.
  .get("/presence", member(), (c) => {
    const res = streamSSE(c, async (stream) => {
      let end: ReturnType<typeof setTimeout> | undefined;
      let ping: ReturnType<typeof setInterval> | undefined;
      let subscription:
        | Awaited<ReturnType<typeof subscribePresence>>
        | undefined;
      try {
        // Ends when the browser leaves or the stream reaches its lifetime.
        const finished = new Promise<void>((resolve) => {
          stream.onAbort(resolve);
          c.req.raw.signal.addEventListener("abort", () => resolve());
          end = setTimeout(resolve, PRESENCE_STREAM_MAX_MS);
        });
        subscription = await subscribePresence(
          c.req.param("id") ?? "",
          (event) =>
            void stream.writeSSE({
              event: "presence",
              data: JSON.stringify(event),
            }),
        );
        ping = setInterval(
          () => void stream.write(": ping\n\n"),
          PRESENCE_PING_MS,
        );
        await stream.writeSSE({
          event: "snapshot",
          data: JSON.stringify({ entries: subscription.snapshot }),
          retry: 3_000,
        });
        await finished;
      } finally {
        clearInterval(ping);
        clearTimeout(end);
        await subscription?.close();
      }
    });
    // No compression or proxy buffering may hold events back. Set on both:
    // Hono merges headers set through `c` into the returned response.
    for (const [name, value] of STREAM_HEADERS) {
      c.header(name, value);
      res.headers.set(name, value);
    }
    return res;
  })
  .post(
    "/presence",
    member(),
    validate("json", presenceBodySchema),
    async (c) => {
      const { conversationId, state } = c.req.valid("json");
      await announcePresence(
        {
          workspaceId: c.req.param("id") ?? "",
          userId: c.var.user.id,
          name: c.var.user.name,
        },
        conversationId,
        state,
      );
      return c.json({ success: true });
    },
  )
  .get("/teams", member(), async (c) =>
    c.json(await getInboxTeams(c.req.param("id") ?? "")),
  )
  .put(
    "/availability",
    member(),
    validate("json", availabilityBodySchema),
    async (c) =>
      c.json(
        await setInboxAvailability(actorOf(c), c.req.valid("json").online),
      ),
  )
  .patch(
    "/staff/:userId",
    member(MemberRole.ADMIN),
    validate("json", capacityBodySchema),
    async (c) =>
      c.json(
        await setMemberCapacity(
          actorOf(c),
          c.req.param("userId"),
          c.req.valid("json").maxOpenConversations,
        ),
      ),
  )
  .put(
    "/agents/:agentId/default-team",
    member(MemberRole.ADMIN),
    validate("json", teamBodySchema),
    async (c) =>
      c.json(
        await setAgentDefaultTeam(
          actorOf(c),
          c.req.param("agentId"),
          c.req.valid("json").teamId,
        ),
      ),
  )
  .patch(
    conversationPath,
    member(),
    validate("json", flagsBodySchema),
    async (c) =>
      c.json({
        conversation: await updateConversationFlags(
          actorOf(c),
          c.req.param("conversationId"),
          c.req.valid("json"),
        ),
      }),
  )
  .put(
    `${conversationPath}/custom-status`,
    member(),
    validate("json", customStatusBodySchema),
    async (c) => {
      await setConversationCustomStatus(
        actorOf(c),
        c.req.param("conversationId"),
        c.req.valid("json").customStatusId,
      );
      return c.json({
        conversation: await getConversation(
          actorOf(c),
          c.req.param("conversationId"),
        ),
      });
    },
  )
  .post(
    `${conversationPath}/children`,
    member(),
    validate("json", childTicketSchema),
    async (c) => {
      const childId = await createChildTicket(
        actorOf(c),
        c.req.param("conversationId"),
        c.req.valid("json"),
      );
      return c.json(
        {
          conversation: await getConversation(actorOf(c), childId),
        },
        201,
      );
    },
  )
  .get(`${conversationPath}/merge-candidates`, member(), async (c) =>
    c.json({
      conversations: await listMergeCandidates(
        c.req.param("id") ?? "",
        c.req.param("conversationId"),
      ),
    }),
  )
  .post(
    `${conversationPath}/merge`,
    member(),
    validate("json", mergeBodySchema),
    async (c) => {
      await mergeConversations(
        actorOf(c),
        c.req.param("conversationId"),
        c.req.valid("json").sourceConversationId,
      );
      return c.json({
        conversation: await getConversation(
          actorOf(c),
          c.req.param("conversationId"),
        ),
      });
    },
  )
  .get("/custom-statuses", member(), async (c) =>
    c.json({
      customStatuses: await listCustomStatuses(c.req.param("id") ?? ""),
    }),
  )
  .post(
    "/custom-statuses",
    member(MemberRole.ADMIN),
    validate("json", createStatusSchema),
    async (c) =>
      c.json(
        {
          customStatus: await createCustomStatus(
            actorOf(c),
            c.req.valid("json"),
          ),
        },
        201,
      ),
  )
  .patch(
    "/custom-statuses/:statusId",
    member(MemberRole.ADMIN),
    validate("json", updateStatusSchema),
    async (c) =>
      c.json({
        customStatus: await updateCustomStatus(
          actorOf(c),
          c.req.param("statusId"),
          c.req.valid("json"),
        ),
      }),
  )
  .delete("/custom-statuses/:statusId", member(MemberRole.ADMIN), async (c) => {
    await deleteCustomStatus(actorOf(c), c.req.param("statusId"));
    return c.json({ success: true });
  })
  .post(
    `${conversationPath}/labels`,
    member(),
    validate("json", z.object({ labelId: id })),
    async (c) =>
      c.json({
        conversation: await addConversationLabel(
          actorOf(c),
          c.req.param("conversationId"),
          c.req.valid("json").labelId,
        ),
      }),
  )
  .delete(`${conversationPath}/labels/:labelId`, member(), async (c) =>
    c.json({
      conversation: await removeConversationLabel(
        actorOf(c),
        c.req.param("conversationId"),
        c.req.param("labelId"),
      ),
    }),
  )
  .get("/labels", member(), async (c) =>
    c.json({ labels: await listLabels(c.req.param("id") ?? "") }),
  )
  .post(
    "/labels",
    member(MemberRole.ADMIN),
    validate("json", createLabelSchema),
    async (c) =>
      c.json(
        { label: await createLabel(actorOf(c), c.req.valid("json")) },
        201,
      ),
  )
  .patch(
    "/labels/:labelId",
    member(MemberRole.ADMIN),
    validate("json", updateLabelSchema),
    async (c) =>
      c.json({
        label: await updateLabel(
          actorOf(c),
          c.req.param("labelId"),
          c.req.valid("json"),
        ),
      }),
  )
  .delete("/labels/:labelId", member(MemberRole.ADMIN), async (c) => {
    await deleteLabel(actorOf(c), c.req.param("labelId"));
    return c.json({ success: true });
  })
  .get("/canned-responses", member(), async (c) =>
    c.json({
      cannedResponses: await listCannedResponses(c.req.param("id") ?? ""),
    }),
  )
  .post(
    "/canned-responses",
    member(MemberRole.ADMIN),
    validate("json", createCannedSchema),
    async (c) =>
      c.json(
        {
          cannedResponse: await createCannedResponse(
            actorOf(c),
            c.req.valid("json"),
          ),
        },
        201,
      ),
  )
  .patch(
    "/canned-responses/:cannedResponseId",
    member(MemberRole.ADMIN),
    validate("json", updateCannedSchema),
    async (c) =>
      c.json({
        cannedResponse: await updateCannedResponse(
          actorOf(c),
          c.req.param("cannedResponseId"),
          c.req.valid("json"),
        ),
      }),
  )
  .delete(
    "/canned-responses/:cannedResponseId",
    member(MemberRole.ADMIN),
    async (c) => {
      await deleteCannedResponse(actorOf(c), c.req.param("cannedResponseId"));
      return c.json({ success: true });
    },
  )
  .get(
    "/notifications",
    member(),
    validate("query", listNotificationsQuerySchema),
    async (c) => {
      const { unread, limit } = c.req.valid("query");
      return c.json({
        notifications: await listNotifications({
          workspaceId: c.req.param("id") ?? "",
          userId: c.var.user.id,
          unreadOnly: unread,
          limit,
        }),
      });
    },
  )
  .post("/notifications/read", member(), async (c) =>
    c.json(await markNotificationsRead(actorOf(c))),
  )
  .post("/notifications/:notificationId/read", member(), async (c) =>
    c.json(
      await markNotificationsRead(actorOf(c), c.req.param("notificationId")),
    ),
  );
