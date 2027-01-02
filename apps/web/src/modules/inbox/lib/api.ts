import {
  infiniteQueryOptions,
  mutationOptions,
  queryOptions,
} from "@tanstack/react-query";

import { api } from "~/lib/api/client";

import { NOTIFICATION_PAGE } from "./notifications";

import type { SlaPolicyFields } from "./sla";
import type { InboxView } from "./state";
import type {
  ConversationFlags,
  ConversationListFilters,
  TranslationLanguage,
} from "./types";
import type { InferRequestType } from "hono/client";
import type { TelegramExtras } from "~/modules/channels/lib/telegram";

const KEY = "inbox";
const LIST_LIMIT = 25;
const MESSAGES_LIMIT = 50;

/** A failed inbox call, with the HTTP status and API error code kept. */
export class InboxApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
  ) {
    super(message);
    this.name = "InboxApiError";
  }
}

interface ApiResponse<T> {
  ok: boolean;
  status: number;
  json: () => Promise<T>;
}

/**
 * Like `handle` from `@workspace/api/utils`, but keeps the status and error
 * code so the UI can show a translated message for 403/409/404.
 */
export async function unwrap<T>(request: Promise<ApiResponse<T>>): Promise<T> {
  const res = await request;
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const error = (body ?? {}) as { code?: string; message?: string };
    throw new InboxApiError(
      res.status,
      error.code,
      error.message ?? `Request failed (${res.status})`,
    );
  }
  return body as T;
}

interface ListParams extends ConversationListFilters {
  organizationId: string;
  view: InboxView;
  search: string;
}

/** Maps a saved-view chip to the inbox API's filters. */
function viewQuery(view: InboxView) {
  switch (view) {
    case "mine":
      return { status: "open", assignee: "me" } as const;
    case "unassigned":
      return { status: "open", assignee: "unassigned" } as const;
    case "waiting":
      return { status: "waiting" } as const;
    case "closed":
      return { status: "closed" } as const;
    default:
      return { status: "open" } as const;
  }
}

const conversationParam = (id: string, conversationId: string) => ({
  id,
  conversationId,
});

/** A refusal: "not found", or not (or no longer) for this reader. */
export function isGone(error: Error | null): boolean {
  return (
    error instanceof InboxApiError &&
    (error.status === 403 || error.status === 404)
  );
}

/**
 * A refusal is an answer: the screen says so at once. Everything else is
 * tried three more times.
 */
export function shouldRetryRead(failures: number, error: Error): boolean {
  return !isGone(error) && failures < 3;
}

/**
 * The pace of a live read. It stops after a refusal: the next read would be
 * refused too, and it would blink the screen that says so.
 */
export const pollEvery =
  (ms: number) =>
  (query: { state: { error: Error | null } }): number | false =>
    query.state.error && !shouldRetryRead(0, query.state.error) ? false : ms;

/**
 * True from a failed first load until data comes. `isError` alone is not
 * enough: each new poll without data turns the query back to "pending", and
 * the screen would jump between the error and its skeleton.
 */
export function neverLoaded(query: {
  data: unknown;
  errorUpdateCount: number;
}): boolean {
  return query.data === undefined && query.errorUpdateCount > 0;
}

const queries = {
  conversations: ({
    organizationId,
    view,
    search,
    labelId,
    teamId,
    customStatusId,
    channel,
    agentId,
    assignee,
    unread,
  }: ListParams) =>
    infiniteQueryOptions({
      queryKey: [
        KEY,
        organizationId,
        "conversations",
        view,
        search,
        labelId,
        teamId,
        customStatusId,
        channel,
        agentId,
        assignee,
        unread,
      ],
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam }) =>
        unwrap(
          api.organizations[":id"].inbox.conversations.$get({
            param: { id: organizationId },
            query: {
              // First, so the Mine and Unassigned views keep their own person.
              ...(assignee ? { assignee } : {}),
              ...viewQuery(view),
              ...(search ? { q: search } : {}),
              ...(labelId ? { labelId } : {}),
              ...(teamId ? { teamId } : {}),
              ...(customStatusId ? { customStatusId } : {}),
              ...(channel ? { channel } : {}),
              ...(agentId ? { agentId } : {}),
              ...(unread ? { unread: "true" } : {}),
              ...(pageParam ? { cursor: pageParam } : {}),
              limit: String(LIST_LIMIT),
            },
          }),
        ),
      getNextPageParam: (last) => last.nextCursor ?? undefined,
      refetchInterval: pollEvery(20_000),
      retry: shouldRetryRead,
    }),
  conversation: (organizationId: string, conversationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "conversation", conversationId],
      queryFn: () =>
        unwrap(
          api.organizations[":id"].inbox.conversations[":conversationId"].$get({
            param: conversationParam(organizationId, conversationId),
          }),
        ),
      refetchInterval: pollEvery(10_000),
      retry: shouldRetryRead,
    }),
  messages: (organizationId: string, conversationId: string) =>
    infiniteQueryOptions({
      queryKey: [KEY, organizationId, "messages", conversationId],
      initialPageParam: undefined as string | undefined,
      queryFn: ({ pageParam }) =>
        unwrap(
          api.organizations[":id"].inbox.conversations[
            ":conversationId"
          ].messages.$get({
            param: conversationParam(organizationId, conversationId),
            query: {
              ...(pageParam ? { cursor: pageParam } : {}),
              limit: String(MESSAGES_LIMIT),
            },
          }),
        ),
      getNextPageParam: (last) => last.nextCursor ?? undefined,
      refetchInterval: pollEvery(5_000),
      retry: shouldRetryRead,
    }),
  /**
   * Queue counts for the nav badge. Refreshed on a modest poll that TanStack
   * Query pauses while the tab is hidden (`refetchIntervalInBackground` is
   * off by default) and on window focus.
   */
  counts: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "counts"],
      queryFn: () =>
        unwrap(
          api.organizations[":id"].inbox.counts.$get({
            param: { id: organizationId },
          }),
        ),
      refetchInterval: 30_000,
      retry: shouldRetryRead,
      staleTime: 10_000,
    }),
  labels: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "labels"],
      queryFn: () =>
        unwrap(
          api.organizations[":id"].inbox.labels.$get({
            param: { id: organizationId },
          }),
        ),
      staleTime: 60_000,
    }),
  /** SLA policies, first match first (issue #521); any member may read. */
  slaPolicies: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "sla-policies"],
      queryFn: () => unwrap(slaRoute().$get({ param: { id: organizationId } })),
      staleTime: 60_000,
    }),
  /** Teams, staff availability and agent routing (issue #478). */
  teams: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "teams"],
      queryFn: () =>
        unwrap(
          api.organizations[":id"].inbox.teams.$get({
            param: { id: organizationId },
          }),
        ),
      staleTime: 30_000,
    }),
  /** Workspace-defined statuses (issue #518), in definition order. */
  customStatuses: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "custom-statuses"],
      queryFn: () =>
        unwrap(
          api.organizations[":id"].inbox["custom-statuses"].$get({
            param: { id: organizationId },
          }),
        ),
      staleTime: 60_000,
    }),
  /** This member's auto-translate state (issue #516). */
  translation: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "translation"],
      queryFn: () =>
        unwrap(
          api.organizations[":id"].inbox.translation.$get({
            param: { id: organizationId },
          }),
        ),
      staleTime: 60_000,
    }),
  /** The same contact's conversations that may be merged into this one. */
  mergeCandidates: (organizationId: string, conversationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "merge-candidates", conversationId],
      queryFn: () =>
        unwrap(
          api.organizations[":id"].inbox.conversations[":conversationId"][
            "merge-candidates"
          ].$get({ param: conversationParam(organizationId, conversationId) }),
        ),
    }),
  cannedResponses: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "canned"],
      queryFn: () =>
        unwrap(
          api.organizations[":id"].inbox["canned-responses"].$get({
            param: { id: organizationId },
          }),
        ),
      staleTime: 60_000,
    }),
  /**
   * This user's unread notifications, newest first: the bell badge is their
   * count and the popover lists them. Same modest poll as the nav badge,
   * paused while the tab is hidden unless the bell turns on background
   * polling for handoff alerts; the dashboard layout seeds the first value
   * (same params, same key).
   */
  notifications: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "notifications"],
      queryFn: () =>
        unwrap(
          api.organizations[":id"].inbox.notifications.$get({
            param: { id: organizationId },
            query: { unread: "true", limit: String(NOTIFICATION_PAGE) },
          }),
        ),
      refetchInterval: 30_000,
      staleTime: 10_000,
    }),
  /** Templates of one WhatsApp connection (any member may read them). */
  templates: (organizationId: string, connectionId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "templates", connectionId],
      queryFn: () =>
        unwrap(
          api.organizations[":id"].whatsapp.connections[
            ":connectionId"
          ].templates.$get({ param: { id: organizationId, connectionId } }),
        ),
      staleTime: 60_000,
    }),
};

export type HandoffAction = "takeover" | "resume-ai" | "resolve" | "reopen";

/**
 * What the sender had seen (issue #517), on every reply, template and email
 * draft approval. Built by `collisionFields`; absent fields are not checked.
 */
export interface CollisionCheck {
  seenThroughMessageId?: string;
  pendingDraftIds?: string[];
  /** Send although someone else replied since. */
  acceptCollision?: boolean;
}

const mutations = {
  action: mutationOptions({
    mutationKey: [KEY, "action"],
    mutationFn: ({
      organizationId,
      conversationId,
      action,
    }: {
      organizationId: string;
      conversationId: string;
      action: HandoffAction;
    }) => {
      const param = conversationParam(organizationId, conversationId);
      const route =
        api.organizations[":id"].inbox.conversations[":conversationId"];
      switch (action) {
        case "takeover":
          return unwrap(route.takeover.$post({ param }));
        case "resume-ai":
          return unwrap(route["resume-ai"].$post({ param }));
        case "resolve":
          return unwrap(route.resolve.$post({ param }));
        case "reopen":
          return unwrap(route.reopen.$post({ param }));
      }
    },
  }),
  assign: mutationOptions({
    mutationKey: [KEY, "assign"],
    mutationFn: ({
      organizationId,
      conversationId,
      userId,
    }: {
      organizationId: string;
      conversationId: string;
      userId: string | null;
    }) =>
      unwrap(
        api.organizations[":id"].inbox.conversations[
          ":conversationId"
        ].assign.$post({
          param: conversationParam(organizationId, conversationId),
          json: { userId },
        }),
      ),
  }),
  setTeam: mutationOptions({
    mutationKey: [KEY, "set-team"],
    mutationFn: ({
      organizationId,
      conversationId,
      teamId,
    }: {
      organizationId: string;
      conversationId: string;
      teamId: string | null;
    }) =>
      unwrap(
        api.organizations[":id"].inbox.conversations[
          ":conversationId"
        ].team.$post({
          param: conversationParam(organizationId, conversationId),
          json: { teamId },
        }),
      ),
  }),
  setAvailability: mutationOptions({
    mutationKey: [KEY, "availability"],
    mutationFn: ({
      organizationId,
      online,
    }: {
      organizationId: string;
      online: boolean;
    }) =>
      unwrap(
        api.organizations[":id"].inbox.availability.$put({
          param: { id: organizationId },
          json: { online },
        }),
      ),
  }),
  setCapacity: mutationOptions({
    mutationKey: [KEY, "capacity"],
    mutationFn: ({
      organizationId,
      userId,
      maxOpenConversations,
    }: {
      organizationId: string;
      userId: string;
      maxOpenConversations: number | null;
    }) =>
      unwrap(
        api.organizations[":id"].inbox.staff[":userId"].$patch({
          param: { id: organizationId, userId },
          json: { maxOpenConversations },
        }),
      ),
  }),
  setAgentDefaultTeam: mutationOptions({
    mutationKey: [KEY, "agent-default-team"],
    mutationFn: ({
      organizationId,
      agentId,
      teamId,
    }: {
      organizationId: string;
      agentId: string;
      teamId: string | null;
    }) =>
      unwrap(
        api.organizations[":id"].inbox.agents[":agentId"]["default-team"].$put({
          param: { id: organizationId, agentId },
          json: { teamId },
        }),
      ),
  }),
  markRead: mutationOptions({
    mutationKey: [KEY, "read"],
    mutationFn: ({
      organizationId,
      conversationId,
      throughMessageId,
    }: {
      organizationId: string;
      conversationId: string;
      throughMessageId: string | null;
    }) =>
      unwrap(
        api.organizations[":id"].inbox.conversations[
          ":conversationId"
        ].read.$post({
          param: conversationParam(organizationId, conversationId),
          json: { throughMessageId },
        }),
      ),
  }),
  send: mutationOptions({
    mutationKey: [KEY, "send"],
    mutationFn: ({
      organizationId,
      conversationId,
      content,
      draftId,
      internal,
      translate = false,
      extras,
      ...collision
    }: {
      organizationId: string;
      conversationId: string;
      content: string;
      draftId: string;
      internal: boolean;
      /** Send the reply in the customer's language (issue #516). */
      translate?: boolean;
      /** Telegram only: an image link and buttons sent with the reply. */
      extras?: TelegramExtras;
    } & CollisionCheck) => {
      const route =
        api.organizations[":id"].inbox.conversations[":conversationId"];
      const param = conversationParam(organizationId, conversationId);
      return internal
        ? unwrap(route.notes.$post({ param, json: { content, draftId } }))
        : unwrap(
            route.messages.$post({
              param,
              json: {
                content,
                draftId,
                ...extras,
                ...collision,
                ...(translate ? { translate } : {}),
              },
            }),
          );
    },
  }),
  /** One action on many conversations (issue #517). */
  bulk: mutationOptions({
    mutationKey: [KEY, "bulk"],
    mutationFn: ({
      organizationId,
      conversationIds,
      action,
    }: {
      organizationId: string;
      conversationIds: string[];
      action: BulkAction;
    }) =>
      unwrap(
        api.organizations[":id"].inbox.conversations.bulk.$post({
          param: { id: organizationId },
          json: { conversationIds, action },
        }),
      ),
  }),
};

const translationMutations = {
  /** Customer messages in the reader's language; failed ids come back. */
  translate: mutationOptions({
    mutationKey: [KEY, "translate"],
    mutationFn: ({
      organizationId,
      conversationId,
      messageIds,
    }: {
      organizationId: string;
      conversationId: string;
      messageIds: string[];
    }) =>
      unwrap(
        api.organizations[":id"].inbox.conversations[
          ":conversationId"
        ].translations.$post({
          param: conversationParam(organizationId, conversationId),
          json: { messageIds },
        }),
      ),
  }),
  /** Admin: the workspace auto-translate switch. */
  setTranslationEnabled: mutationOptions({
    mutationKey: [KEY, "translation-enabled"],
    mutationFn: ({
      organizationId,
      enabled,
    }: {
      organizationId: string;
      enabled: boolean;
    }) =>
      unwrap(
        api.organizations[":id"].inbox.translation.$put({
          param: { id: organizationId },
          json: { enabled },
        }),
      ),
  }),
  /** The member's own inbox language; null turns translation off for them. */
  setTranslationLanguage: mutationOptions({
    mutationKey: [KEY, "translation-language"],
    mutationFn: ({
      organizationId,
      language,
    }: {
      organizationId: string;
      language: TranslationLanguage | null;
    }) =>
      unwrap(
        api.organizations[":id"].inbox.translation.language.$put({
          param: { id: organizationId },
          json: { language },
        }),
      ),
  }),
};

export type BulkAction = InferRequestType<
  (typeof api.organizations)[":id"]["inbox"]["conversations"]["bulk"]["$post"]
>["json"]["action"];

/** The workspace's live presence stream (Server-Sent Events, issue #517). */
export function presenceStreamUrl(organizationId: string): string {
  return api.organizations[":id"].inbox.presence
    .$url({ param: { id: organizationId } })
    .toString();
}

/**
 * Tells teammates where this user is. Best effort: a lost announcement is
 * repaired by the next heartbeat. `keepalive` lets the last one ("left")
 * outlive the page.
 */
export async function announcePresence(
  organizationId: string,
  conversationId: string,
  state: "viewing" | "typing" | "left",
  { keepalive = false }: { keepalive?: boolean } = {},
): Promise<void> {
  try {
    await api.organizations[":id"].inbox.presence.$post(
      { param: { id: organizationId }, json: { conversationId, state } },
      keepalive ? { init: { keepalive: true } } : undefined,
    );
  } catch {
    // Offline or navigating away: nothing to tell the user.
  }
}

const deliveryMutations = {
  retry: mutationOptions({
    mutationKey: [KEY, "retry"],
    mutationFn: ({
      organizationId,
      conversationId,
      messageId,
      acceptDuplicateRisk,
    }: {
      organizationId: string;
      conversationId: string;
      messageId: string;
      acceptDuplicateRisk: boolean;
    }) =>
      unwrap(
        api.organizations[":id"].inbox.conversations[
          ":conversationId"
        ].messages[":messageId"].retry.$post({
          param: { id: organizationId, conversationId, messageId },
          json: acceptDuplicateRisk ? { acceptDuplicateRisk: true } : {},
        }),
      ),
  }),
  /** Sends an AI email draft, with the staff's edits when given. */
  approveEmailDraft: mutationOptions({
    mutationKey: [KEY, "approve-email-draft"],
    mutationFn: ({
      organizationId,
      messageId,
      content,
      ...collision
    }: {
      organizationId: string;
      messageId: string;
      content?: string;
    } & CollisionCheck) =>
      unwrap(
        api.organizations[":id"].channels.email.drafts[
          ":messageId"
        ].approve.$post({
          param: { id: organizationId, messageId },
          json: {
            ...(content === undefined ? {} : { content }),
            ...collision,
          },
        }),
      ),
  }),
  sendTemplate: mutationOptions({
    mutationKey: [KEY, "send-template"],
    mutationFn: ({
      organizationId,
      conversationId,
      templateId,
      parameters,
      ...collision
    }: {
      organizationId: string;
      conversationId: string;
      templateId: string;
      parameters: string[];
    } & CollisionCheck) =>
      unwrap(
        api.organizations[":id"].inbox.conversations[":conversationId"][
          "template-messages"
        ].$post({
          param: conversationParam(organizationId, conversationId),
          json: { templateId, parameters, ...collision },
        }),
      ),
  }),
};

const statusesRoute = () => api.organizations[":id"].inbox["custom-statuses"];

/** Merge, child tickets and custom statuses (issue #518). */
const ticketMutations = {
  setCustomStatus: mutationOptions({
    mutationKey: [KEY, "set-custom-status"],
    mutationFn: ({
      organizationId,
      conversationId,
      customStatusId,
    }: {
      organizationId: string;
      conversationId: string;
      customStatusId: string | null;
    }) =>
      unwrap(
        api.organizations[":id"].inbox.conversations[":conversationId"][
          "custom-status"
        ].$put({
          param: conversationParam(organizationId, conversationId),
          json: { customStatusId },
        }),
      ),
  }),
  createChild: mutationOptions({
    mutationKey: [KEY, "create-child"],
    mutationFn: ({
      organizationId,
      conversationId,
      ...json
    }: {
      organizationId: string;
      conversationId: string;
      title: string;
      note?: string;
    }) =>
      unwrap(
        api.organizations[":id"].inbox.conversations[
          ":conversationId"
        ].children.$post({
          param: conversationParam(organizationId, conversationId),
          json,
        }),
      ),
  }),
  merge: mutationOptions({
    mutationKey: [KEY, "merge"],
    mutationFn: ({
      organizationId,
      conversationId,
      sourceConversationId,
    }: {
      organizationId: string;
      conversationId: string;
      sourceConversationId: string;
    }) =>
      unwrap(
        api.organizations[":id"].inbox.conversations[
          ":conversationId"
        ].merge.$post({
          param: conversationParam(organizationId, conversationId),
          json: { sourceConversationId },
        }),
      ),
  }),
  createCustomStatus: mutationOptions({
    mutationKey: [KEY, "create-custom-status"],
    mutationFn: ({
      organizationId,
      ...json
    }: {
      organizationId: string;
      name: string;
      color: string;
    }) =>
      unwrap(statusesRoute().$post({ param: { id: organizationId }, json })),
  }),
  updateCustomStatus: mutationOptions({
    mutationKey: [KEY, "update-custom-status"],
    mutationFn: ({
      organizationId,
      statusId,
      ...json
    }: {
      organizationId: string;
      statusId: string;
      name?: string;
      color?: string;
    }) =>
      unwrap(
        statusesRoute()[":statusId"].$patch({
          param: { id: organizationId, statusId },
          json,
        }),
      ),
  }),
  deleteCustomStatus: mutationOptions({
    mutationKey: [KEY, "delete-custom-status"],
    mutationFn: ({
      organizationId,
      statusId,
    }: {
      organizationId: string;
      statusId: string;
    }) =>
      unwrap(
        statusesRoute()[":statusId"].$delete({
          param: { id: organizationId, statusId },
        }),
      ),
  }),
};

const labelsRoute = () => api.organizations[":id"].inbox.labels;
const cannedRoute = () => api.organizations[":id"].inbox["canned-responses"];
const slaRoute = () => api.organizations[":id"]["sla-policies"];

const manageMutations = {
  /** Issue #611: the workspace's good (up) / bad (down) mark; null clears. */
  rateConversation: mutationOptions({
    mutationKey: [KEY, "rate"],
    mutationFn: ({
      organizationId,
      conversationId,
      ownerRating,
    }: {
      organizationId: string;
      conversationId: string;
      ownerRating: "up" | "down" | null;
    }) =>
      unwrap(
        api.organizations[":id"].inbox.conversations[":conversationId"].$patch({
          param: conversationParam(organizationId, conversationId),
          json: { ownerRating },
        }),
      ),
  }),
  /** Pin to the top of the list, or set how urgent it is. */
  flagConversation: mutationOptions({
    mutationKey: [KEY, "flag"],
    mutationFn: ({
      organizationId,
      conversationId,
      ...flags
    }: {
      organizationId: string;
      conversationId: string;
    } & ConversationFlags) =>
      unwrap(
        api.organizations[":id"].inbox.conversations[":conversationId"].$patch({
          param: conversationParam(organizationId, conversationId),
          json: flags,
        }),
      ),
  }),
  addLabel: mutationOptions({
    mutationKey: [KEY, "add-label"],
    mutationFn: ({
      organizationId,
      conversationId,
      labelId,
    }: {
      organizationId: string;
      conversationId: string;
      labelId: string;
    }) =>
      unwrap(
        api.organizations[":id"].inbox.conversations[
          ":conversationId"
        ].labels.$post({
          param: conversationParam(organizationId, conversationId),
          json: { labelId },
        }),
      ),
  }),
  removeLabel: mutationOptions({
    mutationKey: [KEY, "remove-label"],
    mutationFn: ({
      organizationId,
      conversationId,
      labelId,
    }: {
      organizationId: string;
      conversationId: string;
      labelId: string;
    }) =>
      unwrap(
        api.organizations[":id"].inbox.conversations[":conversationId"].labels[
          ":labelId"
        ].$delete({ param: { id: organizationId, conversationId, labelId } }),
      ),
  }),
  createLabel: mutationOptions({
    mutationKey: [KEY, "create-label"],
    mutationFn: ({
      organizationId,
      ...json
    }: {
      organizationId: string;
      name: string;
      color: string;
    }) => unwrap(labelsRoute().$post({ param: { id: organizationId }, json })),
  }),
  updateLabel: mutationOptions({
    mutationKey: [KEY, "update-label"],
    mutationFn: ({
      organizationId,
      labelId,
      ...json
    }: {
      organizationId: string;
      labelId: string;
      name?: string;
      color?: string;
    }) =>
      unwrap(
        labelsRoute()[":labelId"].$patch({
          param: { id: organizationId, labelId },
          json,
        }),
      ),
  }),
  deleteLabel: mutationOptions({
    mutationKey: [KEY, "delete-label"],
    mutationFn: ({
      organizationId,
      labelId,
    }: {
      organizationId: string;
      labelId: string;
    }) =>
      unwrap(
        labelsRoute()[":labelId"].$delete({
          param: { id: organizationId, labelId },
        }),
      ),
  }),
  createSlaPolicy: mutationOptions({
    mutationKey: [KEY, "create-sla-policy"],
    mutationFn: ({
      organizationId,
      ...json
    }: SlaPolicyFields & { organizationId: string }) =>
      unwrap(slaRoute().$post({ param: { id: organizationId }, json })),
  }),
  updateSlaPolicy: mutationOptions({
    mutationKey: [KEY, "update-sla-policy"],
    mutationFn: ({
      organizationId,
      policyId,
      ...json
    }: Partial<SlaPolicyFields> & {
      organizationId: string;
      policyId: string;
    }) =>
      unwrap(
        slaRoute()[":policyId"].$patch({
          param: { id: organizationId, policyId },
          json,
        }),
      ),
  }),
  deleteSlaPolicy: mutationOptions({
    mutationKey: [KEY, "delete-sla-policy"],
    mutationFn: ({
      organizationId,
      policyId,
    }: {
      organizationId: string;
      policyId: string;
    }) =>
      unwrap(
        slaRoute()[":policyId"].$delete({
          param: { id: organizationId, policyId },
        }),
      ),
  }),
  createCanned: mutationOptions({
    mutationKey: [KEY, "create-canned"],
    mutationFn: ({
      organizationId,
      ...json
    }: {
      organizationId: string;
      title: string;
      body: string;
    }) => unwrap(cannedRoute().$post({ param: { id: organizationId }, json })),
  }),
  updateCanned: mutationOptions({
    mutationKey: [KEY, "update-canned"],
    mutationFn: ({
      organizationId,
      cannedResponseId,
      ...json
    }: {
      organizationId: string;
      cannedResponseId: string;
      title?: string;
      body?: string;
    }) =>
      unwrap(
        cannedRoute()[":cannedResponseId"].$patch({
          param: { id: organizationId, cannedResponseId },
          json,
        }),
      ),
  }),
  deleteCanned: mutationOptions({
    mutationKey: [KEY, "delete-canned"],
    mutationFn: ({
      organizationId,
      cannedResponseId,
    }: {
      organizationId: string;
      cannedResponseId: string;
    }) =>
      unwrap(
        cannedRoute()[":cannedResponseId"].$delete({
          param: { id: organizationId, cannedResponseId },
        }),
      ),
  }),
  /** One notification, or every unread one when no id is given. */
  markNotificationsRead: mutationOptions({
    mutationKey: [KEY, "notifications-read"],
    mutationFn: ({
      organizationId,
      notificationId,
    }: {
      organizationId: string;
      notificationId?: string;
    }) => {
      const route = api.organizations[":id"].inbox.notifications;
      return notificationId
        ? unwrap(
            route[":notificationId"].read.$post({
              param: { id: organizationId, notificationId },
            }),
          )
        : unwrap(route.read.$post({ param: { id: organizationId } }));
    },
  }),
  exportConversation: mutationOptions({
    mutationKey: [KEY, "export"],
    mutationFn: async ({
      organizationId,
      conversationId,
      format,
      notes,
    }: {
      organizationId: string;
      conversationId: string;
      format: "json" | "csv";
      notes: boolean;
    }) => {
      const res = await api.organizations[":id"].inbox.conversations[
        ":conversationId"
      ].export.$get({
        param: conversationParam(organizationId, conversationId),
        query: { format, notes: String(notes) },
      });
      if (!res.ok) {
        const error = ((await res.json().catch(() => null)) ?? {}) as {
          code?: string;
          message?: string;
        };
        throw new InboxApiError(
          res.status,
          error.code,
          error.message ?? `Request failed (${res.status})`,
        );
      }
      return {
        blob: await res.blob(),
        filename: `conversation-${conversationId}.${format}`,
      };
    },
  }),
};

export const inbox = {
  queries,
  mutations: {
    ...mutations,
    ...deliveryMutations,
    ...manageMutations,
    ...ticketMutations,
    ...translationMutations,
  },
  key: (organizationId: string) => [KEY, organizationId],
};
