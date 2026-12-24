/**
 * Issue #1033: Baynun staff grant a Founding-50 seat by hand. The admin and
 * billing routes and the seats run on a real Postgres with Stripe selected;
 * only the Stripe SDK (and Moyasar's HTTP API) is a stand-in, so what Stripe
 * itself charges is not proven here.
 */
import { createHmac } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { auth } from "@workspace/auth/server";
import { and, count, desc, eq, inArray, like } from "@workspace/db";
import {
  agent,
  auditEvent,
  channelConnection,
  customer,
  foundingSeat,
  member as memberTable,
  organization,
  paymentAttempt,
  paymentEvent,
  storeIdentity,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import {
  FOUNDING_LOCK_TIMEOUT_MS,
  lockFoundingSeats,
} from "./founding-seat-lock";
import { createMoyasarSimulator } from "./moyasar-simulator";

interface FakeSession {
  id: string;
  customer: string;
  mode: string;
  status: string;
  payment_status: string;
  amount_total: number;
  metadata: Record<string, string>;
  discounts?: { coupon: string }[];
  subscription: string | null;
}

const { list, stripeStub } = vi.hoisted(() => ({
  /** Like the SDK's lists: awaitable and auto-paginating. */
  list: <T>(data: T[]) =>
    Object.assign(Promise.resolve({ data, has_more: false }), {
      [Symbol.asyncIterator]: () => data.values(),
    }),
  stripeStub: {
    customers: new Map<string, { id: string }>(),
    subscriptions: new Map<string, { id: string; status: string }>(),
    sessions: [] as FakeSession[],
    /** Runs inside `sessions.create`, before it answers. */
    onCreate: null as null | (() => Promise<unknown>),
    /** Added to what Stripe would charge (a wrong price or coupon). */
    drift: 0,
    costs: new Map<string, number>(),
    /** The call Stripe does not answer in time. */
    timeout: null as null | "list" | "expire" | "retrieve",
    /** How long closing one checkout takes. */
    expireMs: 0,
    /** Request options of the list, expire and retrieve calls. */
    options: [] as unknown[],
    limited: (call: "list" | "expire" | "retrieve", options: unknown) => {
      stripeStub.options.push(options);
      if (stripeStub.timeout !== call) return;
      throw Object.assign(new Error("Request aborted due to timeout"), {
        type: "StripeConnectionError",
      });
    },
  },
}));

vi.mock("../../../billing/web/src/providers/stripe/sdk", async (orig) => {
  // Typed locally: a type import would pull billing-web's sources into this
  // package's program.
  const actual = await orig<{ stripe: () => { webhooks: object } }>();
  const fake = {
    get webhooks() {
      return actual.stripe().webhooks;
    },
    prices: {
      list: ({ lookup_keys: [key = ""] }: { lookup_keys: string[] }) =>
        Promise.resolve({ data: [{ id: `price_${key}` }] }),
    },
    customers: {
      create: (data: Record<string, unknown>) => {
        const created = { ...data, id: `cus_${crypto.randomUUID()}` };
        stripeStub.customers.set(created.id, created);
        return Promise.resolve(created);
      },
      retrieve: (id: string) => Promise.resolve(stripeStub.customers.get(id)),
    },
    checkout: {
      sessions: {
        create: async (params: {
          customer: string;
          mode: string;
          metadata?: Record<string, string>;
          discounts?: { coupon: string }[];
          line_items: { price: string }[];
        }) => {
          const cost =
            stripeStub.costs.get(
              params.line_items[0]!.price.replace("price_", ""),
            ) ?? 0;
          const session: FakeSession = {
            id: `cs_${crypto.randomUUID()}`,
            customer: params.customer,
            mode: params.mode,
            status: "open",
            payment_status: "unpaid",
            amount_total:
              (params.discounts?.length ? cost / 2 : cost) + stripeStub.drift,
            metadata: params.metadata ?? {},
            discounts: params.discounts,
            subscription: null,
          };
          stripeStub.sessions.push(session);
          await stripeStub.onCreate?.();
          return { ...session, url: `https://checkout.test/${session.id}` };
        },
        list: (
          { customer, status }: { customer?: string; status?: string },
          options?: unknown,
        ) => {
          stripeStub.limited("list", options);
          return list(
            stripeStub.sessions.filter(
              (s) =>
                (!customer || s.customer === customer) &&
                (!status || s.status === status),
            ),
          );
        },
        expire: async (id: string, _params?: unknown, options?: unknown) => {
          stripeStub.limited("expire", options);
          if (stripeStub.expireMs) {
            await new Promise((done) => setTimeout(done, stripeStub.expireMs));
          }
          const session = stripeStub.sessions.find((s) => s.id === id);
          // Stripe refuses to expire a session that is not open.
          if (session?.status !== "open") {
            throw Object.assign(new Error("session is not open"), {
              type: "StripeInvalidRequestError",
            });
          }
          session.status = "expired";
          return session;
        },
      },
    },
    subscriptions: {
      retrieve: async (id: string, _params?: unknown, options?: unknown) => {
        stripeStub.limited("retrieve", options);
        return stripeStub.subscriptions.get(id);
      },
    },
    invoices: { list: () => list([]) },
  };
  return { stripe: () => fake };
});

vi.mock("@workspace/billing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/billing")>()),
  // Paid checkout ships off; the owner opens it.
  PAID_CHECKOUT_ENABLED: true,
}));

const { appRouter } = await import("../index");
const { strategy: moyasar } = await import("@workspace/billing-web/moyasar");
const { FOUNDING_OFFER, addVat, config, foundingPrice } =
  await import("@workspace/billing");

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const STARTER = "starter-month-usd";
const STARTER_SAR = "starter-month-sar";
const LIST = 3_900;
const FOUNDING = 1_950;
const userIds: string[] = [];
const orgIds: string[] = [];
const sim = createMoyasarSimulator(globalThis.fetch);

interface Actor {
  id: string;
  cookie: string;
}

interface Status {
  isGranted: boolean;
  isUsed: boolean;
  taken: number;
  limit: number;
  isOpen: boolean;
}

interface Offer {
  reason: string;
  months: number;
  isLostOnCancel: boolean;
  quotes: {
    variantId: string;
    net: number;
    vat: number | null;
    total: number;
    isFounding: boolean;
  }[];
}

const signIn = async (label: string, role?: "admin"): Promise<Actor> => {
  const email = `grant-${label}-${RUN_ID}@example.com`;
  const { user: created } = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: label },
  });
  userIds.push(created.id);
  await db
    .update(user)
    .set({ emailVerified: true, ...(role ? { role } : {}) })
    .where(eq(user.id, created.id));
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
  return { id: created.id, cookie };
};

const call = (
  actor: Actor | null,
  path: string,
  { method = "GET", body }: { method?: string; body?: unknown } = {},
) =>
  appRouter.request(`${ORIGIN}${path}`, {
    method,
    headers: {
      ...(actor ? { cookie: actor.cookie } : {}),
      origin: ORIGIN,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

let admin: Actor;
let admin2: Actor;
let owner: Actor;
let outsider: Actor;
let member: Actor;

/** A workspace owned by `owner`; no store identity unless given. */
const createOrg = async (label: string, identities: string[] = []) => {
  const res = await call(owner, "/api/auth/organization/create", {
    method: "POST",
    body: { name: `Grant ${label}`, slug: `grant-${label}-${RUN_ID}` },
  });
  expect(res.status).toBe(200);
  const { id } = (await res.json()) as { id: string };
  orgIds.push(id);
  for (const identity of identities) await proveStore(id, identity);
  return id;
};
/** Straight to the table: no seat is told, unlike a store connect. */
const proveStore = (org: string, identity: string) =>
  db
    .insert(storeIdentity)
    .values({ workspaceId: org, identityHash: `${identity}-${RUN_ID}` });

const seatPath = (org: string) => `/api/admin/organizations/${org}/founding`;
const grant = (org: string, actor: Actor | null = admin) =>
  call(actor, seatPath(org), { method: "POST" });
const withdraw = (org: string, actor: Actor | null = admin) =>
  call(actor, seatPath(org), { method: "DELETE" });
const statusOf = async (org: string) =>
  (await (await call(admin, seatPath(org))).json()) as Status;

const offerOf = async (org: string, actor = owner) => {
  const res = await call(actor, `/api/billing/founding?referenceId=${org}`);
  expect(res.status).toBe(200);
  return (await res.json()) as Offer;
};
const quoteOf = async (org: string, variantId = STARTER) =>
  (await offerOf(org)).quotes.find((q) => q.variantId === variantId)!;

const checkout = (org: string, shownTotal?: number, variantId = STARTER) =>
  call(owner, "/api/billing/checkout", {
    method: "POST",
    body: {
      variant: { id: variantId },
      referenceId: org,
      ...(shownTotal === undefined ? {} : { shownTotal }),
      redirect: { success: `${ORIGIN}/ok`, cancel: `${ORIGIN}/no` },
    },
  });

const codeOf = async (res: Response) =>
  ((await res.json()) as { code?: string }).code;

const seatOf = async (org: string) =>
  (
    await db
      .select()
      .from(foundingSeat)
      .where(eq(foundingSeat.workspaceId, org))
  )[0] ?? null;
const seatCount = async () =>
  (await db.select({ n: count() }).from(foundingSeat))[0]!.n;

const audits = (org: string) =>
  db
    .select({ action: auditEvent.action, actorId: auditEvent.actorId })
    .from(auditEvent)
    .where(
      and(
        eq(auditEvent.workspaceId, org),
        like(auditEvent.action, "billing.founding_seat.%"),
      ),
    )
    .orderBy(auditEvent.sequenceNumber);

/** Moyasar checkouts, newest first. */
const attemptsOf = (org: string) =>
  db
    .select()
    .from(paymentAttempt)
    .where(eq(paymentAttempt.referenceId, org))
    .orderBy(desc(paymentAttempt.createdAt));

const sessionsOf = async (org: string) => {
  const [row] = await db
    .select()
    .from(customer)
    .where(eq(customer.referenceId, org));
  return stripeStub.sessions.filter((s) => s.customer === row?.externalId);
};

/** The customer pays; Stripe's webhook is not delivered yet. */
const payAtStripe = (session: FakeSession, variantId = STARTER) => {
  const start = Math.floor(Date.now() / 1000);
  const id = `sub_${crypto.randomUUID()}`;
  stripeStub.subscriptions.set(id, {
    id,
    status: "active",
    customer: session.customer,
    metadata: session.metadata,
    trial_start: null,
    trial_end: null,
    items: {
      data: [
        {
          price: { metadata: { variant_id: variantId } },
          current_period_start: start,
          current_period_end: start + 30 * 24 * 3600,
        },
      ],
    },
  } as { id: string; status: string });
  Object.assign(session, {
    status: "complete",
    payment_status: "paid",
    subscription: id,
  });
};

const deliver = (session: FakeSession) => {
  const payload = JSON.stringify({
    id: `evt_${crypto.randomUUID()}`,
    object: "event",
    type: "checkout.session.completed",
    data: { object: session },
  });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", "whsec_ci_not_a_real_secret")
    .update(`${t}.${payload}`)
    .digest("hex");
  return appRouter.request(`${ORIGIN}/api/billing/webhook/stripe`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "stripe-signature": `t=${t},v1=${v1}`,
    },
    body: payload,
  });
};

/** Takes every free seat but `leave`, by stores that already paid. */
const fillSeats = async (leave: number) => {
  const taken = new Set(
    (await db.select({ seat: foundingSeat.seat }).from(foundingSeat)).map(
      (row) => row.seat,
    ),
  );
  const now = new Date();
  const free = Array.from({ length: FOUNDING_OFFER.stores }, (_, i) => i + 1)
    .filter((seat) => !taken.has(seat))
    .slice(leave);
  await db.insert(foundingSeat).values(
    free.map((seat) => ({
      seat,
      planId: "starter",
      startsAt: now,
      endsAt: new Date(now.getTime() + 730 * DAY_MS),
    })),
  );
};

let unlock: () => Promise<void>;

beforeAll(async () => {
  unlock = await lockFoundingSeats();
  vi.stubGlobal("fetch", sim.fetch);
  for (const variant of config.plans.flatMap((plan) => plan.variants)) {
    if ("cost" in variant) stripeStub.costs.set(variant.id, variant.cost);
  }
  admin = await signIn("admin", "admin");
  admin2 = await signIn("admin2", "admin");
  owner = await signIn("owner");
  outsider = await signIn("outsider");
  member = await signIn("member");
}, FOUNDING_LOCK_TIMEOUT_MS);

beforeEach(async () => {
  await db.delete(foundingSeat);
  stripeStub.onCreate = null;
  stripeStub.drift = 0;
  stripeStub.timeout = null;
  stripeStub.expireMs = 0;
  stripeStub.options = [];
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await db.delete(foundingSeat);
  if (orgIds.length) {
    await db
      .delete(paymentAttempt)
      .where(inArray(paymentAttempt.referenceId, orgIds));
    await db
      .delete(paymentEvent)
      .where(inArray(paymentEvent.referenceId, orgIds));
    await db.delete(customer).where(inArray(customer.referenceId, orgIds));
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  await unlock();
});

describe("a granted seat at Stripe checkout (#1033)", () => {
  it("a granted workspace sees and pays the founding price and uses one seat", async () => {
    const org = await createOrg("pays");
    expect((await grant(org)).status).toBe(200);
    expect(await statusOf(org)).toMatchObject({
      isGranted: true,
      isUsed: false,
      taken: 1,
      limit: 50,
      isOpen: true,
    });

    // Before leaving the app: the price, VAT, the lock and the reason.
    const offer = await offerOf(org);
    expect(offer).toMatchObject({ reason: "granted", months: 24 });
    expect(await quoteOf(org)).toMatchObject({
      isFounding: true,
      net: FOUNDING,
      vat: null,
      total: FOUNDING,
    });
    expect(await quoteOf(org, "starter-year-usd")).toMatchObject({
      isFounding: true,
      total: 19_500,
    });

    const res = await checkout(org, FOUNDING);
    expect(res.status).toBe(200);
    const [session] = await sessionsOf(org);
    expect(session).toMatchObject({
      amount_total: FOUNDING,
      discounts: [{ coupon: "founding-50-starter" }],
    });

    payAtStripe(session!);
    expect((await deliver(session!)).status).toBe(200);
    const seat = await seatOf(org);
    expect(seat).toMatchObject({ planId: "starter", attemptId: session!.id });
    expect(seat?.startsAt).not.toBeNull();
    expect(await seatCount()).toBe(1);
    expect(await statusOf(org)).toMatchObject({ isUsed: true, taken: 1 });

    // What the page says before paying: coming back is at list price.
    expect(offer.isLostOnCancel).toBe(true);
    expect(await quoteOf(org)).toMatchObject({ isFounding: false });
  });

  it("an ungranted workspace sees the list price and why, and pays it", async () => {
    const org = await createOrg("list");
    expect(await offerOf(org)).toMatchObject({ reason: "none" });
    expect(await quoteOf(org)).toMatchObject({
      isFounding: false,
      net: LIST,
      total: LIST,
    });
    expect((await checkout(org, LIST)).status).toBe(200);
    const [session] = await sessionsOf(org);
    expect(session).toMatchObject({ amount_total: LIST });
    expect(session?.discounts).toBeUndefined();
    expect(await seatOf(org)).toBeNull();
  });

  it("the client cannot ask for the founding price: a wrong amount is refused", async () => {
    const org = await createOrg("forged");
    const res = await checkout(org, FOUNDING);
    expect(res.status).toBe(409);
    expect(await codeOf(res)).toBe("billing:error.priceChanged");
    expect(await sessionsOf(org)).toHaveLength(0);
    expect(await seatOf(org)).toBeNull();
  });

  it("a plan checkout must say the total it showed; nothing is opened without it", async () => {
    const org = await createOrg("silent", ["silent"]);
    for (const variantId of [STARTER, STARTER_SAR, "starter-year-usd"]) {
      const res = await checkout(org, undefined, variantId);
      expect(res.status).toBe(409);
      expect(await codeOf(res)).toBe("billing:error.priceChanged");
    }
    expect(await sessionsOf(org)).toHaveLength(0);
    expect(await seatOf(org)).toBeNull();
  });

  it("a refused total takes no seat", async () => {
    // It can claim a seat by its proven store, but was shown the list price.
    const org = await createOrg("stale-page", ["stale-page"]);
    const res = await checkout(org, LIST);
    expect(res.status).toBe(409);
    expect(await codeOf(res)).toBe("billing:error.priceChanged");
    expect(await seatOf(org)).toBeNull();
  });

  it("refuses when Stripe would charge another amount than the one shown", async () => {
    const org = await createOrg("drift");
    await grant(org);
    stripeStub.drift = 1;
    const res = await checkout(org, FOUNDING);
    expect(res.status).toBe(409);
    // Not "price changed": reloading the page would not help.
    expect(await codeOf(res)).toBe("billing:error.paymentUnavailable");
    expect((await sessionsOf(org)).map((s) => s.status)).toEqual(["expired"]);
    // The grant is still there for the next try.
    expect((await seatOf(org))?.startsAt).toBeNull();
  });

  it("an abandoned checkout or an unused grant keeps the seat", async () => {
    const org = await createOrg("abandoned");
    await grant(org);
    expect((await checkout(org, FOUNDING)).status).toBe(200);
    vi.useFakeTimers({
      now: new Date(Date.now() + 3 * DAY_MS),
      toFake: ["Date"],
    });

    // Another store's checkout frees expired reservations, not grants.
    await checkout(await createOrg("sweeper", ["sweeper"]), FOUNDING);
    expect(await seatOf(org)).not.toBeNull();
    expect((await checkout(org, FOUNDING)).status).toBe(200);
    const sessions = await sessionsOf(org);
    expect(sessions.map((s) => s.status)).toEqual(["expired", "open"]);
    expect(sessions[1]?.amount_total).toBe(FOUNDING);
  });

  it("after the deadline a grant gives nothing and none can be made", async () => {
    const org = await createOrg("late");
    const other = await createOrg("late-other");
    await grant(org);
    vi.useFakeTimers({
      now: FOUNDING_OFFER.signBefore,
      toFake: ["Date"],
    });
    const { quotePlans } = await import("@workspace/billing-web/server");
    expect(await quotePlans(org)).toMatchObject({
      reason: "closed",
      quotes: expect.arrayContaining([
        expect.objectContaining({ variantId: STARTER, total: LIST }),
      ]),
    });
    const { grantFoundingSeat } = await import("../modules/billing/founding");
    await expect(
      grantFoundingSeat({ workspaceId: other, actor: { userId: admin.id } }),
    ).rejects.toMatchObject({
      status: 409,
      code: "billing:error.foundingClosed",
    });
  });
});

describe("granting and taking back a seat (#1033)", () => {
  it("only Baynun staff may read, grant or take back a seat", async () => {
    const org = await createOrg("roles");
    await db.insert(memberTable).values({
      id: crypto.randomUUID(),
      organizationId: org,
      userId: member.id,
      role: "member",
      createdAt: new Date(),
    });
    for (const [actor, status] of [
      [null, 401],
      [owner, 403],
      [member, 403],
      [outsider, 403],
    ] as const) {
      expect((await grant(org, actor)).status).toBe(status);
      expect((await call(actor, seatPath(org))).status).toBe(status);
    }
    expect(await seatOf(org)).toBeNull();
    await grant(org);
    for (const actor of [null, owner, member, outsider]) {
      expect((await withdraw(org, actor)).ok).toBe(false);
    }
    expect(await seatOf(org)).not.toBeNull();
    expect(await audits(org)).toHaveLength(1);

    // The price is the workspace's own: who may buy may read it.
    const path = `/api/billing/founding?referenceId=${org}`;
    expect((await call(outsider, path)).status).toBe(403);
    expect((await call(member, path)).status).toBe(403);
    expect((await call(null, path)).status).toBe(401);
  });

  it("writes who granted and who took back to the audit log, once each", async () => {
    const org = await createOrg("audit");
    expect((await grant(org)).status).toBe(200);
    // The same grant again changes nothing.
    expect((await grant(org, admin2)).status).toBe(200);
    expect(await seatCount()).toBe(1);
    expect((await withdraw(org, admin2)).status).toBe(200);
    expect(await seatOf(org)).toBeNull();
    expect(await audits(org)).toEqual([
      { action: "billing.founding_seat.granted", actorId: admin.id },
      { action: "billing.founding_seat.withdrawn", actorId: admin2.id },
    ]);
    const again = await withdraw(org);
    expect(again.status).toBe(409);
    expect(await codeOf(again)).toBe("billing:error.foundingNotGranted");
  });

  it("an unknown workspace is not found", async () => {
    expect((await grant("no-such-workspace")).status).toBe(404);
  });

  it("taking back closes the open founding checkout, so it cannot be paid", async () => {
    const org = await createOrg("back");
    await grant(org);
    await checkout(org, FOUNDING);
    expect((await withdraw(org)).status).toBe(200);
    expect((await sessionsOf(org)).map((s) => s.status)).toEqual(["expired"]);
    expect(await quoteOf(org)).toMatchObject({ isFounding: false });
    expect((await checkout(org, LIST)).status).toBe(200);
  });

  it("a seat being paid for, or already used, cannot be taken back", async () => {
    const org = await createOrg("paying");
    await grant(org);
    await checkout(org, FOUNDING);
    const [session] = await sessionsOf(org);
    payAtStripe(session!);
    const inProgress = await withdraw(org);
    expect(inProgress.status).toBe(409);
    expect(await codeOf(inProgress)).toBe(
      "billing:error.foundingPaymentInProgress",
    );
    expect(await seatOf(org)).not.toBeNull();

    expect((await deliver(session!)).status).toBe(200);
    const used = await withdraw(org);
    expect(used.status).toBe(409);
    expect(await codeOf(used)).toBe("billing:error.foundingSeatUsed");
    expect((await seatOf(org))?.startsAt).not.toBeNull();
  });

  it.each(["list", "expire", "retrieve"] as const)(
    "Stripe not answering (%s) keeps the seat and tells the admin so",
    async (call) => {
      const org = await createOrg(`slow-${call}`);
      await grant(org);
      await checkout(org, FOUNDING);
      if (call === "retrieve") payAtStripe((await sessionsOf(org))[0]!);
      stripeStub.timeout = call;
      const res = await withdraw(org);
      expect(res.status).toBe(502);
      expect(await codeOf(res)).toBe("billing:error.foundingCheckoutOpen");
      expect(await statusOf(org)).toMatchObject({ isGranted: true, taken: 1 });
      expect(await audits(org)).toHaveLength(1);
    },
  );

  it("taking back waits only briefly for Stripe: the seat is locked meanwhile", async () => {
    const org = await createOrg("brief");
    await grant(org);
    await checkout(org, FOUNDING);
    await checkout(org, FOUNDING);
    payAtStripe((await sessionsOf(org))[1]!);
    stripeStub.options = [];
    await withdraw(org);
    await grant(org);
    // Lists of open and complete sessions, and the paid subscription.
    expect(stripeStub.options).toHaveLength(3);
    const open = await createOrg("brief-open");
    await grant(open);
    await checkout(open, FOUNDING);
    stripeStub.options.length = 3;
    expect((await withdraw(open)).status).toBe(200);
    expect(stripeStub.options).toHaveLength(6);
    for (const options of stripeStub.options) {
      const { timeout, maxNetworkRetries } = options as {
        timeout: number;
        maxNetworkRetries: number;
      };
      expect(maxNetworkRetries).toBe(0);
      expect(timeout).toBeGreaterThan(0);
      expect(timeout).toBeLessThanOrEqual(8_000);
    }
  });

  it("several slow checkouts share one deadline: the seat is kept", async () => {
    const org = await createOrg("slow-many");
    await grant(org);
    await checkout(org, FOUNDING);
    const [first] = await sessionsOf(org);
    for (let extra = 0; extra < 4; extra += 1) {
      stripeStub.sessions.push({ ...first!, id: `cs_${crypto.randomUUID()}` });
    }
    // Each answers well in time, all five together do not.
    stripeStub.expireMs = 3_000;
    const startedAt = Date.now();
    const res = await withdraw(org);
    expect(Date.now() - startedAt).toBeLessThan(10_000);
    expect(res.status).toBe(502);
    expect(await codeOf(res)).toBe("billing:error.foundingCheckoutOpen");
    expect(await statusOf(org)).toMatchObject({ isGranted: true });
    // Nothing more is closed for a withdrawal that was refused.
    await new Promise((done) => setTimeout(done, 3_500));
    const open = (await sessionsOf(org)).filter((s) => s.status === "open");
    expect(open).toHaveLength(2);
  }, 30_000);

  it("a seat the store reserved itself is not staff's to take back", async () => {
    const org = await createOrg("own", ["own"]);
    expect((await checkout(org, FOUNDING)).status).toBe(200);
    const res = await withdraw(org);
    expect(res.status).toBe(409);
    expect(await codeOf(res)).toBe("billing:error.foundingNotGranted");
    expect(await seatOf(org)).toMatchObject({ startsAt: null });
    expect((await sessionsOf(org)).map((s) => s.status)).toEqual(["open"]);
  });

  it("a seat taken back while a checkout opens: no founding link is given out", async () => {
    const org = await createOrg("mid");
    await grant(org);
    stripeStub.onCreate = async () => {
      stripeStub.onCreate = null;
      // As if the withdrawal listed the open checkouts just before this one.
      await db.delete(foundingSeat).where(eq(foundingSeat.workspaceId, org));
    };
    const res = await checkout(org, FOUNDING);
    expect(res.status).toBe(409);
    expect((await sessionsOf(org)).map((s) => s.status)).toEqual(["expired"]);
  });

  it("a withdrawal and a checkout at the same moment never leave a payable founding link without a seat", async () => {
    for (let round = 0; round < 5; round += 1) {
      const org = await createOrg(`wc${round}`);
      await grant(org);
      await Promise.all([checkout(org, FOUNDING), withdraw(org)]);
      const open = (await sessionsOf(org)).filter(
        (s) => s.status === "open" && s.discounts?.length,
      );
      const isHeld = (await seatOf(org)) !== null;
      expect(isHeld ? 0 : open.length).toBe(0);
    }
  });

  it("a workspace that already pays cannot use a seat, so none is granted", async () => {
    const org = await createOrg("subscribed");
    await checkout(org, LIST);
    const [session] = await sessionsOf(org);
    payAtStripe(session!);
    await deliver(session!);
    const res = await grant(org);
    expect(res.status).toBe(409);
    expect(await codeOf(res)).toBe("billing:error.foundingAlreadyPaying");
    expect(await seatCount()).toBe(0);
  });

  it("a store holding a seat in another workspace gets no second one", async () => {
    const first = await createOrg("biz-a", ["biz"]);
    const second = await createOrg("biz-b", ["biz"]);
    expect((await grant(first)).status).toBe(200);
    const res = await grant(second);
    expect(res.status).toBe(409);
    expect(await codeOf(res)).toBe("billing:error.foundingStoreHasSeat");
  });

  it("a deleted workspace gives its unused seat back; a used one stays taken", async () => {
    const org = await createOrg("deleted");
    await grant(org);
    await db.delete(organization).where(eq(organization.id, org));
    await fillSeats(0);
    expect(await seatCount()).toBe(50);
    const heir = await createOrg("heir");
    // The admin screen must not call it full: the next grant frees the seat.
    expect(await statusOf(heir)).toMatchObject({ taken: 49 });
    expect((await grant(heir)).status).toBe(200);
    expect(await seatCount()).toBe(50);
    expect((await grant(await createOrg("heir-2"))).status).toBe(409);
  });
});

describe("a granted seat remembers its store (#1033)", () => {
  const pay = async (org: string) => {
    expect((await checkout(org, FOUNDING)).status).toBe(200);
    const session = (await sessionsOf(org)).at(-1)!;
    payAtStripe(session);
    return deliver(session);
  };
  const connect = async (org: string, id: string) => {
    const { claimTrialIdentity } =
      await import("../modules/billing/trial-identity");
    await db.transaction((tx) =>
      claimTrialIdentity(tx, org, { kind: "salla", id: `${id}-${RUN_ID}` }),
    );
  };

  it("an identity proven before the payment is on the seat once it starts", async () => {
    const org = await createOrg("id-start");
    await grant(org);
    expect((await seatOf(org))?.identityHash).toBeNull();
    await proveStore(org, "id-start");
    expect((await pay(org)).status).toBe(200);
    expect(await seatOf(org)).toMatchObject({
      identityHash: `id-start-${RUN_ID}`,
      planId: "starter",
    });
  });

  it.each(["granted", "paid"] as const)(
    "a store connected to a %s seat is on it, and gets no second one after deletion",
    async (state) => {
      const org = await createOrg(`id-${state}`);
      await grant(org);
      if (state === "paid") expect((await pay(org)).status).toBe(200);
      await connect(org, `id-${state}`);
      expect((await seatOf(org))?.identityHash).not.toBeNull();
      if (state === "granted") return;
      await db.delete(organization).where(eq(organization.id, org));
      const again = await createOrg("id-again");
      await connect(again, `id-${state}`);
      expect(await codeOf(await grant(again))).toBe(
        "billing:error.foundingStoreHasSeat",
      );
    },
  );

  it("the backfill gives a granted seat a WhatsApp number recorded before", async () => {
    const { backfillStoreIdentities } =
      await import("../modules/billing/store-identity-backfill");
    const { hashTrialIdentity } =
      await import("../modules/billing/trial-identity");
    const org = await createOrg("id-known");
    await grant(org);
    const phoneNumberId = `known-${RUN_ID}`;
    const identityHash = hashTrialIdentity({
      kind: "whatsapp",
      id: phoneNumberId,
    });
    await db.insert(storeIdentity).values({ workspaceId: org, identityHash });
    const [row] = await db
      .insert(agent)
      .values({ workspaceId: org, name: "Known", slug: phoneNumberId })
      .returning({ id: agent.id });
    await db.insert(channelConnection).values({
      workspaceId: org,
      agentId: row!.id,
      status: "connected",
      phoneNumberId,
    });
    expect(
      await backfillStoreIdentities({ workspaceIds: [org] }),
    ).toMatchObject({ recorded: 0, alreadyRecorded: 1 });
    expect((await seatOf(org))?.identityHash).toBe(identityHash);
  });

  it("an identity on another seat stops neither the payment nor the connect", async () => {
    const holder = await createOrg("id-holder", ["id-shared"]);
    await grant(holder);
    const org = await createOrg("id-second");
    await grant(org);
    await proveStore(org, "id-shared");
    expect((await pay(org)).status).toBe(200);
    expect(await seatOf(org)).toMatchObject({ identityHash: null });
    expect((await seatOf(org))?.startsAt).not.toBeNull();
    expect((await seatOf(holder))?.identityHash).toBe(`id-shared-${RUN_ID}`);

    const first = await createOrg("id-first");
    const third = await createOrg("id-third");
    await grant(first);
    await grant(third);
    await connect(first, "id-late");
    await connect(third, "id-late");
    expect((await seatOf(first))?.identityHash).not.toBeNull();
    expect(await seatOf(third)).toMatchObject({ identityHash: null });
  });

  it("a payment and a connect at the same moment both succeed", async () => {
    for (let round = 0; round < 5; round += 1) {
      const org = await createOrg(`id-race${round}`);
      await grant(org);
      const [paid] = await Promise.all([
        pay(org),
        connect(org, `id-race${round}`),
      ]);
      expect(paid.status).toBe(200);
      expect((await seatOf(org))?.startsAt).not.toBeNull();
    }
  });
});

describe("a total Stripe would not charge holds no seat (#1033)", () => {
  // SAR as long as #1042 is open: the page adds VAT, Stripe's price has none.
  const SAR = addVat(foundingPrice(14_900));
  const refusedIn = async (org: string) => {
    const res = await checkout(org, SAR, STARTER_SAR);
    expect(res.status).toBe(409);
    expect(await codeOf(res)).toBe("billing:error.paymentUnavailable");
  };

  it("a refused proven store holds no seat and can still buy in USD", async () => {
    const org = await createOrg("sar", ["sar"]);
    await refusedIn(org);
    expect(await seatOf(org)).toBeNull();
    expect((await sessionsOf(org)).map((s) => s.status)).toEqual(["expired"]);

    expect((await checkout(org, FOUNDING)).status).toBe(200);
    const session = (await sessionsOf(org)).at(-1)!;
    expect(session).toMatchObject({ status: "open", amount_total: FOUNDING });
    payAtStripe(session);
    expect((await deliver(session)).status).toBe(200);
    expect((await seatOf(org))?.startsAt).not.toBeNull();
  });

  it("three refused stores leave the last three seats free", async () => {
    await fillSeats(3);
    for (const label of ["sar-1", "sar-2", "sar-3"]) {
      await refusedIn(await createOrg(label, [label]));
    }
    expect(await seatCount()).toBe(47);
  });

  it("a granted seat, and one an earlier checkout holds, stay", async () => {
    const granted = await createOrg("sar-granted", ["sar-granted"]);
    await grant(granted);
    await refusedIn(granted);
    expect(await statusOf(granted)).toMatchObject({ isGranted: true });

    const earlier = await createOrg("sar-earlier", ["sar-earlier"]);
    await checkout(earlier, FOUNDING);
    const held = await seatOf(earlier);
    await refusedIn(earlier);
    expect(await seatOf(earlier)).toMatchObject({
      seat: held!.seat,
      attemptId: held!.attemptId,
    });
  });

  it("another checkout bound to the seat meanwhile keeps it", async () => {
    const org = await createOrg("sar-two-tabs", ["sar-two-tabs"]);
    stripeStub.onCreate = async () => {
      stripeStub.onCreate = null;
      await db
        .update(foundingSeat)
        .set({ attemptId: "cs_other_tab" })
        .where(eq(foundingSeat.workspaceId, org));
    };
    await refusedIn(org);
    expect(await seatOf(org)).toMatchObject({ attemptId: "cs_other_tab" });
  });

  it("a session that cannot be closed keeps its seat until the next try closes it", async () => {
    const org = await createOrg("sar-stuck", ["sar-stuck"]);
    stripeStub.timeout = "expire";
    // The same answer, and never a link to pay.
    await refusedIn(org);
    expect((await sessionsOf(org)).map((s) => s.status)).toEqual(["open"]);
    expect(await seatOf(org)).toMatchObject({ startsAt: null });

    stripeStub.timeout = null;
    await refusedIn(org);
    expect((await sessionsOf(org)).map((s) => s.status)).toEqual([
      "expired",
      "expired",
    ]);
    expect(await seatOf(org)).toBeNull();
  });
});

describe("the limit of 50 (#1033)", () => {
  it("a grant counts at once: the 51st is refused and its store sees why", async () => {
    await fillSeats(1);
    expect((await grant(await createOrg("fiftieth"))).status).toBe(200);
    const org = await createOrg("fifty-first");
    const res = await grant(org);
    expect(res.status).toBe(409);
    expect(await codeOf(res)).toBe("billing:error.foundingFull");
    expect(await statusOf(org)).toMatchObject({ isGranted: false, taken: 50 });
    expect(await offerOf(org)).toMatchObject({ reason: "full" });
    expect(await seatCount()).toBe(50);
  });

  it("two admins and a checkout racing for the last seat: exactly one gets it", async () => {
    for (let round = 0; round < 5; round += 1) {
      await db.delete(foundingSeat);
      await fillSeats(1);
      const [a, b, store] = await Promise.all([
        createOrg(`race-a${round}`),
        createOrg(`race-b${round}`),
        createOrg(`race-s${round}`, [`race-s${round}`]),
      ]);
      const [first, second] = await Promise.all([
        grant(a),
        grant(b, admin2),
        checkout(store, FOUNDING),
      ]);
      expect(await seatCount()).toBe(50);
      const winners = [first.ok, second.ok, !!(await seatOf(store))];
      expect(winners.filter(Boolean)).toHaveLength(1);
      const discounted = (await sessionsOf(store)).filter(
        (s) => s.discounts?.length,
      );
      expect(discounted).toHaveLength(winners[2] ? 1 : 0);
    }
  });

  it("ten grants at once for the last three seats: three get one, seven are refused", async () => {
    await fillSeats(3);
    const orgs = await Promise.all(
      Array.from({ length: 10 }, (_, index) => createOrg(`rush-${index}`)),
    );
    const results = await Promise.all(
      orgs.map(async (org, index) => grant(org, index % 2 ? admin2 : admin)),
    );
    const withStatus = (status: number) =>
      results.filter((res) => res.status === status);
    expect(withStatus(200)).toHaveLength(3);
    expect(withStatus(409)).toHaveLength(7);
    expect(await seatCount()).toBe(50);
  });

  it("the same workspace granted by two admins at once uses one seat", async () => {
    const org = await createOrg("twice");
    const results = await Promise.all([grant(org), grant(org, admin2)]);
    expect(results.map((res) => res.status)).toEqual([200, 200]);
    expect(await seatCount()).toBe(1);
    expect(await audits(org)).toHaveLength(1);
  });
});

describe("a granted seat on Moyasar (#1033)", () => {
  const buy = (org: string, shownTotal?: number) =>
    moyasar.checkout({
      referenceId: org,
      variant: { id: STARTER_SAR },
      shownTotal,
      redirect: { success: `${ORIGIN}/ok`, cancel: `${ORIGIN}/no` },
      user: { id: owner.id, email: "owner@example.com" },
    });
  const webhook = (id: string, type = "payment_paid") =>
    moyasar.webhookHandler(
      new Request(`${ORIGIN}/api/billing/webhook/moyasar`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: crypto.randomUUID(),
          type,
          created_at: new Date().toISOString(),
          secret_token: "ci_only_not_a_real_moyasar_webhook_secret",
          live: false,
          data: { id, status: "paid", amount: 1, currency: "SAR" },
        }),
      }),
    );
  const TOTAL = addVat(foundingPrice(14_900));

  it("shows the founding price with VAT, charges it, and a refund frees the seat", async () => {
    const org = await createOrg("m-pays");
    await grant(org);
    const { reason, quotes } = await moyasar.quotePlans(org);
    expect(reason).toBe("granted");
    expect(quotes.find((q) => q.variantId === STARTER_SAR)).toMatchObject({
      isFounding: true,
      net: 7_450,
      vat: TOTAL - 7_450,
      total: TOTAL,
    });
    await buy(org, TOTAL);
    const [attempt] = await attemptsOf(org);
    await proveStore(org, "m-pays");
    expect(attempt).toMatchObject({ founding: true, amount: TOTAL });
    const payment = sim.pay(attempt!.providerInvoiceId!);
    expect((await webhook(payment.id)).status).toBe(200);
    expect((await seatOf(org))?.startsAt).not.toBeNull();
    expect(await seatCount()).toBe(1);
    // The identity of a store that connected after the grant is kept.
    expect((await seatOf(org))?.identityHash).toBe(`m-pays-${RUN_ID}`);

    sim.refund(payment.id, TOTAL);
    expect((await webhook(payment.id, "payment_refunded")).status).toBe(200);
    expect(await seatCount()).toBe(0);
  });

  it("a seat taken back while the invoice opens: it is cancelled, no link given", async () => {
    const org = await createOrg("m-mid");
    await grant(org);
    vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
      const res = await sim.fetch(...args);
      // As if the withdrawal listed the open invoices just before this one.
      await db.delete(foundingSeat).where(eq(foundingSeat.workspaceId, org));
      return res;
    });
    try {
      await expect(buy(org, TOTAL)).rejects.toMatchObject({
        status: 409,
        code: "billing:error.priceChanged",
      });
    } finally {
      vi.stubGlobal("fetch", sim.fetch);
    }
    const [attempt] = await attemptsOf(org);
    expect(attempt).toMatchObject({ founding: true, status: "failed" });
    expect(sim.invoices.get(attempt!.providerInvoiceId!)?.status).toBe(
      "canceled",
    );
  });

  it("refuses an amount other than the one shown, with nothing written", async () => {
    const org = await createOrg("m-forged");
    await expect(buy(org, TOTAL)).rejects.toMatchObject({
      status: 409,
      code: "billing:error.priceChanged",
    });
    expect(await attemptsOf(org)).toHaveLength(0);
  });

  it("a failed invoice keeps the grant", async () => {
    const org = await createOrg("m-failed");
    await grant(org);
    sim.failNext("/invoices", 500);
    await expect(buy(org)).rejects.toMatchObject({
      code: "billing:error.checkout",
    });
    expect(await seatOf(org)).toMatchObject({ startsAt: null });
    expect((await moyasar.quotePlans(org)).reason).toBe("granted");
  });

  it("taking back closes the open invoice; a paid one stops it", async () => {
    const org = await createOrg("m-back");
    await grant(org);
    await buy(org);
    const [attempt] = await attemptsOf(org);
    await moyasar.closeFoundingCheckouts(org);
    expect(sim.invoices.get(attempt!.providerInvoiceId!)?.status).toBe(
      "canceled",
    );
    expect((await attemptsOf(org))[0]).toMatchObject({ status: "expired" });

    await buy(org);
    const [paid] = await attemptsOf(org);
    sim.pay(paid!.providerInvoiceId!);
    await expect(moyasar.closeFoundingCheckouts(org)).rejects.toMatchObject({
      status: 409,
      code: "billing:error.foundingPaymentInProgress",
    });
  });

  it("quotes what checkout then charges, before and after the seat is used", async () => {
    const org = await createOrg("m-parity");
    await grant(org);
    await buy(org);
    const [first] = await attemptsOf(org);
    await webhook(sim.pay(first!.providerInvoiceId!).id);
    const { reason, quotes, isLostOnCancel } = await moyasar.quotePlans(org);
    expect(reason).toBe("used");
    // Moyasar gives a new checkout of the plan the founding price again.
    expect(isLostOnCancel).toBe(false);
    for (const variantId of [
      STARTER_SAR,
      "starter-year-sar",
      "growth-month-sar",
    ]) {
      const quote = quotes.find((q) => q.variantId === variantId)!;
      await moyasar.checkout({
        referenceId: org,
        variant: { id: variantId },
        shownTotal: quote.total,
        redirect: { success: `${ORIGIN}/ok`, cancel: `${ORIGIN}/no` },
        user: { id: owner.id, email: "owner@example.com" },
      });
      expect((await attemptsOf(org))[0]).toMatchObject({
        variantId,
        amount: quote.total,
        founding: quote.isFounding,
      });
    }
  });
});

describe("the published prices (#1033)", () => {
  it("half of every plan price is a whole halala or cent: no provider can round it differently", () => {
    for (const variant of config.plans.flatMap((plan) => plan.variants)) {
      if (!("cost" in variant)) continue;
      expect(foundingPrice(variant.cost) * 2).toBe(variant.cost);
    }
  });
});
