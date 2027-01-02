import type { InferResponseType } from "hono/client";
import type { api } from "~/lib/api/client";

type Inbox = (typeof api.organizations)[":id"]["inbox"];
type ConversationRoute = Inbox["conversations"][":conversationId"];

export type ConversationSummary = InferResponseType<
  Inbox["conversations"]["$get"],
  200
>["conversations"][number];

/** What a teammate can set on a conversation for the whole team. */
export interface ConversationFlags {
  pinned?: boolean;
  priority?: ConversationSummary["priority"];
}

/** What narrows a view of the list. Each one is a filter the API has. */
export interface ConversationListFilters {
  labelId?: string;
  teamId?: string;
  /** A workspace-defined status (issue #518). */
  customStatusId?: string;
  channel?: ConversationSummary["channel"];
  agentId?: string;
  /** A teammate's user id, `me` or `unassigned`. */
  assignee?: string;
  unread?: boolean;
}

export type InboxMessage = InferResponseType<
  ConversationRoute["messages"]["$get"],
  200
>["messages"][number];

/** A file the customer sent, with a short-lived link. */
export type MessageAttachment = InboxMessage["attachments"][number];

export type InboxTeams = InferResponseType<Inbox["teams"]["$get"], 200>;

/** A teammate a conversation can be assigned to. */
export type InboxStaff = InboxTeams["staff"][number];

/** This member's auto-translate state (issue #516). */
export type InboxTranslationSettings = InferResponseType<
  Inbox["translation"]["$get"],
  200
>;

/** A language a member can read and write the inbox in. */
export type TranslationLanguage = InboxTranslationSettings["languages"][number];

export type ConversationDetail = InferResponseType<
  ConversationRoute["$get"],
  200
>["conversation"];

/** The procedure the AI follows in the thread (issue #476). */
export type ConversationProcedure = NonNullable<
  ConversationDetail["procedure"]
>;
