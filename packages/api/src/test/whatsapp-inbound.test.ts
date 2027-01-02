/**
 * Issue #65: WhatsApp Cloud API inbound webhook. Real HTTP through Hono with
 * Better Auth sessions for the connection API and simulator; signature
 * verification, tenant routing, idempotency and the handoff state machine run
 * for real. Model gateway and retrieval are mocked (no AI calls), and AI
 * turns run through an injected scheduler so the tests can await them.
 * Ports baynun tests/integration/whatsapp-routing, whatsapp-replay and
 * whatsapp-simulate-gate.
 */
import { Hono } from "hono";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { auth } from "@workspace/auth/server";
import { and, asc, eq, inArray } from "@workspace/db";
import {
  agent,
  auditEvent,
  channelConnection,
  contact,
  conversation,
  message,
  organization,
  user,
  whatsappOptOut,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { NodeEnv } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";

import { appRouter } from "../index";
import { requestBodyLimit } from "../modules/abuse/body-limit";
import { transitionConversation } from "../modules/escalation/handoff";
import { checkWhatsAppSendPolicy } from "../modules/whatsapp/outbox";
import {
  isWhatsAppSimulatorAllowed,
  setWhatsAppSimulatorEnabledForTest,
} from "../modules/whatsapp/router";
import {
  computeMetaSignature,
  hashVerifyToken,
  maskPhone,
  parseWhatsAppPayload,
  sanitizeInboundText,
} from "../modules/whatsapp/service";
import { createWhatsAppWebhookRouter } from "../modules/whatsapp/webhook";
import { getWhatsAppThreadState } from "../modules/whatsapp/window";
import { onError } from "../utils/on-error";
import {
  handedOff,
  MEDIA_NOTICE,
  mediaNoticesOf,
  repliesOf,
  staffStateOf,
  TEAM_REPLY,
  withAgentStatus,
} from "./staff-alerts";

import type { StreamGenerationInput } from "../modules/core/contracts";

const AI_TEXT = "We open at 9.";

const spy = vi.hoisted(() => ({
  modelCalls: [] as StreamGenerationInput[],
  // Visitor content whose store fails once (a transient DB error).
  failOnce: null as string | null,
}));

vi.mock("../modules/escalation/handoff", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/escalation/handoff")>();
  return {
    ...actual,
    recordVisitorMessage: async (
      input: Parameters<typeof actual.recordVisitorMessage>[0],
    ) => {
      if (spy.failOnce !== null && input.content === spy.failOnce) {
        spy.failOnce = null;
        throw new Error("connection reset");
      }
      return actual.recordVisitorMessage(input);
    },
  };
});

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
      streamText: async (input: StreamGenerationInput) => {
        spy.modelCalls.push(input);
        return {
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
        };
      },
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

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const RUN_DIGITS = `${Date.now()}`.slice(-9);
const userIds: string[] = [];
const orgIds: string[] = [];
let seq = 0;

const SECRET_A = `app-secret-a-${RUN_ID}`;
const SECRET_B = `app-secret-b-${RUN_ID}`;
const VERIFY_A = `verify-token-a-${RUN_ID}`;
const ACCESS_A = `access-token-a-${RUN_ID}`;

interface Actor {
  id: string;
  cookie: string;
}

// AI turns are scheduled after the 200 ack; the tests await them here.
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

async function signIn(label: string, verified = true): Promise<Actor> {
  const email = `wa-${label}-${RUN_ID}@example.com`;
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
  if (!verified) {
    await db
      .update(user)
      .set({ emailVerified: false })
      .where(eq(user.id, signUp.user.id));
  }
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

const simulatePath = (orgId: string) =>
  `/api/organizations/${orgId}/whatsapp/simulate`;

const connectionsPath = (orgId: string) =>
  `/api/organizations/${orgId}/whatsapp/connections`;

function phoneNumberId(): string {
  seq += 1;
  return `${RUN_DIGITS}${String(seq).padStart(4, "0")}`;
}

function wamid(): string {
  seq += 1;
  return `wamid.${RUN_ID}.${seq}`;
}

interface WaMessageInput {
  from: string;
  id?: string;
  type?: string;
  body?: string;
  extra?: Record<string, unknown>;
}

function change(phoneId: string | undefined, messages: WaMessageInput[]) {
  return {
    field: "messages",
    value: {
      messaging_product: "whatsapp",
      ...(phoneId ? { metadata: { phone_number_id: phoneId } } : {}),
      contacts: messages.map((m) => ({
        wa_id: m.from,
        profile: { name: "سارة" },
      })),
      messages: messages.map((m) => ({
        from: m.from,
        id: m.id ?? wamid(),
        timestamp: String(Math.floor(Date.now() / 1000)),
        type: m.type ?? "text",
        ...(m.type && m.type !== "text"
          ? (m.extra ?? {})
          : { text: { body: m.body ?? "مرحبا" } }),
      })),
    },
  };
}

function payload(...changes: ReturnType<typeof change>[]) {
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: changes.map((c, i) => ({ id: `waba-${i}`, changes: [c] })),
  });
}

function postWebhook(raw: string, signature?: string | null) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (signature) headers["x-hub-signature-256"] = signature;
  return Promise.resolve(
    webhookApp.request(`${ORIGIN}/api/whatsapp/webhook`, {
      method: "POST",
      headers,
      body: raw,
    }),
  );
}

const sign = (raw: string, secret: string) =>
  computeMetaSignature(Buffer.from(raw, "utf8"), secret);

async function postSigned(raw: string, secret: string) {
  const res = await postWebhook(raw, sign(raw, secret));
  await flushTurns();
  return res;
}

async function contactsOf(workspaceId: string, phone: string) {
  return db
    .select()
    .from(contact)
    .where(and(eq(contact.workspaceId, workspaceId), eq(contact.phone, phone)));
}

async function waConversations(workspaceId: string, contactId: string) {
  return db
    .select()
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, workspaceId),
        eq(conversation.contactId, contactId),
      ),
    )
    .orderBy(asc(conversation.createdAt));
}

async function messagesOf(conversationId: string) {
  return db
    .select()
    .from(message)
    .where(eq(message.conversationId, conversationId))
    .orderBy(asc(message.createdAt), asc(message.id));
}

const templatePolicy = (workspaceId: string, conversationId: string) =>
  checkWhatsAppSendPolicy(db, {
    workspaceId,
    conversationId,
    kind: "template",
  });

async function threadFor(workspaceId: string, phone: string) {
  const [c] = await contactsOf(workspaceId, phone);
  expect(c).toBeDefined();
  const convs = await waConversations(workspaceId, c!.id);
  expect(convs).toHaveLength(1);
  return {
    contact: c!,
    conversation: convs[0]!,
    messages: await messagesOf(convs[0]!.id),
  };
}

let ownerA: Actor;
let memberA: Actor;
let unverifiedAdminA: Actor;
let ownerB: Actor;
let orgA: string;
let orgB: string;
let agentA: string;
let agentB: string;
let connA: { id: string; phoneNumberId: string };
let connB: { id: string; phoneNumberId: string };

describe("Issue #65: WhatsApp inbound webhook", () => {
  beforeAll(async () => {
    [ownerA, memberA, unverifiedAdminA, ownerB] = await Promise.all([
      signIn("owner-a"),
      signIn("member-a"),
      signIn("unverified-admin-a", false),
      signIn("owner-b"),
    ]);
    orgA = await createOrg(ownerA, `wa-a-${RUN_ID}`);
    orgB = await createOrg(ownerB, `wa-b-${RUN_ID}`);
    await auth.api.addMember({
      body: { userId: memberA.id, organizationId: orgA, role: "member" },
    });
    await auth.api.addMember({
      body: {
        userId: unverifiedAdminA.id,
        organizationId: orgA,
        role: "admin",
      },
    });
    const agents = await db
      .insert(agent)
      .values([
        { workspaceId: orgA, name: "A", slug: "wa-a", status: "active" },
        { workspaceId: orgB, name: "B", slug: "wa-b", status: "active" },
      ])
      .returning();
    agentA = agents[0]!.id;
    agentB = agents[1]!.id;

    const createdA = await json<{
      connection: { id: string; phoneNumberId: string };
    }>(
      call(ownerA, "POST", connectionsPath(orgA), {
        agentId: agentA,
        phoneNumberId: phoneNumberId(),
        appSecret: SECRET_A,
        accessToken: ACCESS_A,
        verifyToken: VERIFY_A,
      }),
      201,
    );
    connA = createdA.connection;
    const createdB = await json<{
      connection: { id: string; phoneNumberId: string };
    }>(
      call(ownerB, "POST", connectionsPath(orgB), {
        agentId: agentB,
        phoneNumberId: phoneNumberId(),
        appSecret: SECRET_B,
      }),
      201,
    );
    connB = createdB.connection;
  }, 60_000);

  afterAll(async () => {
    setWhatsAppSimulatorEnabledForTest(null);
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  beforeEach(() => {
    spy.modelCalls.length = 0;
    spy.failOnce = null;
  });

  describe("connection management", () => {
    it("stores credentials encrypted, never returns them, and audits changes", async () => {
      const list = await json<{ connections: Record<string, unknown>[] }>(
        call(ownerA, "GET", connectionsPath(orgA)),
        200,
      );
      expect(list.connections).toHaveLength(1);
      const serialized = JSON.stringify(list);
      for (const secret of [SECRET_A, ACCESS_A, VERIFY_A]) {
        expect(serialized).not.toContain(secret);
      }
      expect(list.connections[0]).toMatchObject({
        id: connA.id,
        status: "pending",
        hasAppSecret: true,
        hasAccessToken: true,
        hasVerifyToken: true,
      });

      const [row] = await db
        .select()
        .from(channelConnection)
        .where(eq(channelConnection.id, connA.id));
      expect(row!.appSecretEncrypted).toMatch(/^v1:/);
      expect(row!.accessTokenEncrypted).toMatch(/^v1:/);
      expect(JSON.stringify(row)).not.toContain(SECRET_A);
      expect(JSON.stringify(row)).not.toContain(ACCESS_A);
      expect(row!.verifyTokenHash).toBe(hashVerifyToken(VERIFY_A));

      // A generated verify token is returned exactly once.
      const extra = await json<{
        connection: { id: string };
        verifyToken: string;
      }>(
        call(ownerA, "POST", connectionsPath(orgA), {
          agentId: agentA,
          phoneNumberId: phoneNumberId(),
          sandbox: true,
        }),
        201,
      );
      expect(extra.verifyToken.length).toBeGreaterThanOrEqual(16);
      await json(
        call(
          ownerA,
          "PATCH",
          `${connectionsPath(orgA)}/${extra.connection.id}`,
          {
            status: "disabled",
          },
        ),
        200,
      );

      const audits = await db
        .select({ action: auditEvent.action, diff: auditEvent.diff })
        .from(auditEvent)
        .where(
          and(
            eq(auditEvent.workspaceId, orgA),
            eq(auditEvent.resourceType, "channel_connection"),
          ),
        );
      expect(audits.map((a) => a.action).sort()).toEqual([
        "whatsapp.connection_created",
        "whatsapp.connection_created",
        "whatsapp.connection_disabled",
      ]);
      expect(JSON.stringify(audits)).not.toContain(SECRET_A);
    });

    it("requires an admin, a verified user and the workspace's own agent and ids", async () => {
      const body = { agentId: agentA, phoneNumberId: phoneNumberId() };
      await json(call(memberA, "POST", connectionsPath(orgA), body), 403);
      await json(call(memberA, "GET", connectionsPath(orgA)), 403);
      await json(
        call(unverifiedAdminA, "POST", connectionsPath(orgA), body),
        403,
      );
      await json(call(ownerB, "POST", connectionsPath(orgA), body), 403);
      // Org B cannot route its number to org A's agent, nor edit A's connection.
      await json(
        call(ownerB, "POST", connectionsPath(orgB), {
          agentId: agentA,
          phoneNumberId: phoneNumberId(),
        }),
        404,
      );
      await json(
        call(ownerB, "PATCH", `${connectionsPath(orgB)}/${connA.id}`, {
          status: "disabled",
        }),
        404,
      );
      // A verify token identifies exactly one connection.
      const taken = await json<{ code: string }>(
        call(ownerB, "POST", connectionsPath(orgB), {
          agentId: agentB,
          phoneNumberId: phoneNumberId(),
          verifyToken: VERIFY_A,
        }),
        409,
      );
      expect(taken.code).toBe("whatsapp.verify_token_taken");
      // One number, one workspace — platform-wide.
      await json(
        call(ownerB, "POST", connectionsPath(orgB), {
          agentId: agentB,
          phoneNumberId: connA.phoneNumberId,
        }),
        409,
      );
      const [owned] = await db
        .select({
          workspaceId: channelConnection.workspaceId,
          status: channelConnection.status,
        })
        .from(channelConnection)
        .where(eq(channelConnection.id, connA.id));
      expect(owned).toMatchObject({ workspaceId: orgA });
      expect(owned?.status).not.toBe("disabled");
    });
  });

  describe("GET verification handshake", () => {
    const verify = (query: Record<string, string>) =>
      Promise.resolve(
        webhookApp.request(
          `${ORIGIN}/api/whatsapp/webhook?${new URLSearchParams(query)}`,
        ),
      );

    it("echoes the challenge for a connection's verify token and marks it connected", async () => {
      const res = await verify({
        "hub.mode": "subscribe",
        "hub.verify_token": VERIFY_A,
        "hub.challenge": "1158201444",
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("1158201444");
      const [row] = await db
        .select({ status: channelConnection.status })
        .from(channelConnection)
        .where(eq(channelConnection.id, connA.id));
      expect(row!.status).toBe("connected");
    });

    it("never writes the verify token to the request log (production router)", async () => {
      const info = vi.spyOn(logger, "info");
      try {
        const res = await appRouter.request(
          `${ORIGIN}/api/whatsapp/webhook?${new URLSearchParams({
            "hub.mode": "subscribe",
            "hub.verify_token": VERIFY_A,
            "hub.challenge": "42",
          })}`,
        );
        expect(res.status).toBe(200);
        const logged = info.mock.calls.flat().map(String).join("\n");
        expect(logged).toContain("/api/whatsapp/webhook");
        expect(logged).toContain("[REDACTED]");
        expect(logged).not.toContain(VERIFY_A);
      } finally {
        info.mockRestore();
      }
    });

    it("refuses a wrong token, a wrong mode or a missing challenge", async () => {
      for (const query of [
        {
          "hub.mode": "subscribe",
          "hub.verify_token": `${VERIFY_A}x`,
          "hub.challenge": "1",
        },
        {
          "hub.mode": "unsubscribe",
          "hub.verify_token": VERIFY_A,
          "hub.challenge": "1",
        },
        { "hub.mode": "subscribe", "hub.verify_token": VERIFY_A },
        {
          "hub.mode": "subscribe",
          "hub.verify_token": VERIFY_A,
          "hub.challenge": "<script>",
        },
        { "hub.mode": "subscribe", "hub.challenge": "1" },
      ] as Record<string, string>[]) {
        const res = await verify(query);
        expect({ query, status: res.status }).toEqual({ query, status: 403 });
      }
    });
  });

  describe("POST signature verification", () => {
    it("accepts a valid signature and stores the message", async () => {
      const raw = payload(
        change(connA.phoneNumberId, [{ from: "966500000101" }]),
      );
      const res = await postSigned(raw, SECRET_A);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ received: true });
      const thread = await threadFor(orgA, "+966500000101");
      expect(thread.messages[0]).toMatchObject({
        senderType: "visitor",
        content: "مرحبا",
      });
    });

    it("rejects invalid and missing signatures before any processing", async () => {
      const raw = payload(
        change(connA.phoneNumberId, [{ from: "966500000102" }]),
      );
      const invalid = await postWebhook(raw, sign(raw, "not-the-secret"));
      expect(invalid.status).toBe(401);
      const tampered = await postWebhook(
        raw.replace("مرحبا", "hello"),
        sign(raw, SECRET_A),
      );
      expect(tampered.status).toBe(401);
      const missing = await postWebhook(raw, null);
      expect(missing.status).toBe(401);
      await flushTurns();
      expect(await contactsOf(orgA, "+966500000102")).toHaveLength(0);
      expect(spy.modelCalls).toHaveLength(0);
    });

    it("refuses traffic for a connection without an app secret (503)", async () => {
      const created = await json<{ connection: { phoneNumberId: string } }>(
        call(ownerB, "POST", connectionsPath(orgB), {
          agentId: agentB,
          phoneNumberId: phoneNumberId(),
        }),
        201,
      );
      const raw = payload(
        change(created.connection.phoneNumberId, [{ from: "966500000103" }]),
      );
      const res = await postWebhook(raw, sign(raw, SECRET_B));
      expect(res.status).toBe(503);
      expect(await contactsOf(orgB, "+966500000103")).toHaveLength(0);
    });

    it("answers an unknown or missing phone_number_id exactly like a bad signature", async () => {
      const unknown = payload(
        change(phoneNumberId(), [{ from: "966500000104" }]),
      );
      const resUnknown = await postWebhook(unknown, sign(unknown, SECRET_A));
      const noMetadata = payload(change(undefined, [{ from: "966500000104" }]));
      const resMissing = await postWebhook(
        noMetadata,
        sign(noMetadata, SECRET_A),
      );
      const bad = payload(
        change(connA.phoneNumberId, [{ from: "966500000104" }]),
      );
      const resBad = await postWebhook(bad, sign(bad, "wrong"));

      const bodies = await Promise.all(
        [resUnknown, resMissing, resBad].map(async (r) => {
          const b = (await r.json()) as { code: string; message: string };
          return { status: r.status, code: b.code, message: b.message };
        }),
      );
      expect(bodies[0]).toEqual(bodies[2]);
      expect(bodies[1]).toEqual(bodies[2]);
      expect(bodies[2]?.status).toBe(401);
      for (const orgId of [orgA, orgB]) {
        expect(await contactsOf(orgId, "+966500000104")).toHaveLength(0);
      }
    });

    it("looks up and verifies at most 10 phone numbers per delivery (issue #107)", async () => {
      const filler = Array.from({ length: 10 }, () =>
        change(phoneNumberId(), [{ from: "966500000106" }]),
      );
      // A's number comes 11th: it is never looked up, so nothing verifies.
      const late = payload(
        ...filler,
        change(connA.phoneNumberId, [{ from: "966500000106" }]),
      );
      expect((await postWebhook(late, sign(late, SECRET_A))).status).toBe(401);
      await flushTurns();
      expect(await contactsOf(orgA, "+966500000106")).toHaveLength(0);

      const early = payload(
        change(connA.phoneNumberId, [{ from: "966500000107" }]),
        ...filler,
      );
      expect((await postSigned(early, SECRET_A)).status).toBe(200);
      expect(await contactsOf(orgA, "+966500000107")).toHaveLength(1);
    });

    it("rejects a payload over 1MB with 413", async () => {
      const raw = payload(
        change(connA.phoneNumberId, [
          { from: "966500000105", body: "x".repeat(1024 * 1024 + 10) },
        ]),
      );
      const res = await postWebhook(raw, sign(raw, SECRET_A));
      expect(res.status).toBe(413);
      // Same cap on the production app router.
      const viaApp = await appRouter.request(`${ORIGIN}/api/whatsapp/webhook`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": sign(raw, SECRET_A),
        },
        body: raw,
      });
      expect(viaApp.status).toBe(413);
      expect(await contactsOf(orgA, "+966500000105")).toHaveLength(0);
    });
  });

  describe("idempotency and batching", () => {
    it("answers non-200 when a message fails to store, and a redelivery completes the batch", async () => {
      const raw = payload(
        change(connA.phoneNumberId, [
          { from: "966500000210", body: "kept" },
          { from: "966500000210", body: "flaky" },
          { from: "966500000210", body: "after" },
        ]),
      );
      spy.failOnce = "flaky";
      expect((await postSigned(raw, SECRET_A)).status).toBe(500);
      let thread = await threadFor(orgA, "+966500000210");
      expect(
        thread.messages
          .filter((m) => m.senderType === "visitor")
          .map((m) => m.content),
      ).toEqual(["kept", "after"]);

      // Meta redelivers the same payload: only the missing message is added.
      expect((await postSigned(raw, SECRET_A)).status).toBe(200);
      thread = await threadFor(orgA, "+966500000210");
      expect(
        thread.messages
          .filter((m) => m.senderType === "visitor")
          .map((m) => m.content),
      ).toEqual(["kept", "after", "flaky"]);
      expect(
        thread.messages.filter((m) => m.senderType === "agent"),
      ).toHaveLength(3);
    });

    it("gives a later message in the same batch the earlier reply as history", async () => {
      const raw = payload(
        change(connA.phoneNumberId, [
          { from: "966500000211", body: "first" },
          { from: "966500000211", body: "second" },
        ]),
      );
      expect((await postSigned(raw, SECRET_A)).status).toBe(200);
      expect(
        spy.modelCalls.map((c) => c.messages.map((m) => m.content)),
      ).toEqual([["first"], ["first", AI_TEXT, "second"]]);
    });

    it("a replayed Meta delivery is a no-op: one message, one AI turn", async () => {
      const raw = payload(
        change(connA.phoneNumberId, [{ from: "966500000201" }]),
      );
      expect((await postSigned(raw, SECRET_A)).status).toBe(200);
      expect((await postSigned(raw, SECRET_A)).status).toBe(200);

      const thread = await threadFor(orgA, "+966500000201");
      expect(
        thread.messages.filter((m) => m.senderType === "visitor"),
      ).toHaveLength(1);
      expect(
        thread.messages.filter((m) => m.senderType === "agent"),
      ).toHaveLength(1);
      expect(spy.modelCalls).toHaveLength(1);
    });

    it("an absent or unparseable timestamp still ingests (the provider id is the backstop)", async () => {
      const raw = JSON.stringify({
        entry: [
          {
            changes: [
              {
                value: {
                  metadata: { phone_number_id: connA.phoneNumberId },
                  messages: [
                    {
                      from: "966500000202",
                      id: wamid(),
                      type: "text",
                      text: { body: "a" },
                    },
                    {
                      from: "966500000202",
                      id: wamid(),
                      timestamp: "not-a-number",
                      type: "text",
                      text: { body: "b" },
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      expect((await postSigned(raw, SECRET_A)).status).toBe(200);
      const thread = await threadFor(orgA, "+966500000202");
      expect(
        thread.messages
          .filter((m) => m.senderType === "visitor")
          .map((m) => m.content),
      ).toEqual(["a", "b"]);
    });

    it("stores batched entries, changes and message types in order", async () => {
      const raw = payload(
        change(connA.phoneNumberId, [
          { from: "966500000203", body: "first" },
          {
            from: "966500000203",
            type: "image",
            extra: { image: { id: "media-1", mime_type: "image/jpeg" } },
          },
        ]),
        change(connA.phoneNumberId, [
          {
            from: "966500000203",
            type: "location",
            extra: {
              location: { latitude: 24.7, longitude: 46.6, name: "Riyadh" },
            },
          },
          {
            from: "966500000203",
            type: "ephemeral_new_type",
            extra: { x: {} },
          },
          {
            from: "966500000203",
            type: "interactive",
            extra: {
              interactive: {
                type: "button_reply",
                button_reply: { id: "btn-1", title: "Book a visit" },
              },
            },
          },
        ]),
        // Status-only change (delivery receipts are a later issue).
        {
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: { phone_number_id: connA.phoneNumberId },
            statuses: [{ id: "wamid.out", status: "delivered" }],
          },
        } as unknown as ReturnType<typeof change>,
      );
      expect((await postSigned(raw, SECRET_A)).status).toBe(200);

      const thread = await threadFor(orgA, "+966500000203");
      const visitor = thread.messages.filter((m) => m.senderType === "visitor");
      expect(visitor.map((m) => m.content)).toEqual([
        "first",
        "[image]",
        "[location] Riyadh",
        "[ephemeral_new_type]",
        "Book a visit",
      ]);
      expect(visitor[1]!.metadata).toMatchObject({
        channel: "whatsapp",
        type: "image",
        mediaId: "media-1",
        mimeType: "image/jpeg",
      });
      expect(visitor[2]!.metadata).toMatchObject({
        latitude: 24.7,
        longitude: 46.6,
      });
      expect(visitor[4]!.metadata).toMatchObject({ replyId: "btn-1" });
      expect(
        visitor.every((m) => m.providerMessageId?.startsWith("wamid.")),
      ).toBe(true);
      // Only readable text starts an AI turn: "first" and the button title.
      expect(spy.modelCalls).toHaveLength(2);
    });
  });

  describe("tenant routing and isolation", () => {
    it("keeps one thread per business number when two numbers share an agent", async () => {
      const second = await json<{ connection: { phoneNumberId: string } }>(
        call(ownerA, "POST", connectionsPath(orgA), {
          agentId: agentA,
          phoneNumberId: phoneNumberId(),
          appSecret: SECRET_A,
        }),
        201,
      );
      const raw = payload(
        change(connA.phoneNumberId, [
          { from: "966500000310", body: "to number 1" },
        ]),
        change(second.connection.phoneNumberId, [
          { from: "966500000310", body: "to number 2" },
        ]),
      );
      expect((await postSigned(raw, SECRET_A)).status).toBe(200);
      const contacts = await contactsOf(orgA, "+966500000310");
      expect(contacts).toHaveLength(1);
      const convs = await waConversations(orgA, contacts[0]!.id);
      expect(convs).toHaveLength(2);
      const contents = await Promise.all(
        convs.map(async (c) =>
          (await messagesOf(c.id))
            .filter((m) => m.senderType === "visitor")
            .map((m) => m.content),
        ),
      );
      expect(
        contents.map((c) => c.join("|")).sort((x, y) => x.localeCompare(y)),
      ).toEqual(["to number 1", "to number 2"]);
    });

    it("answers 503 for a batch that also targets an unconfigured connection", async () => {
      const bare = await json<{ connection: { phoneNumberId: string } }>(
        call(ownerA, "POST", connectionsPath(orgA), {
          agentId: agentA,
          phoneNumberId: phoneNumberId(),
        }),
        201,
      );
      const raw = payload(
        change(connA.phoneNumberId, [{ from: "966500000311", body: "signed" }]),
        change(bare.connection.phoneNumberId, [
          { from: "966500000312", body: "no secret" },
        ]),
      );
      expect((await postSigned(raw, SECRET_A)).status).toBe(503);
      // The verified change is stored (a redelivery is then a no-op).
      await threadFor(orgA, "+966500000311");
      expect(await contactsOf(orgA, "+966500000312")).toHaveLength(0);
    });

    it("routes each number to the workspace that owns it — never another", async () => {
      const resA = await postSigned(
        payload(change(connA.phoneNumberId, [{ from: "966500000301" }])),
        SECRET_A,
      );
      const resB = await postSigned(
        payload(change(connB.phoneNumberId, [{ from: "966500000302" }])),
        SECRET_B,
      );
      expect([resA.status, resB.status]).toEqual([200, 200]);

      const a = await threadFor(orgA, "+966500000301");
      const b = await threadFor(orgB, "+966500000302");
      expect(a.conversation).toMatchObject({
        agentId: agentA,
        channel: "whatsapp",
      });
      expect(b.conversation).toMatchObject({
        agentId: agentB,
        channel: "whatsapp",
      });
      expect(await contactsOf(orgA, "+966500000302")).toHaveLength(0);
      expect(await contactsOf(orgB, "+966500000301")).toHaveLength(0);
    });

    it("a payload for B's number signed with A's secret never touches B", async () => {
      const crossOnly = payload(
        change(connB.phoneNumberId, [{ from: "966500000303" }]),
      );
      expect((await postSigned(crossOnly, SECRET_A)).status).toBe(401);

      // Mixed batch signed by A: A's change is processed, B's is dropped.
      const mixed = payload(
        change(connA.phoneNumberId, [{ from: "966500000304" }]),
        change(connB.phoneNumberId, [{ from: "966500000304" }]),
      );
      expect((await postSigned(mixed, SECRET_A)).status).toBe(200);
      await threadFor(orgA, "+966500000304");
      expect(await contactsOf(orgB, "+966500000303")).toHaveLength(0);
      expect(await contactsOf(orgB, "+966500000304")).toHaveLength(0);
    });

    it("a payload for A's number signed with B's secret never touches A (mirror)", async () => {
      const crossOnly = payload(
        change(connA.phoneNumberId, [{ from: "966500000306" }]),
      );
      expect((await postSigned(crossOnly, SECRET_B)).status).toBe(401);

      const mixed = payload(
        change(connB.phoneNumberId, [{ from: "966500000307" }]),
        change(connA.phoneNumberId, [{ from: "966500000307" }]),
      );
      expect((await postSigned(mixed, SECRET_B)).status).toBe(200);
      await threadFor(orgB, "+966500000307");
      expect(await contactsOf(orgA, "+966500000306")).toHaveLength(0);
      expect(await contactsOf(orgA, "+966500000307")).toHaveLength(0);
    });

    it("one customer writing to both workspaces gets separate contacts, threads and consent (#143)", async () => {
      const from = "966500000308";
      const e164 = `+${from}`;
      expect(
        (
          await postSigned(
            payload(change(connA.phoneNumberId, [{ from, body: "hi A" }])),
            SECRET_A,
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await postSigned(
            payload(change(connB.phoneNumberId, [{ from, body: "STOP" }])),
            SECRET_B,
          )
        ).status,
      ).toBe(200);

      const a = await threadFor(orgA, e164);
      const b = await threadFor(orgB, e164);
      expect(a.contact.id).not.toBe(b.contact.id);
      expect(a.conversation.visitorId).toBe(`wa:${connA.id}:${a.contact.id}`);
      expect(b.conversation.visitorId).toBe(`wa:${connB.id}:${b.contact.id}`);
      expect(a.messages.map((m) => m.content)).toEqual(
        expect.arrayContaining(["hi A"]),
      );
      expect(a.messages.map((m) => m.content)).not.toContain("STOP");
      expect(b.messages.map((m) => m.content)).not.toContain("hi A");

      // B's STOP is B's alone: only B's thread refuses templates.
      const optOuts = await db
        .select({
          workspaceId: whatsappOptOut.workspaceId,
          optedOut: whatsappOptOut.optedOut,
        })
        .from(whatsappOptOut)
        .where(inArray(whatsappOptOut.contactId, [a.contact.id, b.contact.id]));
      expect(optOuts).toEqual([{ workspaceId: orgB, optedOut: true }]);
      expect(await templatePolicy(orgB, b.conversation.id)).toBe(
        "contact_opted_out",
      );
      expect(await templatePolicy(orgA, a.conversation.id)).toBeNull();
      // Neither workspace can read the other's thread state.
      expect(
        await getWhatsAppThreadState(db, orgA, b.conversation.id),
      ).toBeNull();
      expect(
        await getWhatsAppThreadState(db, orgB, a.conversation.id),
      ).toBeNull();
    });

    it("refuses traffic for a disabled connection", async () => {
      const created = await json<{
        connection: { id: string; phoneNumberId: string };
      }>(
        call(ownerB, "POST", connectionsPath(orgB), {
          agentId: agentB,
          phoneNumberId: phoneNumberId(),
          appSecret: SECRET_B,
        }),
        201,
      );
      await json(
        call(
          ownerB,
          "PATCH",
          `${connectionsPath(orgB)}/${created.connection.id}`,
          {
            status: "disabled",
          },
        ),
        200,
      );
      const raw = payload(
        change(created.connection.phoneNumberId, [{ from: "966500000305" }]),
      );
      expect((await postSigned(raw, SECRET_B)).status).toBe(401);
      expect(await contactsOf(orgB, "+966500000305")).toHaveLength(0);
    });
  });

  describe("contact and thread continuity", () => {
    it("finds or creates one contact per workspace + phone, with the profile name", async () => {
      for (const body of ["one", "two"]) {
        await postSigned(
          payload(
            change(connA.phoneNumberId, [{ from: "966500000401", body }]),
          ),
          SECRET_A,
        );
      }
      const contacts = await contactsOf(orgA, "+966500000401");
      expect(contacts).toHaveLength(1);
      expect(contacts[0]).toMatchObject({ name: "سارة", channel: "whatsapp" });
      const thread = await threadFor(orgA, "+966500000401");
      expect(
        thread.messages
          .filter((m) => m.senderType === "visitor")
          .map((m) => m.content),
      ).toEqual(["one", "two"]);
      // The second turn saw the first exchange as history.
      expect(spy.modelCalls[1]?.messages.map((m) => m.content)).toEqual([
        "one",
        AI_TEXT,
        "two",
      ]);
    });

    it("continues a thread closed within 24h and starts a new one after", async () => {
      const send = (body: string) =>
        postSigned(
          payload(
            change(connA.phoneNumberId, [{ from: "966500000402", body }]),
          ),
          SECRET_A,
        );
      await send("hello");
      const { conversation: first, contact: c } = await threadFor(
        orgA,
        "+966500000402",
      );
      await transitionConversation({
        workspaceId: orgA,
        conversationId: first.id,
        event: "close",
        actor: { type: "system" },
      });
      await send("again");
      const reopened = await waConversations(orgA, c.id);
      expect(reopened).toHaveLength(1);
      expect(reopened[0]!.status).toBe("active");

      await transitionConversation({
        workspaceId: orgA,
        conversationId: first.id,
        event: "close",
        actor: { type: "system" },
      });
      await db
        .update(conversation)
        .set({ lastMessageAt: new Date(Date.now() - 25 * 60 * 60 * 1000) })
        .where(eq(conversation.id, first.id));
      await send("next week");
      const all = await waConversations(orgA, c.id);
      expect(all).toHaveLength(2);
      expect(all[0]!.status).toBe("closed");
    });
  });

  describe("chat pipeline and handoff", () => {
    it("keeps the AI turn alive through the runtime's waitUntil (production router)", async () => {
      const kept: Promise<unknown>[] = [];
      const raw = payload(
        change(connA.phoneNumberId, [{ from: "966500000510", body: "Hours?" }]),
      );
      const res = await appRouter.fetch(
        new Request(`${ORIGIN}/api/whatsapp/webhook`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": sign(raw, SECRET_A),
          },
          body: raw,
        }),
        undefined,
        {
          waitUntil: (promise) => kept.push(promise),
          passThroughOnException: () => undefined,
          props: undefined,
        },
      );
      expect(res.status).toBe(200);
      expect(kept).toHaveLength(1);
      await Promise.all(kept);
      const { messages } = await threadFor(orgA, "+966500000510");
      expect(messages.find((m) => m.senderType === "agent")).toMatchObject({
        content: AI_TEXT,
        deliveryStatus: "pending",
      });
    });

    it("answers when AI-handled and stores the reply as pending (nothing sent)", async () => {
      await postSigned(
        payload(
          change(connA.phoneNumberId, [
            { from: "966500000501", body: "Hours?" },
          ]),
        ),
        SECRET_A,
      );
      const { messages } = await threadFor(orgA, "+966500000501");
      expect(spy.modelCalls).toHaveLength(1);
      const reply = messages.find((m) => m.senderType === "agent");
      expect(reply).toMatchObject({
        content: AI_TEXT,
        deliveryStatus: "pending",
      });
    });

    it.each([
      { type: "image", from: "966500001063" },
      { type: "audio", from: "966500001064" },
    ])(
      "puts a message of type $type to an agent that is not live in the waiting list (issue #1061)",
      async ({ type, from }) => {
        await withAgentStatus(agentA, "paused", () =>
          postSigned(
            payload(
              change(connA.phoneNumberId, [
                { from, type, extra: { [type]: { id: "media-1" } } },
              ]),
            ),
            SECRET_A,
          ),
        );
        const thread = await threadFor(orgA, `+${from}`);
        expect(await staffStateOf(thread.conversation.id)).toEqual(
          handedOff("agent_not_live"),
        );
        expect(spy.modelCalls).toHaveLength(0);
      },
    );

    it("leaves a reaction to an agent that is not live alone", async () => {
      const from = "966500001065";
      await withAgentStatus(agentA, "paused", () =>
        postSigned(
          payload(
            change(connA.phoneNumberId, [
              {
                from,
                type: "reaction",
                extra: { reaction: { emoji: "👍", message_id: "wamid.x" } },
              },
            ]),
          ),
          SECRET_A,
        ),
      );
      const thread = await threadFor(orgA, `+${from}`);
      expect(await staffStateOf(thread.conversation.id)).toEqual({
        status: "active",
        reason: null,
        alerts: [],
      });
    });

    it("puts a message to an agent that is not live in the waiting list, once (issue #1061)", async () => {
      const from = "966500001061";
      await withAgentStatus(agentA, "paused", async () => {
        for (const body of ["Hours?", "Hello?"]) {
          await postSigned(
            payload(change(connA.phoneNumberId, [{ from, body }])),
            SECRET_A,
          );
        }
      });
      const thread = await threadFor(orgA, `+${from}`);
      expect(await staffStateOf(thread.conversation.id)).toEqual(
        handedOff("agent_not_live"),
      );
      // The customer is told once that the team will reply.
      expect(
        thread.messages
          .filter((m) => m.senderType === "agent")
          .map((m) => [m.content, m.deliveryStatus]),
      ).toEqual([[TEAM_REPLY.en, "pending"]]);
      expect(spy.modelCalls).toHaveLength(0);
    });

    it("tells the customer nothing while the agent is a draft", async () => {
      const from = "966500001066";
      await withAgentStatus(agentA, "draft", () =>
        postSigned(
          payload(change(connA.phoneNumberId, [{ from, body: "Hours?" }])),
          SECRET_A,
        ),
      );
      const { conversation: conv } = await threadFor(orgA, `+${from}`);
      expect(await staffStateOf(conv.id)).toEqual(handedOff("agent_not_live"));
      expect(await repliesOf(conv.id)).toEqual([]);
      expect(spy.modelCalls).toHaveLength(0);
    });

    it("leaves an opt-out keyword to an agent that is not live alone", async () => {
      const from = "966500001062";
      await withAgentStatus(agentA, "paused", () =>
        postSigned(
          payload(change(connA.phoneNumberId, [{ from, body: "STOP" }])),
          SECRET_A,
        ),
      );
      const thread = await threadFor(orgA, `+${from}`);
      expect(await staffStateOf(thread.conversation.id)).toEqual({
        status: "active",
        reason: null,
        alerts: [],
      });
    });

    describe("messages without text (issue #1062)", () => {
      const post = (from: string, message: Omit<WaMessageInput, "from">) =>
        postSigned(
          payload(change(connA.phoneNumberId, [{ from, ...message }])),
          SECRET_A,
        );
      const image = {
        type: "image",
        extra: { image: { id: "media-9", mime_type: "image/jpeg" } },
      };
      const resume = (conversationId: string) =>
        transitionConversation({
          workspaceId: orgA,
          conversationId,
          event: "resume_ai",
          actor: { type: "user", id: ownerA.id },
        });

      it("a photo gets one notice and goes to staff, also when redelivered", async () => {
        const from = "966500001071";
        const first = { ...image, id: wamid() };
        for (const message of [first, first, image]) await post(from, message);
        const { conversation: conv } = await threadFor(orgA, `+${from}`);
        expect(await mediaNoticesOf(conv.id)).toEqual([MEDIA_NOTICE.ar]);
        expect(await staffStateOf(conv.id)).toEqual(handedOff("media_only"));
        expect(spy.modelCalls).toHaveLength(0);
      });

      it("the notice is in the customer's language", async () => {
        const from = "966500001072";
        await post(from, { body: "Do you have this in blue?" });
        await post(from, {
          type: "audio",
          extra: { audio: { id: "voice-1", mime_type: "audio/ogg" } },
        });
        const { conversation: conv } = await threadFor(orgA, `+${from}`);
        expect(await mediaNoticesOf(conv.id)).toEqual([MEDIA_NOTICE.en]);
      });

      it("two photos at the same moment get one notice and one alert", async () => {
        const from = "966500001076";
        await post(from, { body: "Hello" });
        await Promise.all([post(from, image), post(from, image)]);
        const { conversation: conv } = await threadFor(orgA, `+${from}`);
        expect(await mediaNoticesOf(conv.id)).toHaveLength(1);
        expect(await staffStateOf(conv.id)).toEqual(handedOff("media_only"));
      });

      it("the notice is sent once a day, and staff are alerted each time", async () => {
        const from = "966500001073";
        await post(from, image);
        const { conversation: conv } = await threadFor(orgA, `+${from}`);
        await resume(conv.id);
        await post(from, image);
        expect(await mediaNoticesOf(conv.id)).toHaveLength(1);
        expect((await staffStateOf(conv.id)).alerts).toHaveLength(2);

        await db
          .update(message)
          .set({ createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) })
          .where(
            and(
              eq(message.conversationId, conv.id),
              eq(message.senderType, "agent"),
            ),
          );
        await resume(conv.id);
        await post(from, image);
        expect(await mediaNoticesOf(conv.id)).toHaveLength(2);
      });

      it("a reaction or an opt-out keyword is not one", async () => {
        const from = "966500001074";
        await post(from, {
          type: "reaction",
          extra: { reaction: { emoji: "👍", message_id: "wamid.x" } },
        });
        await post(from, { body: "STOP" });
        const { conversation: conv } = await threadFor(orgA, `+${from}`);
        expect(await mediaNoticesOf(conv.id)).toEqual([]);
        expect((await staffStateOf(conv.id)).alerts).toEqual([]);
      });

      it("an agent that is not live sends no notice, staff still get it", async () => {
        const from = "966500001075";
        await withAgentStatus(agentA, "paused", () => post(from, image));
        const { conversation: conv } = await threadFor(orgA, `+${from}`);
        expect(await mediaNoticesOf(conv.id)).toEqual([]);
        expect(await staffStateOf(conv.id)).toEqual(
          handedOff("agent_not_live"),
        );
      });
    });

    it("stays silent while a human handles the conversation (zero model calls)", async () => {
      await postSigned(
        payload(
          change(connA.phoneNumberId, [{ from: "966500000502", body: "hi" }]),
        ),
        SECRET_A,
      );
      const { conversation: conv } = await threadFor(orgA, "+966500000502");
      await transitionConversation({
        workspaceId: orgA,
        conversationId: conv.id,
        event: "takeover",
        actor: { type: "user", id: ownerA.id },
      });
      spy.modelCalls.length = 0;

      const res = await postSigned(
        payload(
          change(connA.phoneNumberId, [
            { from: "966500000502", body: "still there?" },
          ]),
        ),
        SECRET_A,
      );
      expect(res.status).toBe(200);
      expect(spy.modelCalls).toHaveLength(0);
      const after = await messagesOf(conv.id);
      expect(after.at(-1)).toMatchObject({
        senderType: "visitor",
        content: "still there?",
      });
      expect(after.filter((m) => m.senderType === "agent")).toHaveLength(1);
      const [row] = await db
        .select()
        .from(conversation)
        .where(eq(conversation.id, conv.id));
      expect(row).toMatchObject({
        status: "human_handling",
        handlingMode: "human",
      });
    });
  });

  describe("simulator", () => {
    it("is never allowed in production, even with the flag on", () => {
      expect(isWhatsAppSimulatorAllowed(NodeEnv.PRODUCTION, true)).toBe(false);
      expect(isWhatsAppSimulatorAllowed(NodeEnv.DEVELOPMENT, undefined)).toBe(
        false,
      );
      expect(isWhatsAppSimulatorAllowed(NodeEnv.DEVELOPMENT, true)).toBe(true);
      expect(isWhatsAppSimulatorAllowed(NodeEnv.TEST, true)).toBe(true);
    });

    it("reports availability on the admin-only connection list", async () => {
      const read = async (actor: Actor, org: string, status: number) =>
        json<{ simulatorEnabled?: boolean }>(
          call(actor, "GET", connectionsPath(org)),
          status,
        );
      setWhatsAppSimulatorEnabledForTest(false);
      expect((await read(ownerA, orgA, 200)).simulatorEnabled).toBe(false);
      setWhatsAppSimulatorEnabledForTest(true);
      expect((await read(ownerA, orgA, 200)).simulatorEnabled).toBe(true);
      // Members never see the list (or the flag).
      expect((await read(memberA, orgA, 403)).simulatorEnabled).toBeUndefined();
    });

    it("does not exist without the explicit flag", async () => {
      setWhatsAppSimulatorEnabledForTest(false);
      await json(
        call(ownerA, "POST", simulatePath(orgA), {
          connectionId: connA.id,
          from: "+966500000601",
          text: "hi",
        }),
        404,
      );
      expect(await contactsOf(orgA, "+966500000601")).toHaveLength(0);
    });

    it("runs an unsigned message through the real pipeline for admins", async () => {
      setWhatsAppSimulatorEnabledForTest(true);
      const body = {
        connectionId: connA.id,
        from: "+966500000602",
        text: "Hours?",
      };
      await json(call(memberA, "POST", simulatePath(orgA), body), 403);
      await json(call(unverifiedAdminA, "POST", simulatePath(orgA), body), 403);
      // Another workspace's admin cannot drive A's connection.
      await json(call(ownerB, "POST", simulatePath(orgB), body), 404);

      const result = await json<{
        conversationId: string;
        aiAnswered: boolean;
        reply: { content: string; deliveryStatus: string } | null;
      }>(call(ownerA, "POST", simulatePath(orgA), body), 200);
      expect(result.aiAnswered).toBe(true);
      expect(result.reply).toMatchObject({
        content: AI_TEXT,
        deliveryStatus: "pending",
      });
      const thread = await threadFor(orgA, "+966500000602");
      expect(thread.conversation.id).toBe(result.conversationId);
      expect(thread.messages[0]!.providerMessageId).toMatch(/^sim_/);
    });
  });

  describe("pure helpers", () => {
    it("masks phone numbers for logs and drops unroutable changes", () => {
      expect(maskPhone("+966500000123")).toBe("***********23");
      expect(
        parseWhatsAppPayload({
          entry: [
            { changes: [{ value: { messages: [{ from: "1", id: "x" }] } }] },
          ],
        }),
      ).toEqual([]);
      expect(parseWhatsAppPayload("garbage")).toEqual([]);
      const rlo = String.fromCharCode(0x202e);
      const bell = String.fromCharCode(7);
      expect(sanitizeInboundText(`a${rlo}b${bell}c\nd`, 100)).toBe("abc\nd");
      expect(sanitizeInboundText("x".repeat(10), 4)).toBe("xxxx");
    });
  });
});
