/**
 * Issue #66 slice 1: WhatsApp outbound send, durable outbox and delivery
 * status webhooks. The provider is mocked at its interface (the simulator or
 * a counting fake) and the Graph client is exercised against an injected
 * transport, so nothing ever reaches Meta. Queue, locks, webhooks, inbox
 * routes and audit run for real against Postgres; every query is scoped to
 * this run's workspaces (the database is shared).
 */
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  auditEvent,
  channelConnection,
  contact,
  conversation,
  message,
  messageCredit,
  notification,
  organization,
  user,
  whatsappSendJob,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { NodeEnv } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { appRouter } from "../index";
import { requestBodyLimit } from "../modules/abuse/body-limit";
import {
  checkWorkspaceChatQuota,
  QUOTA_EXCEEDED_NOTICE,
} from "../modules/billing/entitlements";
import { transitionConversation } from "../modules/escalation/handoff";
import {
  classifyGraphError,
  classifyTransportError,
  createGraphProvider,
  META_GRAPH_API_VERSION,
} from "../modules/whatsapp/graph-provider";
import {
  MAX_SEND_ATTEMPTS,
  nextDeliveryStatus,
  processNextWhatsAppSendJob,
  sendWhatsAppMessage,
  sweepWhatsAppOutbox,
} from "../modules/whatsapp/outbox";
import { selectWhatsAppProvider } from "../modules/whatsapp/provider";
import { computeMetaSignature } from "../modules/whatsapp/service";
import {
  createSimulatorProvider,
  whatsappSimulator,
} from "../modules/whatsapp/simulator-provider";
import { stuckSendState } from "../modules/whatsapp/stuck-sends";
import { createWhatsAppWebhookRouter } from "../modules/whatsapp/webhook";
import { onError } from "../utils/on-error";

import type { StreamGenerationInput } from "../modules/core/contracts";
import type { WhatsAppOutboxDependencies } from "../modules/whatsapp/outbox";
import type {
  WhatsAppProvider,
  WhatsAppSendResult,
  WhatsAppTextSend,
} from "../modules/whatsapp/provider";

const AI_TEXT = "We open at 9.";
// WhatsApp turns carry no locale and the test agent sets no language, so
// the cap notice comes in the platform default locale (Arabic).
const CUSTOMER_QUOTA_NOTICE =
  "عذرًا، لا يمكننا الرد تلقائيًا الآن. يُرجى المحاولة لاحقًا.";

// The number check on connect (#669) never reaches Meta: unproven numbers.
vi.mock("../modules/whatsapp/graph-provider", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../modules/whatsapp/graph-provider")
  >()),
  verifyWhatsAppNumber: async () => null,
}));

vi.mock("../modules/chat/model-gateway", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/chat/model-gateway")>();
  return {
    ...actual,
    createDefaultModelGateway: () => ({
      calculateCost: () => 0.001,
      streamText: async (input: StreamGenerationInput) => ({
        toUIMessageStreamResponse: () =>
          actual.createStaticStreamResponse(AI_TEXT, async () => {
            await input.onFinish?.({
              model: input.model,
              text: AI_TEXT,
              promptTokens: 10,
              completionTokens: 5,
              durationMs: 1,
              ttftMs: 1,
            });
          }),
        textStream: (async function* () {
          yield AI_TEXT;
        })(),
        getMetrics: async () => ({
          promptTokens: 10,
          completionTokens: 5,
          estimatedCostUsd: 0.001,
          latencyMs: 1,
        }),
      }),
    }),
  };
});

vi.mock("../modules/retrieval/retrieval-service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../modules/retrieval/retrieval-service")
    >();
  return {
    ...actual,
    retrieveWorkspaceChunks: async () => ({
      chunks: [
        {
          chunkId: "chunk-fake",
          score: 0.99,
          denseScore: 0.99,
          content: "Opening hours: 9 to 5.",
          sourceId: "src-fake",
        },
      ],
      maxDenseScore: 0.99,
      retrievalMs: 1,
    }),
  };
});

/** Workspaces whose monthly message quota reads as used up. */
const exhaustedWorkspaces = new Set<string>();
/** Workspaces whose plan limit reads as this many credits (real check). */
const planLimitOverrides = new Map<string, number>();

vi.mock("../modules/billing/entitlements", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/billing/entitlements")>();
  return {
    ...actual,
    checkWorkspaceChatQuota: async (
      workspaceId: string,
      overrideMonthlyLimit?: number,
    ) => {
      const quota = await actual.checkWorkspaceChatQuota(
        workspaceId,
        overrideMonthlyLimit ?? planLimitOverrides.get(workspaceId),
      );
      return exhaustedWorkspaces.has(workspaceId)
        ? { ...quota, allowed: false }
        : quota;
    },
  };
});

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const RUN_DIGITS = `${Date.now()}`.slice(-9);
const userIds: string[] = [];
const orgIds: string[] = [];
let seq = 0;

const SECRET_A = `out-secret-a-${RUN_ID}`;
const SECRET_B = `out-secret-b-${RUN_ID}`;
const ACCESS_A = `out-access-a-${RUN_ID}`;

interface Actor {
  id: string;
  cookie: string;
}

const pendingTurns: Promise<void>[] = [];
const webhookApp = new Hono<{ Variables: { locale: string } }>()
  .basePath("/api")
  .use(requestBodyLimit)
  .route(
    "/whatsapp",
    createWhatsAppWebhookRouter({
      schedule: (task) => pendingTurns.push(task()),
    }),
  )
  .onError(onError);

async function flushTurns() {
  while (pendingTurns.length > 0) {
    await Promise.all(pendingTurns.splice(0));
  }
}

async function signIn(label: string): Promise<Actor> {
  const email = `wa-out-${label}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: label },
  });
  userIds.push(signUp.user.id);
  await db
    .update(user)
    .set({ emailVerified: true })
    .where(eq(user.id, signUp.user.id));
  const res = await appRouter.request(`${ORIGIN}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const cookie = res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .filter((entry) => !entry?.includes("session_data"))
    .join("; ");
  return { id: signUp.user.id, cookie };
}

function call(actor: Actor, method: string, path: string, body?: unknown) {
  return Promise.resolve(
    appRouter.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        cookie: actor.cookie,
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    }),
  );
}

async function json<T = Record<string, unknown>>(
  res: Response | Promise<Response>,
  status: number,
): Promise<T> {
  const r = await res;
  const text = await r.text();
  expect({ status: r.status, text }).toMatchObject({ status });
  return JSON.parse(text) as T;
}

async function createOrg(owner: Actor, slug: string): Promise<string> {
  const { id } = await json<{ id: string }>(
    call(owner, "POST", "/api/auth/organization/create", { name: slug, slug }),
    200,
  );
  orgIds.push(id);
  return id;
}

const inboxPath = (orgId: string, conversationId: string) =>
  `/api/organizations/${orgId}/inbox/conversations/${conversationId}`;

function nextSeq(): number {
  seq += 1;
  return seq;
}

// Prefixed so ids never collide with the inbound suite running in parallel.
function phoneNumberId(): string {
  return `5${RUN_DIGITS}${String(nextSeq()).padStart(4, "0")}`;
}

function phone(): string {
  return `+9665${RUN_DIGITS.slice(-4)}${String(nextSeq()).padStart(4, "0")}`;
}

function sign(raw: string, secret: string) {
  return computeMetaSignature(Buffer.from(raw, "utf8"), secret);
}

async function postSigned(raw: string, secret: string) {
  const res = await webhookApp.request(`${ORIGIN}/api/whatsapp/webhook`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-hub-signature-256": sign(raw, secret),
    },
    body: raw,
  });
  await flushTurns();
  return res;
}

function statusPayload(
  phoneId: string,
  statuses: Array<{
    id: string;
    status: string;
    callbackData?: string;
    errors?: Array<{ code: number; title: string }>;
  }>,
) {
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "waba",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { phone_number_id: phoneId },
              statuses: statuses.map((s) => ({
                id: s.id,
                status: s.status,
                timestamp: String(Math.floor(Date.now() / 1000)),
                recipient_id: "966500000000",
                ...(s.callbackData
                  ? { biz_opaque_callback_data: s.callbackData }
                  : {}),
                ...(s.errors ? { errors: s.errors } : {}),
              })),
            },
          },
        ],
      },
    ],
  });
}

/** Counts calls; resolves after `delayMs` with the scripted result. */
function countingProvider(
  result: () => WhatsAppSendResult,
  delayMs = 0,
): WhatsAppProvider & { calls: WhatsAppTextSend[] } {
  const calls: WhatsAppTextSend[] = [];
  return {
    name: "simulator",
    calls,
    async sendText(input) {
      calls.push(input);
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      return result();
    },
    sendTemplate: () => Promise.resolve(result()),
  };
}

const using = (provider: WhatsAppProvider): WhatsAppOutboxDependencies => ({
  resolveProvider: () => provider,
});

let ownerA: Actor;
let ownerB: Actor;
let orgA: string;
let orgB: string;
let agentA: string;
let agentB: string;
let connA: { id: string; phoneNumberId: string };
let connB: { id: string; phoneNumberId: string };

interface Seeded {
  conversationId: string;
  messageId: string;
  jobId: string;
  phone: string;
}

/** A WhatsApp thread on `conn` with one queued outbound agent message. */
async function seedOutbound(input: {
  workspaceId: string;
  agentId: string;
  connectionId: string;
  senderType?: "agent" | "human";
  status?: "active" | "human_handling";
  createdAt?: Date;
  enqueue?: boolean;
}): Promise<Seeded> {
  const to = phone();
  const [c] = await db
    .insert(contact)
    .values({ workspaceId: input.workspaceId, phone: to, channel: "whatsapp" })
    .returning({ id: contact.id });
  const [conv] = await db
    .insert(conversation)
    .values({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      contactId: c!.id,
      visitorId: `wa:${input.connectionId}:${c!.id}`,
      channel: "whatsapp",
      status: input.status ?? "active",
      handlingMode: input.status === "human_handling" ? "human" : "ai",
    })
    .returning({ id: conversation.id });
  // The customer wrote first: the 24h service window is open.
  await db.insert(message).values({
    conversationId: conv!.id,
    senderType: "visitor",
    content: "hi",
  });
  const messageId = await db.transaction(async (tx) => {
    const [m] = await tx
      .insert(message)
      .values({
        conversationId: conv!.id,
        senderType: input.senderType ?? "agent",
        content: `hello ${nextSeq()}`,
        deliveryStatus: "pending",
        ...(input.createdAt ? { createdAt: input.createdAt } : {}),
      })
      .returning({ id: message.id });
    if (input.enqueue !== false) {
      await sendWhatsAppMessage(tx, {
        workspaceId: input.workspaceId,
        messageId: m!.id,
      });
    }
    return m!.id;
  });
  const [job] = await db
    .select({ id: whatsappSendJob.id })
    .from(whatsappSendJob)
    .where(eq(whatsappSendJob.messageId, messageId));
  return {
    conversationId: conv!.id,
    messageId,
    jobId: job?.id ?? "",
    phone: to,
  };
}

async function messageRow(id: string) {
  const [row] = await db.select().from(message).where(eq(message.id, id));
  return row!;
}

async function jobRow(id: string) {
  const [row] = await db
    .select()
    .from(whatsappSendJob)
    .where(eq(whatsappSendJob.id, id));
  return row!;
}

async function jobForMessage(messageId: string) {
  const [row] = await db
    .select()
    .from(whatsappSendJob)
    .where(eq(whatsappSendJob.messageId, messageId));
  return row;
}

const stuckAt = (
  deliveryStatus: string,
  errorCode: string | null,
  jobStatus: string | null,
  attempts: number | null = null,
) => stuckSendState({ deliveryStatus, errorCode, jobStatus, attempts });

/** Makes a backed-off job due now. */
async function makeDue(jobId: string) {
  await db
    .update(whatsappSendJob)
    .set({ nextAttemptAt: sql`now() - interval '1 second'` })
    .where(eq(whatsappSendJob.id, jobId));
}

function deliveryErrorOf(row: { metadata: Record<string, unknown> | null }) {
  return (row.metadata?.deliveryError ?? null) as {
    code: string;
    message: string;
    providerCode: number | null;
    source: string;
  } | null;
}

async function notificationsFor(workspaceId: string, conversationId: string) {
  return db
    .select()
    .from(notification)
    .where(
      and(
        eq(notification.workspaceId, workspaceId),
        eq(notification.resourceRef, conversationId),
      ),
    );
}

/** Sends `seeded` successfully through a fresh simulator. */
async function sendOk(seeded: Seeded) {
  const sim = createSimulatorProvider();
  const outcome = await processNextWhatsAppSendJob(using(sim), {
    workspaceId: orgA,
    jobId: seeded.jobId,
  });
  expect(outcome?.result).toBe("sent");
  return (await messageRow(seeded.messageId)).providerMessageId!;
}

describe("Issue #66: WhatsApp outbound outbox", () => {
  beforeAll(async () => {
    [ownerA, ownerB] = await Promise.all([
      signIn("owner-a"),
      signIn("owner-b"),
    ]);
    orgA = await createOrg(ownerA, `wa-out-a-${RUN_ID}`);
    orgB = await createOrg(ownerB, `wa-out-b-${RUN_ID}`);
    const agents = await db
      .insert(agent)
      .values([
        { workspaceId: orgA, name: "A", slug: "wa-out-a", status: "active" },
        { workspaceId: orgB, name: "B", slug: "wa-out-b", status: "active" },
      ])
      .returning();
    agentA = agents[0]!.id;
    agentB = agents[1]!.id;

    connA = (
      await json<{ connection: { id: string; phoneNumberId: string } }>(
        call(
          ownerA,
          "POST",
          `/api/organizations/${orgA}/whatsapp/connections`,
          {
            agentId: agentA,
            phoneNumberId: phoneNumberId(),
            appSecret: SECRET_A,
            accessToken: ACCESS_A,
          },
        ),
        201,
      )
    ).connection;
    connB = (
      await json<{ connection: { id: string; phoneNumberId: string } }>(
        call(
          ownerB,
          "POST",
          `/api/organizations/${orgB}/whatsapp/connections`,
          {
            agentId: agentB,
            phoneNumberId: phoneNumberId(),
            appSecret: SECRET_B,
          },
        ),
        201,
      )
    ).connection;
  }, 60_000);

  afterAll(async () => {
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  describe("enqueue from the reply paths", () => {
    it("an AI reply to an inbound message is queued and sent through the queue", async () => {
      const from = phone();
      const raw = JSON.stringify({
        object: "whatsapp_business_account",
        entry: [
          {
            id: "waba",
            changes: [
              {
                field: "messages",
                value: {
                  messaging_product: "whatsapp",
                  metadata: { phone_number_id: connA.phoneNumberId },
                  messages: [
                    {
                      from: from.slice(1),
                      id: `wamid.in.${RUN_ID}.${nextSeq()}`,
                      timestamp: String(Math.floor(Date.now() / 1000)),
                      type: "text",
                      text: { body: "When do you open?" },
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      expect((await postSigned(raw, SECRET_A)).status).toBe(200);

      const [reply] = await db
        .select({ id: message.id, conversationId: message.conversationId })
        .from(message)
        .innerJoin(conversation, eq(conversation.id, message.conversationId))
        .innerJoin(contact, eq(contact.id, conversation.contactId))
        .where(
          and(
            eq(contact.workspaceId, orgA),
            eq(contact.phone, from),
            eq(message.senderType, "agent"),
          ),
        );
      expect(reply).toBeDefined();
      const job = await jobForMessage(reply!.id);
      expect(job).toMatchObject({ status: "queued", workspaceId: orgA });

      const sim = createSimulatorProvider();
      const outcome = await processNextWhatsAppSendJob(using(sim), {
        workspaceId: orgA,
        jobId: job!.id,
      });
      expect(outcome).toMatchObject({ result: "sent", messageId: reply!.id });
      expect(sim.sent).toHaveLength(1);
      expect(sim.sent[0]).toMatchObject({
        phoneNumberId: connA.phoneNumberId,
        to: from,
        text: AI_TEXT,
        callbackData: job!.callbackId,
      });
      const row = await messageRow(reply!.id);
      expect(row.deliveryStatus).toBe("sent");
      expect(row.providerMessageId).toBe(sim.sent[0]!.providerMessageId);
      expect((await jobRow(job!.id)).status).toBe("done");
    });

    it("a workspace over its monthly quota sends the cap notice on WhatsApp once, not an AI reply", async () => {
      const from = phone();
      const inbound = (body: string) =>
        JSON.stringify({
          object: "whatsapp_business_account",
          entry: [
            {
              id: "waba",
              changes: [
                {
                  field: "messages",
                  value: {
                    messaging_product: "whatsapp",
                    metadata: { phone_number_id: connA.phoneNumberId },
                    messages: [
                      {
                        from: from.slice(1),
                        id: `wamid.in.${RUN_ID}.${nextSeq()}`,
                        timestamp: String(Math.floor(Date.now() / 1000)),
                        type: "text",
                        text: { body },
                      },
                    ],
                  },
                },
              ],
            },
          ],
        });
      const usedBefore = (await checkWorkspaceChatQuota(orgA)).used;
      exhaustedWorkspaces.add(orgA);
      try {
        expect(
          (await postSigned(inbound("Are you open?"), SECRET_A)).status,
        ).toBe(200);
        expect((await postSigned(inbound("Hello?"), SECRET_A)).status).toBe(
          200,
        );
      } finally {
        exhaustedWorkspaces.delete(orgA);
      }

      const replies = await db
        .select({
          id: message.id,
          content: message.content,
          metadata: message.metadata,
        })
        .from(message)
        .innerJoin(conversation, eq(conversation.id, message.conversationId))
        .innerJoin(contact, eq(contact.id, conversation.contactId))
        .where(
          and(
            eq(contact.workspaceId, orgA),
            eq(contact.phone, from),
            eq(message.senderType, "agent"),
          ),
        );
      // One notice per conversation per month: the second inbound message
      // must not send the same notice again.
      expect(replies).toHaveLength(1);
      // The customer gets neutral copy, not the merchant's upgrade prompt.
      expect(replies[0]!.content).toBe(CUSTOMER_QUOTA_NOTICE);
      expect(replies[0]!.content).not.toBe(QUOTA_EXCEEDED_NOTICE);
      expect(replies[0]!.metadata).toMatchObject({ quotaExceeded: true });

      // Cap notices are not AI replies: they must not eat into the quota,
      // so a higher limit (e.g. after an upgrade) still allows a reply.
      const after = await checkWorkspaceChatQuota(orgA);
      expect(after.used).toBe(usedBefore);
      const upgraded = await checkWorkspaceChatQuota(orgA, usedBefore + 1);
      expect(upgraded.allowed).toBe(true);

      const job = await jobForMessage(replies[0]!.id);
      expect(job).toMatchObject({ status: "queued", workspaceId: orgA });
      const sim = createSimulatorProvider();
      const outcome = await processNextWhatsAppSendJob(using(sim), {
        workspaceId: orgA,
        jobId: job!.id,
      });
      expect(outcome).toMatchObject({ result: "sent" });
      expect(sim.sent[0]).toMatchObject({
        to: from,
        text: CUSTOMER_QUOTA_NOTICE,
      });
    });

    it("a workspace over its plan limit with unexpired top-up credits gets an AI reply (#412)", async () => {
      const from = phone();
      const raw = JSON.stringify({
        object: "whatsapp_business_account",
        entry: [
          {
            id: "waba",
            changes: [
              {
                field: "messages",
                value: {
                  messaging_product: "whatsapp",
                  metadata: { phone_number_id: connA.phoneNumberId },
                  messages: [
                    {
                      from: from.slice(1),
                      id: `wamid.in.${RUN_ID}.${nextSeq()}`,
                      timestamp: String(Math.floor(Date.now() / 1000)),
                      type: "text",
                      text: { body: "When do you open?" },
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      // The plan allowance is used up; a paid top-up's credits remain.
      const { used } = await checkWorkspaceChatQuota(orgA);
      planLimitOverrides.set(orgA, used);
      const now = new Date();
      await db.insert(messageCredit).values({
        workspaceId: orgA,
        credits: 1_000,
        variantId: "topup-1000",
        provider: "test",
        providerPaymentId: `pay-wa-${RUN_ID}`,
        grantedAt: new Date(now.getTime() - 60_000),
        expiresAt: new Date(now.getTime() + 60 * 60_000),
      });
      try {
        const over = await checkWorkspaceChatQuota(orgA, used);
        expect(over).toMatchObject({ allowed: true, credits: 1_000 });
        expect((await postSigned(raw, SECRET_A)).status).toBe(200);
      } finally {
        planLimitOverrides.delete(orgA);
        await db
          .delete(messageCredit)
          .where(eq(messageCredit.providerPaymentId, `pay-wa-${RUN_ID}`));
      }

      const replies = await db
        .select({ content: message.content, metadata: message.metadata })
        .from(message)
        .innerJoin(conversation, eq(conversation.id, message.conversationId))
        .innerJoin(contact, eq(contact.id, conversation.contactId))
        .where(
          and(
            eq(contact.workspaceId, orgA),
            eq(contact.phone, from),
            eq(message.senderType, "agent"),
          ),
        );
      expect(replies).toHaveLength(1);
      expect(replies[0]!.content).toBe(AI_TEXT);
      expect(replies[0]!.metadata).not.toMatchObject({ quotaExceeded: true });
    });

    it("a staff reply on a WhatsApp conversation is queued in the same transaction", async () => {
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
      });
      await transitionConversation({
        workspaceId: orgA,
        conversationId: seeded.conversationId,
        event: "takeover",
        actor: { type: "user", id: ownerA.id },
      });
      const { message: saved } = await json<{
        message: { id: string; deliveryStatus: string };
      }>(
        call(
          ownerA,
          "POST",
          `${inboxPath(orgA, seeded.conversationId)}/messages`,
          {
            content: "A teammate here",
          },
        ),
        201,
      );
      expect(saved.deliveryStatus).toBe("pending");
      const job = await jobForMessage(saved.id);
      expect(job?.status).toBe("queued");

      const sim = createSimulatorProvider();
      const outcome = await processNextWhatsAppSendJob(using(sim), {
        workspaceId: orgA,
        jobId: job!.id,
      });
      expect(outcome?.result).toBe("sent");
      expect(sim.sent[0]).toMatchObject({
        to: seeded.phone,
        text: "A teammate here",
      });
    });
  });

  describe("worker", () => {
    it("retries a retryable failure with backoff, then succeeds", async () => {
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
      });
      const sim = createSimulatorProvider();
      sim.failNext(
        { kind: "retryable", code: "provider_unavailable", message: "500" },
        2,
      );

      const first = await processNextWhatsAppSendJob(using(sim), {
        workspaceId: orgA,
        jobId: seeded.jobId,
      });
      expect(first?.result).toBe("retry_scheduled");
      const backedOff = await jobRow(seeded.jobId);
      expect(backedOff).toMatchObject({
        status: "queued",
        attempts: 1,
        lastError: "provider_unavailable",
      });
      // Not due yet: the backoff holds it.
      expect(
        await processNextWhatsAppSendJob(using(sim), {
          workspaceId: orgA,
          jobId: seeded.jobId,
        }),
      ).toBeNull();
      expect((await messageRow(seeded.messageId)).deliveryStatus).toBe(
        "pending",
      );

      await makeDue(seeded.jobId);
      expect(
        (
          await processNextWhatsAppSendJob(using(sim), {
            workspaceId: orgA,
            jobId: seeded.jobId,
          })
        )?.result,
      ).toBe("retry_scheduled");
      await makeDue(seeded.jobId);
      expect(
        (
          await processNextWhatsAppSendJob(using(sim), {
            workspaceId: orgA,
            jobId: seeded.jobId,
          })
        )?.result,
      ).toBe("sent");
      expect(sim.sent).toHaveLength(1);
      expect((await jobRow(seeded.jobId)).attempts).toBe(3);
      expect((await messageRow(seeded.messageId)).deliveryStatus).toBe("sent");
    });

    it("honours a provider Retry-After longer than the local backoff cap", async () => {
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
      });
      const sim = createSimulatorProvider();
      sim.failNext({
        kind: "retryable",
        code: "rate_limited",
        message: "throttled",
        retryAfterMs: 30 * 60_000,
      });
      await processNextWhatsAppSendJob(using(sim), {
        workspaceId: orgA,
        jobId: seeded.jobId,
      });
      const [due] = await db
        .select({
          later: sql<boolean>`${whatsappSendJob.nextAttemptAt} > now() + interval '25 minutes'`,
        })
        .from(whatsappSendJob)
        .where(eq(whatsappSendJob.id, seeded.jobId));
      expect(due?.later).toBe(true);
    });

    it("gives up after the attempt cap and fails the message", async () => {
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
      });
      const sim = createSimulatorProvider();
      sim.failNext(
        { kind: "retryable", code: "rate_limited", message: "throttled" },
        MAX_SEND_ATTEMPTS,
      );
      let last = null;
      for (let i = 0; i < MAX_SEND_ATTEMPTS; i += 1) {
        await makeDue(seeded.jobId);
        last = await processNextWhatsAppSendJob(using(sim), {
          workspaceId: orgA,
          jobId: seeded.jobId,
        });
      }
      expect(last?.result).toBe("failed");
      const row = await messageRow(seeded.messageId);
      expect(row.deliveryStatus).toBe("failed");
      expect(deliveryErrorOf(row)).toMatchObject({
        code: "rate_limited",
        source: "send",
      });
      expect((await jobRow(seeded.jobId)).status).toBe("failed");
    });

    it("a permanent failure marks the message failed with its reason and notifies the workspace", async () => {
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
      });
      const sim = createSimulatorProvider();
      sim.failNext({
        kind: "permanent",
        code: "invalid_recipient",
        message: "(#131026) Message undeliverable",
        providerCode: 131026,
      });
      const outcome = await processNextWhatsAppSendJob(using(sim), {
        workspaceId: orgA,
        jobId: seeded.jobId,
      });
      expect(outcome).toMatchObject({
        result: "failed",
        code: "invalid_recipient",
      });
      const row = await messageRow(seeded.messageId);
      expect(row.deliveryStatus).toBe("failed");
      expect(deliveryErrorOf(row)).toMatchObject({
        code: "invalid_recipient",
        providerCode: 131026,
        source: "send",
      });
      const notes = await notificationsFor(orgA, seeded.conversationId);
      expect(notes).toHaveLength(1);
      expect(notes[0]).toMatchObject({ type: "system" });
      expect(notes[0]!.body).toContain("invalid_recipient");

      // Visible in the inbox thread with its reason.
      const thread = await json<{
        messages: Array<{
          id: string;
          deliveryStatus: string;
          metadata: Record<string, unknown> | null;
        }>;
      }>(
        call(
          ownerA,
          "GET",
          `${inboxPath(orgA, seeded.conversationId)}/messages`,
        ),
        200,
      );
      const inInbox = thread.messages.find((m) => m.id === seeded.messageId);
      expect(inInbox?.deliveryStatus).toBe("failed");
      expect(inInbox?.metadata).toMatchObject({
        deliveryError: { code: "invalid_recipient" },
      });
    });

    it("the same job run twice concurrently sends once", async () => {
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
      });
      const fake = countingProvider(
        () => ({ ok: true, providerMessageId: `wamid.dup.${RUN_ID}` }),
        50,
      );
      const outcomes = await Promise.all([
        processNextWhatsAppSendJob(using(fake), {
          workspaceId: orgA,
          jobId: seeded.jobId,
        }),
        processNextWhatsAppSendJob(using(fake), {
          workspaceId: orgA,
          jobId: seeded.jobId,
        }),
      ]);
      expect(fake.calls).toHaveLength(1);
      expect(outcomes.filter((o) => o?.result === "sent")).toHaveLength(1);

      // A replayed job (forced back to queued) skips the sent message.
      await db
        .update(whatsappSendJob)
        .set({ status: "queued" })
        .where(eq(whatsappSendJob.id, seeded.jobId));
      const replay = await processNextWhatsAppSendJob(using(fake), {
        workspaceId: orgA,
        jobId: seeded.jobId,
      });
      expect(replay?.result).toBe("skipped");
      expect(fake.calls).toHaveLength(1);
    });

    it("an ambiguous outcome is never re-sent and is reconciled by the status webhook", async () => {
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
      });
      const fake = countingProvider(() => ({
        ok: false,
        kind: "ambiguous",
        code: "timeout",
        message: "timed out",
      }));
      const outcome = await processNextWhatsAppSendJob(using(fake), {
        workspaceId: orgA,
        jobId: seeded.jobId,
      });
      expect(outcome?.result).toBe("unconfirmed");
      expect((await jobRow(seeded.jobId)).status).toBe("sending");
      // Still `sending`: no worker can claim it again.
      expect(
        await processNextWhatsAppSendJob(using(fake), {
          workspaceId: orgA,
          jobId: seeded.jobId,
        }),
      ).toBeNull();
      expect(fake.calls).toHaveLength(1);

      // Meta did accept it: the status carries our message id back.
      const wamid = `wamid.late.${RUN_ID}.${nextSeq()}`;
      const res = await postSigned(
        statusPayload(connA.phoneNumberId, [
          {
            id: wamid,
            status: "delivered",
            callbackData: (await jobRow(seeded.jobId)).callbackId,
          },
        ]),
        SECRET_A,
      );
      expect(res.status).toBe(200);
      const row = await messageRow(seeded.messageId);
      expect(row).toMatchObject({
        deliveryStatus: "delivered",
        providerMessageId: wamid,
      });
      expect((await jobRow(seeded.jobId)).status).toBe("done");
    });

    it("the sweeper fails an unconfirmed send without re-sending; a late Meta status still wins", async () => {
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
      });
      const fake = countingProvider(() => ({
        ok: false,
        kind: "ambiguous",
        code: "network_error",
        message: "reset",
      }));
      await processNextWhatsAppSendJob(using(fake), {
        workspaceId: orgA,
        jobId: seeded.jobId,
      });
      const swept = await sweepWhatsAppOutbox({
        unconfirmedAfterMs: 0,
        workspaceId: orgA,
      });
      expect(swept.unconfirmed).toBeGreaterThanOrEqual(1);
      let row = await messageRow(seeded.messageId);
      expect(row.deliveryStatus).toBe("failed");
      expect(deliveryErrorOf(row)?.code).toBe("delivery_unconfirmed");
      expect((await jobRow(seeded.jobId)).status).toBe("failed");
      expect(fake.calls).toHaveLength(1);
      // It may have reached the customer: no casual re-send.
      const refused = await json<{ code: string }>(
        call(
          ownerA,
          "POST",
          `${inboxPath(orgA, seeded.conversationId)}/messages/${seeded.messageId}/retry`,
        ),
        409,
      );
      expect(refused.code).toBe("message.delivery_unconfirmed");

      await postSigned(
        statusPayload(connA.phoneNumberId, [
          {
            id: `wamid.sw.${RUN_ID}.${nextSeq()}`,
            status: "read",
            callbackData: (await jobRow(seeded.jobId)).callbackId,
          },
        ]),
        SECRET_A,
      );
      row = await messageRow(seeded.messageId);
      expect(row.deliveryStatus).toBe("read");
      expect(deliveryErrorOf(row)).toBeNull();
    });

    it("a disabled connection does not send: the message fails with the reason", async () => {
      const [extra] = await db
        .insert(channelConnection)
        .values({
          workspaceId: orgA,
          agentId: agentA,
          phoneNumberId: phoneNumberId(),
          status: "connected",
        })
        .returning({ id: channelConnection.id });
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: extra!.id,
      });
      await db
        .update(channelConnection)
        .set({ status: "disabled" })
        .where(eq(channelConnection.id, extra!.id));
      const fake = countingProvider(() => ({
        ok: true,
        providerMessageId: "never",
      }));
      const outcome = await processNextWhatsAppSendJob(using(fake), {
        workspaceId: orgA,
        jobId: seeded.jobId,
      });
      expect(outcome).toMatchObject({
        result: "failed",
        code: "connection_disabled",
      });
      expect(fake.calls).toHaveLength(0);
      const row = await messageRow(seeded.messageId);
      expect(row.deliveryStatus).toBe("failed");
      expect(deliveryErrorOf(row)?.code).toBe("connection_disabled");
    });

    it("rate limits sends per connection without spending an attempt", async () => {
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
      });
      const fake = countingProvider(() => ({
        ok: true,
        providerMessageId: "never",
      }));
      const limited: string[] = [];
      const outcome = await processNextWhatsAppSendJob(
        {
          ...using(fake),
          consumeSendRateLimit: async (connectionId) => {
            limited.push(connectionId);
            return { allowed: false, retryAfterMs: 30_000 };
          },
        },
        { workspaceId: orgA, jobId: seeded.jobId },
      );
      expect(outcome?.result).toBe("rate_limited");
      expect(limited).toEqual([connA.id]);
      expect(fake.calls).toHaveLength(0);
      expect(await jobRow(seeded.jobId)).toMatchObject({
        status: "queued",
        attempts: 0,
        lastError: "rate_limited",
      });
      expect(
        await processNextWhatsAppSendJob(using(fake), {
          workspaceId: orgA,
          jobId: seeded.jobId,
        }),
      ).toBeNull();
    });
  });

  describe("tenancy", () => {
    it("a job never uses another workspace's connection", async () => {
      // A thread key in A that names B's connection.
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connB.id,
      });
      const fake = countingProvider(() => ({
        ok: true,
        providerMessageId: "never",
      }));
      const outcome = await processNextWhatsAppSendJob(using(fake), {
        workspaceId: orgA,
        jobId: seeded.jobId,
      });
      expect(outcome).toMatchObject({
        result: "failed",
        code: "connection_not_found",
      });
      expect(fake.calls).toHaveLength(0);
    });

    it("a job whose workspace differs from its message is refused", async () => {
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
        enqueue: false,
      });
      const [forged] = await db
        .insert(whatsappSendJob)
        .values({ workspaceId: orgB, messageId: seeded.messageId })
        .returning({ id: whatsappSendJob.id });
      const fake = countingProvider(() => ({
        ok: true,
        providerMessageId: "never",
      }));
      const outcome = await processNextWhatsAppSendJob(using(fake), {
        workspaceId: orgB,
        jobId: forged!.id,
      });
      expect(outcome).toMatchObject({
        result: "failed",
        code: "tenant_mismatch",
      });
      expect(fake.calls).toHaveLength(0);
      expect((await messageRow(seeded.messageId)).deliveryStatus).toBe(
        "pending",
      );
    });

    it("a status signed for another connection never touches this workspace's message", async () => {
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
      });
      const wamid = await sendOk(seeded);
      const res = await postSigned(
        statusPayload(connB.phoneNumberId, [
          { id: wamid, status: "failed", errors: [{ code: 1, title: "x" }] },
          {
            id: "x",
            status: "read",
            callbackData: (await jobRow(seeded.jobId)).callbackId,
          },
        ]),
        SECRET_B,
      );
      expect(res.status).toBe(200);
      expect((await messageRow(seeded.messageId)).deliveryStatus).toBe("sent");
    });
  });

  describe("status webhooks", () => {
    it("advances monotonically and ignores out-of-order events", async () => {
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
      });
      const wamid = await sendOk(seeded);
      await postSigned(
        statusPayload(connA.phoneNumberId, [
          { id: wamid, status: "read" },
          { id: wamid, status: "delivered" },
          { id: wamid, status: "sent" },
        ]),
        SECRET_A,
      );
      expect((await messageRow(seeded.messageId)).deliveryStatus).toBe("read");
      await postSigned(
        statusPayload(connA.phoneNumberId, [
          {
            id: wamid,
            status: "failed",
            errors: [{ code: 131026, title: "x" }],
          },
        ]),
        SECRET_A,
      );
      expect((await messageRow(seeded.messageId)).deliveryStatus).toBe("read");
    });

    it("stores failure details from a failed status and notifies", async () => {
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
      });
      const wamid = await sendOk(seeded);
      const res = await postSigned(
        statusPayload(connA.phoneNumberId, [
          {
            id: wamid,
            status: "failed",
            errors: [{ code: 131047, title: "Re-engagement message" }],
          },
        ]),
        SECRET_A,
      );
      expect(res.status).toBe(200);
      const row = await messageRow(seeded.messageId);
      expect(row.deliveryStatus).toBe("failed");
      expect(deliveryErrorOf(row)).toMatchObject({
        // Meta's outside-window error maps to the same reason as a refusal.
        code: "outside_service_window",
        providerCode: 131047,
        message: "Re-engagement message",
        source: "webhook",
      });
      expect(await notificationsFor(orgA, seeded.conversationId)).toHaveLength(
        1,
      );
      // A delivered after a real provider failure does not resurrect it.
      await postSigned(
        statusPayload(connA.phoneNumberId, [
          { id: wamid, status: "delivered" },
        ]),
        SECRET_A,
      );
      expect((await messageRow(seeded.messageId)).deliveryStatus).toBe(
        "failed",
      );
    });

    it("a status arriving while the send is still in flight settles it without a deadlock", async () => {
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
      });
      const wamid = `wamid.race.${RUN_ID}.${nextSeq()}`;
      const racing: WhatsAppProvider = {
        name: "simulator",
        async sendText(input) {
          // Meta's webhook beats the worker's result commit.
          const res = await postSigned(
            statusPayload(connA.phoneNumberId, [
              {
                id: wamid,
                status: "delivered",
                callbackData: input.callbackData,
              },
            ]),
            SECRET_A,
          );
          expect(res.status).toBe(200);
          return { ok: true, providerMessageId: wamid };
        },
        sendTemplate: () => Promise.reject(new Error("unused")),
      };
      const outcome = await processNextWhatsAppSendJob(using(racing), {
        workspaceId: orgA,
        jobId: seeded.jobId,
      });
      expect(outcome?.result).toBe("skipped");
      expect(await messageRow(seeded.messageId)).toMatchObject({
        deliveryStatus: "delivered",
        providerMessageId: wamid,
      });
      expect((await jobRow(seeded.jobId)).status).toBe("done");
    });

    it("an old attempt's provider result never settles a newer attempt", async () => {
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
      });
      const retryPath = `${inboxPath(orgA, seeded.conversationId)}/messages/${seeded.messageId}/retry`;
      const second = countingProvider(() => ({
        ok: false,
        kind: "ambiguous",
        code: "timeout",
        message: "timed out",
      }));
      const slowFirst: WhatsAppProvider = {
        name: "simulator",
        async sendText(input) {
          // While attempt 1 is in flight: Meta fails it, staff retry, and
          // attempt 2 is claimed and left in flight.
          await postSigned(
            statusPayload(connA.phoneNumberId, [
              {
                id: `wamid.old.${RUN_ID}.${nextSeq()}`,
                status: "failed",
                callbackData: input.callbackData,
                errors: [{ code: 131026, title: "Undeliverable" }],
              },
            ]),
            SECRET_A,
          );
          await json(call(ownerA, "POST", retryPath), 200);
          const attempt2 = await processNextWhatsAppSendJob(using(second), {
            workspaceId: orgA,
            jobId: seeded.jobId,
          });
          expect(attempt2?.result).toBe("unconfirmed");
          return { ok: true, providerMessageId: `wamid.stale.${RUN_ID}` };
        },
        sendTemplate: () => Promise.reject(new Error("unused")),
      };
      const attempt1 = await processNextWhatsAppSendJob(using(slowFirst), {
        workspaceId: orgA,
        jobId: seeded.jobId,
      });
      expect(attempt1?.result).toBe("skipped");
      expect(second.calls).toHaveLength(1);
      expect(await messageRow(seeded.messageId)).toMatchObject({
        deliveryStatus: "pending",
        providerMessageId: null,
      });
      expect((await jobRow(seeded.jobId)).status).toBe("sending");
    });

    it("a late status of an earlier attempt never settles a retried send", async () => {
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
      });
      const firstWamid = await sendOk(seeded);
      const firstCallback = (await jobRow(seeded.jobId)).callbackId;
      await postSigned(
        statusPayload(connA.phoneNumberId, [
          {
            id: firstWamid,
            status: "failed",
            callbackData: firstCallback,
            errors: [{ code: 131026, title: "Undeliverable" }],
          },
        ]),
        SECRET_A,
      );
      await json(
        call(
          ownerA,
          "POST",
          `${inboxPath(orgA, seeded.conversationId)}/messages/${seeded.messageId}/retry`,
        ),
        200,
      );
      expect((await jobRow(seeded.jobId)).callbackId).not.toBe(firstCallback);

      // Meta redelivers the old failure: it must not touch the retry.
      await postSigned(
        statusPayload(connA.phoneNumberId, [
          {
            id: firstWamid,
            status: "failed",
            callbackData: firstCallback,
            errors: [{ code: 131026, title: "Undeliverable" }],
          },
        ]),
        SECRET_A,
      );
      expect((await messageRow(seeded.messageId)).deliveryStatus).toBe(
        "pending",
      );
      expect((await jobRow(seeded.jobId)).status).toBe("queued");
      expect(await sendOk(seeded)).not.toBe(firstWamid);
    });

    it("ignores unknown ids and statuses safely", async () => {
      const res = await postSigned(
        statusPayload(connA.phoneNumberId, [
          { id: `wamid.unknown.${RUN_ID}`, status: "delivered" },
          { id: `wamid.unknown2.${RUN_ID}`, status: "deleted" },
          {
            id: `wamid.unknown3.${RUN_ID}`,
            status: "read",
            callbackData: "not-a-message",
          },
        ]),
        SECRET_A,
      );
      expect(res.status).toBe(200);
    });

    it("keeps the inbound signature check for status payloads", async () => {
      const raw = statusPayload(connA.phoneNumberId, [
        { id: "x", status: "read" },
      ]);
      const res = await webhookApp.request(`${ORIGIN}/api/whatsapp/webhook`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": sign(raw, "wrong-secret"),
        },
        body: raw,
      });
      expect(res.status).toBe(401);
    });

    it("transition table", () => {
      expect(nextDeliveryStatus("pending", "sent", null)).toBe("sent");
      expect(nextDeliveryStatus("sent", "read", null)).toBe("read");
      expect(nextDeliveryStatus("delivered", "sent", null)).toBeNull();
      expect(nextDeliveryStatus("read", "delivered", null)).toBeNull();
      expect(nextDeliveryStatus("sent", "failed", null)).toBe("failed");
      expect(nextDeliveryStatus("delivered", "failed", null)).toBeNull();
      expect(nextDeliveryStatus("failed", "delivered", "provider_failed")).toBe(
        null,
      );
      expect(
        nextDeliveryStatus("failed", "delivered", "delivery_unconfirmed"),
      ).toBe("delivered");
      expect(
        nextDeliveryStatus("failed", "failed", "delivery_unconfirmed"),
      ).toBe("failed");
      expect(
        nextDeliveryStatus("failed", "failed", "provider_failed"),
      ).toBeNull();
    });
  });

  describe("retry endpoint", () => {
    async function failedMessage() {
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
      });
      const sim = createSimulatorProvider();
      sim.failNext({
        kind: "permanent",
        code: "access_token_invalid",
        message: "expired",
      });
      await processNextWhatsAppSendJob(using(sim), {
        workspaceId: orgA,
        jobId: seeded.jobId,
      });
      return seeded;
    }

    it("re-queues a failed WhatsApp message, audits it, and the worker sends it", async () => {
      const seeded = await failedMessage();
      const retryPath = `${inboxPath(orgA, seeded.conversationId)}/messages/${seeded.messageId}/retry`;
      const { message: retried } = await json<{
        message: { deliveryStatus: string; metadata: unknown };
      }>(call(ownerA, "POST", retryPath), 200);
      expect(retried.deliveryStatus).toBe("pending");
      expect(retried.metadata ?? {}).not.toHaveProperty("deliveryError");
      expect(await jobRow(seeded.jobId)).toMatchObject({
        status: "queued",
        attempts: 0,
      });

      const [audit] = await db
        .select()
        .from(auditEvent)
        .where(
          and(
            eq(auditEvent.workspaceId, orgA),
            eq(auditEvent.action, "conversation.retry_send"),
            eq(auditEvent.resourceId, seeded.conversationId),
          ),
        );
      expect(audit?.actorId).toBe(ownerA.id);

      expect(await sendOk(seeded)).toMatch(/^wamid\.sim\./);
      // Not failed any more: a second retry is refused.
      await json(call(ownerA, "POST", retryPath), 409);
    });

    it("Meta's failure verdict replaces an unconfirmed guess, so a plain retry works", async () => {
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
      });
      await processNextWhatsAppSendJob(
        using(
          countingProvider(() => ({
            ok: false,
            kind: "ambiguous",
            code: "timeout",
            message: "timed out",
          })),
        ),
        { workspaceId: orgA, jobId: seeded.jobId },
      );
      await sweepWhatsAppOutbox({ unconfirmedAfterMs: 0, workspaceId: orgA });
      const notesBefore = await notificationsFor(orgA, seeded.conversationId);
      await postSigned(
        statusPayload(connA.phoneNumberId, [
          {
            id: `wamid.verdict.${RUN_ID}.${nextSeq()}`,
            status: "failed",
            callbackData: (await jobRow(seeded.jobId)).callbackId,
            errors: [{ code: 131026, title: "Undeliverable" }],
          },
        ]),
        SECRET_A,
      );
      const row = await messageRow(seeded.messageId);
      expect(row.deliveryStatus).toBe("failed");
      expect(deliveryErrorOf(row)).toMatchObject({
        code: "provider_failed",
        providerCode: 131026,
      });
      expect(await notificationsFor(orgA, seeded.conversationId)).toHaveLength(
        notesBefore.length,
      );
      await json(
        call(
          ownerA,
          "POST",
          `${inboxPath(orgA, seeded.conversationId)}/messages/${seeded.messageId}/retry`,
        ),
        200,
      );
    });

    it("re-sends an unconfirmed message only when the duplicate risk is accepted", async () => {
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
      });
      await processNextWhatsAppSendJob(
        using(
          countingProvider(() => ({
            ok: false,
            kind: "ambiguous",
            code: "timeout",
            message: "timed out",
          })),
        ),
        { workspaceId: orgA, jobId: seeded.jobId },
      );
      await sweepWhatsAppOutbox({ unconfirmedAfterMs: 0, workspaceId: orgA });
      const retryPath = `${inboxPath(orgA, seeded.conversationId)}/messages/${seeded.messageId}/retry`;
      await json(call(ownerA, "POST", retryPath, {}), 409);
      await json(
        call(ownerA, "POST", retryPath, { acceptDuplicateRisk: true }),
        200,
      );
      const [audit] = await db
        .select()
        .from(auditEvent)
        .where(
          and(
            eq(auditEvent.workspaceId, orgA),
            eq(auditEvent.action, "conversation.retry_send"),
            eq(auditEvent.resourceId, seeded.conversationId),
          ),
        );
      expect(audit?.diff).toMatchObject({
        previousError: "delivery_unconfirmed",
        acceptDuplicateRisk: true,
      });
      expect(await sendOk(seeded)).toMatch(/^wamid\.sim\./);
    });

    it("refuses other tenants, non-failed and non-WhatsApp messages", async () => {
      const seeded = await failedMessage();
      // Another workspace's member: not a member of A.
      await json(
        call(
          ownerB,
          "POST",
          `${inboxPath(orgA, seeded.conversationId)}/messages/${seeded.messageId}/retry`,
        ),
        403,
      );
      // Through their own workspace path: the conversation is not theirs.
      await json(
        call(
          ownerB,
          "POST",
          `${inboxPath(orgB, seeded.conversationId)}/messages/${seeded.messageId}/retry`,
        ),
        404,
      );
      // Unknown message in a real conversation.
      await json(
        call(
          ownerA,
          "POST",
          `${inboxPath(orgA, seeded.conversationId)}/messages/nope/retry`,
        ),
        404,
      );

      const [widgetConv] = await db
        .insert(conversation)
        .values({
          workspaceId: orgA,
          agentId: agentA,
          visitorId: `v-${RUN_ID}`,
          channel: "widget",
        })
        .returning({ id: conversation.id });
      const [widgetMsg] = await db
        .insert(message)
        .values({
          conversationId: widgetConv!.id,
          senderType: "human",
          content: "hi",
          deliveryStatus: "failed",
        })
        .returning({ id: message.id });
      await json(
        call(
          ownerA,
          "POST",
          `${inboxPath(orgA, widgetConv!.id)}/messages/${widgetMsg!.id}/retry`,
        ),
        409,
      );
      expect((await messageRow(seeded.messageId)).deliveryStatus).toBe(
        "failed",
      );
    });
  });

  describe("stuck sends (#143)", () => {
    const SECRET_C = `out-secret-c-${RUN_ID}`;
    let ownerC: Actor;
    let memberC: Actor;
    let orgC: string;
    let agentC: string;
    let connC: { id: string; phoneNumberId: string };
    const stuckPath = () => `/api/organizations/${orgC}/whatsapp/stuck-sends`;

    interface Sends {
      sends: Array<{
        messageId: string;
        conversationId: string;
        state: string;
        errorCode: string | null;
        contactPhone: string | null;
        windowOpen: boolean;
        optedOut: boolean;
      }>;
    }

    beforeAll(async () => {
      [ownerC, memberC] = await Promise.all([
        signIn("owner-c"),
        signIn("member-c"),
      ]);
      // A workspace of its own: the list is newest-first and bounded.
      orgC = await createOrg(ownerC, `wa-out-c-${RUN_ID}`);
      await auth.api.addMember({
        body: { userId: memberC.id, organizationId: orgC, role: "member" },
      });
      const [a] = await db
        .insert(agent)
        .values({
          workspaceId: orgC,
          name: "C",
          slug: "wa-out-c",
          status: "active",
        })
        .returning();
      agentC = a!.id;
      connC = (
        await json<{ connection: { id: string; phoneNumberId: string } }>(
          call(
            ownerC,
            "POST",
            `/api/organizations/${orgC}/whatsapp/connections`,
            {
              agentId: agentC,
              phoneNumberId: phoneNumberId(),
              appSecret: SECRET_C,
            },
          ),
          201,
        )
      ).connection;
    }, 60_000);

    const seedC = (enqueue = true) =>
      seedOutbound({
        workspaceId: orgC,
        agentId: agentC,
        connectionId: connC.id,
        enqueue,
      });
    const runJob = (jobId: string, provider: WhatsAppProvider) =>
      processNextWhatsAppSendJob(using(provider), { workspaceId: orgC, jobId });

    it("lists failed and stuck sends by message state, only for this workspace's admins", async () => {
      // Accepted by Meta, then failed by a status webhook: the job stays done.
      const lateFail = await seedC();
      expect(
        (await runJob(lateFail.jobId, createSimulatorProvider()))?.result,
      ).toBe("sent");
      const wamid = (await messageRow(lateFail.messageId)).providerMessageId!;
      const failedStatus = await postSigned(
        statusPayload(connC.phoneNumberId, [
          {
            id: wamid,
            status: "failed",
            errors: [{ code: 131026, title: "Undeliverable" }],
          },
        ]),
        SECRET_C,
      );
      expect(failedStatus.status).toBe(200);
      expect((await jobRow(lateFail.jobId)).status).toBe("done");
      // An hour old: a replay must still drop it from the list.
      await db
        .update(message)
        .set({ createdAt: sql`now() - interval '1 hour'` })
        .where(eq(message.id, lateFail.messageId));

      // Ambiguous outcome: in flight, awaiting Meta's status.
      const inFlight = await seedC();
      const ambiguous = await runJob(
        inFlight.jobId,
        countingProvider(() => ({
          ok: false,
          kind: "ambiguous",
          code: "timeout",
          message: "timed out",
        })),
      );
      expect(ambiguous?.result).toBe("unconfirmed");
      await db
        .update(whatsappSendJob)
        .set({ startedAt: sql`now() - interval '5 minutes'` })
        .where(eq(whatsappSendJob.id, inFlight.jobId));

      // Refused by policy (window closed): failed, and no job at all.
      const refused = await seedC(false);
      await db
        .update(message)
        .set({ createdAt: sql`now() - interval '2 days'` })
        .where(
          and(
            eq(message.conversationId, refused.conversationId),
            eq(message.senderType, "visitor"),
          ),
        );
      const enqueued = await db.transaction((tx) =>
        sendWhatsAppMessage(tx, {
          workspaceId: orgC,
          messageId: refused.messageId,
        }),
      );
      expect(enqueued).toEqual({
        queued: false,
        code: "outside_service_window",
      });
      expect(await jobForMessage(refused.messageId)).toBeUndefined();

      // Not stuck: sent fine, or queued only seconds ago.
      const fine = await seedC();
      await runJob(fine.jobId, createSimulatorProvider());
      await seedC();
      // Another workspace's failure never shows here.
      const other = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
      });
      const failing = createSimulatorProvider();
      failing.failNext({
        kind: "permanent",
        code: "access_token_invalid",
        message: "expired",
      });
      await processNextWhatsAppSendJob(using(failing), {
        workspaceId: orgA,
        jobId: other.jobId,
      });

      const { sends } = await json<Sends>(
        call(ownerC, "GET", stuckPath()),
        200,
      );
      const byId = new Map(sends.map((row) => [row.messageId, row]));
      expect([...byId.keys()].sort()).toEqual(
        [lateFail.messageId, inFlight.messageId, refused.messageId].sort(),
      );
      expect(byId.get(lateFail.messageId)).toMatchObject({
        state: "failed",
        errorCode: "provider_failed",
        contactPhone: lateFail.phone,
        windowOpen: true,
      });
      expect(byId.get(inFlight.messageId)).toMatchObject({
        state: "awaiting_confirmation",
        errorCode: null,
      });
      expect(byId.get(refused.messageId)).toMatchObject({
        state: "failed",
        errorCode: "outside_service_window",
        windowOpen: false,
      });

      // Admins only, own workspace only.
      await json(call(memberC, "GET", stuckPath()), 403);
      await json(call(ownerA, "GET", stuckPath()), 403);
      const { sends: aSends } = await json<Sends>(
        call(ownerA, "GET", `/api/organizations/${orgA}/whatsapp/stuck-sends`),
        200,
      );
      expect(aSends.map((row) => row.messageId)).toContain(other.messageId);
      expect(aSends.filter((row) => byId.has(row.messageId))).toHaveLength(0);

      // Replay goes through the inbox retry endpoint; then it is not stuck.
      await json(
        call(
          ownerC,
          "POST",
          `${inboxPath(orgC, lateFail.conversationId)}/messages/${lateFail.messageId}/retry`,
        ),
        200,
      );
      const after = await json<Sends>(call(ownerC, "GET", stuckPath()), 200);
      expect(after.sends.map((row) => row.messageId)).not.toContain(
        lateFail.messageId,
      );
    });

    it("state mapping", () => {
      expect(stuckAt("failed", "provider_failed", "done")).toBe("failed");
      expect(stuckAt("failed", "delivery_unconfirmed", "failed")).toBe(
        "unconfirmed",
      );
      expect(stuckAt("failed", "outside_service_window", null)).toBe("failed");
      expect(stuckAt("pending", null, "sending")).toBe("awaiting_confirmation");
      expect(stuckAt("pending", null, "queued", 2)).toBe("retrying");
      expect(stuckAt("pending", null, "queued", 0)).toBe("queued");
      expect(stuckAt("pending", null, null)).toBe("queued");
    });
  });

  describe("backfill", () => {
    it("queues recent pending messages without a job and expires old ones", async () => {
      const recent = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
        enqueue: false,
      });
      const old = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: connA.id,
        enqueue: false,
        createdAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
      });
      const swept = await sweepWhatsAppOutbox({ workspaceId: orgA });
      expect(swept.enqueued).toBeGreaterThanOrEqual(1);
      expect((await jobForMessage(recent.messageId))?.status).toBe("queued");
      expect(await jobForMessage(old.messageId)).toBeUndefined();
      const oldRow = await messageRow(old.messageId);
      expect(oldRow.deliveryStatus).toBe("failed");
      expect(deliveryErrorOf(oldRow)?.code).toBe("stale_pending");
      const oldNotes = await notificationsFor(orgA, old.conversationId);
      expect(oldNotes).toHaveLength(1);
      expect(oldNotes[0]!.body).toContain("stale_pending");

      // Idempotent: a second sweep queues nothing new for these.
      await sweepWhatsAppOutbox({ workspaceId: orgA });
      const jobs = await db
        .select()
        .from(whatsappSendJob)
        .where(eq(whatsappSendJob.messageId, recent.messageId));
      expect(jobs).toHaveLength(1);
    });
  });

  describe("provider selection and the Graph client", () => {
    it("never selects the simulator in production", () => {
      expect(
        selectWhatsAppProvider({ sandbox: true }, NodeEnv.PRODUCTION),
      ).toMatchObject({ ok: false, code: "simulator_not_allowed" });
      expect(
        selectWhatsAppProvider({ sandbox: false }, NodeEnv.PRODUCTION),
      ).toMatchObject({ name: "graph" });
      expect(selectWhatsAppProvider({ sandbox: true }, NodeEnv.TEST)).toBe(
        whatsappSimulator,
      );
      expect(
        selectWhatsAppProvider({ sandbox: false }, NodeEnv.DEVELOPMENT),
      ).toMatchObject({ name: "graph" });
    });

    it("a sandbox connection sends through the shared simulator by default", async () => {
      const [sandboxConn] = await db
        .insert(channelConnection)
        .values({
          workspaceId: orgA,
          agentId: agentA,
          phoneNumberId: phoneNumberId(),
          status: "connected",
          sandbox: true,
        })
        .returning({ id: channelConnection.id });
      const seeded = await seedOutbound({
        workspaceId: orgA,
        agentId: agentA,
        connectionId: sandboxConn!.id,
      });
      const outcome = await processNextWhatsAppSendJob(
        {},
        { workspaceId: orgA, jobId: seeded.jobId },
      );
      expect(outcome?.result).toBe("sent");
      const { callbackId } = await jobRow(seeded.jobId);
      expect(
        whatsappSimulator.sent.some((s) => s.callbackData === callbackId),
      ).toBe(true);
    });

    it("posts to the pinned Graph version with the bearer token and maps the response", async () => {
      const requests: Array<{
        url: string;
        headers: Record<string, string>;
        body?: string;
      }> = [];
      const provider = createGraphProvider({
        resolveDns: async () => [{ address: "157.240.1.1", family: 4 }],
        requestImpl: async (req) => {
          requests.push({
            url: req.url.toString(),
            headers: req.headers,
            body: req.body,
          });
          return {
            status: 200,
            headers: {},
            bodyBuffer: Buffer.from(
              JSON.stringify({ messages: [{ id: "wamid.graph.1" }] }),
            ),
          };
        },
      });
      const result = await provider.sendText({
        phoneNumberId: "1234567890",
        accessToken: "tok-secret",
        to: "+966500000001",
        text: "مرحبا",
        callbackData: "msg_1",
      });
      expect(result).toEqual({ ok: true, providerMessageId: "wamid.graph.1" });
      expect(requests[0]!.url).toBe(
        `https://graph.facebook.com/${META_GRAPH_API_VERSION}/1234567890/messages`,
      );
      expect(requests[0]!.headers.authorization).toBe("Bearer tok-secret");
      expect(JSON.parse(requests[0]!.body!)).toMatchObject({
        messaging_product: "whatsapp",
        to: "966500000001",
        type: "text",
        text: { body: "مرحبا" },
        biz_opaque_callback_data: "msg_1",
      });

      const failing = createGraphProvider({
        resolveDns: async () => [{ address: "157.240.1.1", family: 4 }],
        requestImpl: async () => ({
          status: 401,
          headers: {},
          bodyBuffer: Buffer.from(
            JSON.stringify({
              error: { message: "Error validating access token", code: 190 },
            }),
          ),
        }),
      });
      const failed = await failing.sendText({
        phoneNumberId: "1234567890",
        accessToken: "tok-secret",
        to: "+966500000001",
        text: "x",
        callbackData: "msg_2",
      });
      expect(failed).toMatchObject({
        ok: false,
        kind: "permanent",
        code: "access_token_invalid",
        providerCode: 190,
      });
      expect(JSON.stringify(failed)).not.toContain("tok-secret");
    });

    it("classifies provider and transport errors", () => {
      expect(classifyGraphError(429, {}, 2000)).toMatchObject({
        kind: "retryable",
        code: "rate_limited",
        retryAfterMs: 2000,
      });
      // A bare 5xx may come from a proxy after Meta accepted the message.
      expect(classifyGraphError(503, null)).toMatchObject({
        kind: "ambiguous",
      });
      expect(
        classifyGraphError(500, { error: { code: 131000, message: "x" } }),
      ).toMatchObject({ kind: "retryable" });
      expect(
        classifyGraphError(400, { error: { code: 131026, message: "x" } }),
      ).toMatchObject({ kind: "permanent", code: "invalid_recipient" });
      expect(
        classifyGraphError(400, { error: { code: 130429, message: "x" } }),
      ).toMatchObject({ kind: "retryable" });
      expect(
        classifyGraphError(400, { error: { code: 100, message: "bad" } }),
      ).toMatchObject({ kind: "permanent", code: "provider_rejected" });
      expect(
        classifyTransportError(
          Object.assign(new Error("connect"), { code: "ECONNREFUSED" }),
        ),
      ).toMatchObject({ kind: "retryable" });
      expect(
        classifyTransportError(
          new HttpException(504, { code: "http.timeout" }),
        ),
      ).toMatchObject({ kind: "ambiguous", code: "timeout" });
      expect(
        classifyTransportError(
          Object.assign(new Error("reset"), { code: "ECONNRESET" }),
        ),
      ).toMatchObject({ kind: "ambiguous" });
    });
  });
});
