/**
 * Workspace numbers for one window [from, until) (issue #512): what the
 * owner assistant's summary tool and the weekly email report both read.
 * Built from the Analytics queries (same scope: real channels only, every
 * query filtered by the workspace id), plus how many of the window's
 * conversations are resolved.
 */
import { and, eq, gte, lt, ne, sql } from "@workspace/db";
import { conversation } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { getInsights, getPeriodNumbers } from "../overview/service";

export interface WorkspaceReport {
  from: Date;
  until: Date;
  /** Conversations that started in the window (no playground). */
  conversations: number;
  /** Of those, the ones resolved (closed) by now. */
  resolved: number;
  /** resolved / conversations, 0 to 1; null without conversations. */
  resolutionRate: number | null;
  /** Of those, the ones handed to a teammate before the window ended. */
  handedOff: number;
  aiReplies: number;
  /** AI replies that said it could not answer. */
  unanswered: number;
  leads: number;
  appointments: number;
  sentiment: {
    analyzed: number;
    positive: number;
    neutral: number;
    negative: number;
  };
  /** Most frequent analysed topics, busiest first. */
  topTopics: { topic: string; conversations: number }[];
}

export async function getWorkspaceReport(
  workspaceId: string,
  from: Date,
  until: Date,
): Promise<WorkspaceReport> {
  const [numbers, insights, [resolved]] = await Promise.all([
    getPeriodNumbers(workspaceId, from, until),
    getInsights(workspaceId, from, until),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(conversation)
      .where(
        and(
          eq(conversation.workspaceId, workspaceId),
          ne(conversation.channel, "playground"),
          eq(conversation.status, "closed"),
          gte(conversation.createdAt, from),
          lt(conversation.createdAt, until),
        ),
      ),
  ]);
  const { totals } = numbers;
  const resolvedCount = resolved?.count ?? 0;
  return {
    from,
    until,
    conversations: totals.conversations,
    resolved: resolvedCount,
    resolutionRate:
      totals.conversations > 0 ? resolvedCount / totals.conversations : null,
    handedOff: totals.handedOff,
    aiReplies: totals.aiReplies,
    unanswered: totals.unanswered,
    leads: totals.leads,
    appointments: totals.appointments,
    sentiment: insights.sentiment,
    topTopics: insights.topics,
  };
}
