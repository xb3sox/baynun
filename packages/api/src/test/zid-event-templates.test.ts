/**
 * Issue #633: WhatsApp event templates on Zid store events, as Salla's
 * (#532). A Zid `order.create` (new order) or `order.status.update` into
 * delivery (order shipped) webhook, with the Basic auth Baynun registered,
 * queues the template the workspace mapped to the event, in the
 * transaction that finds the store's workspace: opted-out and
 * never-opted-in customers are skipped, every event is logged once, and a
 * repeated delivery sends nothing. Saving an enabled order mapping
 * registers the store's order webhooks. Webhook bodies come from fixtures;
 * Zid is a fake behind the safe HTTP client, and the only WhatsApp
 * provider is the simulator.
 */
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
  user,
  whatsappEventSend,
  whatsappOptOut,
  whatsappSendJob,
  whatsappTemplate,
  workspaceSecret,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import orderCreate from "../modules/integrations/zid/fixtures/order-create.json";
import orderStatusUpdate from "../modules/integrations/zid/fixtures/order-status-update.json";

const { WEBHOOK_SECRET, zid } = vi.hoisted(() => {
  process.env.ZID_CLIENT_ID = "zid-client-test";
  process.env.ZID_CLIENT_SECRET = "zid-client-secret-for-tests";
  process.env.ZID_WEBHOOK_SECRET = "zid-webhook-secret-for-i633-tests";
  return {
    WEBHOOK_SECRET: "zid-webhook-secret-for-i633-tests",
    zid: {
      /** Subscriptions Zid holds, as `<event> <target_url>`. */
      subscribed: new Set<string>(),
      posts: [] as { event: string; target_url: string; password: string }[],
      refuse: false,
    },
  };
});

vi.mock("../modules/core/safe-http", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/core/safe-http")>();
  return {
    ...actual,
    safeHttpRequest: async (input: {
      url: string;
      method: string;
      body?: string;
    }) => {
      const answer = (status: number, body: unknown) => ({
        url: input.url,
        status,
        headers: { "content-type": "application/json" },
        bodyBuffer: Buffer.from(JSON.stringify(body)),
        pinnedAddress: "104.18.20.10",
      });
      const url = new URL(input.url);
      if (url.host !== "api.zid.sa" || url.pathname !== "/v1/managers/webhooks")
        return answer(404, {});
      if (input.method === "GET") {
        return answer(200, {
          data: [...zid.subscribed].map((entry) => {
            const [event, target_url] = entry.split(" ");
            return { event, target_url };
          }),
        });
      }
      const body = JSON.parse(input.body ?? "{}") as {
        event: string;
        target_url: string;
        password: string;
      };
      zid.posts.push(body);
      const key = `${body.event} ${body.target_url}`;
      // Zid refuses a second subscription of an event.
      if (zid.refuse || zid.subscribed.has(key)) return answer(422, {});
      zid.subscribed.add(key);
      return answer(201, {});
    },
  };
});

const { appRouter } = await import("../index");
const service = await import("../modules/integrations/zid/service");
const {
  SALLA_ACCESS_TOKEN_SECRET,
  SALLA_MERCHANT_ID_SECRET,
  sallaMerchantMarker,
} = await import("../modules/integrations/salla/service");
const { encryptWorkspaceSecret } =
  await import("../modules/tools/secrets-vault");
const { processNextWhatsAppSendJob } =
  await import("../modules/whatsapp/outbox");
const { createSimulatorProvider } =
  await import("../modules/whatsapp/simulator-provider");

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const RUN_DIGITS = `${Date.now()}`.slice(-6);
const STORE_A = `63${Date.now()}`;
const STORE_B = `64${Date.now()}`;
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(label: string): Promise<Actor> {
  const email = `i633-zid-${label}-${RUN_ID}@example.com`;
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

async function connection(workspaceId: string, agentId: string) {
  const [row] = await db
    .insert(channelConnection)
    .values({
      workspaceId,
      agentId,
      phoneNumberId: `z633${RUN_DIGITS}${String(nextSeq()).padStart(4, "0")}`,
      status: "connected",
      sandbox: true,
    })
    .returning({ id: channelConnection.id });
  return row!.id;
}

async function template(
  workspaceId: string,
  connectionId: string,
  values: { name: string; bodyText: string; variableCount: number },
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

/** The workspace connected to the Zid store `storeId`, with fresh tokens. */
async function connectZid(workspaceId: string, storeId: string) {
  const values: [string, string][] = [
    [service.ZID_AUTHORIZATION_SECRET, `auth-${workspaceId}`],
    [service.ZID_MANAGER_TOKEN_SECRET, `manager-${workspaceId}`],
    [service.ZID_REFRESH_TOKEN_SECRET, `refresh-${workspaceId}`],
    [service.ZID_TOKEN_EXPIRES_AT_SECRET, String(Date.now() + 365 * 864e5)],
    [service.ZID_TOKEN_ISSUED_AT_SECRET, String(Date.now())],
    [service.ZID_STORE_ID_SECRET, storeId],
    [service.zidStoreMarker(storeId), storeId],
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

type ZidFixture = typeof orderCreate | typeof orderStatusUpdate;

/** The fixture as a distinct order of the store, by the customer given. */
function order<T extends ZidFixture>(
  fixture: T,
  store: string,
  buyer: { mobile?: string | null; name?: string },
): T {
  const id = 26_000_000 + nextSeq();
  return {
    ...fixture,
    id,
    store_id: Number(store),
    order_url: `https://ward.zid.store/o/${id}/inv`,
    customer: { ...fixture.customer, ...buyer },
  };
}

function postWebhook(
  event: string,
  payload: { store_id: number },
  authorization = service.zidWebhookAuthorization(WEBHOOK_SECRET),
) {
  return appRouter.request(
    `${ORIGIN}/api/integrations/zid/webhook?event=${event}&store=${payload.store_id}`,
    {
      method: "POST",
      headers: { "content-type": "application/json", authorization },
      body: JSON.stringify(payload),
    },
  );
}

const orderKey = (store: string, event: string, id: number) =>
  `zid:${store}:${event}:${id}`;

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

let createdTemplate = "";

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
  orgA = await org(owner, `i633-zid-a-${RUN_ID}`);
  orgB = await org(outsider, `i633-zid-b-${RUN_ID}`);
  const agents = await db
    .insert(agent)
    .values([
      { workspaceId: orgA, name: "A", slug: "i633-za", status: "active" },
      { workspaceId: orgB, name: "B", slug: "i633-zb", status: "active" },
    ])
    .returning();
  agentA = agents[0]!.id;
  agentB = agents[1]!.id;
  connA = await connection(orgA, agentA);
  connB = await connection(orgB, agentB);
  await connectZid(orgA, STORE_A);
  await connectZid(orgB, STORE_B);

  createdTemplate = await template(orgA, connA, {
    name: "order_created_notice",
    bodyText: "Hi {{1}}, thanks for order {{2}} ({{3}}): {{4}}",
    variableCount: 4,
  });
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

describe("Issue #633: Zid order events", () => {
  it("saving an order mapping registers the store's order webhooks, idempotently", async () => {
    const save = (enabled = true) =>
      json<{ storeEvents: string | null }>(
        mapEvent(orgA, connA, "order_created", {
          templateId: createdTemplate,
          variables: [
            "customer_name",
            "order_number",
            "order_total",
            "order_status_url",
          ],
          enabled,
        }),
        200,
      );
    // Mapping the shipped event (beforeAll) subscribed them already.
    const ofStoreA = () =>
      [...zid.subscribed].filter((entry) => entry.endsWith(`store=${STORE_A}`));
    expect(ofStoreA()).toHaveLength(service.ZID_ORDER_EVENTS.length);
    zid.subscribed.clear();
    zid.posts.length = 0;
    expect((await save()).storeEvents).toBe("subscribed");
    expect(zid.posts).toEqual(
      service.ZID_ORDER_EVENTS.map((event) =>
        expect.objectContaining({
          event,
          password: WEBHOOK_SECRET,
          target_url: expect.stringContaining(
            `/api/integrations/zid/webhook?event=${event}&store=${STORE_A}`,
          ),
        }),
      ),
    );
    // Again: Zid's list shows them, so nothing is registered twice.
    zid.posts.length = 0;
    expect((await save()).storeEvents).toBe("subscribed");
    expect(zid.posts).toEqual([]);
    // Zid refusing an event it does not hold is reported.
    zid.subscribed.clear();
    zid.refuse = true;
    try {
      expect((await save()).storeEvents).toBe("failed");
    } finally {
      zid.refuse = false;
    }
    // Zid is subscribed even when another store platform is connected too.
    const sallaMerchant = `66${Date.now()}`;
    await db.insert(workspaceSecret).values(
      [
        [SALLA_ACCESS_TOKEN_SECRET, `token-${orgA}`],
        [SALLA_MERCHANT_ID_SECRET, sallaMerchant],
        [sallaMerchantMarker(sallaMerchant), sallaMerchant],
      ].map(([name, value]) => ({
        workspaceId: orgA,
        name: name!,
        encryptedValue: encryptWorkspaceSecret(orgA, name!, value!),
      })),
    );
    zid.posts.length = 0;
    expect((await save()).storeEvents).toBe("subscribed");
    expect(zid.posts.map((post) => post.event)).toEqual([
      ...service.ZID_ORDER_EVENTS,
    ]);
    await db
      .delete(workspaceSecret)
      .where(
        and(
          eq(workspaceSecret.workspaceId, orgA),
          inArray(workspaceSecret.name, [
            SALLA_ACCESS_TOKEN_SECRET,
            SALLA_MERCHANT_ID_SECRET,
            sallaMerchantMarker(sallaMerchant),
          ]),
        ),
      );
    // A disabled mapping subscribes nothing.
    zid.posts.length = 0;
    expect((await save(false)).storeEvents).toBeNull();
    expect(zid.posts).toEqual([]);
    expect((await save()).storeEvents).toBe("subscribed");
  });

  it("order.create queues the mapped template through the outbox, once", async () => {
    const c = await customer(orgA, agentA, connA, { name: "Sara" });
    const o = order(orderCreate, STORE_A, { mobile: `+966${c.mobile}` });
    expect((await postWebhook("order.create", o)).status).toBe(200);

    const url = `https://ward.zid.store/o/${o.id}/inv`;
    const [sent] = await outbound(c.conversationId);
    expect(sent?.deliveryStatus).toBe("pending");
    expect(sent?.content).toBe(
      `Hi Sara, thanks for order #${o.id} (230.50 SAR): ${url}`,
    );
    const key = orderKey(STORE_A, "order.create", o.id);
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

    // Zid redelivers the same event: nothing new is sent or logged.
    expect((await postWebhook("order.create", o)).status).toBe(200);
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
      expect.objectContaining({ to: `+966${c.mobile}` }),
    ]);
  });

  it("an order put in delivery sends the shipped template with its tracking, once; other status changes nothing", async () => {
    const c = await customer(orgA, agentA, connA);
    // Zid's international form without the `+`.
    const o = order(orderStatusUpdate, STORE_A, { mobile: `966${c.mobile}` });
    const preparing = {
      ...o,
      order_status: { name: "Preparing", code: "preparing" },
    };
    expect((await postWebhook("order.status.update", preparing)).status).toBe(
      200,
    );
    expect(await outbound(c.conversationId)).toEqual([]);

    expect((await postWebhook("order.status.update", o)).status).toBe(200);
    expect((await postWebhook("order.status.update", o)).status).toBe(200);
    const sent = await outbound(c.conversationId);
    expect(sent.map((m) => m.content)).toEqual([
      `Order #${o.id} is on its way (ARX846984645): https://track.example.com/ARX846984645`,
    ]);
    expect(
      await sendFor(orgA, orderKey(STORE_A, "order.status.update", o.id)),
    ).toMatchObject({ status: "queued", event: "order_fulfilled" });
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
    const o1 = order(orderCreate, STORE_A, {
      mobile: `+966${optedOut.mobile}`,
    });
    const stranger = order(orderCreate, STORE_A, {
      mobile: `+966${national()}`,
    });
    const noPhone = order(orderCreate, STORE_A, { mobile: null });
    for (const o of [o1, stranger, noPhone]) {
      expect((await postWebhook("order.create", o)).status).toBe(200);
    }
    expect(await outbound(optedOut.conversationId)).toEqual([]);
    expect(
      await sendFor(orgA, orderKey(STORE_A, "order.create", o1.id)),
    ).toMatchObject({
      status: "skipped",
      reason: "opted_out",
      contactId: optedOut.contactId,
      messageId: null,
    });
    expect(
      await sendFor(orgA, orderKey(STORE_A, "order.create", stranger.id)),
    ).toMatchObject({ status: "skipped", reason: "no_opt_in" });
    expect(
      await sendFor(orgA, orderKey(STORE_A, "order.create", noPhone.id)),
    ).toMatchObject({ status: "skipped", reason: "no_phone" });
  });

  it("is tenant-scoped: a store's order only reaches the workspace connected to it", async () => {
    const mobile = national();
    const inA = await customer(orgA, agentA, connA, { mobile });
    const inB = await customer(orgB, agentB, connB, { mobile });

    await postWebhook(
      "order.create",
      order(orderCreate, STORE_A, { mobile: `+966${mobile}` }),
    );
    expect(await outbound(inA.conversationId)).toHaveLength(1);
    expect(await outbound(inB.conversationId)).toEqual([]);

    const b = order(orderCreate, STORE_B, { mobile: `+966${mobile}` });
    await postWebhook("order.create", b);
    const [sentB] = await outbound(inB.conversationId);
    expect(sentB?.content).toBe(`B: #${b.id}`);
    expect(await outbound(inA.conversationId)).toHaveLength(1);

    // A body naming another store than the URL is not an order event.
    const mismatched = order(orderCreate, STORE_B, { mobile: `+966${mobile}` });
    const res = await appRouter.request(
      `${ORIGIN}/api/integrations/zid/webhook?event=order.create&store=${STORE_A}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: service.zidWebhookAuthorization(WEBHOOK_SECRET),
        },
        body: JSON.stringify(mismatched),
      },
    );
    expect(res.status).toBe(200);
    expect(await outbound(inA.conversationId)).toHaveLength(1);
    expect(await outbound(inB.conversationId)).toHaveLength(1);

    // A store no workspace is connected to: nothing anywhere.
    const nobody = order(orderCreate, `65${Date.now()}`, {
      mobile: `+966${mobile}`,
    });
    expect((await postWebhook("order.create", nobody)).status).toBe(200);
    expect(await outbound(inA.conversationId)).toHaveLength(1);
    expect(await outbound(inB.conversationId)).toHaveLength(1);
  });

  it("refuses a delivery without the registered Basic auth", async () => {
    const c = await customer(orgA, agentA, connA);
    const o = order(orderCreate, STORE_A, { mobile: `+966${c.mobile}` });
    const wrong = service.zidWebhookAuthorization("not-the-secret");
    expect((await postWebhook("order.create", o, wrong)).status).toBe(401);
    expect((await postWebhook("order.create", o, "")).status).toBe(401);
    expect(await outbound(c.conversationId)).toEqual([]);
    expect(
      await sendFor(orgA, orderKey(STORE_A, "order.create", o.id)),
    ).toBeUndefined();
  });
});
