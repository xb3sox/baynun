/**
 * Issue #532: WhatsApp event templates on Salla store events. A signed
 * Salla `order.created` (new order) or `order.shipment.created` (order
 * shipped) webhook queues the template the workspace mapped to the event,
 * in the transaction that finds the store's workspace, the same way as a
 * Shopify order: opted-out and never-opted-in customers are skipped, every
 * event is logged once, and a repeated delivery sends nothing. Webhook
 * bodies come from fixtures; the only provider is the simulator.
 */
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  channelConnection,
  contact,
  conversation,
  message,
  organization,
  sallaStoreEvent,
  user,
  whatsappEventSend,
  whatsappOptOut,
  whatsappSendJob,
  whatsappTemplate,
  workspaceSecret,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import orderCreated from "../modules/integrations/salla/fixtures/order-created.json";
import orderShipped from "../modules/integrations/salla/fixtures/order-shipment-created.json";
import {
  SALLA_ACCESS_TOKEN_SECRET,
  SALLA_MERCHANT_ID_SECRET,
  sallaMerchantMarker,
} from "../modules/integrations/salla/service";
import { encryptWorkspaceSecret } from "../modules/tools/secrets-vault";
import { processNextWhatsAppSendJob } from "../modules/whatsapp/outbox";
import { createSimulatorProvider } from "../modules/whatsapp/simulator-provider";

const { WEBHOOK_SECRET } = vi.hoisted(() => {
  process.env.SALLA_WEBHOOK_SECRET = "salla-webhook-secret-for-i532-tests";
  return { WEBHOOK_SECRET: "salla-webhook-secret-for-i532-tests" };
});

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const RUN_DIGITS = `${Date.now()}`.slice(-6);
const MERCHANT_A = `53${Date.now()}`;
const MERCHANT_B = `54${Date.now()}`;
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(label: string): Promise<Actor> {
  const email = `i532-salla-${label}-${RUN_ID}@example.com`;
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
/** A Saudi mobile's national part (`5XXXXXXXX`), unique to this run. */
const national = () => `5${RUN_DIGITS}${String(nextSeq()).padStart(2, "0")}`;

let owner: Actor;
let outsider: Actor;
let orgA = "";
let orgB = "";
let agentA = "";
let agentB = "";
let connA = "";
let connB = "";
/** What saving the new-order mapping said about the store's events. */
let savedStoreEvents: string | null = null;

async function connection(workspaceId: string, agentId: string) {
  const [row] = await db
    .insert(channelConnection)
    .values({
      workspaceId,
      agentId,
      phoneNumberId: `s532${RUN_DIGITS}${String(nextSeq()).padStart(4, "0")}`,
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

/** A customer at `+966<mobile>` who wrote to `connectionId` (their opt-in). */
async function customer(
  workspaceId: string,
  agentId: string,
  connectionId: string,
  options: { name?: string; mobile?: string } = {},
) {
  const mobile = options.mobile ?? national();
  const [c] = await db
    .insert(contact)
    .values({
      workspaceId,
      phone: `+966${mobile}`,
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
  return { contactId: c!.id, conversationId: conv!.id, mobile };
}

/** The workspace connected to the Salla store `merchantId` an hour ago. */
async function connectSalla(workspaceId: string, merchantId: string) {
  const values: [string, string][] = [
    [SALLA_ACCESS_TOKEN_SECRET, `token-${workspaceId}`],
    [SALLA_MERCHANT_ID_SECRET, merchantId],
    [sallaMerchantMarker(merchantId), merchantId],
  ];
  await db.insert(workspaceSecret).values(
    values.map(([name, value]) => ({
      workspaceId,
      name,
      encryptedValue: encryptWorkspaceSecret(workspaceId, name, value),
      createdAt: new Date(Date.now() - 3600_000),
    })),
  );
}

function mapEvent(
  org: string,
  conn: string,
  event: string,
  body: { templateId: string; variables: string[]; enabled?: boolean },
  who: Actor = owner,
) {
  return call(
    who,
    "PUT",
    `/api/organizations/${org}/whatsapp/connections/${conn}/event-templates/${event}`,
    body,
  );
}

type SallaFixture = typeof orderCreated | typeof orderShipped;
type SallaCustomer = Partial<
  Omit<SallaFixture["data"]["customer"], "mobile">
> & { mobile?: string | number | null };

/** The fixture as a distinct order of the store, by the customer given. */
function order<T extends SallaFixture>(
  fixture: T,
  merchant: string,
  buyer: SallaCustomer,
): T {
  const id = 1_830_000_000 + nextSeq();
  return {
    ...fixture,
    merchant: Number(merchant),
    data: {
      ...fixture.data,
      id,
      reference_id: 22_000_000 + nextSeq(),
      urls: { ...fixture.data.urls, customer: `https://ward.example/o/${id}` },
      customer: { ...fixture.data.customer, ...buyer },
    },
  };
}

function postWebhook(payload: unknown, signature?: string) {
  const raw = JSON.stringify(payload);
  return appRouter.request(`${ORIGIN}/api/integrations/salla/webhook`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-salla-security-strategy": "Signature",
      "x-salla-signature":
        signature ??
        createHmac("sha256", WEBHOOK_SECRET).update(raw).digest("hex"),
    },
    body: raw,
  });
}

const orderKey = (
  merchant: string,
  event: string,
  id: number,
  shipmentId?: number,
) => `salla:${merchant}:${event}:${id}${shipmentId ? `:${shipmentId}` : ""}`;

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

beforeAll(async () => {
  [owner, outsider] = await Promise.all([signIn("owner"), signIn("outsider")]);
  const org = async (who: Actor, slug: string) => {
    const { id } = await json<{ id: string }>(
      call(who, "POST", "/api/auth/organization/create", { name: slug, slug }),
      200,
    );
    orgIds.push(id);
    return id;
  };
  orgA = await org(owner, `i532-salla-a-${RUN_ID}`);
  orgB = await org(outsider, `i532-salla-b-${RUN_ID}`);
  const agents = await db
    .insert(agent)
    .values([
      { workspaceId: orgA, name: "A", slug: "i532-sa", status: "active" },
      { workspaceId: orgB, name: "B", slug: "i532-sb", status: "active" },
    ])
    .returning();
  agentA = agents[0]!.id;
  agentB = agents[1]!.id;
  connA = await connection(orgA, agentA);
  connB = await connection(orgB, agentB);
  // Workspace A is connected to store A, workspace B to store B.
  await connectSalla(orgA, MERCHANT_A);
  await connectSalla(orgB, MERCHANT_B);

  const created = await template(orgA, connA, {
    name: "order_created_notice",
    bodyText: "Hi {{1}}, thanks for order {{2}} ({{3}}): {{4}}",
    variableCount: 4,
  });
  const saved = await json<{ storeEvents: string | null }>(
    mapEvent(orgA, connA, "order_created", {
      templateId: created,
      variables: [
        "customer_name",
        "order_number",
        "order_total",
        "order_status_url",
      ],
    }),
    200,
  );
  savedStoreEvents = saved.storeEvents;
  const shipped = await template(orgA, connA, {
    name: "order_shipped_notice",
    bodyText: "Order {{1}} is on its way ({{2}}): {{3}}",
    variableCount: 3,
  });
  await json(
    mapEvent(orgA, connA, "order_fulfilled", {
      templateId: shipped,
      variables: ["order_number", "tracking_number", "tracking_url"],
    }),
    200,
  );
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
}, 60_000);

afterAll(async () => {
  if (orgIds.length) {
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
});

describe("Issue #532: Salla order events", () => {
  it("mapping an order event in a Salla workspace needs no subscription", () => {
    // Salla sends store events to every connected store (the app's webhooks).
    expect(savedStoreEvents).toBe("subscribed");
  });

  it("order.created queues the mapped template through the outbox, once, and still keeps the store event", async () => {
    const c = await customer(orgA, agentA, connA, { name: "Sara" });
    const o = order(orderCreated, MERCHANT_A, { mobile: Number(c.mobile) });
    expect((await postWebhook(o)).status).toBe(200);

    const ref = `#${o.data.reference_id}`;
    const url = `https://ward.example/o/${o.data.id}`;
    const [sent] = await outbound(c.conversationId);
    expect(sent?.deliveryStatus).toBe("pending");
    expect(sent?.content).toBe(
      `Hi Sara, thanks for order ${ref} (230.50 SAR): ${url}`,
    );
    expect(sent?.metadata).toMatchObject({
      whatsappTemplate: {
        name: "order_created_notice",
        parameters: ["Sara", ref, "230.50 SAR", url],
      },
      whatsappEvent: { event: "order_created" },
    });
    const key = orderKey(MERCHANT_A, "order.created", o.data.id);
    expect(await sendFor(orgA, key)).toMatchObject({
      event: "order_created",
      status: "queued",
      connectionId: connA,
      contactId: c.contactId,
      messageId: sent!.id,
    });
    const jobs = await db
      .select()
      .from(whatsappSendJob)
      .where(eq(whatsappSendJob.messageId, sent!.id));
    expect(jobs).toHaveLength(1);
    // The store event is kept as before (#99).
    const stored = await db
      .select({ type: sallaStoreEvent.type })
      .from(sallaStoreEvent)
      .where(
        and(
          eq(sallaStoreEvent.workspaceId, orgA),
          eq(sallaStoreEvent.resourceId, String(o.data.id)),
        ),
      );
    expect(stored).toEqual([{ type: "order_created" }]);

    // Salla redelivers the same event: nothing new is sent or logged.
    expect((await postWebhook(o)).status).toBe(200);
    expect(await outbound(c.conversationId)).toHaveLength(1);
    const logged = await db
      .select()
      .from(whatsappEventSend)
      .where(eq(whatsappEventSend.eventKey, key));
    expect(logged).toHaveLength(1);

    // The simulator sends it to the customer's E.164 number.
    const sim = createSimulatorProvider();
    const outcome = await processNextWhatsAppSendJob(
      { resolveProvider: () => sim },
      { workspaceId: orgA, jobId: jobs[0]!.id },
    );
    expect(outcome).toMatchObject({ result: "sent" });
    expect(sim.sent).toEqual([
      expect.objectContaining({
        to: `+966${c.mobile}`,
        template: expect.objectContaining({
          name: "order_created_notice",
          parameters: ["Sara", ref, "230.50 SAR", url],
        }),
      }),
    ]);
  });

  it("order.shipment.created fills the tracking number and link; it is not a stored store event", async () => {
    const c = await customer(orgA, agentA, connA);
    // Written as the customer typed it, with the trunk 0.
    const o = order(orderShipped, MERCHANT_A, {
      mobile: `0${c.mobile}`,
      mobile_code: "966",
    });
    expect((await postWebhook(o)).status).toBe(200);
    const [sent] = await outbound(c.conversationId);
    expect(sent?.content).toBe(
      `Order #${o.data.reference_id} is on its way (SMSA846984645): https://track.example.com/SMSA846984645`,
    );
    expect(
      await sendFor(
        orgA,
        orderKey(MERCHANT_A, "order.shipment.created", o.data.id, 362985662),
      ),
    ).toMatchObject({ status: "queued", event: "order_fulfilled" });
    const stored = await db
      .select()
      .from(sallaStoreEvent)
      .where(eq(sallaStoreEvent.resourceId, String(o.data.id)));
    expect(stored).toEqual([]);

    // A second shipment of the same order is its own event: notified too.
    const second = {
      ...o,
      data: {
        ...o.data,
        shipping: {
          ...o.data.shipping,
          shipment: { id: 362985663, pickup_id: null, tracking_link: null },
        },
        shipments: [
          ...o.data.shipments,
          {
            ...o.data.shipments[0]!,
            id: 362985663,
            tracking_number: "SMSA846984699",
            tracking_link: "https://track.example.com/SMSA846984699",
          },
        ],
      },
    };
    expect((await postWebhook(second)).status).toBe(200);
    // Its redelivery is not.
    expect((await postWebhook(second)).status).toBe(200);
    const sent2 = await outbound(c.conversationId);
    expect(sent2.map((m) => m.content)).toEqual([
      sent!.content,
      `Order #${o.data.reference_id} is on its way (SMSA846984699): https://track.example.com/SMSA846984699`,
    ]);
  });

  it("skips an opted-out customer, one who never wrote, and an order without a usable phone", async () => {
    const optedOut = await customer(orgA, agentA, connA);
    await db.insert(whatsappOptOut).values({
      workspaceId: orgA,
      connectionId: connA,
      contactId: optedOut.contactId,
      optedOut: true,
      eventAt: new Date(),
      keyword: "stop",
    });
    const o1 = order(orderCreated, MERCHANT_A, {
      mobile: Number(optedOut.mobile),
    });
    const stranger = order(orderCreated, MERCHANT_A, { mobile: national() });
    const noPhone = order(orderCreated, MERCHANT_A, { mobile: null });
    for (const o of [o1, stranger, noPhone]) {
      expect((await postWebhook(o)).status).toBe(200);
    }
    expect(await outbound(optedOut.conversationId)).toEqual([]);
    expect(
      await sendFor(orgA, orderKey(MERCHANT_A, "order.created", o1.data.id)),
    ).toMatchObject({
      status: "skipped",
      reason: "opted_out",
      contactId: optedOut.contactId,
      messageId: null,
    });
    expect(
      await sendFor(
        orgA,
        orderKey(MERCHANT_A, "order.created", stranger.data.id),
      ),
    ).toMatchObject({ status: "skipped", reason: "no_opt_in" });
    expect(
      await sendFor(
        orgA,
        orderKey(MERCHANT_A, "order.created", noPhone.data.id),
      ),
    ).toMatchObject({ status: "skipped", reason: "no_phone" });
  });

  it("is tenant-scoped: a store's order only reaches the workspace connected to it", async () => {
    // The same phone is a customer of both workspaces.
    const mobile = national();
    const inA = await customer(orgA, agentA, connA, { mobile });
    const inB = await customer(orgB, agentB, connB, { mobile });

    const a = order(orderCreated, MERCHANT_A, { mobile });
    await postWebhook(a);
    expect(await outbound(inA.conversationId)).toHaveLength(1);
    expect(await outbound(inB.conversationId)).toEqual([]);

    const b = order(orderCreated, MERCHANT_B, { mobile });
    await postWebhook(b);
    const [sentB] = await outbound(inB.conversationId);
    expect(sentB?.content).toBe(`B: #${b.data.reference_id}`);
    expect(await outbound(inA.conversationId)).toHaveLength(1);
    expect(
      await sendFor(orgA, orderKey(MERCHANT_B, "order.created", b.data.id)),
    ).toBeUndefined();

    // A store no workspace is connected to: nothing anywhere.
    const nobody = order(orderCreated, `55${Date.now()}`, { mobile });
    expect((await postWebhook(nobody)).status).toBe(200);
    expect(await outbound(inA.conversationId)).toHaveLength(1);
    expect(await outbound(inB.conversationId)).toHaveLength(1);
  });

  it("an event a former owner of the store handled is not sent again after the store moved", async () => {
    const store = `56${Date.now()}`;
    const marker = (workspaceId: string) => ({
      workspaceId,
      name: sallaMerchantMarker(store),
      encryptedValue: encryptWorkspaceSecret(
        workspaceId,
        sallaMerchantMarker(store),
        store,
      ),
    });
    await db.insert(workspaceSecret).values(marker(orgA));
    const mobile = national();
    const inA = await customer(orgA, agentA, connA, { mobile });
    const inB = await customer(orgB, agentB, connB, { mobile });
    const o = order(orderCreated, store, { mobile });
    await postWebhook(o);
    expect(await outbound(inA.conversationId)).toHaveLength(1);

    // The store moves to workspace B, then Salla redelivers the event.
    await db
      .delete(workspaceSecret)
      .where(
        and(
          eq(workspaceSecret.workspaceId, orgA),
          eq(workspaceSecret.name, sallaMerchantMarker(store)),
        ),
      );
    await db.insert(workspaceSecret).values(marker(orgB));
    expect((await postWebhook(o)).status).toBe(200);
    expect(await outbound(inB.conversationId)).toEqual([]);
    expect(
      await sendFor(orgB, orderKey(store, "order.created", o.data.id)),
    ).toBeUndefined();

    // A new order of the moved store reaches workspace B.
    await postWebhook(order(orderCreated, store, { mobile }));
    expect(await outbound(inB.conversationId)).toHaveLength(1);
  });

  it("ignores a wrongly signed webhook", async () => {
    const c = await customer(orgA, agentA, connA);
    const o = order(orderCreated, MERCHANT_A, { mobile: Number(c.mobile) });
    const res = await postWebhook(o, "0".repeat(64));
    expect(res.status).toBe(401);
    expect(await outbound(c.conversationId)).toEqual([]);
  });
});
