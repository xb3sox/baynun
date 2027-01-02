/**
 * The "a customer is waiting" email (issue #1050): one per built-in handoff
 * that no person answered within HANDOFF_EMAIL_DELAY_MS (`handoff.ts`).
 *
 * The outbox entry is the `system` message the handoff writes: its
 * `next_attempt_at` is set in that transaction, so every handoff has its own
 * entry and one stored before this shipped has none. It is never `pending`,
 * so no message outbox picks it up. A pass claims an entry (SKIP LOCKED) by
 * clearing the time before it sends (the emails are prepared in the same
 * transaction): a second worker, or a restart after a crash, never sends it
 * again. Mail has no idempotency key, so only a send
 * the mail server surely refused is tried again; a crash in the middle of a
 * send loses that email rather than sending two.
 */
import { and, eq, exists, gt, inArray, isNull, sql } from "@workspace/db";
import {
  agent,
  conversation,
  dbClockUtc,
  member,
  message,
  organization,
  team,
  teamMember,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { isEmailConfigured, sendEmail } from "@workspace/email/server";
import { config as i18nConfig } from "@workspace/i18n";
import { logger } from "@workspace/shared/logger";

import { isRefused } from "../channels/email/outbound";
import { SLA_QUEUE_STATUSES } from "../inbox/sla";
import { QUEUE_EXIT_SYSTEM_MESSAGES } from "./system-messages";

import type { AuditTx } from "../audit/service";
import type { SQL } from "@workspace/db";
import type { EmailVariables } from "@workspace/email";

export const HANDOFF_EMAIL_MAX_ATTEMPTS = 5;
/** Wait after the first failed try; doubles after each. */
const RETRY_BASE_MS = 2 * 60_000;
/** An older handoff (a long worker outage) is not emailed any more. */
const MAX_AGE_MS = 24 * 60 * 60_000;
const SWEEP_BATCH = 20;
const LOCALES = ["ar", "en"] as const;

type Variables = EmailVariables["handoff-waiting"];

export interface HandoffEmail {
  to: string;
  locale: string;
  variables: Variables;
}

export interface HandoffEmailDependencies {
  /** Defaults to the mail provider (`handoff-waiting` template). */
  send?: (email: HandoffEmail) => Promise<void>;
  /** Defaults to `isEmailConfigured`. */
  isConfigured?: () => boolean;
  /** The app's public URL; defaults to `URL`. */
  appUrl?: string | null;
}

/** Handoffs by outcome; `skipped` had nobody to email. */
export interface HandoffEmailResult {
  sent: number;
  failed: number;
  skipped: number;
}

interface DueHandoff {
  workspaceId: string;
  slug: string;
  workspace: string;
  agent: string;
  /** The thread staff see: the merge target, else the conversation. */
  conversationId: string;
}

interface ClaimedHandoff {
  markerId: string;
  attempt: number;
  /** Null when they could not be prepared: tried again later. */
  emails: HandoffEmail[] | null;
}

const sendTemplate = async (email: HandoffEmail) => {
  await sendEmail({ ...email, template: "handoff-waiting" });
};

/**
 * The oldest activity still emailed. `now()`, not `clock_timestamp()`: that
 * one is volatile, so it can never be an index condition.
 */
const oldest = sql`(now() at time zone 'utc') - make_interval(secs => ${MAX_AGE_MS / 1000})`;

/** The database clock (UTC) `ms` from now. */
const fromNow = (ms: number) =>
  sql`${dbClockUtc()} + make_interval(secs => ${ms / 1000})`;

/** When to try again after a failed attempt; null once the tries are used. */
const nextTryAfter = (attempt: number) =>
  attempt < HANDOFF_EMAIL_MAX_ATTEMPTS
    ? fromNow(RETRY_BASE_MS * 2 ** (attempt - 1))
    : null;

/**
 * Claims the handoff due longest that still waits: its conversation has
 * been in the human queue since, with no staff reply in the thread (that of
 * the conversation it was merged into included). A campaign message is no
 * reply, nor is one that failed to reach the customer; an appointment notice
 * is, since only a staff action on the request sends one.
 */
async function claimHandoff(
  workspaceId: string | undefined,
  base: string,
): Promise<ClaimedHandoff | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        markerId: message.id,
        attempts: message.deliveryAttempts,
        workspaceId: conversation.workspaceId,
        slug: organization.slug,
        workspace: organization.name,
        agent: agent.name,
        conversationId: sql<string>`coalesce(${conversation.mergedIntoId}, ${conversation.id})`,
      })
      .from(conversation)
      .innerJoin(message, eq(message.conversationId, conversation.id))
      .innerJoin(organization, eq(organization.id, conversation.workspaceId))
      .innerJoin(
        agent,
        and(
          eq(agent.id, conversation.agentId),
          eq(agent.workspaceId, conversation.workspaceId),
        ),
      )
      .where(
        and(
          workspaceId ? eq(conversation.workspaceId, workspaceId) : undefined,
          inArray(conversation.status, [...SLA_QUEUE_STATUSES]),
          // Internal work: nobody answers a customer on a child ticket.
          isNull(conversation.parentConversationId),
          // A handoff is activity: the `last_message_at` index leaves only
          // the conversations of the last day to read.
          gt(conversation.lastMessageAt, oldest),
          gt(message.createdAt, oldest),
          eq(message.senderType, "system"),
          sql`${message.nextAttemptAt} <= ${dbClockUtc()}`,
          sql`not exists (select 1 from ${message} later
            where later.conversation_id in (${conversation.id}, ${conversation.mergedIntoId})
              and later.created_at > ${message.createdAt}
              and ((later.sender_type = 'human'
                  and later.delivery_status <> 'failed'
                  and not coalesce(later.metadata ? 'campaignId', false))
                or (later.sender_type = 'system'
                  and ${inArray(sql`later.content`, [...QUEUE_EXIT_SYSTEM_MESSAGES])})))`,
        ),
      )
      .orderBy(message.nextAttemptAt, message.id)
      .limit(1)
      .for("update", { of: message, skipLocked: true });
    if (!row) return null;
    const { attempts, markerId, ...handoff } = row;
    const attempt = attempts + 1;
    // A savepoint: an error here fails this handoff only, and keeps it due.
    const emails = await tx
      .transaction((sp) => emailsFor(sp, handoff, base))
      .catch((error: unknown) => {
        logger.warn(
          { attempt, errorName: (error as Error)?.name },
          "Handoff email could not be prepared",
        );
        return null;
      });
    await tx
      .update(message)
      .set({
        nextAttemptAt: emails ? null : nextTryAfter(attempt),
        deliveryAttempts: attempt,
      })
      .where(eq(message.id, markerId));
    return { markerId, attempt, emails };
  });
}

/**
 * The assignee, else the team's members, else owners and admins: the first
 * group with anyone who can open the conversation (a verified member of the
 * workspace, not banned).
 */
async function recipientsOf(tx: AuditTx, handoff: DueHandoff) {
  const { workspaceId } = handoff;
  const [thread] = await tx
    .select({
      assignedUserId: conversation.assignedUserId,
      teamId: conversation.teamId,
    })
    .from(conversation)
    .where(
      and(
        eq(conversation.id, handoff.conversationId),
        eq(conversation.workspaceId, workspaceId),
      ),
    )
    .limit(1);

  const activeMembers = (group: SQL | undefined) =>
    tx
      .select({
        email: user.email,
        accountLocale: user.locale,
        inboxLanguage: member.inboxLanguage,
        reportLocale: member.weeklyReportLocale,
      })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(
        and(
          eq(member.organizationId, workspaceId),
          eq(user.emailVerified, true),
          sql`coalesce(${user.isAnonymous}, false) = false`,
          sql`coalesce(${user.banned}, false) = false`,
          group,
        ),
      );

  if (thread?.assignedUserId) {
    const assignee = await activeMembers(
      eq(member.userId, thread.assignedUserId),
    );
    if (assignee.length > 0) return assignee;
  }
  if (thread?.teamId) {
    const members = await activeMembers(
      exists(
        tx
          .select({ id: teamMember.id })
          .from(teamMember)
          .innerJoin(team, eq(team.id, teamMember.teamId))
          .where(
            and(
              eq(teamMember.teamId, thread.teamId),
              eq(team.organizationId, workspaceId),
              eq(teamMember.userId, member.userId),
            ),
          ),
      ),
    );
    if (members.length > 0) return members;
  }
  return activeMembers(inArray(member.role, ["owner", "admin"]));
}

/**
 * The language of the person's account (#1128), else their inbox language,
 * else their report's, else the default.
 */
export const memberEmailLocale = (recipient: {
  accountLocale: string | null;
  inboxLanguage: string | null;
  reportLocale: string | null;
}): string =>
  [
    recipient.accountLocale,
    recipient.inboxLanguage,
    recipient.reportLocale,
  ].find((value) => LOCALES.some((locale) => locale === value)) ??
  i18nConfig.defaultLocale;

/** One email per recipient, ready to send. */
async function emailsFor(
  tx: AuditTx,
  handoff: DueHandoff,
  base: string,
): Promise<HandoffEmail[]> {
  const recipients = await recipientsOf(tx, handoff);
  const variables = {
    url: new URL(
      `/dashboard/${encodeURIComponent(handoff.slug)}/inbox/${encodeURIComponent(handoff.conversationId)}`,
      base,
    ).toString(),
    agent: handoff.agent,
    workspace: handoff.workspace,
  };
  return recipients.map((recipient) => ({
    to: recipient.email,
    locale: memberEmailLocale(recipient),
    variables,
  }));
}

async function emailHandoff(
  { markerId, attempt, emails }: ClaimedHandoff,
  send: (email: HandoffEmail) => Promise<void>,
): Promise<keyof HandoffEmailResult> {
  if (!emails) return "failed";
  if (emails.length === 0) return "skipped";
  const results = await Promise.allSettled(emails.map((email) => send(email)));
  const errors = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason as unknown] : [],
  );
  if (errors.length === 0) return "sent";

  // Again only when it surely reached nobody.
  const retryAt =
    errors.length === results.length && errors.every(isRefused)
      ? nextTryAfter(attempt)
      : null;
  logger.warn(
    {
      failed: errors.length,
      recipients: results.length,
      attempt,
      isRetried: retryAt !== null,
    },
    "Handoff email failed",
  );
  if (retryAt) {
    await db
      .update(message)
      .set({ nextAttemptAt: retryAt })
      .where(eq(message.id, markerId));
  }
  return errors.length < results.length ? "sent" : "failed";
}

/**
 * Worker pass: emails the handoffs that are due. While email or `URL` is not
 * configured nothing is claimed, so they wait (for a day at most).
 */
export async function sweepHandoffEmails(
  options: { workspaceId?: string } = {},
  deps: HandoffEmailDependencies = {},
): Promise<HandoffEmailResult> {
  const result: HandoffEmailResult = { sent: 0, failed: 0, skipped: 0 };
  const base =
    deps.appUrl === undefined ? process.env.URL?.trim() || null : deps.appUrl;
  if (!base || !(deps.isConfigured ?? isEmailConfigured)()) return result;
  for (let i = 0; i < SWEEP_BATCH; i += 1) {
    const handoff = await claimHandoff(options.workspaceId, base);
    if (!handoff) break;
    result[await emailHandoff(handoff, deps.send ?? sendTemplate)] += 1;
  }
  return result;
}
