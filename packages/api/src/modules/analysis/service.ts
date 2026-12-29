/**
 * Conversation analysis job (issue #477), run by the worker. Each pass
 * claims a few conversations that have a visitor message the last analysis
 * did not read (or a staff reply, while it says a follow-up is needed) and
 * have been quiet for a moment, extracts sentiment, intent, topic,
 * follow-up need, outcome (issue #607: the model's proposal settled by what
 * the database knows, see `outcome.ts`) and the owner's custom fields with
 * one structured-output call (metered like every other AI call), stores them,
 * applies the agent's triage rules and, when the agent has it turned on,
 * hands a conversation that turned negative to a human (the built-in
 * handoff with its "a teammate will reply" notice, as the escalate API
 * does), all in one transaction under the conversation's row lock.
 *
 * Several worker instances may run passes at once: conversations are
 * claimed with SKIP LOCKED and leased through `next_attempt_at`. A failed
 * call backs off and is retried; after MAX_ATTEMPTS the revision is given
 * up and the next visitor message makes the conversation due again.
 */
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lte,
  ne,
  or,
  sql,
} from "@workspace/db";
import {
  agent,
  aiCostEvent,
  conversation,
  conversationAnalysis,
  conversationLabel,
  dbClockUtc,
  label,
  message,
  notification,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import { checkWorkspaceSpendCap } from "../abuse/service";
import { aiConfig, isChatLive, resolveLanguageModel } from "../ai/provider";
import { recordAuditEvent } from "../audit/service";
import { deliverPendingChannelReplies } from "../channels/push";
import { detectVisitorInjection } from "../chat/injection-guard";
import { calculateModelCostUsd } from "../chat/model-gateway";
import {
  identifiedContactOf,
  storeContactReflection,
} from "../contacts/memory";
import {
  REOPEN_SYSTEM_MESSAGES,
  transitionConversation,
} from "../escalation/handoff";
import {
  storeEscalationNotice,
  teammateWillReplyText,
} from "../escalation/notice";
import { lockChatAfterContact } from "../privacy/contact-links";
import { extractConversationAnalysis } from "./extract";
import { deriveConversationOutcome, lastReplyRefused } from "./outcome";
import { analysisRuleValues, triageFromRules } from "./rules";
import { resolveAnalysisSettings } from "./settings";
import { loadOutcomeSignals } from "./signals";

import type { AiConfig } from "../ai/provider";
import type { AuditTx } from "../audit/service";
import type { ExtractedAnalysis, TranscriptLine } from "./extract";
import type { AnalysisRuleValues } from "./rules";
import type { AgentBranding } from "@workspace/db/schema";
import type { LanguageModel } from "ai";

/** A conversation is analysed once it has been quiet this long. */
export const ANALYSIS_IDLE_MS = 60_000;
/** Conversations quiet longer than this are not (re)analysed: no backfill. */
export const ANALYSIS_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;
export const ANALYSIS_BATCH_SIZE = 5;
/** How long a claimed conversation is held by the run analysing it. */
const ANALYSIS_LEASE_MS = 5 * 60_000;
/** Over the AI spend cap: look again this much later. */
const SPEND_CAP_RETRY_MS = 60 * 60_000;
const RETRY_BASE_MS = 60_000;
export const ANALYSIS_MAX_ATTEMPTS = 3;
/** The latest messages the analysis reads. */
const TRANSCRIPT_MESSAGES = 40;
const ARABIC_LETTER = /[؀-ۿ]/;

/** Why the sentiment handoff escalated (as the escalate API's reason). */
export const NEGATIVE_SENTIMENT_REASON = "frustration_detected";

export interface AnalysisDependencies {
  /** The model to call; default: the platform utility model. */
  model?: LanguageModel;
  /** The model name metered; default: the platform utility model's. */
  modelName?: string;
  /** Only this workspace's conversations (tests). */
  workspaceId?: string;
  idleMs?: number;
  batchSize?: number;
}

export interface AnalysisPassResult {
  claimed: number;
  analyzed: number;
  failed: number;
  deferred: number;
  handedOff: number;
}

/** The job runs only with a live model (never the offline fallback). */
export function isConversationAnalysisEnabled(
  config: AiConfig = aiConfig,
): boolean {
  return isChatLive(config);
}

interface ClaimedConversation {
  id: string;
  workspaceId: string;
  /** Tries of the current revision, this one included. */
  attempts: number;
}

const TRANSCRIPT_ROLES = new Set<string>(["visitor", "agent", "human"]);

function isTranscriptRole(value: string): value is TranscriptLine["role"] {
  return TRANSCRIPT_ROLES.has(value);
}

const secondsSql = (ms: number) => sql`make_interval(secs => ${ms / 1000})`;

/** Claims due conversations and leases them to this run. */
async function claimDueConversations(deps: AnalysisDependencies) {
  const idleMs = deps.idleMs ?? ANALYSIS_IDLE_MS;
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({
        id: conversation.id,
        workspaceId: conversation.workspaceId,
        analyzedThrough: conversationAnalysis.analyzedThrough,
      })
      .from(conversation)
      .leftJoin(
        conversationAnalysis,
        eq(conversationAnalysis.conversationId, conversation.id),
      )
      .where(
        and(
          deps.workspaceId
            ? eq(conversation.workspaceId, deps.workspaceId)
            : undefined,
          // Playground threads are the owner's tests.
          ne(conversation.channel, "playground"),
          gte(
            conversation.lastMessageAt,
            sql`${dbClockUtc()} - ${secondsSql(ANALYSIS_LOOKBACK_MS)}`,
          ),
          lte(
            conversation.lastMessageAt,
            sql`${dbClockUtc()} - ${secondsSql(idleMs)}`,
          ),
          or(
            isNull(conversationAnalysis.nextAttemptAt),
            lte(conversationAnalysis.nextAttemptAt, dbClockUtc()),
          ),
          // A visitor message the last analysis did not read, or a staff
          // reply to a conversation it said needs a follow-up (the reply
          // may be that follow-up).
          sql`exists (select 1 from ${message}
            where ${message.conversationId} = ${conversation.id}
              and (${message.senderType} = 'visitor'
                or (${message.senderType} = 'human'
                  and ${conversationAnalysis.needsFollowUp}))
              and ${message.createdAt} > coalesce(${conversationAnalysis.analyzedThrough}, '-infinity'::timestamp))`,
        ),
      )
      .orderBy(asc(conversation.lastMessageAt), asc(conversation.id))
      .limit(deps.batchSize ?? ANALYSIS_BATCH_SIZE)
      .for("update", { of: conversation, skipLocked: true });
    if (rows.length === 0) return [];

    const leased = await tx
      .insert(conversationAnalysis)
      .values(
        rows.map((row) => ({
          conversationId: row.id,
          workspaceId: row.workspaceId,
          attempts: 1,
          nextAttemptAt: sql`${dbClockUtc()} + ${secondsSql(ANALYSIS_LEASE_MS)}`,
        })),
      )
      .onConflictDoUpdate({
        target: conversationAnalysis.conversationId,
        set: {
          attempts: sql`${conversationAnalysis.attempts} + 1`,
          nextAttemptAt: sql`${dbClockUtc()} + ${secondsSql(ANALYSIS_LEASE_MS)}`,
        },
      })
      .returning({
        conversationId: conversationAnalysis.conversationId,
        attempts: conversationAnalysis.attempts,
      });
    const attempts = new Map(
      leased.map((row) => [row.conversationId, row.attempts]),
    );
    return rows.map((row): ClaimedConversation => ({
      id: row.id,
      workspaceId: row.workspaceId,
      attempts: attempts.get(row.id) ?? ANALYSIS_MAX_ATTEMPTS,
    }));
  });
}

/** The latest visitor, AI and staff messages, oldest first. */
async function loadTranscript(conversationId: string) {
  const rows = await db
    .select({
      senderType: message.senderType,
      content: message.content,
      isRefusal: message.isRefusal,
      // Full precision (microseconds): a Date would round it down, and the
      // message would look newer than what was analysed forever.
      createdAt: sql<string>`${message.createdAt}::text`,
    })
    .from(message)
    .where(
      and(
        eq(message.conversationId, conversationId),
        inArray(message.senderType, ["visitor", "agent", "human"]),
      ),
    )
    .orderBy(desc(message.createdAt), desc(message.id))
    .limit(TRANSCRIPT_MESSAGES);
  // What this analysis read: a later visitor message (or staff reply, see
  // the claim) makes it due again. Nothing to analyse without a visitor.
  const through = rows.some((row) => row.senderType === "visitor")
    ? rows.find(
        (row) => row.senderType === "visitor" || row.senderType === "human",
      )?.createdAt
    : undefined;
  const transcript = [...rows].reverse().flatMap((row): TranscriptLine[] =>
    isTranscriptRole(row.senderType)
      ? [
          {
            role: row.senderType,
            content: row.content,
            ...(row.isRefusal ? { refused: true } : {}),
          },
        ]
      : [],
  );
  return { through, transcript };
}

function analysisLanguage(
  branding: AgentBranding | null,
  transcript: TranscriptLine[],
): "ar" | "en" {
  if (branding?.language) return branding.language;
  const visitorText = transcript
    .filter((line) => line.role === "visitor")
    .map((line) => line.content)
    .join(" ");
  return ARABIC_LETTER.test(visitorText) ? "ar" : "en";
}

async function recordUsage(input: {
  workspaceId: string;
  agentId: string;
  model: string;
  status: "completed" | "aborted" | "errored";
  promptTokens: number;
  completionTokens: number;
}) {
  if (input.promptTokens <= 0 && input.completionTokens <= 0) return;
  try {
    await db.insert(aiCostEvent).values({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      model: input.model,
      promptTokens: input.promptTokens,
      completionTokens: input.completionTokens,
      estimatedCostUsd: calculateModelCostUsd(
        input.model,
        input.promptTokens,
        input.completionTokens,
      ).toFixed(6),
      status: input.status,
    });
  } catch (error) {
    logger.error(
      { errorName: error instanceof Error ? error.name : "Error" },
      "Recording conversation analysis usage failed",
    );
  }
}

const timestampSql = (value: string) => sql`${value}::timestamp`;

/** The newest visitor or staff message, when the run did not read it. */
const latestDueMessageSql = (conversationId: string) =>
  sql`(select max(${message.createdAt}) from ${message}
    where ${message.conversationId} = ${conversationId}
      and ${message.senderType} in ('visitor', 'human'))`;

/**
 * The claim ends without a result: back off, or give the revision up (it
 * is marked read, so only a new visitor message makes it due again).
 */
async function releaseFailed(
  conversationId: string,
  attempts: number,
  through?: string,
) {
  const givesUp = attempts >= ANALYSIS_MAX_ATTEMPTS;
  await db
    .update(conversationAnalysis)
    .set(
      givesUp
        ? {
            attempts: 0,
            nextAttemptAt: null,
            analyzedThrough: through
              ? timestampSql(through)
              : latestDueMessageSql(conversationId),
          }
        : {
            nextAttemptAt: sql`${dbClockUtc()} + ${secondsSql(
              RETRY_BASE_MS * 4 ** (attempts - 1),
            )}`,
          },
    )
    .where(eq(conversationAnalysis.conversationId, conversationId));
}

function previousRuleValues(
  row: typeof conversationAnalysis.$inferSelect | undefined,
): AnalysisRuleValues | null {
  if (!row?.analyzedAt || !row.sentiment) return null;
  return analysisRuleValues({
    sentiment: row.sentiment,
    intent: row.intent ?? "",
    topic: row.topic ?? "",
    needsFollowUp: row.needsFollowUp,
    fields: row.fields ?? {},
  });
}

/**
 * Whether the conversation was reopened after the stored analysis read it
 * (`analyzed_through`, compared in SQL at full timestamp precision).
 */
async function reopenedSinceAnalysis(tx: AuditTx, conversationId: string) {
  const [reopen] = await tx
    .select({ id: message.id })
    .from(message)
    .where(
      and(
        eq(message.conversationId, conversationId),
        eq(message.senderType, "system"),
        inArray(message.content, [...REOPEN_SYSTEM_MESSAGES]),
        gt(
          message.createdAt,
          sql`(select ${conversationAnalysis.analyzedThrough}
            from ${conversationAnalysis}
            where ${conversationAnalysis.conversationId} = ${conversationId})`,
        ),
      ),
    )
    .limit(1);
  return reopen !== undefined;
}

/**
 * Stores the result and applies the newly matching rules, under the
 * conversation's row lock. Returns what the handoff decision needs.
 */
async function storeAnalysis(input: {
  workspaceId: string;
  conversationId: string;
  modelName: string;
  through: string;
  analysis: ExtractedAnalysis;
  /** The latest AI reply was a refusal (the unresolved-inquiry signal). */
  lastReplyRefused: boolean;
  settings: ReturnType<typeof resolveAnalysisSettings>;
  /** The identified contact the reflection is for (issue #603). */
  memoryContactId: string | null;
  /**
   * What the customer reads when the conversation is handed off; null when
   * this result does not hand off (handoff off, or not negative).
   */
  handoffNotice: string | null;
}): Promise<{ handedOff: boolean } | null> {
  return db.transaction(async (tx) => {
    // The contact first (issue #1220): the reflection stored below points at
    // it, and a contact merge locks it before its chats.
    await lockChatAfterContact(tx, input);
    const [conv] = await tx
      .select({
        status: conversation.status,
        priority: conversation.priority,
        channel: conversation.channel,
      })
      .from(conversation)
      .where(
        and(
          eq(conversation.id, input.conversationId),
          eq(conversation.workspaceId, input.workspaceId),
        ),
      )
      .limit(1);
    if (!conv) return null;
    const [previous] = await tx
      .select()
      .from(conversationAnalysis)
      .where(eq(conversationAnalysis.conversationId, input.conversationId))
      .limit(1);
    // Already negative before: a conversation a teammate handed back to the
    // AI is not escalated again for the same mood, unless it was reopened
    // since (a new episode). Checked before the new analysis is stored.
    const repeatsMood =
      input.handoffNotice !== null &&
      previous?.sentiment === "negative" &&
      !(await reopenedSinceAnalysis(tx, input.conversationId));

    const { analysis } = input;
    // Only a conversation that turns negative while the AI answers it.
    const notice = input.handoffNotice;
    const handsOff =
      notice !== null && !repeatsMood && conv.status === "active";
    const signals = await loadOutcomeSignals(tx, input);
    const outcome = deriveConversationOutcome({
      model: analysis.outcome,
      needsFollowUp: analysis.needsFollowUp,
      signals: {
        ...signals,
        // This result hands it to a person.
        humanInvolved: signals.humanInvolved || handsOff,
        lastReplyRefused: input.lastReplyRefused,
      },
    });
    await tx
      .update(conversationAnalysis)
      .set({
        sentiment: analysis.sentiment,
        intent: analysis.intent,
        topic: analysis.topic,
        needsFollowUp: analysis.needsFollowUp,
        outcome,
        fields: analysis.fields,
        model: input.modelName,
        analyzedThrough: timestampSql(input.through),
        analyzedAt: dbClockUtc(),
        attempts: 0,
        nextAttemptAt: null,
      })
      .where(eq(conversationAnalysis.conversationId, input.conversationId));
    if (input.memoryContactId && analysis.reflection) {
      await storeContactReflection(tx, {
        workspaceId: input.workspaceId,
        contactId: input.memoryContactId,
        conversationId: input.conversationId,
        model: input.modelName,
        ...analysis.reflection,
      });
    }

    const triage = triageFromRules(
      input.settings.rules,
      previousRuleValues(previous),
      analysisRuleValues(analysis),
    );
    const diff: Record<string, unknown> = {};
    if (triage.priority && triage.priority !== conv.priority) {
      await tx
        .update(conversation)
        .set({ priority: triage.priority })
        .where(
          and(
            eq(conversation.id, input.conversationId),
            eq(conversation.workspaceId, input.workspaceId),
          ),
        );
      diff.priority = { from: conv.priority, to: triage.priority };
    }
    if (triage.labelIds.length > 0) {
      // Labels deleted since the rule was saved are skipped; the share lock
      // keeps the rest from being deleted under this insert.
      const labels = await tx
        .select({ id: label.id })
        .from(label)
        .where(
          and(
            eq(label.workspaceId, input.workspaceId),
            inArray(label.id, triage.labelIds),
          ),
        )
        .for("share");
      const added =
        labels.length > 0
          ? await tx
              .insert(conversationLabel)
              .values(
                labels.map((row) => ({
                  conversationId: input.conversationId,
                  labelId: row.id,
                  workspaceId: input.workspaceId,
                })),
              )
              .onConflictDoNothing()
              .returning({ labelId: conversationLabel.labelId })
          : [];
      if (added.length > 0) diff.labelIds = added.map((row) => row.labelId);
    }
    if (Object.keys(diff).length > 0) {
      await recordAuditEvent(
        {
          workspaceId: input.workspaceId,
          actorType: "system",
          action: "conversation.update",
          resourceType: "conversation",
          resourceId: input.conversationId,
          diff: { ...diff, source: "analysis_rule" },
        },
        tx,
      );
    }

    if (handsOff && notice !== null) {
      await transitionConversation(
        {
          workspaceId: input.workspaceId,
          conversationId: input.conversationId,
          event: "escalate",
          actor: { type: "system" },
          reason: NEGATIVE_SENTIMENT_REASON,
          onlyFrom: ["active"],
        },
        tx,
      );
      // The customer is told, as on the escalate API (WhatsApp: sent).
      await storeEscalationNotice(
        tx,
        { id: input.conversationId, channel: conv.channel },
        input.workspaceId,
        notice,
      );
      await tx.insert(notification).values({
        workspaceId: input.workspaceId,
        type: "escalation",
        title: "A conversation needs a person",
        body: `Reason: ${NEGATIVE_SENTIMENT_REASON}`,
        resourceRef: input.conversationId,
      });
    }
    return { handedOff: handsOff };
  });
}

type Outcome = "analyzed" | "failed" | "deferred" | "handedOff";

async function analyzeConversation(
  claimed: ClaimedConversation,
  deps: AnalysisDependencies,
): Promise<Outcome> {
  const [row] = await db
    .select({
      agentId: conversation.agentId,
      analysisSettings: agent.analysisSettings,
      branding: agent.branding,
    })
    .from(conversation)
    .innerJoin(
      agent,
      and(
        eq(agent.id, conversation.agentId),
        eq(agent.workspaceId, conversation.workspaceId),
      ),
    )
    .where(
      and(
        eq(conversation.id, claimed.id),
        eq(conversation.workspaceId, claimed.workspaceId),
      ),
    )
    .limit(1);
  const { through, transcript } = row
    ? await loadTranscript(claimed.id)
    : { through: undefined, transcript: [] };
  if (!row || !through) {
    // Nothing to analyse: give this revision up rather than retry it.
    await releaseFailed(claimed.id, ANALYSIS_MAX_ATTEMPTS);
    return "failed";
  }

  const spend = await checkWorkspaceSpendCap(claimed.workspaceId);
  if (!spend.allowed) {
    await db
      .update(conversationAnalysis)
      .set({
        attempts: sql`greatest(${conversationAnalysis.attempts} - 1, 0)`,
        nextAttemptAt: sql`${dbClockUtc()} + ${secondsSql(SPEND_CAP_RETRY_MS)}`,
      })
      .where(eq(conversationAnalysis.conversationId, claimed.id));
    return "deferred";
  }

  const settings = resolveAnalysisSettings(row.analysisSettings);
  const language = analysisLanguage(row.branding, transcript);
  const modelName = deps.modelName ?? aiConfig.utilityModel;
  // Per-contact memory (issue #603): the same call reflects on the
  // conversation for an identified contact; anonymous visitors get none.
  // A visitor turn the injection guard flags (#606) could be reworded
  // into a reflection that reads like an instruction: no memory then.
  const hasFlaggedTurn = transcript.some(
    (line) => line.role === "visitor" && detectVisitorInjection(line.content),
  );
  const memoryContactId = hasFlaggedTurn
    ? null
    : await identifiedContactOf(claimed.workspaceId, claimed.id);
  const result = await extractConversationAnalysis({
    model: deps.model ?? resolveLanguageModel(modelName),
    language,
    fields: settings.fields,
    transcript,
    reflect: memoryContactId !== null,
  });
  await recordUsage({
    workspaceId: claimed.workspaceId,
    agentId: row.agentId,
    model: modelName,
    status: result.ok ? "completed" : result.status,
    ...result.usage,
  });
  if (!result.ok) {
    await releaseFailed(claimed.id, claimed.attempts, through);
    return "failed";
  }

  const stored = await storeAnalysis({
    workspaceId: claimed.workspaceId,
    conversationId: claimed.id,
    modelName,
    through,
    analysis: result.analysis,
    lastReplyRefused: lastReplyRefused(transcript),
    settings,
    memoryContactId,
    // In the agent's language (else the customer's), like its replies.
    handoffNotice:
      settings.negativeSentimentHandoff &&
      result.analysis.sentiment === "negative"
        ? await teammateWillReplyText(language)
        : null,
  });
  if (!stored?.handedOff) return "analyzed";
  // A pushed channel's notice was stored `pending`: push it now that it
  // committed (a no-op for other channels; a failed push is settled on the
  // message).
  await deliverPendingChannelReplies({
    workspaceId: claimed.workspaceId,
    conversationId: claimed.id,
  }).catch((error: unknown) => {
    logger.error(
      { error, conversationId: claimed.id },
      "Pushing the handoff notice failed",
    );
  });
  return "handedOff";
}

/** One pass: claims a small batch of due conversations and analyses them. */
export async function analyzeDueConversations(
  deps: AnalysisDependencies = {},
): Promise<AnalysisPassResult> {
  const result: AnalysisPassResult = {
    claimed: 0,
    analyzed: 0,
    failed: 0,
    deferred: 0,
    handedOff: 0,
  };
  const claimed = await claimDueConversations(deps);
  result.claimed = claimed.length;
  for (const row of claimed) {
    let outcome: Outcome;
    try {
      outcome = await analyzeConversation(row, deps);
    } catch (error) {
      logger.error(
        { errorName: error instanceof Error ? error.name : "Error" },
        "Conversation analysis failed",
      );
      outcome = "failed";
      // Back off (and give up after the last try) instead of waiting out
      // the lease and calling the model again every few minutes.
      await releaseFailed(row.id, row.attempts).catch(() => undefined);
    }
    if (outcome === "handedOff") {
      result.analyzed += 1;
      result.handedOff += 1;
    } else {
      result[outcome] += 1;
    }
  }
  return result;
}
