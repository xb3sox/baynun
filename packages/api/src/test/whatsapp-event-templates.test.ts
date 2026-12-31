/**
 * Issue #532: WhatsApp templates sent on their own on store and booking
 * events. The owner maps an event to a template with its variables (and
 * switches it on or off); a signed Shopify `orders/create` or
 * `orders/fulfilled` webhook, or a new appointment request, then queues the
 * template through the outbox. Opted-out and never-opted-in customers are
 * skipped, every event is logged once, and a repeated event sends nothing.
 * Webhook bodies come from fixtures; the only provider is the simulator.
 */
import { Hono } from "hono";
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  auditEvent,
  channelConnection,
  contact,
  conversation,
  message,
  organization,
  shopifyConnection,
  user,
  whatsappEventEnum,
  whatsappEventSend,
  whatsappOptOut,
  whatsappSendJob,
  whatsappTemplate,
  workspaceSecret,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { WHATSAPP_EVENTS } from "@workspace/shared/constants";
import { generateId } from "@workspace/shared/utils";

import { appRouter } from "../index";
import { createAppointmentFromDirective } from "../modules/appointments/service";
import ordersCreate from "../modules/integrations/shopify/fixtures/orders-create.json";
import ordersFulfilled from "../modules/integrations/shopify/fixtures/orders-fulfilled.json";
import { ensureShopifyOrderWebhooks } from "../modules/integrations/shopify/router";
import {
  SHOPIFY_ACCESS_TOKEN_SECRET,
  SHOPIFY_SHOP_DOMAIN_SECRET,
} from "../modules/integrations/shopify/service";
import {
  createShopifyWebhookRouter,
  dbShopifyCredentialStore,
} from "../modules/integrations/shopify/webhooks";
import { encryptWorkspaceSecret } from "../modules/tools/secrets-vault";
import { processNextWhatsAppSendJob } from "../modules/whatsapp/outbox";
import { createSimulatorProvider } from "../modules/whatsapp/simulator-provider";
import { onError } from "../utils/on-error";

import type {
  SafeHttpDeps,
  SafeHttpRequestDispatchInput,
} from "../modules/core/safe-http";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const RUN_DIGITS = `${Date.now()}`.slice(-6);
const APP_SECRET = `i532-shopify-secret-${RUN_ID}`;
const SHOP_A = `i532-a-${RUN_ID}.myshopify.com`;
const SHOP_B = `i532-b-${RUN_ID}.myshopify.com`;
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

const webhookApp = new Hono<{ Variables: { locale: string } }>()
  .route(
    "/webhooks",
    createShopifyWebhookRouter({
      getClientSecret: () => APP_SECRET,
      store: dbShopifyCredentialStore,
    }),
  )
  .onError(onError);

async function signIn(label: string): Promise<Actor> {
  const email = `i532-${label}-${RUN_ID}@example.com`;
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

let seq = 0;
const nextSeq = () => (seq += 1);
const phone = () => `+9665${RUN_DIGITS}${String(nextSeq()).padStart(3, "0")}`;

let owner: Actor;
let teammate: Actor;
let outsider: Actor;
let orgA = "";
let orgB = "";
let agentA = "";
let agentB = "";
let connA = "";
let connB = "";

async function connection(workspaceId: string, agentId: string) {
  const [row] = await db
    .insert(channelConnection)
    .values({
      workspaceId,
      agentId,
      phoneNumberId: `i532${RUN_DIGITS}${String(nextSeq()).padStart(4, "0")}`,
      status: "connected",
      sandbox: true,
    })
    .returning({ id: channelConnection.id });
  return row!.id;
}

async function template(
  workspaceId: string,
  connectionId: string,
  values: Partial<typeof whatsappTemplate.$inferInsert> & {
    name: string;
    bodyText: string;
    variableCount: number;
  },
) {
  const [row] = await db
    .insert(whatsappTemplate)
    .values({
      workspaceId,
      connectionId,
      languageCode: "en",
      category: "utility",
      status: "approved",
      ...values,
    })
    .returning({ id: whatsappTemplate.id });
  return row!.id;
}

/** A customer who wrote to `connectionId` (their opt-in) two days ago. */
async function customer(
  workspaceId: string,
  agentId: string,
  connectionId: string,
  options: { name?: string; to?: string } = {},
) {
  const to = options.to ?? phone();
  const [c] = await db
    .insert(contact)
    .values({
      workspaceId,
      phone: to,
      name: options.name ?? null,
      channel: "whatsapp",
    })
    .returning({ id: contact.id });
  const [conv] = await db
    .insert(conversation)
    .values({
      workspaceId,
      agentId,
      contactId: c!.id,
      visitorId: `wa:${connectionId}:${c!.id}`,
      channel: "whatsapp",
    })
    .returning({ id: conversation.id });
  await db.insert(message).values({
    conversationId: conv!.id,
    senderType: "visitor",
    content: "hello",
    createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
  });
  return { contactId: c!.id, conversationId: conv!.id, phone: to };
}

const eventTemplatePath = (org: string, conn: string, event = "") =>
  `/api/organizations/${org}/whatsapp/connections/${conn}/event-templates${event ? `/${event}` : ""}`;

function mapEvent(
  org: string,
  conn: string,
  event: string,
  body: { templateId: string; variables: string[]; enabled?: boolean },
  who: Actor = owner,
) {
  return call(who, "PUT", eventTemplatePath(org, conn, event), body);
}

function signed(body: string) {
  return createHmac("sha256", APP_SECRET).update(body, "utf8").digest("base64");
}

type OrderFixture = typeof ordersCreate | typeof ordersFulfilled;

function postOrder(
  topic: "orders/create" | "orders/fulfilled",
  shop: string,
  order: OrderFixture,
  hmac?: string,
) {
  return postWebhook(topic, shop, order, hmac);
}

function postWebhook(
  topic: string,
  shop: string,
  payload: unknown,
  hmac?: string,
) {
  const body = JSON.stringify(payload);
  return webhookApp.request("/webhooks", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-shopify-topic": topic,
      "x-shopify-shop-domain": shop,
      "x-shopify-hmac-sha256": hmac ?? signed(body),
    },
    body,
  });
}

/** The fixture as a distinct order of the customer at `to`. */
function order<T extends OrderFixture>(
  fixture: T,
  to: string | null,
  extra: Partial<T> = {},
): T {
  const id = 5_500_000_000_000 + nextSeq();
  return {
    ...fixture,
    id,
    admin_graphql_api_id: `gid://shopify/Order/${id}`,
    name: `#${1000 + nextSeq()}`,
    customer: { ...fixture.customer, phone: to },
    shipping_address: { ...fixture.shipping_address, phone: null },
    ...extra,
  };
}

async function sendsOf(workspaceId: string) {
  return db
    .select()
    .from(whatsappEventSend)
    .where(eq(whatsappEventSend.workspaceId, workspaceId))
    .orderBy(whatsappEventSend.createdAt);
}

async function sendFor(workspaceId: string, eventKey: string) {
  const [row] = await db
    .select()
    .from(whatsappEventSend)
    .where(
      and(
        eq(whatsappEventSend.workspaceId, workspaceId),
        eq(whatsappEventSend.eventKey, eventKey),
      ),
    );
  return row;
}

async function outbound(conversationId: string) {
  return db
    .select()
    .from(message)
    .where(
      and(
        eq(message.conversationId, conversationId),
        eq(message.senderType, "agent"),
      ),
    )
    .orderBy(message.createdAt);
}

const orderKey = (shop: string, topic: string, id: number) =>
  `shopify:${shop}:${topic}:${id}`;

/** An order notice already sent in the conversation. */
async function notice(conversationId: string) {
  const [row] = await db
    .insert(message)
    .values({
      conversationId,
      senderType: "agent",
      content: "Hi Sara, thanks for order #1 (149.00 SAR).",
      deliveryStatus: "sent",
    })
    .returning({ id: message.id });
  return row!.id;
}

async function auditOf(workspaceId: string, action: string) {
  return db
    .select({ diff: auditEvent.diff, actorType: auditEvent.actorType })
    .from(auditEvent)
    .where(
      and(
        eq(auditEvent.workspaceId, workspaceId),
        eq(auditEvent.action, action),
      ),
    )
    .orderBy(auditEvent.createdAt);
}

/** A fake Shopify Admin API answering every request with `status`. */
function fakeShopify(
  status: number | Error,
  body: unknown = {},
): { safeHttpDeps: SafeHttpDeps; calls: SafeHttpRequestDispatchInput[] } {
  const calls: SafeHttpRequestDispatchInput[] = [];
  return {
    calls,
    safeHttpDeps: {
      resolveDns: async () => [{ address: "23.227.38.65", family: 4 }],
      requestImpl: async (input) => {
        calls.push(input);
        if (status instanceof Error) throw status;
        return {
          status,
          headers: { "content-type": "application/json" },
          bodyBuffer: Buffer.from(JSON.stringify(body)),
        };
      },
    },
  };
}

beforeAll(async () => {
  [owner, teammate, outsider] = await Promise.all([
    signIn("owner"),
    signIn("teammate"),
    signIn("outsider"),
  ]);
  const org = async (who: Actor, slug: string) => {
    const { id } = await json<{ id: string }>(
      call(who, "POST", "/api/auth/organization/create", { name: slug, slug }),
      200,
    );
    orgIds.push(id);
    return id;
  };
  orgA = await org(owner, `i532-a-${RUN_ID}`);
  orgB = await org(outsider, `i532-b-${RUN_ID}`);
  await auth.api.addMember({
    body: { organizationId: orgA, userId: teammate.id, role: "member" },
  });
  const agents = await db
    .insert(agent)
    .values([
      { workspaceId: orgA, name: "A", slug: "i532-a", status: "active" },
      { workspaceId: orgB, name: "B", slug: "i532-b", status: "active" },
    ])
    .returning();
  agentA = agents[0]!.id;
  agentB = agents[1]!.id;
  connA = await connection(orgA, agentA);
  connB = await connection(orgB, agentB);
  // Workspace A is connected to shop A, workspace B to shop B.
  await db.insert(workspaceSecret).values([
    {
      workspaceId: orgA,
      name: SHOPIFY_SHOP_DOMAIN_SECRET,
      encryptedValue: encryptWorkspaceSecret(
        orgA,
        SHOPIFY_SHOP_DOMAIN_SECRET,
        SHOP_A,
      ),
    },
    {
      workspaceId: orgB,
      name: SHOPIFY_SHOP_DOMAIN_SECRET,
      encryptedValue: encryptWorkspaceSecret(
        orgB,
        SHOPIFY_SHOP_DOMAIN_SECRET,
        SHOP_B,
      ),
    },
  ]);
  // Webhooks are routed by the shop's owner row (#577).
  await db.insert(shopifyConnection).values([
    { workspaceId: orgA, shop: SHOP_A },
    { workspaceId: orgB, shop: SHOP_B },
  ]);
}, 60_000);

afterAll(async () => {
  if (orgIds.length) {
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
});

describe("Issue #532: event templates", () => {
  it("the shared event list matches the database enum", () => {
    expect([...WHATSAPP_EVENTS]).toEqual(whatsappEventEnum.enumValues);
  });

  describe("owner mapping", () => {
    it("maps an event to a template with its variables, toggles and removes it", async () => {
      const conn = await connection(orgA, agentA);
      const tpl = await template(orgA, conn, {
        name: "order_received",
        bodyText: "Hi {{1}}, we got order {{2}}.",
        variableCount: 2,
      });
      const saved = await json<{
        eventTemplate: {
          event: string;
          templateId: string;
          variables: string[];
          enabled: boolean;
        };
      }>(
        mapEvent(orgA, conn, "order_created", {
          templateId: tpl,
          variables: ["customer_name", "order_number"],
        }),
        200,
      );
      expect(saved.eventTemplate).toMatchObject({
        event: "order_created",
        templateId: tpl,
        variables: ["customer_name", "order_number"],
        enabled: true,
      });

      await json(
        mapEvent(orgA, conn, "order_created", {
          templateId: tpl,
          variables: ["customer_name", "order_number"],
          enabled: false,
        }),
        200,
      );
      const list = await json<{
        eventTemplates: { event: string; enabled: boolean }[];
      }>(call(owner, "GET", eventTemplatePath(orgA, conn)), 200);
      expect(list.eventTemplates).toEqual([
        expect.objectContaining({ event: "order_created", enabled: false }),
      ]);

      await json(
        call(owner, "DELETE", eventTemplatePath(orgA, conn, "order_created")),
        200,
      );
      const after = await json<{ eventTemplates: unknown[] }>(
        call(owner, "GET", eventTemplatePath(orgA, conn)),
        200,
      );
      expect(after.eventTemplates).toEqual([]);
    });

    it("refuses an unknown event, a value the event does not have, and a count that does not fit the template", async () => {
      const conn = await connection(orgA, agentA);
      const tpl = await template(orgA, conn, {
        name: "order_shipped",
        bodyText: "Order {{1}} shipped: {{2}}",
        variableCount: 2,
      });
      await json(
        mapEvent(orgA, conn, "order_refunded", {
          templateId: tpl,
          variables: [],
        }),
        404,
      );
      const wrongValue = await json<{ code: string }>(
        mapEvent(orgA, conn, "order_created", {
          templateId: tpl,
          variables: ["order_number", "tracking_url"],
        }),
        400,
      );
      expect(wrongValue.code).toBe("whatsapp.event_variable_invalid");
      const wrongCount = await json<{ code: string }>(
        mapEvent(orgA, conn, "order_fulfilled", {
          templateId: tpl,
          variables: ["order_number"],
        }),
        400,
      );
      expect(wrongCount.code).toBe("whatsapp.event_variables_count");
    });

    it("is tenant-scoped: another workspace's template or connection is not found; members cannot map", async () => {
      const tplB = await template(orgB, connB, {
        name: "b_order",
        bodyText: "B order",
        variableCount: 0,
      });
      // A's connection with B's template.
      await json(
        mapEvent(orgA, connA, "order_created", {
          templateId: tplB,
          variables: [],
        }),
        404,
      );
      // B's connection through A's path.
      await json(
        mapEvent(orgA, connB, "order_created", {
          templateId: tplB,
          variables: [],
        }),
        404,
      );
      await json(
        mapEvent(
          orgA,
          connA,
          "order_created",
          { templateId: tplB, variables: [] },
          teammate,
        ),
        403,
      );
      await json(
        mapEvent(
          orgA,
          connA,
          "order_created",
          { templateId: tplB, variables: [] },
          outsider,
        ),
        403,
      );
      const rowsB = await db
        .select()
        .from(whatsappTemplate)
        .where(eq(whatsappTemplate.id, tplB));
      expect(rowsB).toHaveLength(1);
    });
  });

  describe("Shopify order events", () => {
    let tplCreatedEn = "";

    beforeAll(async () => {
      tplCreatedEn = await template(orgA, connA, {
        name: "order_created_notice",
        bodyText: "Hi {{1}}, thanks for order {{2}} ({{3}}).",
        variableCount: 3,
      });
      // The Arabic language of the same Meta template.
      await template(orgA, connA, {
        name: "order_created_notice",
        languageCode: "ar",
        bodyText: "أهلا {{1}}، استلمنا طلبك {{2}} ({{3}}).",
        variableCount: 3,
      });
      await json(
        mapEvent(orgA, connA, "order_created", {
          templateId: tplCreatedEn,
          variables: ["customer_name", "order_number", "order_total"],
        }),
        200,
      );
      const tplShipped = await template(orgA, connA, {
        name: "order_shipped_notice",
        bodyText: "Order {{1}} is on its way: {{2}}",
        variableCount: 2,
      });
      await json(
        mapEvent(orgA, connA, "order_fulfilled", {
          templateId: tplShipped,
          variables: ["order_number", "tracking_url"],
        }),
        200,
      );
      // Workspace B maps the same events on its own number.
      const tplB = await template(orgB, connB, {
        name: "b_order_created",
        bodyText: "B: {{1}}",
        variableCount: 1,
      });
      await json(
        mapEvent(
          orgB,
          connB,
          "order_created",
          { templateId: tplB, variables: ["order_number"] },
          outsider,
        ),
        200,
      );
    });

    it("orders/create queues the mapped template through the outbox, once", async () => {
      const c = await customer(orgA, agentA, connA, { name: "Sara" });
      const o = order(ordersCreate, c.phone);
      expect((await postOrder("orders/create", SHOP_A, o)).status).toBe(200);

      const [sent] = await outbound(c.conversationId);
      expect(sent?.deliveryStatus).toBe("pending");
      expect(sent?.content).toBe(
        `Hi Sara, thanks for order ${o.name} (149.00 SAR).`,
      );
      expect(sent?.metadata).toMatchObject({
        whatsappTemplate: {
          templateId: tplCreatedEn,
          name: "order_created_notice",
          languageCode: "en",
          category: "utility",
          parameters: ["Sara", o.name, "149.00 SAR"],
        },
        whatsappEvent: { event: "order_created" },
      });
      const jobs = await db
        .select()
        .from(whatsappSendJob)
        .where(eq(whatsappSendJob.messageId, sent!.id));
      expect(jobs).toHaveLength(1);
      const key = orderKey(SHOP_A, "orders/create", o.id);
      expect(await sendFor(orgA, key)).toMatchObject({
        event: "order_created",
        status: "queued",
        reason: null,
        connectionId: connA,
        contactId: c.contactId,
        messageId: sent!.id,
      });

      // Shopify redelivers the same event: nothing new is sent or logged.
      expect((await postOrder("orders/create", SHOP_A, o)).status).toBe(200);
      expect(await outbound(c.conversationId)).toHaveLength(1);
      const keyed = (await sendsOf(orgA)).filter((r) => r.eventKey === key);
      expect(keyed).toHaveLength(1);

      // The simulator sends it as a template outside the 24h window.
      const sim = createSimulatorProvider();
      const outcome = await processNextWhatsAppSendJob(
        { resolveProvider: () => sim },
        { workspaceId: orgA, jobId: jobs[0]!.id },
      );
      expect(outcome).toMatchObject({ result: "sent" });
      expect(sim.sent).toEqual([
        expect.objectContaining({
          to: c.phone,
          template: {
            name: "order_created_notice",
            languageCode: "en",
            parameters: ["Sara", o.name, "149.00 SAR"],
          },
        }),
      ]);
    });

    it("prefers the customer's language", async () => {
      const c = await customer(orgA, agentA, connA);
      const o = order(ordersCreate, c.phone, { customer_locale: "ar-SA" });
      expect((await postOrder("orders/create", SHOP_A, o)).status).toBe(200);
      const [sent] = await outbound(c.conversationId);
      expect(sent?.content).toBe(
        `أهلا Sara، استلمنا طلبك ${o.name} (149.00 SAR).`,
      );
      expect(sent?.metadata).toMatchObject({
        whatsappTemplate: { languageCode: "ar" },
      });
    });

    it("an address phone (maybe a gift's recipient) never gets the buyer's total or order link", async () => {
      const recipient = await customer(orgA, agentA, connA, { name: "Huda" });
      // The buyer (Sara) checked out with an email only; the order ships to
      // Huda, whose phone is on the shipping address.
      const giftAddress = <A extends object>(address: A) => ({
        ...address,
        first_name: "Huda",
        phone: recipient.phone.replace(/^(\+\d{3})(\d{2})/, "$1 $2 "),
      });

      // The new-order template needs the total: skipped, nothing sent.
      const created = order(ordersCreate, null, {
        shipping_address: giftAddress(ordersCreate.shipping_address),
      });
      expect((await postOrder("orders/create", SHOP_A, created)).status).toBe(
        200,
      );
      expect(
        await sendFor(orgA, orderKey(SHOP_A, "orders/create", created.id)),
      ).toMatchObject({
        status: "skipped",
        reason: "missing_value",
        contactId: recipient.contactId,
        messageId: null,
      });
      expect(await outbound(recipient.conversationId)).toEqual([]);

      // The shipped template needs the number and tracking only: sent.
      const shipped = order(ordersFulfilled, null, {
        shipping_address: giftAddress(ordersFulfilled.shipping_address),
      });
      await postOrder("orders/fulfilled", SHOP_A, shipped);
      const [sent] = await outbound(recipient.conversationId);
      expect(sent?.content).toBe(
        `Order ${shipped.name} is on its way: https://track.example.com/SMSA123456`,
      );
      expect(sent?.content).not.toContain("Sara");
    });

    it("mapping an order event checks the store sends it, and says when it cannot", async () => {
      const body = {
        templateId: tplCreatedEn,
        variables: ["customer_name", "order_number", "order_total"],
      };
      // Workspace A's store has no access token here: not connected.
      const saved = await json<{ storeEvents: string | null }>(
        mapEvent(orgA, connA, "order_created", body),
        200,
      );
      expect(saved.storeEvents).toBe("not_connected");
      // Switched off: nothing to check.
      const off = await json<{ storeEvents: string | null }>(
        mapEvent(orgA, connA, "order_created", { ...body, enabled: false }),
        200,
      );
      expect(off.storeEvents).toBeNull();
      await json(mapEvent(orgA, connA, "order_created", body), 200);
    });

    it("subscribes a connected store's order topic idempotently, and reports a refusal", async () => {
      await db.insert(workspaceSecret).values({
        workspaceId: orgB,
        name: SHOPIFY_ACCESS_TOKEN_SECRET,
        encryptedValue: encryptWorkspaceSecret(
          orgB,
          SHOPIFY_ACCESS_TOKEN_SECRET,
          "shpat_b",
        ),
      });
      try {
        const baseUrl = "https://app.example.com";
        const created = fakeShopify(201, { webhook: { id: 1 } });
        await expect(
          ensureShopifyOrderWebhooks(orgB, ["orders/create"], {
            baseUrl,
            safeHttpDeps: created.safeHttpDeps,
          }),
        ).resolves.toBe("subscribed");
        expect(created.calls).toHaveLength(1);
        expect(created.calls[0]?.url.toString()).toBe(
          `https://${SHOP_B}/admin/api/2025-07/webhooks.json`,
        );
        expect(created.calls[0]?.headers["x-shopify-access-token"]).toBe(
          "shpat_b",
        );
        expect(JSON.parse(created.calls[0]?.body ?? "{}")).toEqual({
          webhook: {
            topic: "orders/create",
            address: `${baseUrl}/api/integrations/shopify/webhooks`,
            format: "json",
          },
        });

        const existing = fakeShopify(422, {
          errors: { address: ["for this topic has already been taken"] },
        });
        await expect(
          ensureShopifyOrderWebhooks(orgB, ["orders/fulfilled"], {
            baseUrl,
            safeHttpDeps: existing.safeHttpDeps,
          }),
        ).resolves.toBe("subscribed");

        for (const refusal of [
          fakeShopify(403, { errors: "protected customer data" }),
          fakeShopify(new Error("connect ETIMEDOUT")),
        ]) {
          await expect(
            ensureShopifyOrderWebhooks(orgB, ["orders/create"], {
              baseUrl,
              safeHttpDeps: refusal.safeHttpDeps,
            }),
          ).resolves.toBe("failed");
        }

        // No token stored: Shopify is never called.
        const unused = fakeShopify(201);
        await expect(
          ensureShopifyOrderWebhooks(orgA, ["orders/create"], {
            baseUrl,
            safeHttpDeps: unused.safeHttpDeps,
          }),
        ).resolves.toBe("not_connected");
        expect(unused.calls).toEqual([]);
      } finally {
        await db
          .delete(workspaceSecret)
          .where(
            and(
              eq(workspaceSecret.workspaceId, orgB),
              eq(workspaceSecret.name, SHOPIFY_ACCESS_TOKEN_SECRET),
            ),
          );
      }
    });

    it("orders/fulfilled fills the tracking link", async () => {
      const c = await customer(orgA, agentA, connA);
      const o = order(ordersFulfilled, c.phone);
      expect((await postOrder("orders/fulfilled", SHOP_A, o)).status).toBe(200);
      const [sent] = await outbound(c.conversationId);
      expect(sent?.content).toBe(
        `Order ${o.name} is on its way: https://track.example.com/SMSA123456`,
      );
      expect(
        await sendFor(orgA, orderKey(SHOP_A, "orders/fulfilled", o.id)),
      ).toMatchObject({ status: "queued", event: "order_fulfilled" });
    });

    it("skips an opted-out customer, one who never wrote, and an order without a phone", async () => {
      const optedOut = await customer(orgA, agentA, connA);
      await db.insert(whatsappOptOut).values({
        workspaceId: orgA,
        connectionId: connA,
        contactId: optedOut.contactId,
        optedOut: true,
        eventAt: new Date(),
        keyword: "stop",
      });
      const o1 = order(ordersCreate, optedOut.phone);
      const stranger = order(ordersCreate, phone());
      const noPhone = order(ordersCreate, null);
      for (const o of [o1, stranger, noPhone]) {
        expect((await postOrder("orders/create", SHOP_A, o)).status).toBe(200);
      }
      expect(await outbound(optedOut.conversationId)).toEqual([]);
      expect(
        await sendFor(orgA, orderKey(SHOP_A, "orders/create", o1.id)),
      ).toMatchObject({
        status: "skipped",
        reason: "opted_out",
        contactId: optedOut.contactId,
        messageId: null,
      });
      expect(
        await sendFor(orgA, orderKey(SHOP_A, "orders/create", stranger.id)),
      ).toMatchObject({ status: "skipped", reason: "no_opt_in" });
      expect(
        await sendFor(orgA, orderKey(SHOP_A, "orders/create", noPhone.id)),
      ).toMatchObject({ status: "skipped", reason: "no_phone" });
    });

    it("a customer who only got a campaign message has not opted in (#531)", async () => {
      // A campaign opens a closed thread holding only our message.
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
          visitorId: `wa:${connA}:${c!.id}`,
          channel: "whatsapp",
          status: "closed",
        })
        .returning({ id: conversation.id });
      await db.insert(message).values({
        conversationId: conv!.id,
        senderType: "human",
        content: "Spring sale: 10% off",
        deliveryStatus: "delivered",
        metadata: { campaignId: generateId() },
      });
      const o = order(ordersCreate, to);
      expect((await postOrder("orders/create", SHOP_A, o)).status).toBe(200);
      expect(await outbound(conv!.id)).toEqual([]);
      expect(
        await sendFor(orgA, orderKey(SHOP_A, "orders/create", o.id)),
      ).toMatchObject({ status: "skipped", reason: "no_opt_in" });
    });

    it("skips a template that is not approved and does nothing while the event is switched off", async () => {
      const conn = await connection(orgA, agentA);
      const c = await customer(orgA, agentA, conn);
      // A second number of workspace A; the customer only wrote to it.
      const pending = await template(orgA, conn, {
        name: "order_shipped_pending",
        bodyText: "Shipped {{1}}",
        variableCount: 1,
        status: "pending",
      });
      await json(
        mapEvent(orgA, conn, "order_fulfilled", {
          templateId: pending,
          variables: ["order_number"],
        }),
        200,
      );
      const o = order(ordersFulfilled, c.phone);
      await postOrder("orders/fulfilled", SHOP_A, o);
      expect(
        await sendFor(orgA, orderKey(SHOP_A, "orders/fulfilled", o.id)),
      ).toMatchObject({ status: "skipped", reason: "template_not_approved" });

      // Off on both numbers: nothing is sent or logged.
      await json(
        mapEvent(orgA, conn, "order_fulfilled", {
          templateId: pending,
          variables: ["order_number"],
          enabled: false,
        }),
        200,
      );
      const [shipped] = await db
        .select({ templateId: whatsappTemplate.id })
        .from(whatsappTemplate)
        .where(
          and(
            eq(whatsappTemplate.connectionId, connA),
            eq(whatsappTemplate.name, "order_shipped_notice"),
          ),
        );
      await json(
        mapEvent(orgA, connA, "order_fulfilled", {
          templateId: shipped!.templateId,
          variables: ["order_number", "tracking_url"],
          enabled: false,
        }),
        200,
      );
      const later = order(ordersFulfilled, c.phone);
      await postOrder("orders/fulfilled", SHOP_A, later);
      expect(
        await sendFor(orgA, orderKey(SHOP_A, "orders/fulfilled", later.id)),
      ).toBeUndefined();
      expect(await outbound(c.conversationId)).toEqual([]);
      await json(
        mapEvent(orgA, connA, "order_fulfilled", {
          templateId: shipped!.templateId,
          variables: ["order_number", "tracking_url"],
        }),
        200,
      );
    });

    it("is tenant-scoped: a shop's order only reaches the workspaces connected to it", async () => {
      // The same phone is a customer of both workspaces.
      const to = phone();
      const inA = await customer(orgA, agentA, connA, { to });
      const inB = await customer(orgB, agentB, connB, { to });

      const a = order(ordersCreate, to);
      await postOrder("orders/create", SHOP_A, a);
      expect(await outbound(inA.conversationId)).toHaveLength(1);
      expect(await outbound(inB.conversationId)).toEqual([]);
      expect(
        await sendFor(orgB, orderKey(SHOP_A, "orders/create", a.id)),
      ).toBeUndefined();

      // B's shop: only B acts, in B's own thread.
      const b = order(ordersCreate, to);
      await postOrder("orders/create", SHOP_B, b);
      expect(await outbound(inB.conversationId)).toHaveLength(1);
      expect(await outbound(inA.conversationId)).toHaveLength(1);
      expect(
        await sendFor(orgA, orderKey(SHOP_B, "orders/create", b.id)),
      ).toBeUndefined();

      // A customer known only to A, ordering in B's shop: B never reaches
      // into A's contacts.
      const onlyA = await customer(orgA, agentA, connA);
      const c = order(ordersCreate, onlyA.phone);
      await postOrder("orders/create", SHOP_B, c);
      expect(
        await sendFor(orgB, orderKey(SHOP_B, "orders/create", c.id)),
      ).toMatchObject({ status: "skipped", reason: "no_opt_in" });
      expect(await outbound(onlyA.conversationId)).toEqual([]);
    });

    it("ignores an unsigned or wrongly signed webhook", async () => {
      const c = await customer(orgA, agentA, connA);
      const o = order(ordersCreate, c.phone);
      const res = await postOrder("orders/create", SHOP_A, o, signed("other"));
      expect(res.status).toBe(401);
      expect(await outbound(c.conversationId)).toEqual([]);
      expect(
        await sendFor(orgA, orderKey(SHOP_A, "orders/create", o.id)),
      ).toBeUndefined();
    });

    it("lists the workspace's send log to admins only", async () => {
      const log = await json<{
        sends: {
          event: string;
          status: string;
          reason: string | null;
          deliveryStatus: string | null;
        }[];
      }>(
        call(owner, "GET", `/api/organizations/${orgA}/whatsapp/event-sends`),
        200,
      );
      expect(log.sends.length).toBeGreaterThan(0);
      expect(log.sends).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            event: "order_created",
            status: "queued",
            deliveryStatus: expect.any(String),
          }),
          expect.objectContaining({ status: "skipped", reason: "opted_out" }),
        ]),
      );
      const total = (await sendsOf(orgA)).length;
      expect(log.sends).toHaveLength(Math.min(total, 50));
      await json(
        call(
          teammate,
          "GET",
          `/api/organizations/${orgA}/whatsapp/event-sends`,
        ),
        403,
      );
      await json(
        call(
          outsider,
          "GET",
          `/api/organizations/${orgA}/whatsapp/event-sends`,
        ),
        403,
      );
    });
  });

  describe("Shopify GDPR webhooks", () => {
    it("customers/data_request tells the owner where the orders' data is; customers/redact erases it", async () => {
      const c = await customer(orgA, agentA, connA, { name: "Sara" });
      const kept = order(ordersCreate, c.phone);
      const redacted = order(ordersCreate, c.phone);
      const redactedShipped = order(ordersFulfilled, c.phone, {
        id: redacted.id,
      });
      await postOrder("orders/create", SHOP_A, kept);
      await postOrder("orders/create", SHOP_A, redacted);
      await postOrder("orders/fulfilled", SHOP_A, redactedShipped);
      const sent = await outbound(c.conversationId);
      expect(sent).toHaveLength(3);
      const redactedIds = sent
        .filter(
          (m) =>
            m.content !==
            `Hi Sara, thanks for order ${kept.name} (149.00 SAR).`,
        )
        .map((m) => m.id);
      expect(redactedIds).toHaveLength(2);
      const customerRef = { id: 1, email: "sara@example.com", phone: null };

      // A data request changes nothing; the owner learns which chats hold it.
      const request = await postWebhook("customers/data_request", SHOP_A, {
        shop_domain: SHOP_A,
        customer: customerRef,
        orders_requested: [redacted.id],
        data_request: { id: 1 },
      });
      expect(request.status).toBe(200);
      expect(await auditOf(orgA, "integration.shopify_data_requested")).toEqual(
        [
          {
            actorType: "system",
            diff: {
              shop: SHOP_A,
              topic: "customers/data_request",
              orders: [String(redacted.id)],
              sends: 2,
              conversationIds: [c.conversationId],
            },
          },
        ],
      );
      expect(await outbound(c.conversationId)).toHaveLength(3);

      // Redact: the order's log rows and messages (with their queued sends)
      // go; the customer's other order stays.
      const redact = {
        shop_domain: SHOP_A,
        customer: customerRef,
        orders_to_redact: [redacted.id],
      };
      expect(
        (await postWebhook("customers/redact", SHOP_A, redact)).status,
      ).toBe(200);
      for (const topic of ["orders/create", "orders/fulfilled"]) {
        expect(
          await sendFor(orgA, orderKey(SHOP_A, topic, redacted.id)),
        ).toBeUndefined();
      }
      expect(
        await sendFor(orgA, orderKey(SHOP_A, "orders/create", kept.id)),
      ).toMatchObject({ status: "queued" });
      expect((await outbound(c.conversationId)).map((m) => m.content)).toEqual([
        `Hi Sara, thanks for order ${kept.name} (149.00 SAR).`,
      ]);
      expect(
        await db
          .select()
          .from(whatsappSendJob)
          .where(inArray(whatsappSendJob.messageId, redactedIds)),
      ).toEqual([]);
      expect(await auditOf(orgA, "integration.shopify_data_erased")).toEqual([
        {
          actorType: "system",
          diff: {
            shop: SHOP_A,
            topic: "customers/redact",
            sends: 2,
            messages: 2,
          },
        },
      ]);

      // A repeated request finds nothing more to erase.
      await postWebhook("customers/redact", SHOP_A, redact);
      expect(
        await auditOf(orgA, "integration.shopify_data_erased"),
      ).toHaveLength(1);
      expect(await outbound(c.conversationId)).toHaveLength(1);

      // Unsigned: nothing is erased.
      const unsigned = await postWebhook(
        "customers/redact",
        SHOP_A,
        { ...redact, orders_to_redact: [kept.id] },
        signed("other"),
      );
      expect(unsigned.status).toBe(401);
      expect(await outbound(c.conversationId)).toHaveLength(1);
    });

    it("shop/redact erases every order event of the shop in every workspace, once the store is gone", async () => {
      // A shop the workspaces logged events for and are no longer connected
      // to (app/uninstalled removed the credentials 48 hours earlier).
      const SHOP_C = `i532-c-${RUN_ID}.myshopify.com`;
      const inA = await customer(orgA, agentA, connA);
      const inB = await customer(orgB, agentB, connB);
      await db.insert(whatsappEventSend).values([
        {
          workspaceId: orgA,
          event: "order_created",
          eventKey: orderKey(SHOP_C, "orders/create", 1),
          status: "queued",
          connectionId: connA,
          contactId: inA.contactId,
          messageId: await notice(inA.conversationId),
        },
        {
          workspaceId: orgA,
          event: "order_created",
          eventKey: orderKey(SHOP_C, "orders/create", 2),
          status: "skipped",
          reason: "no_opt_in",
        },
        {
          workspaceId: orgB,
          event: "order_fulfilled",
          eventKey: orderKey(SHOP_C, "orders/fulfilled", 3),
          status: "queued",
          connectionId: connB,
          contactId: inB.contactId,
          messageId: await notice(inB.conversationId),
        },
      ]);
      const shopA = async () =>
        (await sendsOf(orgA)).filter((row) =>
          row.eventKey.startsWith(`shopify:${SHOP_A}:`),
        ).length;
      const shopAKept = await shopA();
      expect(shopAKept).toBeGreaterThan(0);

      const res = await postWebhook("shop/redact", SHOP_C, {
        shop_id: 1,
        shop_domain: SHOP_C,
      });
      expect(res.status).toBe(200);
      for (const org of [orgA, orgB]) {
        expect(
          (await sendsOf(org)).filter((row) =>
            row.eventKey.startsWith(`shopify:${SHOP_C}:`),
          ),
        ).toEqual([]);
      }
      expect(await outbound(inA.conversationId)).toEqual([]);
      expect(await outbound(inB.conversationId)).toEqual([]);
      // Another shop's events are untouched.
      expect(await shopA()).toBe(shopAKept);
      expect(
        (await auditOf(orgA, "integration.shopify_data_erased")).at(-1),
      ).toEqual({
        actorType: "system",
        diff: { shop: SHOP_C, topic: "shop/redact", sends: 2, messages: 1 },
      });
      expect(await auditOf(orgB, "integration.shopify_data_erased")).toEqual([
        {
          actorType: "system",
          diff: { shop: SHOP_C, topic: "shop/redact", sends: 1, messages: 1 },
        },
      ]);
    });
  });

  describe("appointment booked", () => {
    async function book(conversationId: string, contactId: string | null) {
      const [source] = await db
        .insert(message)
        .values({
          conversationId,
          senderType: "agent",
          content: "Noted, a teammate will confirm.",
        })
        .returning({ id: message.id });
      return db.transaction((tx) =>
        createAppointmentFromDirective(tx, {
          workspaceId: orgA,
          agentId: agentA,
          conversationId,
          contactId,
          sourceMessageId: source!.id,
          timeZone: "Asia/Riyadh",
          appointment: {
            service: "Cleaning",
            requestedAt: new Date("2031-03-02T07:00:00Z"),
            requestedTimeText: "Sunday 10am",
          },
        }),
      );
    }

    it("a new request on WhatsApp sends the mapped template; opted-out customers are skipped", async () => {
      const conn = await connection(orgA, agentA);
      const tpl = await template(orgA, conn, {
        name: "booking_received",
        bodyText: "{{1}}, we got your {{2}} request for {{3}}.",
        variableCount: 3,
      });
      await json(
        mapEvent(orgA, conn, "appointment_booked", {
          templateId: tpl,
          variables: ["customer_name", "service", "time"],
        }),
        200,
      );
      const c = await customer(orgA, agentA, conn, { name: "Noura" });
      const id = await book(c.conversationId, c.contactId);
      expect(id).toBeTruthy();
      const [sent] = await outbound(c.conversationId).then((rows) =>
        rows.filter((row) => row.metadata?.whatsappEvent),
      );
      expect(sent?.content).toMatch(
        /^Noura, we got your Cleaning request for .*2031.*10:00/,
      );
      expect(sent?.deliveryStatus).toBe("pending");
      expect(await sendFor(orgA, `appointment_booked:${id}`)).toMatchObject({
        status: "queued",
        messageId: sent!.id,
      });

      const out = await customer(orgA, agentA, conn);
      await db.insert(whatsappOptOut).values({
        workspaceId: orgA,
        connectionId: conn,
        contactId: out.contactId,
        optedOut: true,
        eventAt: new Date(),
        keyword: "stop",
      });
      const skippedId = await book(out.conversationId, out.contactId);
      expect(
        await sendFor(orgA, `appointment_booked:${skippedId}`),
      ).toMatchObject({ status: "skipped", reason: "opted_out" });
      const templated = (await outbound(out.conversationId)).filter(
        (row) => row.metadata?.whatsappEvent,
      );
      expect(templated).toEqual([]);
    });

    it("a widget booking never sends a WhatsApp template", async () => {
      const [conv] = await db
        .insert(conversation)
        .values({
          workspaceId: orgA,
          agentId: agentA,
          visitorId: `v-${generateId()}`,
          channel: "widget",
        })
        .returning({ id: conversation.id });
      const id = await book(conv!.id, null);
      expect(id).toBeTruthy();
      expect(await sendFor(orgA, `appointment_booked:${id}`)).toBeUndefined();
    });
  });
});
