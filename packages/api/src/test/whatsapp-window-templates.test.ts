/**
 * Issue #66 slice 2: the 24h customer service window at the single send
 * entry point, templates (validation, tenant-scoped CRUD, send through the
 * outbox), escalation notices sent through the outbox, and opt-out/opt-in.
 * Providers are mocked at their interface; the Graph client runs against an
 * injected transport. Everything else (routes, locks, audit) runs for real
 * against Postgres, scoped to this run's workspaces.
 */
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  auditEvent,
  contact,
  conversation,
  message,
  organization,
  user,
  whatsappOptOut,
  whatsappSendJob,
  whatsappTemplate,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { requestBodyLimit } from "../modules/abuse/body-limit";
import { executeConversationEscalation } from "../modules/chat/service";
import {
  recordVisitorMessage,
  transitionConversation,
} from "../modules/escalation/handoff";
import {
  classifyGraphError,
  createGraphProvider,
} from "../modules/whatsapp/graph-provider";
import {
  applyOptKeyword,
  classifyOptKeyword,
} from "../modules/whatsapp/opt-out";
import {
  processNextWhatsAppSendJob,
  sendWhatsAppMessage,
} from "../modules/whatsapp/outbox";
import { computeMetaSignature } from "../modules/whatsapp/service";
import { createSimulatorProvider } from "../modules/whatsapp/simulator-provider";
import {
  countTemplateVariables,
  createTemplateSchema,
  renderTemplateBody,
} from "../modules/whatsapp/templates";
import { createWhatsAppWebhookRouter } from "../modules/whatsapp/webhook";
import {
  isServiceWindowOpen,
  SERVICE_WINDOW_MS,
  SERVICE_WINDOW_SAFETY_MS,
  serviceWindowClosesAt,
} from "../modules/whatsapp/window";
import { onError } from "../utils/on-error";

import type { StreamGenerationInput } from "../modules/core/contracts";
import type { IEscalationProvider } from "../modules/core/contracts/escalation-provider";

const AI_TEXT = "Happy to help.";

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
              promptTokens: 1,
              completionTokens: 1,
              durationMs: 1,
              ttftMs: 1,
            });
          }),
        textStream: (async function* () {
          yield AI_TEXT;
        })(),
        getMetrics: async () => ({
          promptTokens: 1,
          completionTokens: 1,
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
          content: "We help.",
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
const SECRET_A = `win-secret-a-${RUN_ID}`;
const userIds: string[] = [];
const orgIds: string[] = [];
let seq = 0;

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

async function signIn(label: string): Promise<Actor> {
  const email = `wa-win-${label}-${RUN_ID}@example.com`;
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

const nextSeq = () => (seq += 1);
// Longer than the other WhatsApp suites' ids, so parallel files never collide.
const phoneNumberId = () =>
  `66${RUN_DIGITS}${String(nextSeq()).padStart(4, "0")}`;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const phone = () =>
  `+9665${RUN_DIGITS.slice(-4)}${String(nextSeq()).padStart(4, "0")}`;
const inboxPath = (orgId: string, conversationId: string) =>
  `/api/organizations/${orgId}/inbox/conversations/${conversationId}`;
const templatesPath = (orgId: string, connectionId: string) =>
  `/api/organizations/${orgId}/whatsapp/connections/${connectionId}/templates`;

async function postInbound(
  phoneId: string,
  from: string,
  text: string,
  options: { id?: string; sentAt?: Date } = {},
) {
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
              metadata: { phone_number_id: phoneId },
              messages: [
                {
                  from: from.slice(1),
                  id: options.id ?? `wamid.win.${RUN_ID}.${nextSeq()}`,
                  timestamp: String(
                    Math.floor((options.sentAt ?? new Date()).getTime() / 1000),
                  ),
                  type: "text",
                  text: { body: text },
                },
              ],
            },
          },
        ],
      },
    ],
  });
  const res = await webhookApp.request(`${ORIGIN}/api/whatsapp/webhook`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-hub-signature-256": computeMetaSignature(
        Buffer.from(raw, "utf8"),
        SECRET_A,
      ),
    },
    body: raw,
  });
  while (pendingTurns.length > 0) await Promise.all(pendingTurns.splice(0));
  expect(res.status).toBe(200);
}

let owner: Actor;
let teammate: Actor;
let outsider: Actor;
let orgA: string;
let orgB: string;
let agentA: string;
let connA: { id: string; phoneNumberId: string };
let connA2: { id: string; phoneNumberId: string };
let connB: { id: string };

/**
 * A WhatsApp thread on connection A whose last customer message is
 * `inboundAgoMs` old (null: none), handled by a human.
 */
async function seedThread(
  inboundAgoMs: number | null,
  status: "human_handling" | "active" = "human_handling",
) {
  const to = phone();
  const [c] = await db
    .insert(contact)
    .values({ workspaceId: orgA, phone: to, channel: "whatsapp" })
    .returning({ id: contact.id });
  const [conv] = await db
    .insert(conversation)
    .values({
      workspaceId: orgA,
      agentId: agentA,
      contactId: c!.id,
      visitorId: `wa:${connA.id}:${c!.id}`,
      channel: "whatsapp",
      status,
      handlingMode: status === "human_handling" ? "human" : "ai",
    })
    .returning({ id: conversation.id });
  if (inboundAgoMs !== null) {
    await db.insert(message).values({
      conversationId: conv!.id,
      senderType: "visitor",
      content: "hello",
      createdAt: new Date(Date.now() - inboundAgoMs),
    });
  }
  return { conversationId: conv!.id, contactId: c!.id, phone: to };
}

async function messagesOf(conversationId: string) {
  return db
    .select()
    .from(message)
    .where(eq(message.conversationId, conversationId))
    .orderBy(message.createdAt);
}

async function jobFor(messageId: string) {
  const [row] = await db
    .select()
    .from(whatsappSendJob)
    .where(eq(whatsappSendJob.messageId, messageId));
  return row;
}

const WINDOW = SERVICE_WINDOW_MS - SERVICE_WINDOW_SAFETY_MS;

async function createTemplate(
  body: Record<string, unknown>,
  connectionId = connA.id,
) {
  return (
    await json<{ template: { id: string; variableCount: number } }>(
      call(owner, "POST", templatesPath(orgA, connectionId), {
        category: "utility",
        languageCode: "ar",
        ...body,
      }),
      201,
    )
  ).template;
}

describe("Issue #66 slice 2: service window, templates, opt-out", () => {
  beforeAll(async () => {
    [owner, teammate, outsider] = await Promise.all([
      signIn("owner"),
      signIn("teammate"),
      signIn("outsider"),
    ]);
    const org = async (who: Actor, slug: string) => {
      const { id } = await json<{ id: string }>(
        call(who, "POST", "/api/auth/organization/create", {
          name: slug,
          slug,
        }),
        200,
      );
      orgIds.push(id);
      return id;
    };
    orgA = await org(owner, `wa-win-a-${RUN_ID}`);
    orgB = await org(outsider, `wa-win-b-${RUN_ID}`);
    await auth.api.addMember({
      body: { organizationId: orgA, userId: teammate.id, role: "member" },
    });
    const agents = await db
      .insert(agent)
      .values([
        { workspaceId: orgA, name: "A", slug: "wa-win-a", status: "active" },
        { workspaceId: orgB, name: "B", slug: "wa-win-b", status: "active" },
      ])
      .returning();
    agentA = agents[0]!.id;
    const connect = async (who: Actor, orgId: string, agentId: string) =>
      (
        await json<{ connection: { id: string; phoneNumberId: string } }>(
          call(
            who,
            "POST",
            `/api/organizations/${orgId}/whatsapp/connections`,
            {
              agentId,
              phoneNumberId: phoneNumberId(),
              appSecret: SECRET_A,
              accessToken: `win-access-${RUN_ID}`,
            },
          ),
          201,
        )
      ).connection;
    connA = await connect(owner, orgA, agentA);
    connA2 = await connect(owner, orgA, agentA);
    connB = await connect(outsider, orgB, agents[1]!.id);
  }, 60_000);

  afterAll(async () => {
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  describe("window rules (pure)", () => {
    const at = Date.UTC(2026, 0, 10, 12, 0, 0);
    const inbound = new Date(at);

    it("is open just inside and closed just outside the window", () => {
      expect(isServiceWindowOpen(inbound, new Date(at + WINDOW - 1))).toBe(
        true,
      );
      expect(isServiceWindowOpen(inbound, new Date(at + WINDOW))).toBe(false);
      expect(
        isServiceWindowOpen(inbound, new Date(at + SERVICE_WINDOW_MS)),
      ).toBe(false);
      expect(isServiceWindowOpen(null, new Date(at))).toBe(false);
      expect(serviceWindowClosesAt(inbound)?.getTime()).toBe(at + WINDOW);
    });

    it("compares instants, not wall clocks (UTC-safe)", () => {
      // The same instant written with two offsets.
      const riyadh = new Date("2026-01-10T15:00:00+03:00");
      const utc = new Date("2026-01-10T12:00:00Z");
      expect(riyadh.getTime()).toBe(utc.getTime());
      expect(
        isServiceWindowOpen(riyadh, new Date(utc.getTime() + WINDOW - 1)),
      ).toBe(true);
      // Across a day boundary in UTC.
      const lateNight = new Date("2026-01-10T23:59:30Z");
      expect(
        isServiceWindowOpen(
          lateNight,
          new Date("2026-01-11T23:58:29Z"), // 23h58m59s later
        ),
      ).toBe(true);
      expect(
        isServiceWindowOpen(lateNight, new Date("2026-01-11T23:58:31Z")),
      ).toBe(false);
    });
  });

  describe("24h window at the send entry point", () => {
    it("a staff reply just inside the window is queued", async () => {
      const thread = await seedThread(WINDOW - 60_000);
      const { message: saved } = await json<{
        message: { id: string; deliveryStatus: string };
      }>(
        call(
          owner,
          "POST",
          `${inboxPath(orgA, thread.conversationId)}/messages`,
          {
            content: "Still here",
          },
        ),
        201,
      );
      expect(saved.deliveryStatus).toBe("pending");
      expect((await jobFor(saved.id))?.status).toBe("queued");
    });

    it("a staff reply just outside the window is a 409 and stores nothing", async () => {
      const thread = await seedThread(WINDOW + 60_000);
      const res = await json<{ code: string }>(
        call(
          owner,
          "POST",
          `${inboxPath(orgA, thread.conversationId)}/messages`,
          {
            content: "Too late",
          },
        ),
        409,
      );
      expect(res.code).toBe("whatsapp.outside_service_window");
      const msgs = await messagesOf(thread.conversationId);
      expect(msgs.map((m) => m.senderType)).toEqual(["visitor"]);
    });

    it("counts from Meta's timestamp: a webhook delivered late does not reopen the window", async () => {
      const thread = await seedThread(null);
      await db.insert(message).values({
        conversationId: thread.conversationId,
        senderType: "visitor",
        content: "sent yesterday, delivered now",
        metadata: {
          providerSentAt: new Date(
            Date.now() - SERVICE_WINDOW_MS - 60_000,
          ).toISOString(),
        },
      });
      const res = await json<{ code: string }>(
        call(
          owner,
          "POST",
          `${inboxPath(orgA, thread.conversationId)}/messages`,
          {
            content: "Too late",
          },
        ),
        409,
      );
      expect(res.code).toBe("whatsapp.outside_service_window");
    });

    it("the thread view reports the window and opt-out state", async () => {
      const open = await seedThread(60_000);
      const closed = await seedThread(null);
      const get = async (id: string) =>
        (
          await json<{
            conversation: {
              whatsapp: {
                connectionId: string;
                windowOpen: boolean;
                windowClosesAt: string | null;
                optedOut: boolean;
              } | null;
            };
          }>(call(teammate, "GET", inboxPath(orgA, id)), 200)
        ).conversation.whatsapp;
      expect(await get(open.conversationId)).toMatchObject({
        connectionId: connA.id,
        windowOpen: true,
        optedOut: false,
      });
      expect(await get(closed.conversationId)).toMatchObject({
        windowOpen: false,
        windowClosesAt: null,
      });
    });

    it("an AI/system message outside the window is stored failed, not queued", async () => {
      const thread = await seedThread(SERVICE_WINDOW_MS + 1000, "active");
      const result = await db.transaction(async (tx) => {
        const [m] = await tx
          .insert(message)
          .values({
            conversationId: thread.conversationId,
            senderType: "agent",
            content: "late answer",
            deliveryStatus: "pending",
          })
          .returning({ id: message.id });
        return {
          id: m!.id,
          outcome: await sendWhatsAppMessage(tx, {
            workspaceId: orgA,
            messageId: m!.id,
          }),
        };
      });
      expect(result.outcome).toEqual({
        queued: false,
        code: "outside_service_window",
      });
      expect(await jobFor(result.id)).toBeUndefined();
      const [row] = await db
        .select()
        .from(message)
        .where(eq(message.id, result.id));
      expect(row!.deliveryStatus).toBe("failed");
      expect(row!.metadata).toMatchObject({
        deliveryError: { code: "outside_service_window", source: "system" },
      });
    });

    it("the worker re-checks at send time (a job that waited past the window)", async () => {
      const thread = await seedThread(60_000);
      const id = await db.transaction(async (tx) => {
        const [m] = await tx
          .insert(message)
          .values({
            conversationId: thread.conversationId,
            senderType: "human",
            content: "queued in time",
            deliveryStatus: "pending",
          })
          .returning({ id: message.id });
        expect(
          await sendWhatsAppMessage(tx, {
            workspaceId: orgA,
            messageId: m!.id,
          }),
        ).toEqual({ queued: true });
        return m!.id;
      });
      // The customer's message ages out while the job waits.
      await db
        .update(message)
        .set({ createdAt: sql`now() - interval '25 hours'` })
        .where(
          and(
            eq(message.conversationId, thread.conversationId),
            eq(message.senderType, "visitor"),
          ),
        );
      const sim = createSimulatorProvider();
      const outcome = await processNextWhatsAppSendJob(
        { resolveProvider: () => sim },
        { workspaceId: orgA, jobId: (await jobFor(id))!.id },
      );
      expect(outcome).toMatchObject({
        result: "failed",
        code: "outside_service_window",
      });
      expect(sim.sent).toHaveLength(0);
    });

    it("a retry outside the window is refused and keeps the earlier failure", async () => {
      const thread = await seedThread(SERVICE_WINDOW_MS + 1000);
      const [m] = await db
        .insert(message)
        .values({
          conversationId: thread.conversationId,
          senderType: "human",
          content: "failed earlier",
          deliveryStatus: "failed",
          metadata: { deliveryError: { code: "provider_unavailable" } },
        })
        .returning({ id: message.id });
      const res = await json<{ code: string }>(
        call(
          owner,
          "POST",
          `${inboxPath(orgA, thread.conversationId)}/messages/${m!.id}/retry`,
          {},
        ),
        409,
      );
      expect(res.code).toBe("whatsapp.outside_service_window");
      const [row] = await db
        .select()
        .from(message)
        .where(eq(message.id, m!.id));
      expect(row!.metadata).toMatchObject({
        deliveryError: { code: "provider_unavailable" },
      });
    });

    it("Meta's outside-window send error maps to the same reason", () => {
      expect(
        classifyGraphError(400, {
          error: { code: 131047, message: "Re-engagement message" },
        }),
      ).toMatchObject({
        kind: "permanent",
        code: "outside_service_window",
        providerCode: 131047,
      });
    });
  });

  describe("templates", () => {
    it("validates names, language codes and positional variables", () => {
      expect(countTemplateVariables("Hi {{1}}, order {{2}} ({{1}})")).toEqual({
        ok: true,
        count: 2,
      });
      expect(countTemplateVariables("No variables")).toEqual({
        ok: true,
        count: 0,
      });
      expect(countTemplateVariables("Hi {{1}} {{3}}")).toMatchObject({
        ok: false,
        error: "template.variables_not_sequential",
      });
      expect(countTemplateVariables("Hi {{name}}")).toMatchObject({
        ok: false,
        error: "template.invalid_variable",
      });
      expect(countTemplateVariables("Hi {{0}}")).toMatchObject({ ok: false });
      expect(
        renderTemplateBody("مرحبا {{1}}، طلبك {{2}}", ["سارة", "A-17"]),
      ).toBe("مرحبا سارة، طلبك A-17");
      const valid = {
        name: "order_update",
        languageCode: "en_US",
        category: "utility",
        bodyText: "Hi {{1}}",
      };
      expect(createTemplateSchema.safeParse(valid).success).toBe(true);
      for (const bad of [
        { name: "Order Update" },
        { name: "order-update" },
        { languageCode: "english" },
        { languageCode: "en-US" },
        { category: "promo" },
        { bodyText: "Hi {{2}}" },
        { bodyText: "x".repeat(1025) },
      ]) {
        expect(
          createTemplateSchema.safeParse({ ...valid, ...bad }).success,
        ).toBe(false);
      }
    });

    it("admins manage templates; members read; duplicates conflict", async () => {
      const created = await createTemplate({
        name: `greet_${RUN_ID}`,
        bodyText: "Hello {{1}}",
      });
      expect(created.variableCount).toBe(1);
      await json(
        call(owner, "POST", templatesPath(orgA, connA.id), {
          name: `greet_${RUN_ID}`,
          languageCode: "ar",
          category: "utility",
          bodyText: "Hi",
        }),
        409,
      );
      // Same name in another language is a separate template.
      await createTemplate({
        name: `greet_${RUN_ID}`,
        languageCode: "en",
        bodyText: "Hi",
      });
      await json(
        call(owner, "POST", templatesPath(orgA, connA.id), {
          name: "bad",
          languageCode: "ar",
          category: "utility",
          bodyText: "Hi {{2}}",
        }),
        422,
      );
      const { templates } = await json<{ templates: Array<{ id: string }> }>(
        call(teammate, "GET", templatesPath(orgA, connA.id)),
        200,
      );
      expect(templates.map((t) => t.id)).toContain(created.id);
      await json(
        call(teammate, "POST", templatesPath(orgA, connA.id), {
          name: "member_try",
          languageCode: "ar",
          category: "utility",
          bodyText: "Hi",
        }),
        403,
      );
      const { template: updated } = await json<{
        template: { status: string; variableCount: number };
      }>(
        call(owner, "PATCH", `${templatesPath(orgA, connA.id)}/${created.id}`, {
          bodyText: "Hello {{1}}, see {{2}}",
        }),
        200,
      );
      expect(updated).toMatchObject({ status: "approved", variableCount: 2 });
      const audits = await db
        .select({ action: auditEvent.action })
        .from(auditEvent)
        .where(
          and(
            eq(auditEvent.workspaceId, orgA),
            eq(auditEvent.resourceId, created.id),
          ),
        );
      expect(audits.map((a) => a.action).sort()).toEqual([
        "whatsapp.template_created",
        "whatsapp.template_updated",
      ]);
      await json(
        call(owner, "DELETE", `${templatesPath(orgA, connA.id)}/${created.id}`),
        200,
      );
    });

    it("templates are tenant-scoped", async () => {
      const mine = await createTemplate({
        name: `scoped_${RUN_ID}`,
        bodyText: "Hi",
      });
      // Another workspace cannot read, edit or delete them.
      await json(call(outsider, "GET", templatesPath(orgA, connA.id)), 403);
      await json(call(outsider, "GET", templatesPath(orgB, connA.id)), 404);
      await json(
        call(outsider, "PATCH", `${templatesPath(orgB, connA.id)}/${mine.id}`, {
          status: "paused",
        }),
        404,
      );
      await json(
        call(outsider, "DELETE", `${templatesPath(orgB, connB.id)}/${mine.id}`),
        404,
      );
      // ...nor attach a template to a connection it does not own.
      await json(
        call(outsider, "POST", templatesPath(orgB, connA.id), {
          name: "hijack",
          languageCode: "ar",
          category: "utility",
          bodyText: "Hi",
        }),
        404,
      );
      const { templates } = await json<{
        templates: Array<{ id: string; status: string }>;
      }>(call(owner, "GET", templatesPath(orgA, connA.id)), 200);
      expect(templates.find((t) => t.id === mine.id)?.status).toBe("approved");
    });

    it("re-opens a closed window: rendered text stored, template sent through the outbox", async () => {
      const template = await createTemplate({
        name: `reopen_${RUN_ID}`,
        bodyText: "مرحبا {{1}}، موعدك {{2}}",
      });
      const thread = await seedThread(SERVICE_WINDOW_MS * 2);
      const path = `${inboxPath(orgA, thread.conversationId)}/template-messages`;
      await json(
        call(teammate, "POST", path, {
          templateId: template.id,
          parameters: ["سارة"],
        }),
        422,
      );
      await json(
        call(teammate, "POST", path, {
          templateId: template.id,
          parameters: ["سارة", "line\nbreak"],
        }),
        422,
      );
      const { message: saved } = await json<{
        message: { id: string; content: string; deliveryStatus: string };
      }>(
        call(teammate, "POST", path, {
          templateId: template.id,
          parameters: ["سارة", "الأحد"],
        }),
        201,
      );
      expect(saved).toMatchObject({
        content: "مرحبا سارة، موعدك الأحد",
        deliveryStatus: "pending",
      });
      const sim = createSimulatorProvider();
      const outcome = await processNextWhatsAppSendJob(
        { resolveProvider: () => sim },
        { workspaceId: orgA, jobId: (await jobFor(saved.id))!.id },
      );
      expect(outcome?.result).toBe("sent");
      expect(sim.sent).toHaveLength(1);
      expect(sim.sent[0]).toMatchObject({
        to: thread.phone,
        template: {
          name: `reopen_${RUN_ID}`,
          languageCode: "ar",
          parameters: ["سارة", "الأحد"],
        },
      });
      const [audit] = await db
        .select({ diff: auditEvent.diff })
        .from(auditEvent)
        .where(
          and(
            eq(auditEvent.workspaceId, orgA),
            eq(auditEvent.action, "conversation.template_send"),
            eq(auditEvent.resourceId, thread.conversationId),
          ),
        );
      expect(audit?.diff).toMatchObject({ templateId: template.id });
    });

    it("Issue #1061: a template clears the sender's alert, so the next message alerts again", async () => {
      const template = await createTemplate({
        name: `alerts_${RUN_ID}`,
        bodyText: "Hi",
      });
      const thread = await seedThread(SERVICE_WINDOW_MS * 2);
      await db
        .update(conversation)
        .set({ assignedUserId: teammate.id })
        .where(eq(conversation.id, thread.conversationId));
      const write = () =>
        recordVisitorMessage({
          workspaceId: orgA,
          conversationId: thread.conversationId,
          content: "Hello?",
        });
      const alerts = async () => {
        const { notifications } = await json<{
          notifications: Array<{ title: string; resourceRef: string | null }>;
        }>(
          call(
            teammate,
            "GET",
            `/api/organizations/${orgA}/inbox/notifications?unread=true&limit=100`,
          ),
          200,
        );
        return notifications
          .filter((row) => row.resourceRef === thread.conversationId)
          .map((row) => row.title);
      };
      const replied = "A customer wrote in a conversation you handle";
      await write();
      expect(await alerts()).toEqual([replied]);
      await json(
        call(
          teammate,
          "POST",
          `${inboxPath(orgA, thread.conversationId)}/template-messages`,
          { templateId: template.id, parameters: [] },
        ),
        201,
      );
      expect(await alerts()).toEqual([]);
      await write();
      expect(await alerts()).toEqual([replied]);
    });

    it("Issue #517: checks a template for a reply collision like a reply", async () => {
      const template = await createTemplate({
        name: `collide_${RUN_ID}`,
        bodyText: "Hi",
      });
      const thread = await seedThread(SERVICE_WINDOW_MS * 2);
      const [opened] = await messagesOf(thread.conversationId);
      const path = `${inboxPath(orgA, thread.conversationId)}/template-messages`;
      const seen = {
        templateId: template.id,
        seenThroughMessageId: opened!.id,
      };

      // Both opened the thread at the customer's message; the owner answers.
      await json(call(owner, "POST", path, seen), 201);
      const refused = await json<{ code: string }>(
        call(teammate, "POST", path, seen),
        409,
      );
      expect(refused.code).toBe("inbox.reply_collision");
      const human = async () =>
        (await messagesOf(thread.conversationId)).filter(
          (m) => m.senderType === "human",
        );
      expect(await human()).toHaveLength(1);

      // Sending anyway is the teammate's call.
      await json(
        call(teammate, "POST", path, { ...seen, acceptCollision: true }),
        201,
      );
      expect(await human()).toHaveLength(2);
    });

    it("the worker refuses a template paused after it was queued", async () => {
      const template = await createTemplate({
        name: `revoked_${RUN_ID}`,
        bodyText: "Hi",
      });
      const thread = await seedThread(null);
      const { message: saved } = await json<{ message: { id: string } }>(
        call(
          owner,
          "POST",
          `${inboxPath(orgA, thread.conversationId)}/template-messages`,
          { templateId: template.id },
        ),
        201,
      );
      await db
        .update(whatsappTemplate)
        .set({ status: "paused" })
        .where(eq(whatsappTemplate.id, template.id));
      const sim = createSimulatorProvider();
      const outcome = await processNextWhatsAppSendJob(
        { resolveProvider: () => sim },
        { workspaceId: orgA, jobId: (await jobFor(saved.id))!.id },
      );
      expect(outcome).toMatchObject({
        result: "failed",
        code: "template_unavailable",
      });
      expect(sim.sent).toHaveLength(0);
    });

    it("a STOP committed between claim and dispatch stops the template", async () => {
      const template = await createTemplate({
        name: `race_${RUN_ID}`,
        bodyText: "Hi",
      });
      const thread = await seedThread(null);
      const { message: saved } = await json<{ message: { id: string } }>(
        call(
          owner,
          "POST",
          `${inboxPath(orgA, thread.conversationId)}/template-messages`,
          { templateId: template.id },
        ),
        201,
      );
      const sim = createSimulatorProvider();
      const outcome = await processNextWhatsAppSendJob(
        {
          resolveProvider: () => sim,
          afterClaim: async () => {
            await applyOptKeyword({
              workspaceId: orgA,
              connectionId: connA.id,
              contactId: thread.contactId,
              messageId: "m",
              text: "STOP",
              eventAt: new Date(),
            });
          },
        },
        { workspaceId: orgA, jobId: (await jobFor(saved.id))!.id },
      );
      expect(outcome).toMatchObject({
        result: "failed",
        code: "contact_opted_out",
      });
      expect(sim.sent).toHaveLength(0);
    });

    it("a failed policy read before dispatch backs off instead of guessing", async () => {
      const thread = await seedThread(60_000);
      const id = await db.transaction(async (tx) => {
        const [m] = await tx
          .insert(message)
          .values({
            conversationId: thread.conversationId,
            senderType: "human",
            content: "hello",
            deliveryStatus: "pending",
          })
          .returning({ id: message.id });
        await sendWhatsAppMessage(tx, { workspaceId: orgA, messageId: m!.id });
        return m!.id;
      });
      const sim = createSimulatorProvider();
      const outcome = await processNextWhatsAppSendJob(
        {
          resolveProvider: () => sim,
          afterClaim: async () => {
            // The thread disappears mid-flight: the recheck query fails.
            vi.spyOn(db, "select").mockImplementationOnce(() => {
              throw new Error("db down");
            });
          },
        },
        { workspaceId: orgA, jobId: (await jobFor(id))!.id },
      );
      expect(outcome).toMatchObject({
        result: "retry_scheduled",
        code: "policy_check_failed",
      });
      expect(sim.sent).toHaveLength(0);
      expect((await jobFor(id))?.status).toBe("queued");
    });

    it("the worker refuses a template renamed after it was queued", async () => {
      const template = await createTemplate({
        name: `renamed_${RUN_ID}`,
        bodyText: "Hi",
      });
      const thread = await seedThread(null);
      const { message: saved } = await json<{ message: { id: string } }>(
        call(
          owner,
          "POST",
          `${inboxPath(orgA, thread.conversationId)}/template-messages`,
          { templateId: template.id },
        ),
        201,
      );
      await json(
        call(
          owner,
          "PATCH",
          `${templatesPath(orgA, connA.id)}/${template.id}`,
          {
            name: `renamed_v2_${RUN_ID}`,
          },
        ),
        200,
      );
      const sim = createSimulatorProvider();
      const outcome = await processNextWhatsAppSendJob(
        { resolveProvider: () => sim },
        { workspaceId: orgA, jobId: (await jobFor(saved.id))!.id },
      );
      expect(outcome).toMatchObject({ code: "template_unavailable" });
      expect(sim.sent).toHaveLength(0);
    });

    it("refuses unapproved templates and templates of another connection", async () => {
      const paused = await createTemplate({
        name: `paused_${RUN_ID}`,
        bodyText: "Hi",
        status: "paused",
      });
      const other = await createTemplate(
        { name: `other_${RUN_ID}`, bodyText: "Hi" },
        connA2.id,
      );
      const thread = await seedThread(null);
      const path = `${inboxPath(orgA, thread.conversationId)}/template-messages`;
      expect(
        (
          await json<{ code: string }>(
            call(owner, "POST", path, { templateId: paused.id }),
            409,
          )
        ).code,
      ).toBe("whatsapp.template_not_approved");
      await json(call(owner, "POST", path, { templateId: other.id }), 404);
    });

    it("the Graph client posts Meta's template payload", async () => {
      const bodies: string[] = [];
      const provider = createGraphProvider({
        resolveDns: async () => [{ address: "157.240.1.1", family: 4 }],
        requestImpl: async (req) => {
          bodies.push(req.body ?? "");
          return {
            status: 200,
            headers: {},
            bodyBuffer: Buffer.from(
              JSON.stringify({ messages: [{ id: "wamid.tpl.1" }] }),
            ),
          };
        },
      });
      const result = await provider.sendTemplate({
        phoneNumberId: "1234567890",
        accessToken: "tok",
        to: "+966500000001",
        name: "order_update",
        languageCode: "en_US",
        parameters: ["Alex", "TRK-1"],
        callbackData: "cb_1",
      });
      expect(result).toEqual({ ok: true, providerMessageId: "wamid.tpl.1" });
      expect(JSON.parse(bodies[0]!)).toEqual({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: "966500000001",
        type: "template",
        template: {
          name: "order_update",
          language: { code: "en_US" },
          components: [
            {
              type: "body",
              parameters: [
                { type: "text", text: "Alex" },
                { type: "text", text: "TRK-1" },
              ],
            },
          ],
        },
        biz_opaque_callback_data: "cb_1",
      });
    });
  });

  describe("escalation notices", () => {
    it("the built-in 'teammate will reply' notice is queued exactly once", async () => {
      const thread = await seedThread(60_000, "active");
      for (let i = 0; i < 2; i += 1) {
        await executeConversationEscalation({
          workspaceId: orgA,
          agentId: agentA,
          conversationId: thread.conversationId,
          reason: "user_request",
          locale: "en",
        });
      }
      const notices = (await messagesOf(thread.conversationId)).filter(
        (m) => m.senderType === "agent",
      );
      expect(notices).toHaveLength(1);
      expect(notices[0]!.deliveryStatus).toBe("pending");
      expect((await jobFor(notices[0]!.id))?.status).toBe("queued");
    });

    it("the external handoff acknowledgement is queued once, also on a concurrent duplicate", async () => {
      const thread = await seedThread(60_000, "active");
      const adapter: IEscalationProvider = {
        kind: "external",
        checkAvailability: async () => ({ available: true, onlineAgents: 1 }),
        createHandoff: async () => ({
          externalConversationId: `cw_${thread.conversationId}`,
          inboxId: "inbox_1",
          status: "assigned",
          available: true,
        }),
        sendMessage: async () => undefined,
        verifyWebhookSignature: () => true,
      };
      await Promise.all(
        [0, 1].map(() =>
          executeConversationEscalation({
            workspaceId: orgA,
            agentId: agentA,
            conversationId: thread.conversationId,
            reason: "user_request",
            chatwootAdapter: adapter,
          }),
        ),
      );
      const notices = (await messagesOf(thread.conversationId)).filter(
        (m) => m.senderType === "agent",
      );
      expect(notices).toHaveLength(1);
      expect((await jobFor(notices[0]!.id))?.status).toBe("queued");
    });
  });

  describe("opt-out", () => {
    it("classifies keywords (en/ar), whole message only", () => {
      expect(classifyOptKeyword("STOP")).toBe("opt_out");
      expect(classifyOptKeyword(" stop. ")).toBe("opt_out");
      expect(classifyOptKeyword("إلغاء")).toBe("opt_out");
      expect(classifyOptKeyword("الغاء")).toBe("opt_out");
      expect(classifyOptKeyword("إيقاف")).toBe("opt_out");
      expect(classifyOptKeyword("Start")).toBe("opt_in");
      expect(classifyOptKeyword("اشتراك")).toBe("opt_in");
      expect(classifyOptKeyword("please stop the order")).toBeNull();
      expect(classifyOptKeyword("stopwatch")).toBeNull();
      // Issue #143: إلغاء الاشتراك opts out; ابدأ opts back in, but "أبداً"
      // ("never") shares its letters and must not.
      expect(classifyOptKeyword("إلغاء  الاشتراك")).toBe("opt_out");
      expect(classifyOptKeyword("ابدأ")).toBe("opt_in");
      expect(classifyOptKeyword("إبدأ!")).toBe("opt_in");
      expect(classifyOptKeyword("أبداً")).toBeNull();
      expect(classifyOptKeyword("ابدا")).toBeNull();
    });

    it("STOP opts out (audited, no AI reply), templates are refused, START opts back in", async () => {
      const from = phone();
      const template = await createTemplate({
        name: `optout_${RUN_ID}`,
        bodyText: "Hi",
      });
      // Two minutes before the START below (Meta timestamps are in seconds).
      await postInbound(connA.phoneNumberId, from, "STOP", {
        sentAt: new Date(Date.now() - 120_000),
      });
      const [c] = await db
        .select({ id: contact.id })
        .from(contact)
        .where(and(eq(contact.workspaceId, orgA), eq(contact.phone, from)));
      const [conv] = await db
        .select({ id: conversation.id })
        .from(conversation)
        .where(eq(conversation.contactId, c!.id));
      const optOuts = () =>
        db
          .select()
          .from(whatsappOptOut)
          .where(
            and(
              eq(whatsappOptOut.connectionId, connA.id),
              eq(whatsappOptOut.contactId, c!.id),
            ),
          );
      expect(await optOuts()).toHaveLength(1);
      expect((await messagesOf(conv!.id)).map((m) => m.senderType)).toEqual([
        "visitor",
      ]);

      await transitionConversation({
        workspaceId: orgA,
        conversationId: conv!.id,
        event: "takeover",
        actor: { type: "user", id: owner.id },
      });
      const path = `${inboxPath(orgA, conv!.id)}/template-messages`;
      expect(
        (
          await json<{ code: string }>(
            call(owner, "POST", path, { templateId: template.id }),
            409,
          )
        ).code,
      ).toBe("whatsapp.contact_opted_out");
      // A free-form reply inside the window the customer opened still works.
      await json(
        call(owner, "POST", `${inboxPath(orgA, conv!.id)}/messages`, {
          content: "Done, you will not get updates.",
        }),
        201,
      );
      // Another message does not clear the opt-out...
      await postInbound(connA.phoneNumberId, from, "thanks");
      expect(await optOuts()).toHaveLength(1);
      // ...an opt-in keyword does (the record keeps the latest consent).
      await postInbound(connA.phoneNumberId, from, "START");
      expect((await optOuts()).map((r) => r.optedOut)).toEqual([false]);
      await json(call(owner, "POST", path, { templateId: template.id }), 201);

      const audits = await db
        .select({ action: auditEvent.action })
        .from(auditEvent)
        .where(
          and(
            eq(auditEvent.workspaceId, orgA),
            eq(auditEvent.resourceId, c!.id),
          ),
        );
      expect(audits.map((a) => a.action).sort()).toEqual([
        "whatsapp.contact_opted_in",
        "whatsapp.contact_opted_out",
      ]);
    });

    it("consent follows Meta's timestamps, not delivery order", async () => {
      const thread = await seedThread(60_000);
      const base = {
        workspaceId: orgA,
        connectionId: connA.id,
        contactId: thread.contactId,
        messageId: "m",
      };
      const t0 = Date.now() - 10 * 60_000;
      expect(
        await applyOptKeyword({
          ...base,
          text: "STOP",
          eventAt: new Date(t0 + 60_000),
        }),
      ).toBe("opted_out");
      // An older START delivered late changes nothing.
      expect(
        await applyOptKeyword({
          ...base,
          text: "START",
          eventAt: new Date(t0),
        }),
      ).toBeNull();
      // A repeated STOP is idempotent.
      expect(
        await applyOptKeyword({
          ...base,
          text: "stop",
          eventAt: new Date(t0 + 60_000),
        }),
      ).toBeNull();
      const [row] = await db
        .select()
        .from(whatsappOptOut)
        .where(
          and(
            eq(whatsappOptOut.connectionId, connA.id),
            eq(whatsappOptOut.contactId, thread.contactId),
          ),
        );
      expect(row?.optedOut).toBe(true);
      expect(
        await applyOptKeyword({
          ...base,
          text: "START",
          eventAt: new Date(t0 + 120_000),
        }),
      ).toBe("opted_in");
    });

    it("a first START is kept, so an older STOP delivered later loses", async () => {
      const thread = await seedThread(60_000);
      const base = {
        workspaceId: orgA,
        connectionId: connA.id,
        contactId: thread.contactId,
        messageId: "m",
      };
      const t0 = Date.now() - 10 * 60_000;
      expect(
        await applyOptKeyword({
          ...base,
          text: "START",
          eventAt: new Date(t0 + 60_000),
        }),
      ).toBeNull();
      expect(
        await applyOptKeyword({ ...base, text: "STOP", eventAt: new Date(t0) }),
      ).toBeNull();
      const [state] = await db
        .select({ optedOut: whatsappOptOut.optedOut })
        .from(whatsappOptOut)
        .where(eq(whatsappOptOut.contactId, thread.contactId));
      expect(state?.optedOut).toBe(false);
    });

    it("concurrent first keywords keep state and audit consistent", async () => {
      const thread = await seedThread(60_000);
      const base = {
        workspaceId: orgA,
        connectionId: connA.id,
        contactId: thread.contactId,
        messageId: "m",
      };
      const t0 = Date.now() - 10 * 60_000;
      // Hold the contact's consent lock so both keywords queue on it, STOP
      // first: without the lock both would read "no row" and the START
      // would skip its opt-in audit.
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      const locked = new Promise<void>((resolve) => {
        void db.transaction(async (tx) => {
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtext(${`wa-consent:${connA.id}:${thread.contactId}`}))`,
          );
          resolve();
          await held;
        });
      });
      await locked;
      const stop = applyOptKeyword({
        ...base,
        text: "STOP",
        eventAt: new Date(t0),
      });
      await pause(150);
      const start = applyOptKeyword({
        ...base,
        text: "START",
        eventAt: new Date(t0 + 60_000),
      });
      await pause(150);
      release();
      await Promise.all([stop, start]);
      const [state] = await db
        .select({ optedOut: whatsappOptOut.optedOut })
        .from(whatsappOptOut)
        .where(eq(whatsappOptOut.contactId, thread.contactId));
      expect(state?.optedOut).toBe(false);
      const actions = (
        await db
          .select({ action: auditEvent.action })
          .from(auditEvent)
          .where(
            and(
              eq(auditEvent.workspaceId, orgA),
              eq(auditEvent.resourceId, thread.contactId),
            ),
          )
      )
        .map((a) => a.action)
        .sort();
      expect(actions).toEqual([
        "whatsapp.contact_opted_in",
        "whatsapp.contact_opted_out",
      ]);
    });

    it("on a same-second tie the opt-out wins in either delivery order", async () => {
      const at = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
      for (const order of [
        ["STOP", "START"],
        ["START", "STOP"],
      ]) {
        const thread = await seedThread(60_000);
        const base = {
          workspaceId: orgA,
          connectionId: connA.id,
          contactId: thread.contactId,
          messageId: "m",
          eventAt: at,
        };
        // Delivered, then both redelivered.
        for (const text of [...order, ...order]) {
          await applyOptKeyword({ ...base, text });
        }
        const [state] = await db
          .select({ optedOut: whatsappOptOut.optedOut })
          .from(whatsappOptOut)
          .where(eq(whatsappOptOut.contactId, thread.contactId));
        expect(state?.optedOut).toBe(true);
        const transitions = await db
          .select({ action: auditEvent.action })
          .from(auditEvent)
          .where(
            and(
              eq(auditEvent.workspaceId, orgA),
              eq(auditEvent.resourceId, thread.contactId),
            ),
          );
        expect(transitions.map((a) => a.action)).toEqual([
          "whatsapp.contact_opted_out",
        ]);
      }
    });

    it("a STOP whose consent write was lost is applied on Meta's redelivery", async () => {
      const from = phone();
      const id = `wamid.win.redeliver.${RUN_ID}`;
      await postInbound(connA.phoneNumberId, from, "STOP", { id });
      const [c] = await db
        .select({ id: contact.id })
        .from(contact)
        .where(and(eq(contact.workspaceId, orgA), eq(contact.phone, from)));
      const scope = and(
        eq(whatsappOptOut.connectionId, connA.id),
        eq(whatsappOptOut.contactId, c!.id),
      );
      // Simulate the consent transaction failing after the message stored.
      await db.delete(whatsappOptOut).where(scope);
      await postInbound(connA.phoneNumberId, from, "STOP", { id });
      const rows = await db.select().from(whatsappOptOut).where(scope);
      expect(rows.map((r) => r.optedOut)).toEqual([true]);
    });

    describe("consent time is fixed when a message is first stored", () => {
      /** Delivers one text message; `sentAt: null` omits Meta's timestamp. */
      const deliver = async (
        from: string,
        id: string,
        text: string,
        sentAt: Date | null,
      ) => {
        const body = JSON.stringify({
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
                        id,
                        ...(sentAt
                          ? {
                              timestamp: String(
                                Math.floor(sentAt.getTime() / 1000),
                              ),
                            }
                          : {}),
                        type: "text",
                        text: { body: text },
                      },
                    ],
                  },
                },
              ],
            },
          ],
        });
        const res = await webhookApp.request(`${ORIGIN}/api/whatsapp/webhook`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": computeMetaSignature(
              Buffer.from(body, "utf8"),
              SECRET_A,
            ),
          },
          body,
        });
        while (pendingTurns.length > 0) {
          await Promise.all(pendingTurns.splice(0));
        }
        expect(res.status).toBe(200);
      };
      const optedOutState = async (from: string) => {
        const [c] = await db
          .select({ id: contact.id })
          .from(contact)
          .where(and(eq(contact.workspaceId, orgA), eq(contact.phone, from)));
        const [state] = await db
          .select({ optedOut: whatsappOptOut.optedOut })
          .from(whatsappOptOut)
          .where(
            and(
              eq(whatsappOptOut.connectionId, connA.id),
              eq(whatsappOptOut.contactId, c!.id),
            ),
          );
        return state?.optedOut;
      };

      it("START (timestamped), STOP, then START replayed without its timestamp: still opted out", async () => {
        const from = phone();
        const base = new Date(Date.now() - 10 * 60_000);
        const startId = `wamid.win.c1.start.${RUN_ID}`;
        await deliver(from, startId, "START", base);
        await deliver(
          from,
          `wamid.win.c1.stop.${RUN_ID}`,
          "STOP",
          new Date(base.getTime() + 60_000),
        );
        await deliver(from, startId, "START", null);
        expect(await optedOutState(from)).toBe(true);
      });

      it("STOP (timestamped), START, then STOP replayed without its timestamp: still opted in", async () => {
        const from = phone();
        const base = new Date(Date.now() - 10 * 60_000);
        const stopId = `wamid.win.c2.stop.${RUN_ID}`;
        await deliver(from, stopId, "STOP", base);
        await deliver(
          from,
          `wamid.win.c2.start.${RUN_ID}`,
          "START",
          new Date(base.getTime() + 60_000),
        );
        // Also when the STOP's consent write is re-applied on the replay.
        await deliver(from, stopId, "STOP", null);
        expect(await optedOutState(from)).toBe(false);
      });

      it("no timestamp on any delivery: the stored receipt time orders them", async () => {
        const from = phone();
        const startId = `wamid.win.c3.start.${RUN_ID}`;
        await deliver(from, startId, "START", null);
        await pause(1100);
        await deliver(from, `wamid.win.c3.stop.${RUN_ID}`, "STOP", null);
        await deliver(from, startId, "START", null);
        expect(await optedOutState(from)).toBe(true);
      });
    });

    it("an opt-out is per connection", async () => {
      const thread = await seedThread(60_000);
      await db.insert(whatsappOptOut).values({
        workspaceId: orgA,
        connectionId: connA2.id,
        contactId: thread.contactId,
        eventAt: new Date(),
      });
      const { conversation: conv } = await json<{
        conversation: { whatsapp: { optedOut: boolean } };
      }>(call(owner, "GET", inboxPath(orgA, thread.conversationId)), 200);
      expect(conv.whatsapp.optedOut).toBe(false);
    });
  });
});
