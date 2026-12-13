import type { InferResponseType } from "hono/client";
import type { api } from "~/lib/api/client";

type Inbox = (typeof api.organizations)[":id"]["inbox"];
type ConversationRoute = Inbox["conversations"][":conversationId"];

export type ConversationSummary = InferResponseType<
  Inbox["conversations"]["$get"],
  200
>["conversations"][number];

export type InboxMessage = InferResponseType<
  ConversationRoute["messages"]["$get"],
  200
>["messages"][number];

export type InboxTeams = InferResponseType<Inbox["teams"]["$get"], 200>;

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
