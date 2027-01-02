import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  encryptWebhookSecret,
  enqueueWebhookEvent,
} from "@workspace/api/webhook-outbox";
import { sendWhatsAppMessage } from "@workspace/api/whatsapp-outbox";
import { retryDelayMs } from "@workspace/api/worker";
import { and, eq } from "@workspace/db";
import {
  agent,
  appointmentRequest,
  channelConnection,
  contact,
  contactSegment,
  conversation,
  dataSource,
  documentChunk,
  ingestionJob,
  message,
  organization,
  outboxEvent,
  webhookEndpoint,
  whatsappCampaign,
  whatsappCampaignRecipient,
  whatsappSendJob,
  whatsappTemplate,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import {
  createPostgresJobQueue,
  isBillingReconcileEnabled,
  reapStaleIngestionJobs,
  runBillingReconcileLoop,
  runCampaignLoop,
  runMissionLoop,
  runVoiceCampaignLoop,
  runConversationAnalysisLoop,
  runWeeklyReportLoop,
  runTelegramOutboxLoop,
  runMailboxPushLoop,
  runMetaOutboxLoop,
  runEmailOutboxLoop,
  runAiMarginAlertLoop,
  runHealthDigestLoop,
  runTrialEndingLoop,
  runWinBackLoop,
  runAbandonedCartLoop,
  runWhatsAppOutboxTick,
  startWorkerLoop,
} from "../index";

import type { WhatsAppOutboxDependencies } from "@workspace/api/whatsapp-outbox";
import type { IndexerDependencies } from "@workspace/api/worker";

const RUN_ID = crypto.randomUUID().slice(0, 8);
const ORG_ID = `wrk_org_${RUN_ID}`;
const AGENT_ID = `wrk_agt_${RUN_ID}`;

function recordingProvider(sent: string[]): WhatsAppOutboxDependencies {
  return {
    resolveProvider: () => ({
      name: "simulator",
      sendText: async (input) => {
        sent.push(input.text);
        return {
          ok: true,
          providerMessageId: `wamid.worker.${generateId()}`,
        };
      },
      sendTemplate: () => Promise.reject(new Error("unused")),
    }),
  };
}

async function deliveryStatusOf(messageId: string) {
  const [row] = await db
    .select({ deliveryStatus: message.deliveryStatus })
    .from(message)
    .where(eq(message.id, messageId));
  return row?.deliveryStatus;
}

async function waitFor(check: () => Promise<boolean> | boolean) {
  const deadline = Date.now() + 10_000;
  while (!(await check()) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("@workspace/worker Background Ingestion Worker", () => {
  beforeAll(async () => {
    await db.insert(organization).values({
      id: ORG_ID,
      name: `Worker Org ${RUN_ID}`,
      slug: `worker-org-${RUN_ID}`,
      createdAt: new Date(),
    });

    await db.insert(agent).values({
      id: AGENT_ID,
      workspaceId: ORG_ID,
      name: "Worker Test Agent",
      slug: `worker-agent-${RUN_ID}`,
      status: "draft",
    });
  }, 30_000);

  afterAll(async () => {
    await db.delete(organization).where(eq(organization.id, ORG_ID));
  }, 30_000);

  it("enqueues, claims, processes jobs, and enforces bounded retries <= 3", async () => {
    const queue = createPostgresJobQueue();
    const okSourceId = generateId();
    const sampleText =
      "Worker out-of-band ingestion processes queued knowledge sources cleanly.";
    const okBuffer = Buffer.from(sampleText, "utf8");
    const okHash = createHash("sha256").update(okBuffer).digest("hex");

    await db.insert(dataSource).values({
      id: okSourceId,
      workspaceId: ORG_ID,
      agentId: AGENT_ID,
      type: "text",
      name: "queued-doc.txt",
      status: "pending",
      storagePath: `${ORG_ID}/worker/${okSourceId}.txt`,
      contentHash: okHash,
      metadata: { contentType: "text/plain", sizeBytes: okBuffer.byteLength },
    });

    const { jobId: okJobId } = await queue.enqueue({
      workspaceId: ORG_ID,
      sourceId: okSourceId,
      idempotencyKey: `${okSourceId}:${okHash}`,
    });

    const mockOkDeps: IndexerDependencies = {
      parser: {
        supportsContentType: () => true,
        async parse() {
          return {
            text: sampleText,
            totalPages: 1,
            extractedTablesCount: 0,
            contentHash: okHash,
            executionDurationMs: 5,
            chunks: [
              {
                content: sampleText,
                pageNumber: 1,
                heading: "Worker",
                metadata: { chunkIndex: 0, tokenCount: 12 },
              },
            ],
          };
        },
      },
      embedder: {
        getDimensions: () => 1536,
        async generateEmbeddings(input) {
          return {
            model: "deterministic-test-1536",
            dimensions: 1536,
            totalTokens: 12,
            embeddings: input.texts.map((text, idx) => ({
              index: idx,
              tokenCount: Math.max(1, Math.ceil(text.length / 4)),
              embedding: Array.from({ length: 1536 }, (_v, d) =>
                d === 0 ? 1 : 0,
              ),
            })),
          };
        },
      },
    };

    const controller = new AbortController();
    let metaPasses = 0;
    let marginPasses = 0;
    let healthPasses = 0;
    const loopResult = await startWorkerLoop({
      workspaceId: ORG_ID,
      pollIntervalMs: 10,
      maxIterations: 2,
      maxRssMb: 512,
      signal: controller.signal,
      deps: mockOkDeps,
      billingReconcile: null,
      sourceScheduleDeps: null,
      retentionDeps: null,
      weeklyReportDeps: null,
      telegramOutbox: null,
      emailOutbox: null,
      slaSweepDeps: null,
      handoffEmailDeps: null,
      metaOutboxIntervalMs: 1,
      metaOutbox: async () => {
        metaPasses += 1;
        return { conversations: 3 };
      },
      aiMarginAlertIntervalMs: 1,
      aiMarginAlerts: async () => {
        marginPasses += 1;
        return { alerts: 4, sent: 1 };
      },
      healthDigestIntervalMs: 1,
      healthDigest: async () => {
        healthPasses += 1;
        return { digests: 5, sent: 1 };
      },
    });
    // The Meta outbox, margin alerts and the health digest run with the
    // others and never shift their counts.
    expect(metaPasses).toBe(2);
    expect(marginPasses).toBe(2);
    expect(healthPasses).toBe(2);
    expect(loopResult.processedCount).toBe(1);

    const [completedJob] = await db
      .select()
      .from(ingestionJob)
      .where(eq(ingestionJob.id, okJobId))
      .limit(1);
    expect(completedJob?.status).toBe("completed");

    const chunks = await db
      .select({ id: documentChunk.id })
      .from(documentChunk)
      .where(eq(documentChunk.sourceId, okSourceId));
    expect(chunks).toHaveLength(1);

    // Bounded retries <= 3 on failing parser
    const failSourceId = generateId();
    await db.insert(dataSource).values({
      id: failSourceId,
      workspaceId: ORG_ID,
      agentId: AGENT_ID,
      type: "file",
      name: "broken.pdf",
      status: "pending",
      storagePath: `${ORG_ID}/worker/${failSourceId}.pdf`,
      contentHash: `broken_${RUN_ID}`,
      metadata: { contentType: "application/pdf", sizeBytes: 1024 },
    });

    const { jobId: failJobId } = await queue.enqueue({
      workspaceId: ORG_ID,
      sourceId: failSourceId,
      idempotencyKey: `${failSourceId}:fail`,
    });

    const failingDeps: IndexerDependencies = {
      parser: {
        supportsContentType: () => true,
        async parse() {
          throw new Error("Corrupted stream");
        },
      },
      embedder: mockOkDeps.embedder,
    };

    for (let attempt = 1; attempt <= 3; attempt++) {
      const res = await queue.claimAndProcessNext(failingDeps, {
        workspaceId: ORG_ID,
      });
      expect(res?.status).toBe("failed");
      if (attempt < 3) {
        // Retries back off: the job is not claimable again straight away.
        const [backoff] = await db
          .select({ nextAttemptAt: ingestionJob.nextAttemptAt })
          .from(ingestionJob)
          .where(eq(ingestionJob.id, failJobId));
        expect(backoff?.nextAttemptAt?.getTime()).toBeGreaterThan(
          Date.now() + retryDelayMs(attempt) - 5_000,
        );
        expect(
          await queue.claimAndProcessNext(failingDeps, { workspaceId: ORG_ID }),
        ).toBeNull();
        await db
          .update(ingestionJob)
          .set({ nextAttemptAt: new Date(Date.now() - 1_000) })
          .where(eq(ingestionJob.id, failJobId));
      }
    }

    const fourthTry = await queue.claimAndProcessNext(failingDeps, {
      workspaceId: ORG_ID,
    });
    expect(fourthTry).toBeNull();

    const [terminalJob] = await db
      .select()
      .from(ingestionJob)
      .where(eq(ingestionJob.id, failJobId))
      .limit(1);
    expect(terminalJob?.status).toBe("failed");
    expect(terminalJob?.attempts).toBe(3);

    const [terminalSource] = await db
      .select({ status: dataSource.status })
      .from(dataSource)
      .where(eq(dataSource.id, failSourceId))
      .limit(1);
    expect(terminalSource?.status).toBe("failed");
  }, 30_000);

  it("reaps stale processing jobs back to queued (<3 attempts) or failed (>=3 attempts)", async () => {
    const staleSourceA = generateId();
    const staleSourceB = generateId();
    const staleSourceC = generateId();

    await db.insert(dataSource).values([
      {
        id: staleSourceA,
        workspaceId: ORG_ID,
        agentId: AGENT_ID,
        type: "text",
        name: "stale-a.txt",
        status: "indexing",
        contentHash: `stale_a_${RUN_ID}`,
      },
      {
        id: staleSourceB,
        workspaceId: ORG_ID,
        agentId: AGENT_ID,
        type: "text",
        name: "stale-b.txt",
        status: "indexing",
        contentHash: `stale_b_${RUN_ID}`,
      },
      {
        id: staleSourceC,
        workspaceId: ORG_ID,
        agentId: AGENT_ID,
        type: "text",
        name: "stale-c.txt",
        status: "pending",
        contentHash: `stale_c_${RUN_ID}`,
      },
    ]);

    const oldStartedAt = new Date(Date.now() - 20 * 60 * 1000);
    const [jobRequeue] = await db
      .insert(ingestionJob)
      .values({
        workspaceId: ORG_ID,
        sourceId: staleSourceA,
        idempotencyKey: `stale_a_${RUN_ID}`,
        status: "processing",
        attempts: 1,
        startedAt: oldStartedAt,
      })
      .returning({ id: ingestionJob.id });

    const [jobFail] = await db
      .insert(ingestionJob)
      .values({
        workspaceId: ORG_ID,
        sourceId: staleSourceB,
        idempotencyKey: `stale_b_${RUN_ID}`,
        status: "processing",
        attempts: 3,
        startedAt: oldStartedAt,
      })
      .returning({ id: ingestionJob.id });

    const [jobFailPending] = await db
      .insert(ingestionJob)
      .values({
        workspaceId: ORG_ID,
        sourceId: staleSourceC,
        idempotencyKey: `stale_c_${RUN_ID}`,
        status: "processing",
        attempts: 3,
        startedAt: oldStartedAt,
      })
      .returning({ id: ingestionJob.id });

    const reaped = await reapStaleIngestionJobs(15 * 60 * 1000, {
      workspaceId: ORG_ID,
    });
    expect(reaped.requeued).toBe(1);
    expect(reaped.failed).toBe(2);

    const [afterA] = await db
      .select({ status: ingestionJob.status })
      .from(ingestionJob)
      .where(
        and(
          eq(ingestionJob.id, jobRequeue?.id ?? ""),
          eq(ingestionJob.workspaceId, ORG_ID),
        ),
      )
      .limit(1);
    expect(afterA?.status).toBe("queued");

    const [srcAAfter] = await db
      .select({ status: dataSource.status })
      .from(dataSource)
      .where(eq(dataSource.id, staleSourceA))
      .limit(1);
    expect(srcAAfter?.status).toBe("pending");

    const [afterB] = await db
      .select({ status: ingestionJob.status })
      .from(ingestionJob)
      .where(
        and(
          eq(ingestionJob.id, jobFail?.id ?? ""),
          eq(ingestionJob.workspaceId, ORG_ID),
        ),
      )
      .limit(1);
    expect(afterB?.status).toBe("failed");

    const [srcBAfter] = await db
      .select({ status: dataSource.status })
      .from(dataSource)
      .where(eq(dataSource.id, staleSourceB))
      .limit(1);
    expect(srcBAfter?.status).toBe("failed");

    const [afterC] = await db
      .select({ status: ingestionJob.status })
      .from(ingestionJob)
      .where(
        and(
          eq(ingestionJob.id, jobFailPending?.id ?? ""),
          eq(ingestionJob.workspaceId, ORG_ID),
        ),
      )
      .limit(1);
    expect(afterC?.status).toBe("failed");

    const [srcCAfter] = await db
      .select({ status: dataSource.status })
      .from(dataSource)
      .where(eq(dataSource.id, staleSourceC))
      .limit(1);
    expect(srcCAfter?.status).toBe("failed");
  }, 30_000);

  async function seedWhatsAppReply(content: string, phoneSuffix: string) {
    const [conn] = await db
      .insert(channelConnection)
      .values({
        workspaceId: ORG_ID,
        agentId: AGENT_ID,
        phoneNumberId: `${Date.now()}${phoneSuffix}`.slice(-14),
        status: "connected",
      })
      .returning({ id: channelConnection.id });
    const [c] = await db
      .insert(contact)
      .values({ workspaceId: ORG_ID, phone: `+96650000${phoneSuffix}` })
      .returning({ id: contact.id });
    const [conv] = await db
      .insert(conversation)
      .values({
        workspaceId: ORG_ID,
        agentId: AGENT_ID,
        contactId: c!.id,
        visitorId: `wa:${conn!.id}:${c!.id}`,
        channel: "whatsapp",
      })
      .returning({ id: conversation.id });
    // An inbound message opens the 24h WhatsApp service window.
    await db.insert(message).values({
      conversationId: conv!.id,
      senderType: "visitor",
      content: "hi",
    });
    return db.transaction(async (tx) => {
      const [m] = await tx
        .insert(message)
        .values({
          conversationId: conv!.id,
          senderType: "agent",
          content,
          deliveryStatus: "pending",
        })
        .returning({ id: message.id });
      await sendWhatsAppMessage(tx, { workspaceId: ORG_ID, messageId: m!.id });
      return m!.id;
    });
  }

  it("the worker loop sends an appointment notice email left pending by a crash (issue #211)", async () => {
    const to = `notice-${RUN_ID}@example.test`;
    const [c] = await db
      .insert(contact)
      .values({ workspaceId: ORG_ID, email: to })
      .returning({ id: contact.id });
    const [conv] = await db
      .insert(conversation)
      .values({
        workspaceId: ORG_ID,
        agentId: AGENT_ID,
        visitorId: `v-notice-${RUN_ID}`,
        channel: "api",
        contactId: c!.id,
      })
      .returning({ id: conversation.id });
    const [appt] = await db
      .insert(appointmentRequest)
      .values({
        workspaceId: ORG_ID,
        agentId: AGENT_ID,
        conversationId: conv!.id,
        contactId: c!.id,
        status: "cancelled",
      })
      .returning({ id: appointmentRequest.id });
    // As the staff action commits it: pending, due, never attempted.
    const [notice] = await db
      .insert(message)
      .values({
        conversationId: conv!.id,
        senderType: "human",
        content: "Your appointment was cancelled.",
        deliveryStatus: "pending",
        nextAttemptAt: new Date(Date.now() - 60_000),
        metadata: {
          appointmentNotice: {
            appointmentRequestId: appt!.id,
            key: `${appt!.id}:cancelled:`,
            status: "cancelled",
            channel: "email",
            language: "en",
            outcome: { deliveredTo: "email", notReached: null },
          },
        },
      })
      .returning({ id: message.id });

    const sent: string[] = [];
    await startWorkerLoop({
      workspaceId: ORG_ID,
      maxIterations: 1,
      pollIntervalMs: 1,
      billingReconcile: null,
      noticeEmailDeps: {
        isConfigured: () => true,
        send: async (email) => {
          sent.push(email.to);
        },
      },
    });
    expect(sent).toEqual([to]);
    expect(await deliveryStatusOf(notice!.id)).toBe("sent");
  }, 30_000);

  it("the worker loop delivers a queued outbound webhook (issue #75)", async () => {
    const endpointId = generateId();
    await db.insert(webhookEndpoint).values({
      id: endpointId,
      workspaceId: ORG_ID,
      url: "https://hooks.example.com/worker",
      events: ["message.created"],
      encryptedSecret: encryptWebhookSecret(ORG_ID, endpointId, "whsec_w"),
    });
    const { eventId } = await enqueueWebhookEvent(db, {
      workspaceId: ORG_ID,
      type: "message.created",
      data: { text: "hello" },
    });

    const delivered: string[] = [];
    await startWorkerLoop({
      workspaceId: ORG_ID,
      maxIterations: 1,
      pollIntervalMs: 1,
      billingReconcile: null,
      webhookDeps: {
        http: {
          resolveDns: async () => [{ address: "93.184.216.34", family: 4 }],
          requestImpl: async (input) => {
            delivered.push(input.headers["X-Baynun-Event-Id"] ?? "");
            return { status: 204, headers: {}, bodyBuffer: Buffer.from("") };
          },
        },
      },
    });
    expect(delivered).toEqual([eventId]);
    const [row] = await db
      .select({ status: outboxEvent.status })
      .from(outboxEvent)
      .where(eq(outboxEvent.endpointId, endpointId));
    expect(row?.status).toBe("delivered");
  }, 30_000);

  it("drains a queued WhatsApp send job", async () => {
    const messageId = await seedWhatsAppReply("queued reply", "0771");
    const sent: string[] = [];
    const outcome = await runWhatsAppOutboxTick(recordingProvider(sent), {
      workspaceId: ORG_ID,
    });
    expect(outcome).toMatchObject({ messageId, result: "sent" });
    expect(sent).toEqual(["queued reply"]);
    expect(await deliveryStatusOf(messageId)).toBe("sent");
    const [job] = await db
      .select({ status: whatsappSendJob.status })
      .from(whatsappSendJob)
      .where(eq(whatsappSendJob.messageId, messageId));
    expect(job?.status).toBe("done");
  }, 30_000);

  it("the campaign loop queues a due WhatsApp campaign into the outbox (issue #531)", async () => {
    const [conn] = await db
      .insert(channelConnection)
      .values({
        workspaceId: ORG_ID,
        agentId: AGENT_ID,
        phoneNumberId: `${Date.now()}0531`.slice(-14),
        status: "connected",
      })
      .returning({ id: channelConnection.id });
    const [template] = await db
      .insert(whatsappTemplate)
      .values({
        workspaceId: ORG_ID,
        connectionId: conn!.id,
        name: "worker_offer",
        languageCode: "en",
        category: "marketing",
        bodyText: "Hello {{1}}",
        variableCount: 1,
      })
      .returning({ id: whatsappTemplate.id });
    const [member] = await db
      .insert(contact)
      .values({
        workspaceId: ORG_ID,
        phone: "+966500000531",
        customFields: { cohort: `worker-${RUN_ID}` },
      })
      .returning({ id: contact.id });
    const [segment] = await db
      .insert(contactSegment)
      .values({
        workspaceId: ORG_ID,
        name: "Worker cohort",
        filter: {
          fields: [{ key: "cohort", op: "eq", value: `worker-${RUN_ID}` }],
        },
      })
      .returning({ id: contactSegment.id });
    const [campaign] = await db
      .insert(whatsappCampaign)
      .values({
        workspaceId: ORG_ID,
        name: "Worker campaign",
        connectionId: conn!.id,
        templateId: template!.id,
        templateName: "worker_offer",
        templateLanguage: "en",
        parameters: ["friend"],
        segmentId: segment!.id,
        scheduledAt: new Date(Date.now() - 1000),
      })
      .returning({ id: whatsappCampaign.id });

    expect(
      await runCampaignLoop({ workspaceId: ORG_ID, maxIterations: 1 }),
    ).toBe(1);
    const [recipient] = await db
      .select()
      .from(whatsappCampaignRecipient)
      .where(eq(whatsappCampaignRecipient.campaignId, campaign!.id));
    expect(recipient).toMatchObject({
      contactId: member!.id,
      status: "queued",
    });
    const [job] = await db
      .select({ status: whatsappSendJob.status })
      .from(whatsappSendJob)
      .where(eq(whatsappSendJob.messageId, recipient!.messageId!));
    expect(job?.status).toBe("queued");
    const [row] = await db
      .select({ status: whatsappCampaign.status })
      .from(whatsappCampaign)
      .where(eq(whatsappCampaign.id, campaign!.id));
    expect(row?.status).toBe("completed");
    await db
      .delete(whatsappSendJob)
      .where(eq(whatsappSendJob.messageId, recipient!.messageId!));
  }, 30_000);

  it("sends WhatsApp replies while ingestion is stalled", async () => {
    const sourceId = generateId();
    const text = "Stalled ingestion source.";
    const hash = createHash("sha256").update(text).digest("hex");
    await db.insert(dataSource).values({
      id: sourceId,
      workspaceId: ORG_ID,
      agentId: AGENT_ID,
      type: "text",
      name: "stalled.txt",
      status: "pending",
      storagePath: `${ORG_ID}/worker/${sourceId}.txt`,
      contentHash: hash,
      metadata: { contentType: "text/plain", sizeBytes: text.length },
    });
    await createPostgresJobQueue().enqueue({
      workspaceId: ORG_ID,
      sourceId,
      idempotencyKey: `${sourceId}:${hash}`,
    });
    let release: (() => void) | undefined;
    const stalled = new Promise<void>((resolve) => {
      release = resolve;
    });
    let parseStarted = false;
    const stallDeps: IndexerDependencies = {
      parser: {
        supportsContentType: () => true,
        async parse() {
          parseStarted = true;
          await stalled;
          throw new Error("released");
        },
      },
    };

    const sent: string[] = [];
    const controller = new AbortController();
    const loop = startWorkerLoop({
      workspaceId: ORG_ID,
      pollIntervalMs: 10,
      signal: controller.signal,
      deps: stallDeps,
      whatsappDeps: recordingProvider(sent),
      billingReconcile: null,
    });
    try {
      // Ingestion is stuck inside its job before the reply is queued.
      await waitFor(() => parseStarted);
      expect(parseStarted).toBe(true);
      const messageId = await seedWhatsAppReply("while indexing", "0772");
      await waitFor(async () => (await deliveryStatusOf(messageId)) === "sent");
      expect(await deliveryStatusOf(messageId)).toBe("sent");
      expect(sent).toEqual(["while indexing"]);
    } finally {
      controller.abort();
      release?.();
      await loop;
    }
  }, 30_000);
});

const pass = (rateLimited = false) => ({
  claimed: 1,
  checked: 1,
  expired: 0,
  busy: 0,
  errors: 0,
  rateLimited,
});

describe("billing reconciliation loop", () => {
  it("is enabled only for the selected Moyasar provider with its key set", () => {
    const key = { MOYASAR_SECRET_KEY: "sk_test_x" };
    expect(isBillingReconcileEnabled("moyasar", key)).toBe(true);
    expect(isBillingReconcileEnabled("moyasar", {})).toBe(false);
    expect(
      isBillingReconcileEnabled("moyasar", { MOYASAR_SECRET_KEY: "  " }),
    ).toBe(false);
    expect(isBillingReconcileEnabled("stripe", key)).toBe(false);
    // The local/e2e billing sandbox needs no Moyasar key.
    expect(
      isBillingReconcileEnabled("moyasar", { BILLING_PROVIDER: "sandbox" }),
    ).toBe(true);
  });

  it("is off when no reconciler is configured", async () => {
    expect(
      await runBillingReconcileLoop({
        billingReconcile: null,
        maxIterations: 3,
      }),
    ).toBe(0);
  });

  it("runs one pass per interval and keeps going after a failed pass", async () => {
    let calls = 0;
    const checked = await runBillingReconcileLoop({
      maxIterations: 3,
      billingReconcileIntervalMs: 1,
      billingReconcile: async () => {
        calls += 1;
        if (calls === 2) throw new Error("db down");
        return pass();
      },
    });
    expect(calls).toBe(3);
    expect(checked).toBe(2);
  });

  it("waits longer while Moyasar rate-limits (never loops hot)", async () => {
    const starts: number[] = [];
    await runBillingReconcileLoop({
      maxIterations: 3,
      billingReconcileIntervalMs: 20,
      billingReconcile: async () => {
        starts.push(Date.now());
        return pass(true);
      },
    });
    // 20ms base doubled to 40ms, then 80ms.
    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(35);
    expect(starts[2]! - starts[1]!).toBeGreaterThanOrEqual(75);
  });
});

function analysisPass(claimed: number) {
  return {
    claimed,
    analyzed: claimed,
    failed: 0,
    deferred: 0,
    handedOff: 0,
  };
}

describe("WhatsApp campaign loop (issue #531)", () => {
  it("is off when null, counts queued sends and keeps going after a failed pass", async () => {
    expect(await runCampaignLoop({ campaigns: null, maxIterations: 2 })).toBe(
      0,
    );
    let calls = 0;
    const queued = await runCampaignLoop({
      maxIterations: 3,
      campaignIntervalMs: 1,
      campaigns: async () => {
        calls += 1;
        if (calls === 2) throw new Error("db down");
        return {
          started: 0,
          queued: calls === 1 ? 4 : 0,
          skipped: 0,
          completed: 0,
          failed: 0,
          waiting: 0,
        };
      },
    });
    expect(calls).toBe(3);
    expect(queued).toBe(4);
  });
});

describe("voice campaign loop (issue #530)", () => {
  it("is off without a telephony dialer (#481) or when null", async () => {
    expect(
      await runVoiceCampaignLoop({
        maxIterations: 2,
        voiceCampaignIntervalMs: 1,
      }),
    ).toBe(0);
    expect(
      await runVoiceCampaignLoop({ voiceCampaigns: null, maxIterations: 2 }),
    ).toBe(0);
  });

  it("counts placed calls and keeps going after a failed pass", async () => {
    let calls = 0;
    const dialed = await runVoiceCampaignLoop({
      maxIterations: 3,
      voiceCampaignIntervalMs: 1,
      voiceCampaigns: async () => {
        calls += 1;
        if (calls === 2) throw new Error("db down");
        return {
          started: 0,
          claimed: calls === 1 ? 3 : 0,
          dialed: calls === 1 ? 2 : 0,
          deferred: calls === 1 ? 1 : 0,
          finished: 0,
          failed: 0,
          completed: 0,
        };
      },
    });
    expect(calls).toBe(3);
    expect(dialed).toBe(2);
  });
});

describe("mission loop (issue #533)", () => {
  it("is off without a live model (tests run offline) or when null", async () => {
    expect(await runMissionLoop({ maxIterations: 2 })).toBe(0);
    expect(await runMissionLoop({ missions: null, maxIterations: 2 })).toBe(0);
  });

  it("counts sent follow-ups and keeps going after a failed pass", async () => {
    let calls = 0;
    const sent = await runMissionLoop({
      maxIterations: 3,
      missionIntervalMs: 1,
      missions: async () => {
        calls += 1;
        if (calls === 2) throw new Error("db down");
        return {
          started: 0,
          claimed: calls === 1 ? 3 : 0,
          sent: calls === 1 ? 2 : 0,
          drafted: calls === 1 ? 1 : 0,
          judged: 0,
          finished: 0,
          deferred: 0,
          failed: 0,
          completed: 0,
        };
      },
    });
    expect(calls).toBe(3);
    expect(sent).toBe(2);
  });
});

describe("conversation analysis loop (issue #477)", () => {
  it("is off without a live model (tests run offline)", async () => {
    expect(await runConversationAnalysisLoop({ maxIterations: 2 })).toBe(0);
    expect(
      await runConversationAnalysisLoop({
        conversationAnalysis: null,
        maxIterations: 2,
      }),
    ).toBe(0);
  });

  it("counts analysed conversations and keeps going after a failed pass", async () => {
    let calls = 0;
    const analyzed = await runConversationAnalysisLoop({
      maxIterations: 3,
      conversationAnalysisIntervalMs: 1,
      conversationAnalysis: async () => {
        calls += 1;
        if (calls === 2) throw new Error("db down");
        return analysisPass(calls === 1 ? 2 : 0);
      },
    });
    expect(calls).toBe(3);
    expect(analyzed).toBe(2);
  });
});

describe("weekly report loop (issue #512)", () => {
  it("is off when turned off, and sends nothing without email", async () => {
    expect(
      await runWeeklyReportLoop({ weeklyReportDeps: null, maxIterations: 2 }),
    ).toBe(0);
    const sent: string[] = [];
    expect(
      await runWeeklyReportLoop({
        workspaceId: `wrk_weekly_${generateId()}`,
        maxIterations: 2,
        weeklyReportIntervalMs: 1,
        weeklyReportDeps: {
          isConfigured: () => false,
          send: async (email) => {
            sent.push(email.to);
          },
        },
      }),
    ).toBe(0);
    expect(sent).toEqual([]);
  });
});

describe("Telegram outbox loop (issue #568)", () => {
  it("is turned off with null", async () => {
    expect(
      await runTelegramOutboxLoop({ telegramOutbox: null, maxIterations: 2 }),
    ).toBe(0);
  });

  it("counts swept conversations and keeps going after a failed pass", async () => {
    let calls = 0;
    const swept = await runTelegramOutboxLoop({
      maxIterations: 3,
      telegramOutboxIntervalMs: 1,
      telegramOutbox: async () => {
        calls += 1;
        if (calls === 2) throw new Error("db down");
        return { conversations: calls === 1 ? 2 : 0 };
      },
    });
    expect(calls).toBe(3);
    expect(swept).toBe(2);
  });
});

describe("Meta outbox loop (issue #107)", () => {
  it("is turned off with null", async () => {
    expect(
      await runMetaOutboxLoop({ metaOutbox: null, maxIterations: 2 }),
    ).toBe(0);
  });

  it("counts swept conversations and keeps going after a failed pass", async () => {
    let calls = 0;
    const swept = await runMetaOutboxLoop({
      maxIterations: 3,
      metaOutboxIntervalMs: 1,
      metaOutbox: async () => {
        calls += 1;
        if (calls === 2) throw new Error("db down");
        return { conversations: calls === 1 ? 2 : 0 };
      },
    });
    expect(calls).toBe(3);
    expect(swept).toBe(2);
  });
});

describe("Email outbox loop (staff replies)", () => {
  it("is turned off with null", async () => {
    expect(
      await runEmailOutboxLoop({ emailOutbox: null, maxIterations: 2 }),
    ).toBe(0);
  });

  it("counts swept conversations and keeps going after a failed pass", async () => {
    let calls = 0;
    const swept = await runEmailOutboxLoop({
      maxIterations: 3,
      emailOutboxIntervalMs: 1,
      emailOutbox: async () => {
        calls += 1;
        if (calls === 2) throw new Error("db down");
        return { conversations: calls === 1 ? 2 : 0 };
      },
    });
    expect(calls).toBe(3);
    expect(swept).toBe(2);
  });
});

describe("Mailbox push renewal loop (issue #523)", () => {
  it("is turned off with null", async () => {
    expect(
      await runMailboxPushLoop({ mailboxPush: null, maxIterations: 2 }),
    ).toBe(0);
  });

  it("idles while the feature flag is off, and in a workspace-scoped worker", async () => {
    expect(await runMailboxPushLoop({ maxIterations: 1 })).toBe(0);
    expect(
      await runMailboxPushLoop({ workspaceId: "ws_1", maxIterations: 2 }),
    ).toBe(0);
  });

  it("counts renewals and keeps going after a failed pass", async () => {
    let calls = 0;
    const renewed = await runMailboxPushLoop({
      maxIterations: 3,
      mailboxPushIntervalMs: 1,
      mailboxPush: async () => {
        calls += 1;
        if (calls === 2) throw new Error("db down");
        return { renewed: calls === 1 ? 2 : 0, failed: 0 };
      },
    });
    expect(calls).toBe(3);
    expect(renewed).toBe(2);
  });
});

describe("AI margin alert loop (issue #588)", () => {
  it("is off when turned off, and by default in a workspace-scoped worker", async () => {
    expect(
      await runAiMarginAlertLoop({ aiMarginAlerts: null, maxIterations: 2 }),
    ).toBe(0);
    // Platform-wide: a worker scoped to one workspace never runs it.
    expect(
      await runAiMarginAlertLoop({
        workspaceId: `wrk_margin_${generateId()}`,
        maxIterations: 2,
        aiMarginAlertIntervalMs: 1,
      }),
    ).toBe(0);
  });

  it("counts alerts and keeps going after a failed pass", async () => {
    let calls = 0;
    const alerts = await runAiMarginAlertLoop({
      maxIterations: 3,
      aiMarginAlertIntervalMs: 1,
      aiMarginAlerts: async () => {
        calls += 1;
        if (calls === 2) throw new Error("smtp down");
        return { alerts: calls === 1 ? 2 : 0, sent: 1 };
      },
    });
    expect(calls).toBe(3);
    expect(alerts).toBe(2);
  });
});

describe("Customer health digest loop (issue #586)", () => {
  it("is off when turned off, and by default in a workspace-scoped worker", async () => {
    expect(
      await runHealthDigestLoop({ healthDigest: null, maxIterations: 2 }),
    ).toBe(0);
    // Platform-wide: a worker scoped to one workspace never runs it.
    expect(
      await runHealthDigestLoop({
        workspaceId: `wrk_health_${generateId()}`,
        maxIterations: 2,
        healthDigestIntervalMs: 1,
      }),
    ).toBe(0);
  });

  it("counts digests and keeps going after a failed pass", async () => {
    let calls = 0;
    const digests = await runHealthDigestLoop({
      maxIterations: 3,
      healthDigestIntervalMs: 1,
      healthDigest: async () => {
        calls += 1;
        if (calls === 2) throw new Error("smtp down");
        return { digests: calls === 1 ? 1 : 0, sent: 2 };
      },
    });
    expect(calls).toBe(3);
    expect(digests).toBe(1);
  });
});

describe("Win-back email loop (issue #585)", () => {
  it("is off when turned off, and by default in a workspace-scoped worker", async () => {
    expect(await runWinBackLoop({ winBack: null, maxIterations: 2 })).toBe(0);
    expect(
      await runWinBackLoop({
        workspaceId: `wrk_winback_${generateId()}`,
        maxIterations: 2,
        winBackIntervalMs: 1,
      }),
    ).toBe(0);
  });

  it("counts sent emails and keeps going after a failed pass", async () => {
    let calls = 0;
    const sent = await runWinBackLoop({
      maxIterations: 3,
      winBackIntervalMs: 1,
      winBack: async () => {
        calls += 1;
        if (calls === 2) throw new Error("smtp down");
        return { sent: calls === 1 ? 2 : 0, skipped: 1, failed: 0 };
      },
    });
    expect(calls).toBe(3);
    expect(sent).toBe(2);
  });
});

describe("Trial-ending email loop (#1065)", () => {
  it("is off when turned off, and by default in a workspace-scoped worker", async () => {
    expect(
      await runTrialEndingLoop({ trialEnding: null, maxIterations: 2 }),
    ).toBe(0);
    expect(
      await runTrialEndingLoop({
        workspaceId: `wrk_trial_${generateId()}`,
        maxIterations: 2,
        trialEndingIntervalMs: 1,
      }),
    ).toBe(0);
  });

  it("counts sent emails and keeps going after a failed pass", async () => {
    let calls = 0;
    const sent = await runTrialEndingLoop({
      maxIterations: 3,
      trialEndingIntervalMs: 1,
      trialEnding: async () => {
        calls += 1;
        if (calls === 2) throw new Error("smtp down");
        return { sent: calls === 1 ? 2 : 0, skipped: 1, failed: 0 };
      },
    });
    expect(calls).toBe(3);
    expect(sent).toBe(2);
  });
});

describe("Abandoned-cart reminder loop (issue #535)", () => {
  it("is off when turned off, and by default in a workspace-scoped worker", async () => {
    expect(
      await runAbandonedCartLoop({ abandonedCarts: null, maxIterations: 2 }),
    ).toBe(0);
    expect(
      await runAbandonedCartLoop({
        workspaceId: `wrk_carts_${generateId()}`,
        maxIterations: 2,
        abandonedCartIntervalMs: 1,
      }),
    ).toBe(0);
  });

  it("counts reminders and keeps going after a failed pass", async () => {
    let calls = 0;
    const reminded = await runAbandonedCartLoop({
      maxIterations: 3,
      abandonedCartIntervalMs: 1,
      abandonedCarts: async () => {
        calls += 1;
        if (calls === 2) throw new Error("db down");
        return { reminded: calls === 1 ? 2 : 0, skipped: 1 };
      },
    });
    expect(calls).toBe(3);
    expect(reminded).toBe(2);
  });
});
