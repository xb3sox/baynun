import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { processDueAbandonedCarts } from "@workspace/api/abandoned-carts";
import { runAiMarginAlertPass } from "@workspace/api/ai-margin-alerts";
import { sweepNoticeEmails } from "@workspace/api/appointment-email-outbox";
import { deleteExpiredAuditExports } from "@workspace/api/audit-retention";
import { SELECTED_BILLING_PROVIDER } from "@workspace/api/billing-provider";
import { runTrialEndingPass } from "@workspace/api/billing-trial-ending";
import { runWinBackPass } from "@workspace/api/billing-win-back";
import {
  analyzeDueConversations,
  isConversationAnalysisEnabled,
} from "@workspace/api/conversation-analysis";
import { deleteExpiredDemoBots } from "@workspace/api/demo-retention";
import { sweepEmailOutbox } from "@workspace/api/email-outbox";
import { sweepHandoffEmails } from "@workspace/api/handoff-emails";
import { runHealthDigestPass } from "@workspace/api/health-digest";
import {
  AUTOMATION_BATCH_SIZE,
  processDueAutomationEvents,
  pruneAutomationRunLog,
} from "@workspace/api/inbox-automation";
import { SLA_SWEEP_BATCH_SIZE, sweepSla } from "@workspace/api/inbox-sla";
import {
  drainSallaResyncRequests,
  enqueueDueSourceResyncs,
  insertActiveSourceJob,
} from "@workspace/api/knowledge-schedule";
import {
  isMailboxOAuthEnabled,
  runMailboxMaintenance,
} from "@workspace/api/mailbox-push";
import { sweepMetaOutbox } from "@workspace/api/meta-outbox";
import { isMissionsEnabled, runMissionPass } from "@workspace/api/missions";
import {
  RETENTION_SWEEP_BATCH_SIZE,
  sweepExpiredConversations,
} from "@workspace/api/privacy-retention";
import { sweepTelegramOutbox } from "@workspace/api/telegram-outbox";
import {
  getVoiceDialer,
  runVoiceCampaignPass,
} from "@workspace/api/voice-campaigns";
import { deleteStaleWaitlistEntries } from "@workspace/api/waitlist-retention";
import { dispatchDueWebhookEvents } from "@workspace/api/webhook-outbox";
import {
  isFullWeeklyReportPass,
  sendDueWeeklyReports,
} from "@workspace/api/weekly-report";
import { runCampaignPass } from "@workspace/api/whatsapp-campaigns";
import {
  processNextWhatsAppSendJob,
  sweepWhatsAppOutbox,
} from "@workspace/api/whatsapp-outbox";
import {
  claimAndProcessNextJob,
  deleteFinishedMigrationStage,
  RETRY_BASE_DELAY_MS,
  RETRY_MAX_DELAY_MS,
} from "@workspace/api/worker";
import { and, eq, gte, inArray, isNull, lt, or, sql } from "@workspace/db";
import { dataSource, dbClockUtc, ingestionJob } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger, safeErrorSummary } from "@workspace/shared/logger";

import { DEFAULT_DRAIN_TIMEOUT_MS, flushBudgetMs } from "./drain";
import {
  createLoopWatch,
  RECORD_INTERVAL_MS,
  startHeartbeat,
} from "./heartbeat";

import type { LoopPass, LoopWatch, WorkerLoopName } from "./heartbeat";
import type { AbandonedCartPassResult } from "@workspace/api/abandoned-carts";
import type { MarginAlertPassResult } from "@workspace/api/ai-margin-alerts";
import type { NoticeEmailDependencies } from "@workspace/api/appointment-email-outbox";
import type { ReconcileResult } from "@workspace/api/billing-reconcile";
import type { TrialEndingPassResult } from "@workspace/api/billing-trial-ending";
import type { WinBackPassResult } from "@workspace/api/billing-win-back";
import type { AnalysisPassResult } from "@workspace/api/conversation-analysis";
import type { HandoffEmailDependencies } from "@workspace/api/handoff-emails";
import type { HealthDigestPassResult } from "@workspace/api/health-digest";
import type { AutomationPassOptions } from "@workspace/api/inbox-automation";
import type { SlaSweepOptions } from "@workspace/api/inbox-sla";
import type { SourceScheduleDependencies } from "@workspace/api/knowledge-schedule";
import type { MissionPassResult } from "@workspace/api/missions";
import type { RetentionSweepDependencies } from "@workspace/api/privacy-retention";
import type { VoiceCampaignPassResult } from "@workspace/api/voice-campaigns";
import type { WebhookDeliveryDeps } from "@workspace/api/webhook-outbox";
import type { WeeklyReportDependencies } from "@workspace/api/weekly-report";
import type { CampaignPassResult } from "@workspace/api/whatsapp-campaigns";
import type {
  WhatsAppOutboxDependencies,
  WhatsAppSendOutcome,
} from "@workspace/api/whatsapp-outbox";
import type {
  IndexerDependencies,
  IngestionOutcome,
} from "@workspace/api/worker";
import type { SQL } from "@workspace/db";

const MAX_ATTEMPTS = 3;
const DEFAULT_STALE_AFTER_MS = 15 * 60 * 1000;
const DEFAULT_POLL_INTERVAL_MS = 2_000;
const DEFAULT_MAX_RSS_MB = 512;
/** RSS is sampled on its own timer, so a hung job cannot hide a breach. */
const DEFAULT_MEMORY_CHECK_INTERVAL_MS = 5_000;
const DEFAULT_OUTBOX_SWEEP_INTERVAL_MS = 60_000;
/** One appointment notice email pass (a small batch of due emails) this often. */
const DEFAULT_NOTICE_EMAIL_INTERVAL_MS = 15_000;
/** One pass over the handoffs nobody answered (a small batch) this often. */
const DEFAULT_HANDOFF_EMAIL_INTERVAL_MS = 30_000;
/** One outbound webhook pass (a small batch of due deliveries) this often. */
const DEFAULT_WEBHOOK_INTERVAL_MS = 5_000;
/** One Telegram outbox sweep (replies no push is left to send) this often. */
const DEFAULT_TELEGRAM_OUTBOX_INTERVAL_MS = 30_000;
/** One WhatsApp campaign pass this often while nothing could be queued. */
const DEFAULT_CAMPAIGN_INTERVAL_MS = 5_000;
/** One mission pass (follow-ups, reply judgments) this often when idle. */
const DEFAULT_MISSION_INTERVAL_MS = 15_000;
/** One outbound call campaign pass this often when idle. */
const DEFAULT_VOICE_CAMPAIGN_INTERVAL_MS = 15_000;
/** One Messenger and Instagram outbox sweep (replies no push sends) this often. */
const DEFAULT_META_OUTBOX_INTERVAL_MS = 30_000;
/** One email outbox sweep (staff replies no request sends) this often. */
const DEFAULT_EMAIL_OUTBOX_INTERVAL_MS = 30_000;
/** One Gmail watch / Graph subscription renewal pass this often (#523). */
const DEFAULT_MAILBOX_PUSH_INTERVAL_MS = 15 * 60_000;
/** One Moyasar reconciliation pass this often (each pass is one small batch). */
const DEFAULT_BILLING_RECONCILE_INTERVAL_MS = 5 * 60_000;
/** Ceiling for the pass interval while Moyasar rate-limits or errors. */
const MAX_BILLING_RECONCILE_INTERVAL_MS = 60 * 60_000;
/** One inbox SLA pass (alerts and outcomes, one batch) this often. */
const DEFAULT_SLA_SWEEP_INTERVAL_MS = 30_000;
/** One conversation analysis pass (a small batch) this often when idle. */
const DEFAULT_CONVERSATION_ANALYSIS_INTERVAL_MS = 15_000;
/** One scheduled re-sync tick (queues due website sources) this often. */
const DEFAULT_SOURCE_SCHEDULE_INTERVAL_MS = 5 * 60_000;
/** One conversation retention pass (one batch) this often. */
const DEFAULT_RETENTION_SWEEP_INTERVAL_MS = 60 * 60_000;
/** One weekly report pass (a small batch of due recipients) this often. */
const DEFAULT_WEEKLY_REPORT_INTERVAL_MS = 15 * 60_000;
/** One inbox automation pass (a small batch of queued events) this often. */
const DEFAULT_AUTOMATION_INTERVAL_MS = 2_000;
/** Old rule runs are pruned this often (one batch per prune). */
const AUTOMATION_PRUNE_INTERVAL_MS = 60 * 60_000;
/** One AI margin alert pass (the month's report, platform-wide) this often. */
const DEFAULT_AI_MARGIN_ALERT_INTERVAL_MS = 60 * 60_000;
/** One health digest pass (sends once per ISO week) this often. */
const DEFAULT_HEALTH_DIGEST_INTERVAL_MS = 60 * 60_000;
/** One win-back email pass (cancels 14 days old, one batch) this often. */
const DEFAULT_WIN_BACK_INTERVAL_MS = 60 * 60_000;
/** One trial-ending email pass (trials in their last 3 days) this often. */
const DEFAULT_TRIAL_ENDING_INTERVAL_MS = 60 * 60_000;
/** One abandoned-cart reminder pass (a small batch of due carts) this often. */
const DEFAULT_ABANDONED_CART_INTERVAL_MS = 60_000;
const DEFAULT_LIVENESS_INTERVAL_MS = 15_000;
/** Touched while the worker runs; the Docker HEALTHCHECK reads its mtime. */
export const DEFAULT_LIVENESS_FILE = join(tmpdir(), "baynun-worker.alive");

export interface EnqueueIngestionJobInput {
  workspaceId: string;
  sourceId: string;
  idempotencyKey: string;
}

export interface JobQueueOptions {
  workspaceId?: string;
}

export interface IJobQueue {
  enqueue(input: EnqueueIngestionJobInput): Promise<{ jobId: string }>;
  claimAndProcessNext(
    deps?: IndexerDependencies,
    options?: JobQueueOptions,
  ): Promise<IngestionOutcome | null>;
  reapStaleJobs(
    staleAfterMs?: number,
    options?: JobQueueOptions,
  ): Promise<{ requeued: number; failed: number }>;
}

export async function reapStaleIngestionJobs(
  staleAfterMs = DEFAULT_STALE_AFTER_MS,
  options: JobQueueOptions = {},
): Promise<{ requeued: number; failed: number }> {
  const now = new Date();
  const cutoff = new Date(now.getTime() - staleAfterMs);
  // The lease is the heartbeat; rows claimed before it existed fall back to
  // startedAt. A job still heartbeating is never requeued, however long.
  const leaseExpired = or(
    lt(ingestionJob.heartbeatAt, cutoff),
    and(isNull(ingestionJob.heartbeatAt), lt(ingestionJob.startedAt, cutoff)),
  );
  const workspaceCond = options.workspaceId
    ? eq(ingestionJob.workspaceId, options.workspaceId)
    : undefined;
  const sourceWorkspaceCond = options.workspaceId
    ? eq(dataSource.workspaceId, options.workspaceId)
    : undefined;

  // Staged vectors of a migration that ended (however it ended) are dropped.
  await deleteFinishedMigrationStage(options.workspaceId);

  return db.transaction(async (tx) => {
    // SKIP LOCKED: a row still locked by an abandoned attempt must not stall
    // the reaper (and so every worker's claim loop) behind it.
    const expiredJobs = (attemptsCond: SQL) =>
      tx
        .select({ id: ingestionJob.id })
        .from(ingestionJob)
        .where(
          and(
            eq(ingestionJob.status, "processing"),
            leaseExpired,
            attemptsCond,
            workspaceCond,
          ),
        )
        .for("update", { skipLocked: true });

    const requeuedRows = await tx
      .update(ingestionJob)
      .set({
        status: "queued",
        startedAt: null,
        heartbeatAt: null,
        nextAttemptAt: sql`${now.toISOString()}::timestamp + make_interval(secs => least(${RETRY_BASE_DELAY_MS / 1000}::float8 * power(2, greatest(${ingestionJob.attempts} - 1, 0)), ${RETRY_MAX_DELAY_MS / 1000}::float8))`,
        errorMessage: "Requeued after stale processing timeout",
      })
      .where(
        inArray(
          ingestionJob.id,
          expiredJobs(lt(ingestionJob.attempts, MAX_ATTEMPTS)),
        ),
      )
      .returning({ id: ingestionJob.id, sourceId: ingestionJob.sourceId });

    // An agent-wide job (embedding migration) has no source to move.
    const requeuedSourceIds = requeuedRows.flatMap((r) =>
      r.sourceId ? [r.sourceId] : [],
    );
    if (requeuedSourceIds.length > 0) {
      await tx
        .update(dataSource)
        .set({ status: "pending" })
        .where(
          and(
            inArray(dataSource.id, requeuedSourceIds),
            eq(dataSource.status, "indexing"),
            sourceWorkspaceCond,
          ),
        );
    }

    const failedRows = await tx
      .update(ingestionJob)
      .set({
        status: "failed",
        // The database clock, like a source's updatedAt (failed-refresh check).
        completedAt: dbClockUtc(),
        heartbeatAt: null,
        // A job that will not run again keeps no copy of its inline text.
        payload: null,
        errorMessage:
          "Exceeded maximum attempts after stale processing timeout",
      })
      .where(
        inArray(
          ingestionJob.id,
          expiredJobs(gte(ingestionJob.attempts, MAX_ATTEMPTS)),
        ),
      )
      .returning({ id: ingestionJob.id, sourceId: ingestionJob.sourceId });

    const failedSourceIds = failedRows.flatMap((r) =>
      r.sourceId ? [r.sourceId] : [],
    );
    if (failedSourceIds.length > 0) {
      await tx
        .update(dataSource)
        .set({ status: "failed" })
        .where(
          and(
            inArray(dataSource.id, failedSourceIds),
            inArray(dataSource.status, ["pending", "indexing"]),
            sourceWorkspaceCond,
          ),
        );
    }

    return {
      requeued: requeuedRows.length,
      failed: failedRows.length,
    };
  });
}

export function createPostgresJobQueue(): IJobQueue {
  return {
    async enqueue(input: EnqueueIngestionJobInput): Promise<{ jobId: string }> {
      const row = await insertActiveSourceJob(db, input);
      if (row) return { jobId: row.id };

      // Already queued or running: answer with that run.
      const [active] = await db
        .select({ id: ingestionJob.id })
        .from(ingestionJob)
        .where(
          and(
            eq(ingestionJob.sourceId, input.sourceId),
            inArray(ingestionJob.status, ["queued", "processing"]),
          ),
        )
        .limit(1);
      if (!active) {
        throw new Error("Failed to enqueue ingestion job");
      }
      return { jobId: active.id };
    },

    async claimAndProcessNext(
      deps: IndexerDependencies = {},
      options: JobQueueOptions = {},
    ): Promise<IngestionOutcome | null> {
      return claimAndProcessNextJob(deps, options);
    },

    async reapStaleJobs(
      staleAfterMs = DEFAULT_STALE_AFTER_MS,
      options: JobQueueOptions = {},
    ): Promise<{ requeued: number; failed: number }> {
      return reapStaleIngestionJobs(staleAfterMs, options);
    },
  };
}

export async function runWorkerTick(
  deps: IndexerDependencies = {},
  staleAfterMs = DEFAULT_STALE_AFTER_MS,
  options: JobQueueOptions = {},
  signal?: AbortSignal,
): Promise<{
  outcome: IngestionOutcome | null;
  reaped: { requeued: number; failed: number };
}> {
  const reaped = await reapStaleIngestionJobs(staleAfterMs, options);
  // Shutdown may have started while reaping: claim nothing new.
  if (signal?.aborted) return { outcome: null, reaped };
  const outcome = await claimAndProcessNextJob(deps, { ...options, signal });
  return { outcome, reaped };
}

/** Sends at most one due WhatsApp message. */
export function runWhatsAppOutboxTick(
  deps: WhatsAppOutboxDependencies = {},
  options: JobQueueOptions = {},
): Promise<WhatsAppSendOutcome | null> {
  return processNextWhatsAppSendJob(deps, options);
}

/** Outbox backfill + unconfirmed-send sweep; failures are logged only. */
async function sweepOutboxSafely(options: JobQueueOptions): Promise<void> {
  try {
    const swept = await sweepWhatsAppOutbox(options);
    if (swept.enqueued + swept.expired + swept.unconfirmed > 0) {
      logger.info(swept, "WhatsApp outbox swept");
    }
  } catch (error) {
    logger.error(safeErrorSummary(error), "WhatsApp outbox sweep failed");
  }
}

function currentRssMb(): number {
  return Math.round(process.memoryUsage().rss / (1024 * 1024));
}

function waitWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Sleeps until the next pass; a loop that only waits is never stuck. */
function waitForNextPass(
  ms: number,
  options: Pick<WorkerLoopOptions, "pass" | "signal">,
): Promise<void> {
  options.pass?.idle();
  return waitWithSignal(ms, options.signal);
}

export interface WorkerLoopOptions {
  pollIntervalMs?: number;
  staleAfterMs?: number;
  maxRssMb?: number;
  memoryCheckIntervalMs?: number;
  /** RSS sampler, injectable for tests. */
  readRssMb?: () => number;
  maxIterations?: number;
  workspaceId?: string;
  signal?: AbortSignal;
  deps?: IndexerDependencies;
  whatsappDeps?: WhatsAppOutboxDependencies;
  outboxSweepIntervalMs?: number;
  noticeEmailIntervalMs?: number;
  noticeEmailDeps?: NoticeEmailDependencies;
  handoffEmailIntervalMs?: number;
  /** Null turns the "a customer is waiting" emails off (tests). */
  handoffEmailDeps?: HandoffEmailDependencies | null;
  webhookIntervalMs?: number;
  webhookDeps?: WebhookDeliveryDeps;
  telegramOutboxIntervalMs?: number;
  /** One Telegram outbox sweep; null turns it off. */
  telegramOutbox?: (() => Promise<{ conversations: number }>) | null;
  campaignIntervalMs?: number;
  /** One WhatsApp campaign pass; null turns it off. */
  campaigns?: (() => Promise<CampaignPassResult>) | null;
  missionIntervalMs?: number;
  /**
   * One mission pass; null turns it off. Default: on when a live model is
   * configured (missions judge replies with it).
   */
  missions?: (() => Promise<MissionPassResult>) | null;
  voiceCampaignIntervalMs?: number;
  /**
   * One outbound call campaign pass; null turns it off. Default: on once a
   * telephony dialer is configured (#481); calls are refused until then.
   */
  voiceCampaigns?: (() => Promise<VoiceCampaignPassResult>) | null;
  billingReconcileIntervalMs?: number;
  /** One reconciliation pass; null turns it off. Default: Moyasar if configured. */
  billingReconcile?: (() => Promise<ReconcileResult>) | null;
  conversationAnalysisIntervalMs?: number;
  /**
   * One conversation analysis pass; null turns it off. Default: on when a
   * live model is configured (never the offline fallback).
   */
  conversationAnalysis?: (() => Promise<AnalysisPassResult>) | null;
  sourceScheduleIntervalMs?: number;
  /** Overrides for the scheduled re-sync tick; null turns it off. */
  sourceScheduleDeps?: SourceScheduleDependencies | null;
  retentionSweepIntervalMs?: number;
  /** Overrides for the conversation retention sweep; null turns it off. */
  retentionDeps?: RetentionSweepDependencies | null;
  /**
   * Deletes waitlist entries unconfirmed after 30 days (#582), in the
   * retention sweep; null turns it off. Default: on, except in a worker
   * scoped to one workspace (the waitlist is platform-wide).
   */
  waitlistSweep?: (() => Promise<number>) | null;
  /**
   * Deletes unclaimed demo bots past their 14 days (#580), in the retention
   * sweep; null turns it off. Default as for the waitlist sweep.
   */
  demoSweep?: (() => Promise<number>) | null;
  /**
   * Deletes stored audit exports past their retention period (#996), in the
   * retention sweep; null turns it off. Default as for the waitlist sweep.
   */
  auditExportSweep?: (() => Promise<number>) | null;
  weeklyReportIntervalMs?: number;
  /** Overrides for the weekly email report; null turns it off. */
  weeklyReportDeps?: WeeklyReportDependencies | null;
  automationIntervalMs?: number;
  /** Overrides for inbox automation rules; null turns them off. */
  automationDeps?: Omit<AutomationPassOptions, "workspaceId"> | null;
  slaSweepIntervalMs?: number;
  /** Overrides for the inbox SLA sweep; null turns it off. */
  slaSweepDeps?: Omit<SlaSweepOptions, "workspaceId"> | null;
  metaOutboxIntervalMs?: number;
  /** One Messenger and Instagram outbox sweep; null turns it off. */
  metaOutbox?: (() => Promise<{ conversations: number }>) | null;
  emailOutboxIntervalMs?: number;
  /** One email outbox sweep (staff replies); null turns it off. */
  emailOutbox?: (() => Promise<{ conversations: number }>) | null;
  mailboxPushIntervalMs?: number;
  /**
   * One mailbox push renewal pass (#523); null turns it off. Default: runs
   * while EMAIL_MAILBOX_OAUTH_ENABLED is on, except in a worker scoped to
   * one workspace (the pass is platform-wide).
   */
  mailboxPush?:
    | (() => Promise<{ renewed: number; failed: number; synced?: number }>)
    | null;
  aiMarginAlertIntervalMs?: number;
  /**
   * One AI margin alert pass; null turns it off. Default: on, except in a
   * worker scoped to one workspace (the pass is platform-wide).
   */
  aiMarginAlerts?: (() => Promise<MarginAlertPassResult>) | null;
  healthDigestIntervalMs?: number;
  /**
   * One customer health digest pass; null turns it off. Default: on, except
   * in a worker scoped to one workspace (the digest is platform-wide).
   */
  healthDigest?: (() => Promise<HealthDigestPassResult>) | null;
  winBackIntervalMs?: number;
  /**
   * One win-back email pass (issue #585); null turns it off. Default: on,
   * except in a worker scoped to one workspace (the pass is platform-wide).
   */
  winBack?: (() => Promise<WinBackPassResult>) | null;
  trialEndingIntervalMs?: number;
  /**
   * One trial-ending email pass (#1065); null turns it off. Default: on,
   * except in a worker scoped to one workspace (the pass is platform-wide).
   */
  trialEnding?: (() => Promise<TrialEndingPassResult>) | null;
  abandonedCartIntervalMs?: number;
  /**
   * One abandoned-cart reminder pass (issue #535); null turns it off.
   * Default: on, except in a worker scoped to one workspace (the pass is
   * platform-wide).
   */
  abandonedCarts?: (() => Promise<AbandonedCartPassResult>) | null;
  /** Watches every loop for a pass that never ends; runWorker sets it. */
  loopWatch?: LoopWatch;
  /** This loop's marks in loopWatch; startWorkerLoop sets it per loop. */
  pass?: LoopPass;
  /** Called once when RSS exceeds maxRssMb; every loop then stops. */
  onMemoryPressure?: () => void;
}

/**
 * Ingestion, the WhatsApp outbox, appointment notice emails, billing
 * reconciliation, conversation analysis and the weekly report run as independent loops in one process, so slow or failing
 * indexing never delays outbound replies, and an SMTP or Moyasar outage
 * never delays the others.
 */
export async function startWorkerLoop(
  options: WorkerLoopOptions = {},
): Promise<{ processedCount: number; memoryExceeded: boolean }> {
  // Memory pressure stops every loop, not just ingestion, so the process can
  // exit and be restarted instead of idling above its budget forever.
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (options.signal?.aborted) stop();
  options.signal?.addEventListener("abort", stop, { once: true });
  let memoryExceeded = false;
  const maxRssMb = options.maxRssMb ?? DEFAULT_MAX_RSS_MB;
  const checkMemory = () => {
    if (memoryExceeded || controller.signal.aborted) return;
    const rssMb = (options.readRssMb ?? currentRssMb)();
    if (rssMb <= maxRssMb) return;
    memoryExceeded = true;
    logger.error(
      { rssMb, maxRssMb },
      "Worker RSS exceeded its budget; shutting down for a restart",
    );
    options.onMemoryPressure?.();
    stop();
  };
  checkMemory();
  const memoryWatch = setInterval(
    checkMemory,
    options.memoryCheckIntervalMs ?? DEFAULT_MEMORY_CHECK_INTERVAL_MS,
  );
  const loopOptions: WorkerLoopOptions = {
    ...options,
    signal: controller.signal,
  };
  const start = (
    name: WorkerLoopName,
    run: (options: WorkerLoopOptions) => Promise<number>,
  ): Promise<number> => {
    const pass = options.loopWatch?.loop(name);
    // Covers a loop's own setup; a loop that is off returns at once.
    pass?.begin();
    return run({ ...loopOptions, pass }).finally(() => pass?.idle());
  };
  try {
    // Loops whose counts make up processedCount; the rest only run.
    const [counted] = await Promise.all([
      Promise.all([
        start("ingestion", runIngestionLoop),
        start("whatsapp-outbox", runWhatsAppOutboxLoop),
        start("notice-emails", runNoticeEmailLoop),
        start("webhooks", runWebhookOutboxLoop),
        start("conversation-analysis", runConversationAnalysisLoop),
        start("inbox-automation", runInboxAutomationLoop),
        start("weekly-report", runWeeklyReportLoop),
      ]),
      Promise.all([
        start("billing-reconcile", runBillingReconcileLoop),
        start("source-schedule", runSourceScheduleLoop),
        start("retention", runRetentionSweepLoop),
        start("sla", runSlaSweepLoop),
        start("handoff-emails", runHandoffEmailLoop),
        start("campaigns", runCampaignLoop),
        start("missions", runMissionLoop),
        start("voice-campaigns", runVoiceCampaignLoop),
        start("telegram-outbox", runTelegramOutboxLoop),
        start("meta-outbox", runMetaOutboxLoop),
        start("email-outbox", runEmailOutboxLoop),
        start("mailbox-push", runMailboxPushLoop),
        start("ai-margin-alerts", runAiMarginAlertLoop),
        start("health-digest", runHealthDigestLoop),
        start("win-back", runWinBackLoop),
        start("trial-ending", runTrialEndingLoop),
        start("abandoned-carts", runAbandonedCartLoop),
      ]),
    ]);
    return {
      processedCount: counted.reduce((total, count) => total + count, 0),
      memoryExceeded,
    };
  } finally {
    clearInterval(memoryWatch);
    options.signal?.removeEventListener("abort", stop);
  }
}

export interface RunWorkerOptions extends WorkerLoopOptions {
  /** How long in-flight work may take after shutdown starts. */
  drainTimeoutMs?: number;
  /** Closes the database pool; called once on the way out. */
  closePool?: () => Promise<void>;
  /** Liveness file for the container health check; null turns it off. */
  livenessFile?: string | null;
  livenessIntervalMs?: number;
  /** `Worker heartbeat` log interval (default 5 min) for Cloud Run alerts. */
  heartbeatIntervalMs?: number;
  /**
   * Stores the heartbeat `GET /api/worker-health` reads (#1036). Like the
   * log line, it stops while a loop is stuck and when shutdown starts.
   */
  recordHeartbeat?: () => Promise<void>;
  /** How often recordHeartbeat runs (default 1 min). */
  recordIntervalMs?: number;
  /** One pass limit for every loop, for tests. Default: MAX_PASS_MS. */
  maxPassMs?: number;
  /**
   * Sends pending error-tracking events (#702), waiting at most the given
   * time; called once on the way out, within the drain deadline.
   */
  flushErrors?: (timeoutMs: number) => Promise<void>;
}

/**
 * Starts the log heartbeat and, when recordHeartbeat is set, the stored one.
 * Neither beats while a loop is stuck. The first beat comes one interval
 * after the start, so a worker that crashes on start never looks healthy.
 */
function startWorkerHeartbeats(
  loopWatch: LoopWatch,
  options: RunWorkerOptions,
): () => void {
  const stopLog = startHeartbeat(options.heartbeatIntervalMs, () => {
    if (loopWatch.stuckLoops().length === 0) logger.info("Worker heartbeat");
  });

  const reported = new Set<string>();
  let writing = false;
  const stopRecord = startHeartbeat(
    options.recordIntervalMs ?? RECORD_INTERVAL_MS,
    () => {
      const stuck = loopWatch.stuckLoops();
      for (const name of reported) {
        if (!stuck.some(({ loop }) => loop === name)) reported.delete(name);
      }
      for (const { loop, busyMs } of stuck) {
        if (reported.has(loop)) continue;
        reported.add(loop);
        logger.error({ loop, busyMs }, "Worker loop stuck; heartbeat withheld");
      }
      // One write at a time: a slow database must not pile them up.
      if (stuck.length > 0 || writing || !options.recordHeartbeat) return;
      writing = true;
      options
        .recordHeartbeat()
        .catch((error: unknown) => {
          logger.warn(safeErrorSummary(error), "Worker heartbeat not stored");
        })
        .finally(() => {
          writing = false;
        });
    },
  );

  return () => {
    stopLog();
    stopRecord();
  };
}

/**
 * Runs the worker until the signal aborts or memory runs out, then drains
 * for at most drainTimeoutMs, closes the pool and returns the exit code:
 * 0 for a clean drain, 1 for memory pressure, a missed deadline or a crash.
 */
export async function runWorker(
  options: RunWorkerOptions = {},
): Promise<number> {
  const drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS;
  const livenessFile =
    options.livenessFile === undefined
      ? DEFAULT_LIVENESS_FILE
      : options.livenessFile;

  const controller = new AbortController();
  const stop = () => controller.abort();
  if (options.signal?.aborted) stop();
  options.signal?.addEventListener("abort", stop, { once: true });

  const touchLiveness = () => {
    if (!livenessFile) return;
    writeFile(livenessFile, String(Date.now())).catch((error: unknown) => {
      logger.warn(safeErrorSummary(error), "Worker liveness file not written");
    });
  };
  touchLiveness();
  const liveness = setInterval(
    touchLiveness,
    options.livenessIntervalMs ?? DEFAULT_LIVENESS_INTERVAL_MS,
  );
  const loopWatch = createLoopWatch({ maxPassMs: options.maxPassMs });
  const stopHeartbeat = startWorkerHeartbeats(loopWatch, options);

  let exitCode = 0;
  const loop = startWorkerLoop({
    ...options,
    loopWatch,
    signal: controller.signal,
    onMemoryPressure: () => {
      options.onMemoryPressure?.();
      stop();
    },
  }).then(
    (result) => {
      if (result.memoryExceeded) exitCode = 1;
      logger.info(
        { processedCount: result.processedCount },
        "Baynun worker loops stopped",
      );
      return true as const;
    },
    (error: unknown) => {
      exitCode = 1;
      logger.error(safeErrorSummary(error), "Baynun worker loop crashed");
      return true as const;
    },
  );

  const aborted = new Promise<false>((resolve) => {
    if (controller.signal.aborted) resolve(false);
    controller.signal.addEventListener("abort", () => resolve(false), {
      once: true,
    });
  });

  let drainTimer: ReturnType<typeof setTimeout> | undefined;
  let drainDeadline: number | undefined;
  try {
    const finished = await Promise.race([loop, aborted]);
    if (!finished) {
      // Shutdown started: stop reporting alive and bound the drain.
      clearInterval(liveness);
      stopHeartbeat();
      drainDeadline = Date.now() + drainTimeoutMs;
      const deadline = new Promise<false>((resolve) => {
        drainTimer = setTimeout(() => resolve(false), drainTimeoutMs);
      });
      const drained = await Promise.race([loop, deadline]);
      if (!drained) {
        exitCode = 1;
        logger.error(
          { drainTimeoutMs },
          "Worker drain deadline exceeded; exiting with work in flight",
        );
      }
    }
  } finally {
    clearInterval(liveness);
    stopHeartbeat();
    clearTimeout(drainTimer);
    options.signal?.removeEventListener("abort", stop);
    try {
      await options.closePool?.();
    } catch (error) {
      exitCode = 1;
      logger.error(safeErrorSummary(error), "Closing the database pool failed");
    }
    // Last, so a pool-close error above is sent too.
    await options
      .flushErrors?.(flushBudgetMs(drainTimeoutMs, drainDeadline))
      .catch(() => undefined);
  }
  return exitCode;
}

/**
 * Reconciliation runs only when Moyasar is the selected billing provider. It
 * also needs the Moyasar key: the preset validates its keys on import, and a
 * development worker without keys (SKIP_ENV_VALIDATION) must not call Moyasar
 * unauthenticated. Production always has the key (the startup guard requires
 * the selected provider's keys). The local/e2e billing sandbox
 * (`BILLING_PROVIDER=sandbox`) needs no key and never calls Moyasar.
 */
export function isBillingReconcileEnabled(
  provider: string = SELECTED_BILLING_PROVIDER,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return (
    provider === "moyasar" &&
    (env.BILLING_PROVIDER === "sandbox" || !!env.MOYASAR_SECRET_KEY?.trim())
  );
}

async function loadBillingReconcile(): Promise<
  (() => Promise<ReconcileResult>) | null
> {
  if (!isBillingReconcileEnabled()) return null;
  try {
    const { runBillingReconciliation } =
      await import("@workspace/api/billing-reconcile");
    return () => runBillingReconciliation();
  } catch (error) {
    logger.error(safeErrorSummary(error), "Billing reconciliation unavailable");
    return null;
  }
}

/**
 * Periodic Moyasar reconciliation. Several worker instances may run it at
 * once: rows are claimed with SKIP LOCKED and leased. The interval doubles
 * while Moyasar rate-limits or the pass fails, so it never loops hot.
 */
export async function runBillingReconcileLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  const run =
    options.billingReconcile === undefined
      ? await loadBillingReconcile()
      : options.billingReconcile;
  if (!run) return 0;

  const baseIntervalMs =
    options.billingReconcileIntervalMs ?? DEFAULT_BILLING_RECONCILE_INTERVAL_MS;
  let intervalMs = baseIntervalMs;
  let checked = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    try {
      const result = await run();
      checked += result.checked;
      if (result.claimed > 0) {
        // Counts only: no ids, amounts or customer data.
        logger.info(
          {
            claimed: result.claimed,
            checked: result.checked,
            expired: result.expired,
            busy: result.busy,
            errors: result.errors,
            rateLimited: result.rateLimited,
          },
          "Billing reconciliation pass",
        );
      }
      intervalMs = result.rateLimited
        ? Math.min(intervalMs * 2, MAX_BILLING_RECONCILE_INTERVAL_MS)
        : baseIntervalMs;
    } catch (error) {
      logger.error(safeErrorSummary(error), "Billing reconciliation failed");
      intervalMs = Math.min(intervalMs * 2, MAX_BILLING_RECONCILE_INTERVAL_MS);
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    await waitForNextPass(intervalMs, options);
  }

  return checked;
}

/**
 * Outbound webhooks (issue #75): each pass delivers the due events (signed),
 * schedules retries with exponential backoff and dead-letters events past
 * the attempt limit. A full batch runs the next pass at once. Several worker
 * instances may run it: rows are claimed with SKIP LOCKED and leased.
 */
export async function runWebhookOutboxLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  const intervalMs = options.webhookIntervalMs ?? DEFAULT_WEBHOOK_INTERVAL_MS;
  let delivered = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    let claimed = 0;
    try {
      const result = await dispatchDueWebhookEvents(
        { workspaceId: options.workspaceId },
        options.webhookDeps,
      );
      claimed = result.claimed;
      delivered += result.delivered;
      if (result.claimed > 0) {
        // Counts only: no URLs or payloads.
        logger.info(result, "Outbound webhooks processed");
      }
    } catch (error) {
      logger.error(safeErrorSummary(error), "Outbound webhook pass failed");
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    if (claimed === 0) await waitForNextPass(intervalMs, options);
  }

  return delivered;
}

/**
 * WhatsApp campaigns (issue #531): each pass starts the due campaigns and
 * queues a batch of each running one into the WhatsApp outbox, within the
 * per-number throttle and Meta's messaging limit. A pass that queued runs
 * the next at once. Several worker instances may run it: campaigns and
 * recipients are claimed with SKIP LOCKED.
 */
export async function runCampaignLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  if (options.campaigns === null) return 0;
  const pass =
    options.campaigns ??
    (() => runCampaignPass({ workspaceId: options.workspaceId }));
  const intervalMs = options.campaignIntervalMs ?? DEFAULT_CAMPAIGN_INTERVAL_MS;
  let queued = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    let progressed = false;
    try {
      const result = await pass();
      queued += result.queued;
      progressed = result.queued + result.skipped > 0;
      if (progressed || result.started + result.completed + result.failed > 0) {
        // Counts only: no ids, numbers or content.
        logger.info(result, "WhatsApp campaign pass");
      }
    } catch (error) {
      logger.error(safeErrorSummary(error), "WhatsApp campaign pass failed");
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    if (!progressed) await waitForNextPass(intervalMs, options);
  }

  return queued;
}

/**
 * Missions (issue #533): each pass starts new missions, then follows up with
 * a batch of due contacts (send, draft for approval, or judge a reply). A
 * pass that claimed work runs the next at once. Several worker instances may
 * run it: contacts are claimed with SKIP LOCKED and leased, and every send is
 * guarded by the contact's attempt counter.
 */
export async function runMissionLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  const pass =
    options.missions === undefined
      ? isMissionsEnabled()
        ? () => runMissionPass({ workspaceId: options.workspaceId })
        : null
      : options.missions;
  if (!pass) return 0;
  const intervalMs = options.missionIntervalMs ?? DEFAULT_MISSION_INTERVAL_MS;
  let sent = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    let claimed = 0;
    try {
      const result = await pass();
      sent += result.sent;
      claimed = result.claimed + result.started;
      if (claimed > 0 || result.completed > 0) {
        // Counts only: no ids, numbers or content.
        logger.info(result, "Mission pass");
      }
    } catch (error) {
      logger.error(safeErrorSummary(error), "Mission pass failed");
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    if (claimed === 0) await waitForNextPass(intervalMs, options);
  }

  return sent;
}

/**
 * Outbound call campaigns (issue #530): each pass starts new campaigns, then
 * places a batch of due calls (inside calling hours, never to an opted-out
 * contact). A pass that claimed work runs the next at once. Several worker
 * instances may run it: contacts are claimed with SKIP LOCKED and leased.
 */
export async function runVoiceCampaignLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  // The dialer is read on every pass: the #481 bridge may install it after
  // the worker started. Without one, a pass does nothing (calls refused).
  const pass =
    options.voiceCampaigns === undefined
      ? async (): Promise<VoiceCampaignPassResult> =>
          getVoiceDialer()
            ? runVoiceCampaignPass({ workspaceId: options.workspaceId })
            : {
                started: 0,
                claimed: 0,
                dialed: 0,
                deferred: 0,
                finished: 0,
                failed: 0,
                completed: 0,
              }
      : options.voiceCampaigns;
  if (!pass) return 0;
  const intervalMs =
    options.voiceCampaignIntervalMs ?? DEFAULT_VOICE_CAMPAIGN_INTERVAL_MS;
  let dialed = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    let claimed = 0;
    try {
      const result = await pass();
      dialed += result.dialed;
      claimed = result.claimed + result.started;
      if (claimed > 0 || result.completed > 0) {
        // Counts only: no ids, numbers or content.
        logger.info(result, "Voice campaign pass");
      }
    } catch (error) {
      logger.error(safeErrorSummary(error), "Voice campaign pass failed");
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    if (claimed === 0) await waitForNextPass(intervalMs, options);
  }

  return dialed;
}

/**
 * Telegram outbox (issue #568): replies wait in order behind the oldest
 * pending one, so a push that died mid-send, or a reply whose push never
 * ran, would hold the chat back. Each pass fails stale claims and sends what
 * is left, in order. Several worker instances may run it: every send is
 * claimed under a per-conversation lock.
 */
export async function runTelegramOutboxLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  if (options.telegramOutbox === null) return 0;
  const sweep =
    options.telegramOutbox ??
    (() =>
      sweepTelegramOutbox({
        workspaceId: options.workspaceId,
        signal: options.signal,
      }));
  const intervalMs =
    options.telegramOutboxIntervalMs ?? DEFAULT_TELEGRAM_OUTBOX_INTERVAL_MS;
  let swept = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    try {
      const result = await sweep();
      swept += result.conversations;
      if (result.conversations > 0) {
        // Counts only: no ids or content.
        logger.info(result, "Telegram outbox swept");
      }
    } catch (error) {
      logger.error(safeErrorSummary(error), "Telegram outbox sweep failed");
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    await waitForNextPass(intervalMs, options);
  }

  return swept;
}

/**
 * Conversation analysis (issue #477): each pass analyses a small batch of
 * conversations with a visitor message the last analysis did not read
 * (sentiment, intent, topic, custom fields, triage rules, sentiment
 * handoff). A pass that claimed work runs the next at once. Several worker
 * instances may run it: conversations are claimed with SKIP LOCKED and
 * leased.
 */
export async function runConversationAnalysisLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  const run =
    options.conversationAnalysis === undefined
      ? isConversationAnalysisEnabled()
        ? () => analyzeDueConversations({ workspaceId: options.workspaceId })
        : null
      : options.conversationAnalysis;
  if (!run) return 0;
  const intervalMs =
    options.conversationAnalysisIntervalMs ??
    DEFAULT_CONVERSATION_ANALYSIS_INTERVAL_MS;
  let analyzed = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    let claimed = 0;
    try {
      const result = await run();
      claimed = result.claimed;
      analyzed += result.analyzed;
      if (result.claimed > 0) {
        // Counts only: no conversation ids or text.
        logger.info(result, "Conversation analysis pass");
      }
    } catch (error) {
      logger.error(safeErrorSummary(error), "Conversation analysis failed");
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    if (claimed === 0) await waitForNextPass(intervalMs, options);
  }

  return analyzed;
}

/**
 * Scheduled re-sync of website sources (issue #46): each tick queues the
 * due ones as ingestion jobs, which the ingestion loop then runs. Several
 * worker instances may tick at once: sources are locked with SKIP LOCKED and
 * one with an active job is never due, so each is queued once. Each tick
 * also turns the Salla re-sync requests product webhooks left into runs
 * (issue #99), so none is lost to a worker that died after a run.
 */
export async function runSourceScheduleLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  if (options.sourceScheduleDeps === null) return 0;
  const intervalMs =
    options.sourceScheduleIntervalMs ?? DEFAULT_SOURCE_SCHEDULE_INTERVAL_MS;
  let enqueued = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    try {
      const result = await enqueueDueSourceResyncs({
        ...options.sourceScheduleDeps,
        workspaceId: options.workspaceId,
      });
      enqueued += result.enqueued;
      if (result.enqueued + result.skipped > 0) {
        logger.info(result, "Scheduled source re-sync tick");
      }
    } catch (error) {
      logger.error(safeErrorSummary(error), "Scheduled source re-sync failed");
    }
    try {
      const drained = await drainSallaResyncRequests({
        workspaceId: options.workspaceId,
      });
      enqueued += drained.queued;
      if (drained.queued + drained.dropped > 0) {
        logger.info(drained, "Salla re-sync requests drained");
      }
    } catch (error) {
      logger.error(safeErrorSummary(error), "Salla re-sync requests failed");
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    await waitForNextPass(intervalMs, options);
  }

  return enqueued;
}

/**
 * Conversation retention (issue #76): each pass deletes one batch of
 * conversations past their workspace's retention window, stored files
 * first, then waitlist entries unconfirmed after 30 days (#582), demo bots
 * unclaimed after 14 days (#580) and audit exports past their period (#996).
 * A full batch, or one with conversations held by an erase or a merge, runs
 * the next pass at once; the held ones wait for the next interval. Several
 * worker instances may run it: conversations are locked with SKIP LOCKED.
 */
export async function runRetentionSweepLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  if (options.retentionDeps === null) return 0;
  const intervalMs =
    options.retentionSweepIntervalMs ?? DEFAULT_RETENTION_SWEEP_INTERVAL_MS;
  const batchSize =
    options.retentionDeps?.batchSize ?? RETENTION_SWEEP_BATCH_SIZE;
  const platformSweep = (
    sweep: (() => Promise<number>) | null | undefined,
    fallback: () => Promise<number>,
  ) => (sweep === undefined ? (options.workspaceId ? null : fallback) : sweep);
  const platformSweeps = [
    {
      name: "Waitlist",
      run: platformSweep(options.waitlistSweep, () =>
        deleteStaleWaitlistEntries(),
      ),
    },
    {
      name: "Demo bot",
      run: platformSweep(options.demoSweep, () => deleteExpiredDemoBots()),
    },
    {
      name: "Audit export",
      run: platformSweep(options.auditExportSweep, () =>
        deleteExpiredAuditExports(),
      ),
    },
  ];
  let deleted = 0;
  let iterations = 0;
  let except: string[] = [];

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    let hasMore = false;
    try {
      const { held, ...result } = await sweepExpiredConversations({
        ...options.retentionDeps,
        except,
        workspaceId: options.workspaceId,
        signal: options.signal,
      });
      deleted += result.deleted;
      except.push(...held);
      hasMore = result.deleted >= batchSize || held.length > 0;
      if (result.deleted + result.skipped > 0) {
        // Counts only: no ids or content.
        logger.info(
          { ...result, held: held.length },
          "Conversation retention pass",
        );
      }
    } catch (error) {
      logger.error(safeErrorSummary(error), "Conversation retention failed");
    }
    for (const { name, run } of platformSweeps) {
      if (!run) continue;
      try {
        const removed = await run();
        if (removed > 0) {
          logger.info({ deleted: removed }, `${name} retention pass`);
        }
      } catch (error) {
        logger.error(safeErrorSummary(error), `${name} retention failed`);
      }
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    if (!hasMore) {
      except = [];
      await waitForNextPass(intervalMs, options);
    }
  }

  return deleted;
}

/**
 * Inbox automation rules (issue #479): each pass runs the workspace rules on
 * a batch of queued events (conversation created or updated, visitor message
 * received). A full batch runs the next pass at once. Several worker
 * instances may run it: events are claimed with SKIP LOCKED and leased, and
 * a rule's run log row makes a retried event a no-op for that rule.
 */
export async function runInboxAutomationLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  if (options.automationDeps === null) return 0;
  const intervalMs =
    options.automationIntervalMs ?? DEFAULT_AUTOMATION_INTERVAL_MS;
  const batchSize = options.automationDeps?.batchSize ?? AUTOMATION_BATCH_SIZE;
  let lastPruneAt = Number.NEGATIVE_INFINITY;
  let processed = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    let fullBatch = false;
    if (Date.now() - lastPruneAt >= AUTOMATION_PRUNE_INTERVAL_MS) {
      lastPruneAt = Date.now();
      try {
        const pruned = await pruneAutomationRunLog({
          workspaceId: options.workspaceId,
        });
        if (pruned > 0) logger.info({ pruned }, "Automation run log pruned");
      } catch (error) {
        logger.error(
          safeErrorSummary(error),
          "Automation run log prune failed",
        );
      }
    }
    try {
      const result = await processDueAutomationEvents({
        ...options.automationDeps,
        workspaceId: options.workspaceId,
      });
      processed += result.processed;
      fullBatch = result.claimed >= batchSize;
      if (result.claimed > 0) {
        // Counts only: no ids or message text.
        logger.info(result, "Inbox automation pass");
      }
    } catch (error) {
      logger.error(safeErrorSummary(error), "Inbox automation pass failed");
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    if (!fullBatch) await waitForNextPass(intervalMs, options);
  }

  return processed;
}

/**
 * Inbox SLAs (issue #521): each pass starts cycles for queue conversations
 * that match a policy late, sends near-breach and breach alerts and records
 * met / missed outcomes. A full batch runs the next pass at once. Several
 * worker instances may run it: cycles are claimed with SKIP LOCKED, and an
 * alert goes out only with a new (unique) event.
 */
export async function runSlaSweepLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  if (options.slaSweepDeps === null) return 0;
  const intervalMs =
    options.slaSweepIntervalMs ?? DEFAULT_SLA_SWEEP_INTERVAL_MS;
  let alerts = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    let fullBatch = false;
    try {
      const deps = options.slaSweepDeps ?? {};
      const result = await sweepSla({
        ...deps,
        workspaceId: options.workspaceId,
      });
      alerts += result.alerts;
      fullBatch = result.checked >= (deps.batchSize ?? SLA_SWEEP_BATCH_SIZE);
      if (result.started + result.alerts + result.settled > 0) {
        // Counts only: no ids or content.
        logger.info(result, "Inbox SLA pass");
      }
    } catch (error) {
      logger.error(safeErrorSummary(error), "Inbox SLA pass failed");
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    if (!fullBatch) await waitForNextPass(intervalMs, options);
  }

  return alerts;
}

/**
 * Weekly email report (issue #512): each pass emails a small batch of
 * owners and admins still due last week's report (Sunday morning UTC, for
 * three days). A full batch runs the next pass at once. Several worker
 * instances may run it: recipients are claimed with SKIP LOCKED. With email
 * not configured a pass claims nothing.
 */
export async function runWeeklyReportLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  if (options.weeklyReportDeps === null) return 0;
  const intervalMs =
    options.weeklyReportIntervalMs ?? DEFAULT_WEEKLY_REPORT_INTERVAL_MS;
  let sent = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    let fullBatch = false;
    try {
      const result = await sendDueWeeklyReports(
        { workspaceId: options.workspaceId },
        options.weeklyReportDeps,
      );
      sent += result.sent;
      // A failed send waits for its retry; a batch where every send failed
      // waits for the interval (no hot loop while the mail provider is down).
      fullBatch = isFullWeeklyReportPass(result);
      if (result.claimed > 0) {
        // Counts only: no addresses or numbers.
        logger.info(result, "Weekly report pass");
      }
    } catch (error) {
      logger.error(safeErrorSummary(error), "Weekly report pass failed");
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    if (!fullBatch) await waitForNextPass(intervalMs, options);
  }

  return sent;
}

/**
 * Messenger and Instagram outbox (issue #107): replies wait in order behind
 * the oldest pending one, so a push that died mid-send, or a reply whose
 * push never ran, would hold the thread back. Each pass fails stale claims
 * and sends what is left, in order. Several worker instances may run it:
 * every send is claimed under a per-conversation lock.
 */
export async function runMetaOutboxLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  if (options.metaOutbox === null) return 0;
  const sweep =
    options.metaOutbox ??
    (() =>
      sweepMetaOutbox({
        workspaceId: options.workspaceId,
        signal: options.signal,
      }));
  const intervalMs =
    options.metaOutboxIntervalMs ?? DEFAULT_META_OUTBOX_INTERVAL_MS;
  let swept = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    try {
      const result = await sweep();
      swept += result.conversations;
      if (result.conversations > 0) {
        // Counts only: no ids or content.
        logger.info(result, "Meta outbox swept");
      }
    } catch (error) {
      logger.error(safeErrorSummary(error), "Meta outbox sweep failed");
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    await waitForNextPass(intervalMs, options);
  }

  return swept;
}

/**
 * Email outbox: staff replies on email threads are sent by the request that
 * stored them. Each pass sends the ones whose request died first, and fails
 * those cut off mid-send for staff to decide. Several worker instances may
 * run it: every send is claimed.
 */
export async function runEmailOutboxLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  if (options.emailOutbox === null) return 0;
  const sweep =
    options.emailOutbox ??
    (() =>
      sweepEmailOutbox({
        workspaceId: options.workspaceId,
        signal: options.signal,
      }));
  const intervalMs =
    options.emailOutboxIntervalMs ?? DEFAULT_EMAIL_OUTBOX_INTERVAL_MS;
  let swept = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    try {
      const result = await sweep();
      swept += result.conversations;
      if (result.conversations > 0) {
        // Counts only: no ids or content.
        logger.info(result, "Email outbox swept");
      }
    } catch (error) {
      logger.error(safeErrorSummary(error), "Email outbox sweep failed");
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    await waitForNextPass(intervalMs, options);
  }

  return swept;
}

/**
 * Gmail and Outlook mailboxes (issue #523): a Gmail watch lasts 7 days and
 * a Graph mail subscription at most 7, so each pass renews the ones ending
 * within a day (and starts any that never started), then syncs a batch:
 * the durable retry for mail a failed or capped post-ack sync left behind. Idle while the feature
 * flag is off. Renewing twice is harmless, so several workers may run it.
 *
 * The replies a pass starts run beside the loop, so a slow one never delays
 * the next pass; the loop ends only once they have (issue #1142).
 */
export async function runMailboxPushLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  if (options.mailboxPush === null) return 0;
  if (options.mailboxPush === undefined && options.workspaceId) return 0;
  const replies = new Set<Promise<void>>();
  const schedule = (task: () => Promise<void>) => {
    const reply = task().finally(() => replies.delete(reply));
    replies.add(reply);
  };
  const pass =
    options.mailboxPush ??
    (async () =>
      isMailboxOAuthEnabled()
        ? runMailboxMaintenance({}, { schedule, signal: options.signal })
        : { renewed: 0, failed: 0, synced: 0 });
  const intervalMs =
    options.mailboxPushIntervalMs ?? DEFAULT_MAILBOX_PUSH_INTERVAL_MS;
  let renewed = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    try {
      const result = await pass();
      renewed += result.renewed;
      if (result.renewed > 0 || result.failed > 0 || (result.synced ?? 0) > 0) {
        // Counts only: no ids or addresses.
        logger.info(result, "Mailbox maintenance pass");
      }
    } catch (error) {
      logger.error(safeErrorSummary(error), "Mailbox push renewal failed");
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    await waitForNextPass(intervalMs, options);
  }

  await Promise.allSettled(replies);
  return renewed;
}

/**
 * "A customer is waiting" emails (issue #1050): each pass emails the team of
 * every handoff no person answered in time, once per handoff. Several worker
 * instances may run it: every handoff is claimed before it is emailed.
 */
export async function runHandoffEmailLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  const deps = options.handoffEmailDeps;
  if (deps === null) return 0;
  const intervalMs =
    options.handoffEmailIntervalMs ?? DEFAULT_HANDOFF_EMAIL_INTERVAL_MS;
  let sent = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    try {
      const result = await sweepHandoffEmails(
        { workspaceId: options.workspaceId },
        deps,
      );
      sent += result.sent;
      if (result.sent + result.failed + result.skipped > 0) {
        // Counts only: no ids or addresses.
        logger.info(result, "Handoff emails processed");
      }
    } catch (error) {
      logger.error(safeErrorSummary(error), "Handoff email pass failed");
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    await waitForNextPass(intervalMs, options);
  }

  return sent;
}

/**
 * Appointment notice emails (issue #211): each pass sends the due ones (new,
 * left pending by a crash, or backing off after a failed send). Several
 * worker instances may run it: rows are claimed with SKIP LOCKED. With email
 * not configured a pass sends nothing and spends no attempts.
 */
export async function runNoticeEmailLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  const intervalMs =
    options.noticeEmailIntervalMs ?? DEFAULT_NOTICE_EMAIL_INTERVAL_MS;
  let sent = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    try {
      const result = await sweepNoticeEmails(
        { workspaceId: options.workspaceId },
        options.noticeEmailDeps,
      );
      sent += result.sent;
      if (result.sent + result.retry + result.failed > 0) {
        // Counts only: no addresses or message text.
        logger.info(result, "Appointment notice emails processed");
      }
    } catch (error) {
      logger.error(
        safeErrorSummary(error),
        "Appointment notice email pass failed",
      );
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    await waitForNextPass(intervalMs, options);
  }

  return sent;
}

async function runIngestionLoop(options: WorkerLoopOptions): Promise<number> {
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;

  let processedCount = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    iterations += 1;
    options.pass?.begin();

    try {
      const { outcome } = await runWorkerTick(
        options.deps,
        staleAfterMs,
        { workspaceId: options.workspaceId },
        options.signal,
      );
      if (outcome) {
        processedCount += 1;
        continue;
      }
    } catch (error) {
      logger.error({ error }, "Ingestion worker tick failed");
    }

    await waitForNextPass(pollIntervalMs, options);
  }

  return processedCount;
}

async function runWhatsAppOutboxLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const sweepIntervalMs =
    options.outboxSweepIntervalMs ?? DEFAULT_OUTBOX_SWEEP_INTERVAL_MS;
  const scope = { workspaceId: options.workspaceId };
  // First sweep at start: backfills messages left pending before a deploy.
  let lastSweepAt = Number.NEGATIVE_INFINITY;
  let processedCount = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    iterations += 1;
    options.pass?.begin();

    if (Date.now() - lastSweepAt >= sweepIntervalMs) {
      lastSweepAt = Date.now();
      await sweepOutboxSafely(scope);
      if (options.signal?.aborted) break;
    }

    try {
      if (await runWhatsAppOutboxTick(options.whatsappDeps, scope)) {
        processedCount += 1;
        continue;
      }
    } catch (error) {
      logger.error(safeErrorSummary(error), "WhatsApp send job failed");
    }

    await waitForNextPass(pollIntervalMs, options);
  }

  return processedCount;
}

/**
 * AI margin alerts (issue #588): each pass builds this UTC month's margin
 * report and emails the platform admins about workspaces newly below the
 * alert margin, or the total AI spend newly past the monthly cap. Alerts are
 * claimed in the database first, so several worker instances send each
 * once. A worker scoped to one workspace does not run it by default.
 */
export async function runAiMarginAlertLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  const pass =
    options.aiMarginAlerts === undefined
      ? options.workspaceId
        ? null
        : () => runAiMarginAlertPass()
      : options.aiMarginAlerts;
  if (!pass) return 0;
  const intervalMs =
    options.aiMarginAlertIntervalMs ?? DEFAULT_AI_MARGIN_ALERT_INTERVAL_MS;
  let alerts = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    try {
      const result = await pass();
      alerts += result.alerts;
      if (result.alerts > 0) {
        // Counts only: no workspace names or amounts.
        logger.info(result, "AI margin alert pass");
      }
    } catch (error) {
      logger.error(safeErrorSummary(error), "AI margin alert pass failed");
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    await waitForNextPass(intervalMs, options);
  }

  return alerts;
}

/**
 * Customer health digest (issue #586): each pass emails the platform admins
 * the riskiest stores, once per ISO week (UTC). The week is claimed in the
 * database first, so several worker instances send it once. A worker scoped
 * to one workspace does not run it by default.
 */
export async function runHealthDigestLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  const pass =
    options.healthDigest === undefined
      ? options.workspaceId
        ? null
        : () => runHealthDigestPass()
      : options.healthDigest;
  if (!pass) return 0;
  const intervalMs =
    options.healthDigestIntervalMs ?? DEFAULT_HEALTH_DIGEST_INTERVAL_MS;
  let digests = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    try {
      const result = await pass();
      digests += result.digests;
      if (result.digests > 0) {
        // Counts only: no workspace names or scores.
        logger.info(result, "Health digest pass");
      }
    } catch (error) {
      logger.error(safeErrorSummary(error), "Health digest pass failed");
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    await waitForNextPass(intervalMs, options);
  }

  return digests;
}

/**
 * Win-back emails (issue #585): 14 days after a cancel, once per canceled
 * period. Several workers may run it: each period is claimed by a
 * conditional write before its send.
 */
export async function runWinBackLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  const pass =
    options.winBack === undefined
      ? options.workspaceId
        ? null
        : () => runWinBackPass()
      : options.winBack;
  if (!pass) return 0;
  const intervalMs = options.winBackIntervalMs ?? DEFAULT_WIN_BACK_INTERVAL_MS;
  let sent = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    try {
      const result = await pass();
      sent += result.sent;
      if (result.sent + result.skipped + result.failed > 0) {
        // Counts only: no workspace ids or addresses.
        logger.info(result, "Win-back email pass");
      }
    } catch (error) {
      logger.error(safeErrorSummary(error), "Win-back email pass failed");
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    await waitForNextPass(intervalMs, options);
  }

  return sent;
}

/**
 * Trial-ending emails (#1065): about 3 days before a trial ends, once per
 * trial. Several workers may run it: each trial is claimed before its send.
 */
export async function runTrialEndingLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  const pass =
    options.trialEnding === undefined
      ? options.workspaceId
        ? null
        : () => runTrialEndingPass()
      : options.trialEnding;
  if (!pass) return 0;
  const intervalMs =
    options.trialEndingIntervalMs ?? DEFAULT_TRIAL_ENDING_INTERVAL_MS;
  let sent = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    try {
      const result = await pass();
      sent += result.sent;
      if (result.sent + result.skipped + result.failed > 0) {
        // Counts only: no workspace ids or addresses.
        logger.info(result, "Trial-ending email pass");
      }
    } catch (error) {
      logger.error(safeErrorSummary(error), "Trial-ending email pass failed");
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    await waitForNextPass(intervalMs, options);
  }

  return sent;
}

/**
 * Abandoned-cart reminders (issue #535): carts whose owner's delay has
 * passed get their one WhatsApp reminder, queued through the outbox. Each
 * cart is locked while handled, so several workers never send one twice.
 */
export async function runAbandonedCartLoop(
  options: WorkerLoopOptions,
): Promise<number> {
  const pass =
    options.abandonedCarts === undefined
      ? options.workspaceId
        ? null
        : () => processDueAbandonedCarts()
      : options.abandonedCarts;
  if (!pass) return 0;
  const intervalMs =
    options.abandonedCartIntervalMs ?? DEFAULT_ABANDONED_CART_INTERVAL_MS;
  let reminded = 0;
  let iterations = 0;

  while (!options.signal?.aborted) {
    iterations += 1;
    options.pass?.begin();
    try {
      const result = await pass();
      reminded += result.reminded;
      if (result.reminded + result.skipped > 0) {
        // Counts only: no workspace ids or phones.
        logger.info(result, "Abandoned-cart reminder pass");
      }
    } catch (error) {
      logger.error(
        safeErrorSummary(error),
        "Abandoned-cart reminder pass failed",
      );
    }
    if (
      options.maxIterations !== undefined &&
      iterations >= options.maxIterations
    ) {
      break;
    }
    await waitForNextPass(intervalMs, options);
  }

  return reminded;
}
