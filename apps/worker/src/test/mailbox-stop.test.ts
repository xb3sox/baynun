/**
 * Issue #1142: replies the mailbox catch-up starts run on their own, after
 * the pass that started them. The worker used to stop without them.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { runWorker } from "../index";

import type * as NoticeEmails from "@workspace/api/appointment-email-outbox";
import type * as MailboxPush from "@workspace/api/mailbox-push";
import type * as WebhookOutbox from "@workspace/api/webhook-outbox";
import type * as WhatsAppOutbox from "@workspace/api/whatsapp-outbox";
import type * as Ingestion from "@workspace/api/worker";

type Runtime = NonNullable<
  Parameters<typeof MailboxPush.runMailboxMaintenance>[1]
>;

const maintenance = vi.hoisted(() => ({
  run: null as ((runtime: unknown) => void) | null,
}));

vi.mock("@workspace/api/mailbox-push", async (importOriginal) => ({
  ...(await importOriginal<typeof MailboxPush>()),
  isMailboxOAuthEnabled: () => true,
  runMailboxMaintenance: async (_options: unknown, runtime: unknown) => {
    maintenance.run?.(runtime);
    return { renewed: 0, failed: 0, synced: 1 };
  },
}));

// The loops a platform-wide worker cannot turn off find nothing to do: they
// would take the jobs of the test files that share this database.
vi.mock("@workspace/api/worker", async (importOriginal) => ({
  ...(await importOriginal<typeof Ingestion>()),
  claimAndProcessNextJob: async () => null,
}));
vi.mock("@workspace/api/whatsapp-outbox", async (importOriginal) => ({
  ...(await importOriginal<typeof WhatsAppOutbox>()),
  processNextWhatsAppSendJob: async () => null,
  sweepWhatsAppOutbox: async () => ({
    enqueued: 0,
    expired: 0,
    unconfirmed: 0,
  }),
}));
vi.mock("@workspace/api/webhook-outbox", async (importOriginal) => ({
  ...(await importOriginal<typeof WebhookOutbox>()),
  dispatchDueWebhookEvents: async () => ({ claimed: 0, delivered: 0 }),
}));
vi.mock("@workspace/api/appointment-email-outbox", async (importOriginal) => ({
  ...(await importOriginal<typeof NoticeEmails>()),
  sweepNoticeEmails: async () => ({ sent: 0, retry: 0, failed: 0 }),
}));

const ONE_YEAR_MS = 365 * 24 * 60 * 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A worker whose only work is the mailbox catch-up, as deployed. */
function startWorker(drainTimeoutMs: number, events: string[]) {
  const controller = new AbortController();
  const run = runWorker({
    // Platform-wide, so every other platform-wide pass is off.
    abandonedCarts: null,
    aiMarginAlerts: null,
    auditExportSweep: null,
    automationDeps: null,
    billingReconcile: null,
    campaigns: null,
    conversationAnalysis: null,
    demoSweep: null,
    emailOutbox: null,
    handoffEmailDeps: null,
    healthDigest: null,
    metaOutbox: null,
    missions: null,
    retentionDeps: null,
    slaSweepDeps: null,
    sourceScheduleDeps: null,
    telegramOutbox: null,
    voiceCampaigns: null,
    waitlistSweep: null,
    weeklyReportDeps: null,
    winBack: null,
    livenessFile: null,
    // Another file's expired job is not this worker's to requeue.
    staleAfterMs: ONE_YEAR_MS,
    drainTimeoutMs,
    maxRssMb: Number.POSITIVE_INFINITY,
    closePool: async () => {
      events.push("pool closed");
    },
    signal: controller.signal,
  });
  return {
    stop: () => {
      controller.abort();
      return run;
    },
  };
}

/** Starts the worker; resolves once its catch-up has started a reply. */
async function workerMidReply(drainTimeoutMs: number) {
  const events: string[] = [];
  let release: (() => void) | null = null;
  const isWritten = new Promise<void>((resolve) => {
    release = resolve;
  });
  const finish = () => release?.();
  let runtime: Runtime = {};
  const started = new Promise<void>((resolve) => {
    maintenance.run = (given) => {
      maintenance.run = null;
      runtime = (given ?? {}) as Runtime;
      const task = async () => {
        await isWritten;
        events.push("reply sent");
      };
      // Without a schedule, sync.ts runs replies detached.
      if (runtime.schedule) runtime.schedule(task);
      else void task();
      resolve();
    };
  });
  const worker = startWorker(drainTimeoutMs, events);
  await started;
  // The pass itself is over: only the reply is still running.
  await sleep(50);
  return { events, finish, runtime, worker };
}

describe("Issue #1142: a stop during a mailbox reply", () => {
  afterEach(() => {
    maintenance.run = null;
  });

  it("waits for the reply before closing the database", async () => {
    const { events, finish, worker } = await workerMidReply(10_000);
    const stopped = worker.stop();
    await sleep(100);
    expect(events).toEqual([]);
    finish();
    expect(await stopped).toBe(0);
    expect(events).toEqual(["reply sent", "pool closed"]);
  }, 30_000);

  it("tells the catch-up to take in no more email", async () => {
    const { finish, runtime, worker } = await workerMidReply(10_000);
    expect(runtime.signal?.aborted).toBe(false);
    const stopped = worker.stop();
    expect(runtime.signal?.aborted).toBe(true);
    finish();
    await stopped;
  }, 30_000);

  it("gives up on a reply that never ends, and says so with its exit code", async () => {
    const { events, worker } = await workerMidReply(100);
    expect(await worker.stop()).toBe(1);
    expect(events).toEqual(["pool closed"]);
  }, 30_000);
});
