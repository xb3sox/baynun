import { mutationOptions, queryOptions } from "@tanstack/react-query";

import { api } from "~/lib/api/client";
import { RecordsApiError, unwrap } from "~/modules/common/records/errors";

import type { InferResponseType } from "hono/client";

const KEY = "owner-assistant";

const assistant = () => api.organizations[":id"].assistant;

type AssistantRoute = (typeof api.organizations)[":id"]["assistant"];

export type AssistantAnswer = InferResponseType<
  AssistantRoute["chat"]["$post"],
  200
>;
export type ReplyPart = AssistantAnswer["reply"][number];
export type AssistantProposal = AssistantAnswer["proposals"][number];
export type ReportLocale = "ar" | "en";

export interface AssistantTurn {
  role: "user" | "assistant";
  content: string;
}

export interface ReportSettings {
  enabled: boolean;
  locale: ReportLocale | null;
}

/** Most earlier turns sent back with a question (the API takes 20). */
export const ASSISTANT_HISTORY_TURNS = 12;
/** Longest question the API takes. */
export const ASSISTANT_QUESTION_MAX = 4000;

/**
 * An answer as plain text for the next question's history: links keep
 * their `[[conversation:<id>]]` citation so a follow-up ("tell me more
 * about the first one") can find the same conversation.
 */
export function replyToText(parts: readonly ReplyPart[]): string {
  return parts
    .map((part) =>
      part.type === "text"
        ? part.text
        : `${part.title ?? ""} [[conversation:${part.conversationId}]]`,
    )
    .join("")
    .trim()
    .slice(0, ASSISTANT_QUESTION_MAX);
}

/** The turns sent with a question: the latest few, the question last. */
export function assistantHistory(
  turns: readonly AssistantTurn[],
  question: string,
): AssistantTurn[] {
  const earlier = turns
    .filter((turn) => turn.content.trim().length > 0)
    .slice(-ASSISTANT_HISTORY_TURNS);
  // The API wants the history to open with a question.
  const start = earlier.findIndex((turn) => turn.role === "user");
  return [
    ...(start === -1 ? [] : earlier.slice(start)),
    { role: "user", content: question.trim().slice(0, ASSISTANT_QUESTION_MAX) },
  ];
}

export type AssistantErrorKey =
  | "notConfigured"
  | "rateLimited"
  | "spendCap"
  | "generic";

/** Maps a failed question to a `home.assistant.error.*` key. */
export function assistantErrorKey(error: unknown): AssistantErrorKey {
  if (!(error instanceof RecordsApiError)) return "generic";
  if (error.code === "abuse.spend_cap_exceeded") return "spendCap";
  if (error.status === 429) return "rateLimited";
  if (error.status === 503) return "notConfigured";
  return "generic";
}

/**
 * Applies one suggested change through the API the inbox and agent pages
 * use, so the caller's own permissions and audit trail apply.
 */
async function applyProposal(
  organizationId: string,
  proposal: AssistantProposal,
): Promise<void> {
  const conversations = api.organizations[":id"].inbox.conversations;
  switch (proposal.action) {
    case "resolve_conversation":
      await unwrap(
        conversations[":conversationId"].resolve.$post({
          param: {
            id: organizationId,
            conversationId: proposal.conversationId,
          },
        }),
      );
      return;
    case "set_priority":
      await unwrap(
        conversations[":conversationId"].$patch({
          param: {
            id: organizationId,
            conversationId: proposal.conversationId,
          },
          json: { priority: proposal.priority },
        }),
      );
      return;
    case "dismiss_question":
      await unwrap(
        api.organizations[":id"].agents[":agentId"].inquiries[
          ":inquiryId"
        ].dismiss.$post({
          param: {
            id: organizationId,
            agentId: proposal.agentId,
            inquiryId: proposal.questionId,
          },
        }),
      );
      return;
  }
}

const queries = {
  reportSettings: (organizationId: string) =>
    queryOptions({
      queryKey: [KEY, organizationId, "report-settings"],
      queryFn: () =>
        unwrap(
          assistant()["report-settings"].$get({
            param: { id: organizationId },
          }),
        ),
      retry: false,
    }),
};

const mutations = {
  ask: mutationOptions({
    mutationKey: [KEY, "ask"],
    mutationFn: ({
      organizationId,
      locale,
      messages,
    }: {
      organizationId: string;
      locale: ReportLocale;
      messages: AssistantTurn[];
    }) =>
      unwrap(
        assistant().chat.$post({
          param: { id: organizationId },
          json: { locale, messages },
        }),
      ),
  }),
  apply: mutationOptions({
    mutationKey: [KEY, "apply"],
    mutationFn: ({
      organizationId,
      proposal,
    }: {
      organizationId: string;
      proposal: AssistantProposal;
    }) => applyProposal(organizationId, proposal),
  }),
  saveReportSettings: mutationOptions({
    mutationKey: [KEY, "report-settings", "save"],
    mutationFn: ({
      organizationId,
      settings,
    }: {
      organizationId: string;
      settings: ReportSettings;
    }) =>
      unwrap(
        assistant()["report-settings"].$put({
          param: { id: organizationId },
          json: settings,
        }),
      ),
  }),
};

export const ownerAssistant = { KEY, queries, mutations };
