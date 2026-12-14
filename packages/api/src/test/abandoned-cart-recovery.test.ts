/**
 * Issue #535: abandoned-cart recovery on WhatsApp. A signed Shopify
 * `checkouts/create`/`checkouts/update` or Salla `abandoned.cart` webhook
 * records the cart for each workspace that mapped `cart_abandoned` to a
 * template. Once the owner's delay has passed (a fake clock: the pass is
 * given `now`), one reminder goes to an opted-in customer through the
 * outbox. An order placed meanwhile cancels it; an order after it counts
 * as recovered, with its revenue, per store. Webhook bodies come from
 * fixtures; no store or Meta API is called (the outbox is not drained).
 */
import { Hono } from "hono";
import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  abandonedCart,
  agent,
  channelConnection,
  contact,
  conversation,
  message,
  organization,
  shopifyConnection,
  user,
  whatsappEventSend,
  whatsappTemplate,
  workspaceSecret,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import sallaCartFixture from "../modules/integrations/salla/fixtures/abandoned-cart.json";
import sallaOrderFixture from "../modules/integrations/salla/fixtures/order-created.json";
import checkoutFixture from "../modules/integrations/shopify/fixtures/checkouts-update.json";
import ordersCreate from "../modules/integrations/shopify/fixtures/orders-create.json";
import { SHOPIFY_SHOP_DOMAIN_SECRET } from "../modules/integrations/shopify/service";
import {
  createShopifyWebhookRouter,
  dbShopifyCredentialStore,
} from "../modules/integrations/shopify/webhooks";
import { encryptWorkspaceSecret } from "../modules/tools/secrets-vault";
import { onError } from "../utils/on-error";

const { SALLA_SECRET } = vi.hoisted(() => {
  process.env.SALLA_WEBHOOK_SECRET = "salla-webhook-secret-for-i535-tests";
  return { SALLA_SECRET: "salla-webhook-secret-for-i535-tests" };
});

const { appRouter } = await import("../index");
const { SALLA_MERCHANT_ID_SECRET, sallaMerchantMarker } =
  await import("../modules/integrations/salla/service");
const { processDueAbandonedCarts } =
  await import("../modules/whatsapp/abandoned-carts");

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const RUN_DIGITS = `${Date.now()}`.slice(-6);
const APP_SECRET = `i535-shopify-secret-${RUN_ID}`;
const SHOP_A = `i535-a-${RUN_ID}.myshopify.com`;
const SHOP_B = `i535-b-${RUN_ID}.myshopify.com`;
const MERCHANT_A = `35${Date.now()}`;
const MINUTE = 60_000;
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
  const email = `i535-${label}-${RUN_ID}@example.com`;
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
const national = () => `5${RUN_DIGITS}${String(nextSeq()).padStart(2, "0")}`;

let owner: Actor;
let teammate: Actor;
let orgA = "";
let orgB = "";
let agentA = "";
let connA = "";

async function connection(workspaceId: string, agentId: string) {
  const [row] = await db
    .insert(channelConnection)
    .values({
      workspaceId,
      agentId,
      phoneNumberId: `i535${RUN_DIGITS}${String(nextSeq()).padStart(4, "0")}`,
      status: "connected",
      sandbox: true,
    })
    .returning({ id: channelConnection.id });
  return row!.id;
}

/** A customer who wrote to `connectionId` (their opt-in), or never did. */
async function customer(
  workspaceId: string,
  agentId: string,
  connectionId: string,
  options: { wrote?: boolean } = {},
) {
  const mobile = national();
  const [c] = await db
    .insert(contact)
    .values({ workspaceId, phone: `+966${mobile}`, channel: "whatsapp" })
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
  if (options.wrote !== false) {
    await db.insert(message).values({
      conversationId: conv!.id,
      senderType: "visitor",
      content: "hello",
      createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
    });
  }
  return { conversationId: conv!.id, mobile, phone: `+966${mobile}` };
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
    );
}

async function cartOf(workspaceId: string, cartId: string) {
  const [row] = await db
    .select()
    .from(abandonedCart)
    .where(
      and(
        eq(abandonedCart.workspaceId, workspaceId),
        eq(abandonedCart.cartId, cartId),
      ),
    );
  return row;
}

function postShopify(topic: string, shop: string, payload: unknown) {
  const body = JSON.stringify(payload);
  return webhookApp.request("/webhooks", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-shopify-topic": topic,
      "x-shopify-shop-domain": shop,
      "x-shopify-hmac-sha256": createHmac("sha256", APP_SECRET)
        .update(body, "utf8")
        .digest("base64"),
    },
    body,
  });
}

/** The fixture as a distinct checkout of `phone`, last touched at `at`. */
function checkout(phone: string | null, at = new Date()) {
  const n = nextSeq();
  const token = `i535${RUN_ID}${n}`;
  return {
    ...checkoutFixture,
    id: 35_210_948_000_000 + n,
    token,
    phone,
    updated_at: at.toISOString(),
    customer: { ...checkoutFixture.customer, phone },
    abandoned_checkout_url: `https://${SHOP_A}/checkouts/ac/${token}/recover`,
  };
}

function shopifyOrder(checkoutToken: string, total = "149.00") {
  const id = 5_600_000_000_000 + nextSeq();
  return {
    ...ordersCreate,
    id,
    name: `#${2000 + nextSeq()}`,
    checkout_token: checkoutToken,
    total_price: total,
    currency: "SAR",
  };
}

function postSalla(payload: unknown, signature?: string) {
  const raw = JSON.stringify(payload);
  return appRouter.request(`${ORIGIN}/api/integrations/salla/webhook`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-salla-security-strategy": "Signature",
      "x-salla-signature":
        signature ??
        createHmac("sha256", SALLA_SECRET).update(raw).digest("hex"),
    },
    body: raw,
  });
}

function sallaCart(mobile: string, event = "abandoned.cart") {
  const id = 9_950_000 + nextSeq();
  return {
    ...sallaCartFixture,
    event,
    merchant: Number(MERCHANT_A),
    created_at: new Date().toString(),
    data: {
      ...sallaCartFixture.data,
      id,
      checkout_url: `https://ward.example/checkout/${id}`,
      customer: { ...sallaCartFixture.data.customer, mobile },
    },
  };
}

function sallaOrder(cartId: number) {
  return {
    ...sallaOrderFixture,
    merchant: Number(MERCHANT_A),
    data: {
      ...sallaOrderFixture.data,
      id: 1_840_000_000 + nextSeq(),
      cart_reference_id: cartId,
    },
  };
}

function secret(workspaceId: string, name: string, value: string) {
  return {
    workspaceId,
    name,
    encryptedValue: encryptWorkspaceSecret(workspaceId, name, value),
    createdAt: new Date(Date.now() - 3600_000),
  };
}

const later = (minutes: number) => new Date(Date.now() + minutes * MINUTE);
const pass = (now: Date, workspaceId = orgA) =>
  processDueAbandonedCarts({ now, workspaceId });

beforeAll(async () => {
  [owner, teammate] = await Promise.all([signIn("owner"), signIn("teammate")]);
  const org = async (slug: string) => {
    const { id } = await json<{ id: string }>(
      call(owner, "POST", "/api/auth/organization/create", {
        name: slug,
        slug,
      }),
      200,
    );
    orgIds.push(id);
    return id;
  };
  orgA = await org(`i535-a-${RUN_ID}`);
  orgB = await org(`i535-b-${RUN_ID}`);
  await auth.api.addMember({
    body: { organizationId: orgA, userId: teammate.id, role: "member" },
  });
  const agents = await db
    .insert(agent)
    .values([
      { workspaceId: orgA, name: "A", slug: "i535-a", status: "active" },
      { workspaceId: orgB, name: "B", slug: "i535-b", status: "active" },
    ])
    .returning();
  agentA = agents[0]!.id;
  connA = await connection(orgA, agentA);
  const [tpl] = await db
    .insert(whatsappTemplate)
    .values({
      workspaceId: orgA,
      connectionId: connA,
      name: "cart_reminder",
      languageCode: "en",
      category: "marketing",
      status: "approved",
      bodyText: "Hi {{1}}, your cart ({{2}}) is waiting: {{3}}",
      variableCount: 3,
    })
    .returning({ id: whatsappTemplate.id });
  // Only workspace A maps the event; B is connected to shop B only.
  await json(
    call(
      owner,
      "PUT",
      `/api/organizations/${orgA}/whatsapp/connections/${connA}/event-templates/cart_abandoned`,
      {
        templateId: tpl!.id,
        variables: ["customer_name", "cart_total", "cart_url"],
      },
    ),
    200,
  );
  await db
    .insert(workspaceSecret)
    .values([
      secret(orgA, SHOPIFY_SHOP_DOMAIN_SECRET, SHOP_A),
      secret(orgB, SHOPIFY_SHOP_DOMAIN_SECRET, SHOP_B),
      secret(orgA, SALLA_MERCHANT_ID_SECRET, MERCHANT_A),
      secret(orgA, sallaMerchantMarker(MERCHANT_A), MERCHANT_A),
    ]);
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

const settingsPath = (org: string) =>
  `/api/organizations/${org}/whatsapp/abandoned-carts`;

describe("Issue #535: abandoned-cart recovery", () => {
  describe("owner's delay", () => {
    it("defaults to an hour; admins set it within bounds", async () => {
      const initial = await json<{ settings: { delayMinutes: number } }>(
        call(owner, "GET", settingsPath(orgA)),
        200,
      );
      expect(initial.settings.delayMinutes).toBe(60);
      await json(
        call(owner, "PUT", `${settingsPath(orgA)}/settings`, {
          delayMinutes: 5,
        }),
        422,
      );
      await json(
        call(teammate, "PUT", `${settingsPath(orgA)}/settings`, {
          delayMinutes: 30,
        }),
        403,
      );
      const saved = await json<{ settings: { delayMinutes: number } }>(
        call(owner, "PUT", `${settingsPath(orgA)}/settings`, {
          delayMinutes: 30,
        }),
        200,
      );
      expect(saved.settings.delayMinutes).toBe(30);
    });
  });

  describe("Shopify checkouts", () => {
    it("refuses an unsigned webhook", async () => {
      const res = await webhookApp.request("/webhooks", {
        method: "POST",
        headers: {
          "x-shopify-topic": "checkouts/update",
          "x-shopify-shop-domain": SHOP_A,
          "x-shopify-hmac-sha256": "bad",
        },
        body: JSON.stringify(checkout("+966500000000")),
      });
      expect(res.status).toBe(401);
    });

    it("sends one reminder after the delay, with the cart link", async () => {
      const buyer = await customer(orgA, agentA, connA);
      const cart = checkout(buyer.phone);
      expect((await postShopify("checkouts/create", SHOP_A, cart)).status).toBe(
        200,
      );
      expect(await cartOf(orgA, cart.token)).toMatchObject({
        status: "pending",
        platform: "shopify",
        store: SHOP_A,
        phone: buyer.phone,
      });

      // Before the owner's 30 minutes: nothing.
      await pass(later(29));
      expect(await outbound(buyer.conversationId)).toEqual([]);

      await pass(later(31));
      const sent = await outbound(buyer.conversationId);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.content).toBe(
        `Hi Sara, your cart (149.00 SAR) is waiting: ${cart.abandoned_checkout_url}`,
      );
      const row = await cartOf(orgA, cart.token);
      expect(row).toMatchObject({
        status: "reminded",
        phone: null,
        customerName: null,
        cartUrl: null,
      });

      // A retried or later update never starts a second sequence.
      await postShopify("checkouts/update", SHOP_A, {
        ...cart,
        updated_at: later(40).toISOString(),
      });
      await pass(later(200));
      expect(await outbound(buyer.conversationId)).toHaveLength(1);
      expect((await cartOf(orgA, cart.token))?.status).toBe("reminded");
    });

    it("sends nothing when the order was placed meanwhile", async () => {
      const buyer = await customer(orgA, agentA, connA);
      const cart = checkout(buyer.phone);
      await postShopify("checkouts/update", SHOP_A, cart);
      await postShopify("orders/create", SHOP_A, shopifyOrder(cart.token));
      await pass(later(31));
      expect(await outbound(buyer.conversationId)).toEqual([]);
      expect(await cartOf(orgA, cart.token)).toMatchObject({
        status: "ordered",
        phone: null,
      });
    });

    it("a completed checkout is an order", async () => {
      const buyer = await customer(orgA, agentA, connA);
      const cart = checkout(buyer.phone);
      await postShopify("checkouts/update", SHOP_A, cart);
      await postShopify("checkouts/update", SHOP_A, {
        ...cart,
        completed_at: new Date().toISOString(),
      });
      await pass(later(31));
      expect(await outbound(buyer.conversationId)).toEqual([]);
      expect((await cartOf(orgA, cart.token))?.status).toBe("ordered");
    });

    it("never messages a customer who did not opt in", async () => {
      const buyer = await customer(orgA, agentA, connA, { wrote: false });
      const cart = checkout(buyer.phone);
      await postShopify("checkouts/update", SHOP_A, cart);
      await pass(later(31));
      expect(await outbound(buyer.conversationId)).toEqual([]);
      expect(await cartOf(orgA, cart.token)).toMatchObject({
        status: "skipped",
        reason: "no_opt_in",
      });
      const [send] = await db
        .select()
        .from(whatsappEventSend)
        .where(
          and(
            eq(whatsappEventSend.workspaceId, orgA),
            eq(
              whatsappEventSend.eventKey,
              `shopify:${SHOP_A}:cart:${cart.token}`,
            ),
          ),
        );
      expect(send).toMatchObject({ status: "skipped", reason: "no_opt_in" });
    });

    it("keeps no cart for a workspace without the event mapped", async () => {
      const cart = checkout("+966511111111");
      expect((await postShopify("checkouts/update", SHOP_B, cart)).status).toBe(
        200,
      );
      expect(await cartOf(orgB, cart.token)).toBeUndefined();
    });

    it("lets an old cart expire instead of reminding late", async () => {
      const buyer = await customer(orgA, agentA, connA);
      const cart = checkout(buyer.phone, new Date(Date.now() - 4 * 86_400_000));
      await postShopify("checkouts/update", SHOP_A, cart);
      await pass(new Date());
      expect(await outbound(buyer.conversationId)).toEqual([]);
      expect(await cartOf(orgA, cart.token)).toMatchObject({
        status: "skipped",
        reason: "expired",
      });
    });

    it("handles concurrent deliveries of one cart once", async () => {
      const buyer = await customer(orgA, agentA, connA);
      const cart = checkout(buyer.phone);
      await Promise.all([
        postShopify("checkouts/create", SHOP_A, cart),
        postShopify("checkouts/update", SHOP_A, cart),
      ]);
      await Promise.all([pass(later(31)), pass(later(31))]);
      expect(await outbound(buyer.conversationId)).toHaveLength(1);
    });

    it("never loses an order that arrives with its checkout", async () => {
      const buyer = await customer(orgA, agentA, connA);
      const cart = checkout(buyer.phone);
      await Promise.all([
        postShopify("checkouts/update", SHOP_A, cart),
        postShopify("orders/create", SHOP_A, shopifyOrder(cart.token)),
      ]);
      await pass(later(31));
      expect(await outbound(buyer.conversationId)).toEqual([]);
      expect((await cartOf(orgA, cart.token))?.status).toBe("ordered");
    });

    it("drops a waiting cart when its customer is redacted", async () => {
      const buyer = await customer(orgA, agentA, connA);
      const cart = checkout(buyer.phone);
      await postShopify("checkouts/update", SHOP_A, cart);
      await postShopify("customers/redact", SHOP_A, {
        shop_domain: SHOP_A,
        customer: { id: 1, phone: buyer.phone },
        orders_to_redact: [],
      });
      await pass(later(31));
      expect(await outbound(buyer.conversationId)).toEqual([]);
      expect(await cartOf(orgA, cart.token)).toMatchObject({
        status: "skipped",
        reason: "redacted",
        phone: null,
      });
    });

    it("tracks a reminded cart's order as recovered, with its revenue", async () => {
      const buyer = await customer(orgA, agentA, connA);
      const cart = checkout(buyer.phone);
      await postShopify("checkouts/update", SHOP_A, cart);
      await pass(later(31));
      await postShopify(
        "orders/create",
        SHOP_A,
        shopifyOrder(cart.token, "250.00"),
      );
      expect(await cartOf(orgA, cart.token)).toMatchObject({
        status: "recovered",
        orderTotal: 250,
        orderCurrency: "SAR",
      });
    });
  });

  describe("Salla carts", () => {
    it("refuses a bad signature", async () => {
      const res = await postSalla(sallaCart(national()), "0".repeat(64));
      expect(res.status).toBe(401);
    });

    it("reminds after the delay and counts the order as recovered", async () => {
      const buyer = await customer(orgA, agentA, connA);
      const cart = sallaCart(buyer.mobile);
      expect((await postSalla(cart)).status).toBe(200);
      const id = String(cart.data.id);
      expect(await cartOf(orgA, id)).toMatchObject({
        status: "pending",
        platform: "salla",
        store: MERCHANT_A,
        phone: buyer.phone,
      });
      await pass(later(31));
      const sent = await outbound(buyer.conversationId);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.content).toBe(
        `Hi Sara Ali, your cart (230.50 SAR) is waiting: ${cart.data.checkout_url}`,
      );
      expect((await postSalla(sallaOrder(cart.data.id))).status).toBe(200);
      expect(await cartOf(orgA, id)).toMatchObject({
        status: "recovered",
        orderTotal: 230.5,
      });
    });

    it("sends nothing once the cart is purchased", async () => {
      const buyer = await customer(orgA, agentA, connA);
      const cart = sallaCart(buyer.mobile);
      await postSalla(cart);
      await postSalla({ ...cart, event: "abandoned.cart.purchased" });
      await pass(later(31));
      expect(await outbound(buyer.conversationId)).toEqual([]);
      expect((await cartOf(orgA, String(cart.data.id)))?.status).toBe(
        "ordered",
      );
    });
  });

  describe("store ownership", () => {
    it("reminds nobody once the store is disconnected", async () => {
      const merchant = `36${Date.now()}`;
      await db
        .insert(workspaceSecret)
        .values([secret(orgA, sallaMerchantMarker(merchant), merchant)]);
      const buyer = await customer(orgA, agentA, connA);
      const cart = { ...sallaCart(buyer.mobile), merchant: Number(merchant) };
      await postSalla(cart);
      expect((await cartOf(orgA, String(cart.data.id)))?.status).toBe(
        "pending",
      );
      await db
        .delete(workspaceSecret)
        .where(
          and(
            eq(workspaceSecret.workspaceId, orgA),
            eq(workspaceSecret.name, sallaMerchantMarker(merchant)),
          ),
        );
      await pass(later(31));
      expect(await outbound(buyer.conversationId)).toEqual([]);
      expect(await cartOf(orgA, String(cart.data.id))).toMatchObject({
        status: "skipped",
        reason: "store_disconnected",
        phone: null,
      });
    });
  });

  it("reports recovered orders and revenue per store", async () => {
    const report = await json<{
      stores: {
        platform: string;
        store: string;
        carts: number;
        reminded: number;
        recovered: number;
        revenue: { currency: string | null; amount: number }[];
      }[];
    }>(call(owner, "GET", settingsPath(orgA)), 200);
    const shop = report.stores.find((s) => s.store === SHOP_A);
    const salla = report.stores.find((s) => s.store === MERCHANT_A);
    expect(shop).toMatchObject({
      platform: "shopify",
      recovered: 1,
      revenue: [{ currency: "SAR", amount: 250 }],
    });
    expect(shop!.reminded).toBeGreaterThanOrEqual(3);
    expect(salla).toMatchObject({
      platform: "salla",
      recovered: 1,
      revenue: [{ currency: "SAR", amount: 230.5 }],
    });
    // Another workspace sees none of it.
    await json(call(teammate, "GET", settingsPath(orgB)), 403);
  });
});
