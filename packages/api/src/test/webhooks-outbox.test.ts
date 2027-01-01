/**
 * Issue #75: outbound webhooks through the transactional outbox. Endpoints
 * are managed over the real routes; the worker pass runs against Postgres
 * with the HTTP transport and DNS injected, so nothing leaves the machine.
 * Every query is scoped to this run's workspaces (the database is shared).
 */
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  allowedDomain,
  auditEvent,
  organization,
  outboxEvent,
  user,
  webhookEndpoint,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { DEFAULT_WEBHOOK_EVENTS } from "../lib/webhook-defaults";
import { setZapierEnabledForTest } from "../modules/public-api/zapier-flag";
import {
  assertWebhookUrlAllowed,
  dispatchDueWebhookEvents,
  enqueueWebhookEvent,
  MAX_WEBHOOK_ATTEMPTS,
  signWebhookBody,
  verifyWebhookSignature,
  WEBHOOK_SIGNATURE_TOLERANCE_SECONDS,
  WEBHOOK_RETRY_BASE_DELAY_MS,
  WEBHOOK_RETRY_MAX_DELAY_MS,
  webhookRetryDelayMs,
} from "../modules/webhooks/outbox";

import type {
  SafeHttpRequestDispatchInput,
  SafeHttpRawResponse,
} from "../modules/core/safe-http";
import type { WebhookDeliveryDeps } from "../modules/webhooks/outbox";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(label: string): Promise<Actor> {
  const email = `wh-${label}-${RUN_ID}@example.com`;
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

const base = (orgId: string) => `/api/organizations/${orgId}/webhooks`;

async function statusOf(res: Response | Promise<Response>): Promise<number> {
  const r = await res;
  await r.body?.cancel();
  return r.status;
}

async function createOrg(owner: Actor, slug: string): Promise<string> {
  const { id } = await json<{ id: string }>(
    call(owner, "POST", "/api/auth/organization/create", { name: slug, slug }),
    200,
  );
  orgIds.push(id);
  return id;
}

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: string | undefined;
}

/** A fake receiver: records requests and answers with the given statuses. */
function receiver(statuses: number[]) {
  const sent: Sent[] = [];
  const deps = (now: Date): WebhookDeliveryDeps => ({
    now: () => now,
    http: {
      resolveDns: async () => [{ address: "93.184.216.34", family: 4 }],
      requestImpl: async (
        input: SafeHttpRequestDispatchInput,
      ): Promise<SafeHttpRawResponse> => {
        sent.push({
          url: input.url.toString(),
          headers: input.headers,
          body: input.body,
        });
        return {
          status: statuses[Math.min(sent.length - 1, statuses.length - 1)]!,
          headers: {},
          bodyBuffer: Buffer.from("ok"),
        };
      },
    },
  });
  return { sent, deps };
}

describe("outbound webhooks (issue #75)", () => {
  let owner: Actor;
  let stranger: Actor;
  let orgA: string;
  let orgB: string;

  beforeAll(async () => {
    owner = await signIn("owner");
    stranger = await signIn("stranger");
    orgA = await createOrg(owner, `wh-a-${RUN_ID}`);
    orgB = await createOrg(stranger, `wh-b-${RUN_ID}`);
  });

  afterAll(async () => {
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  async function createEndpoint(
    events: string[] = ["message.created"],
    url = `https://hooks.example.com/${RUN_ID}`,
  ) {
    return json<{ endpoint: { id: string }; secret: string }>(
      call(owner, "POST", base(orgA), { url, events }),
      201,
    );
  }

  it("signs with HMAC-SHA256 over the timestamp and the raw body", () => {
    const t = 1700000000;
    const header = signWebhookBody("whsec_test", '{"id":"evt_1"}', t);
    expect(header).toMatch(/^t=1700000000,v1=[0-9a-f]{64}$/);
    const verify = (secret: string, body: string) =>
      verifyWebhookSignature(secret, body, header, t);
    expect(verify("whsec_test", '{"id":"evt_1"}')).toBe(true);
    expect(verify("whsec_other", '{"id":"evt_1"}')).toBe(false);
    expect(verify("whsec_test", '{"id":"evt_2"}')).toBe(false);
  });

  it("refuses a replayed delivery once its timestamp is stale", () => {
    const t = 1700000000;
    const body = '{"id":"evt_1"}';
    const header = signWebhookBody("whsec_test", body, t);
    const at = (now: number) =>
      verifyWebhookSignature("whsec_test", body, header, now);
    expect(at(t + WEBHOOK_SIGNATURE_TOLERANCE_SECONDS)).toBe(true);
    expect(at(t - WEBHOOK_SIGNATURE_TOLERANCE_SECONDS)).toBe(true);
    expect(at(t + WEBHOOK_SIGNATURE_TOLERANCE_SECONDS + 1)).toBe(false);
    expect(at(t - WEBHOOK_SIGNATURE_TOLERANCE_SECONDS - 1)).toBe(false);
    // Without an explicit clock, "now" is used: a 2023 signature is stale.
    expect(verifyWebhookSignature("whsec_test", body, header)).toBe(false);
  });

  it("backs off exponentially up to a ceiling", () => {
    expect(webhookRetryDelayMs(1)).toBe(WEBHOOK_RETRY_BASE_DELAY_MS);
    expect(webhookRetryDelayMs(2)).toBe(WEBHOOK_RETRY_BASE_DELAY_MS * 2);
    expect(webhookRetryDelayMs(3)).toBe(WEBHOOK_RETRY_BASE_DELAY_MS * 4);
    expect(webhookRetryDelayMs(50)).toBe(WEBHOOK_RETRY_MAX_DELAY_MS);
  });

  it("refuses non-HTTPS, credentialed and private webhook URLs", async () => {
    for (const url of [
      "http://hooks.example.com/x",
      "https://user:pass@hooks.example.com/x",
      "https://localhost/x",
      "https://127.0.0.1/x",
      "https://10.0.0.5/x",
      "https://169.254.169.254/latest",
      "https://[::1]/x",
      "https://metadata.internal/x",
    ]) {
      expect(() => assertWebhookUrlAllowed(url)).toThrow("Webhook URLs");
      const res = await call(owner, "POST", base(orgA), {
        url,
        events: ["message.created"],
      });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    }
    expect(assertWebhookUrlAllowed("https://hooks.example.com/x").host).toBe(
      "hooks.example.com",
    );
  });

  it("blocks delivery when the host resolves to a private address", async () => {
    const { endpoint } = await createEndpoint(
      ["message.created"],
      `https://rebind.example.com/${RUN_ID}`,
    );
    await enqueueWebhookEvent(db, {
      workspaceId: orgA,
      type: "webhook.test",
      endpointId: endpoint.id,
      data: {},
    });
    let requested = false;
    await dispatchDueWebhookEvents(
      { workspaceId: orgA },
      {
        http: {
          resolveDns: async () => [{ address: "10.1.2.3", family: 4 }],
          requestImpl: async () => {
            requested = true;
            return { status: 200, headers: {}, bodyBuffer: Buffer.from("") };
          },
        },
      },
    );
    expect(requested).toBe(false);
    const [row] = await db
      .select()
      .from(outboxEvent)
      .where(eq(outboxEvent.endpointId, endpoint.id));
    expect(row).toMatchObject({ status: "pending", attempts: 1 });
    expect(row?.lastError).toMatch(/ssrf/);
    await call(owner, "DELETE", `${base(orgA)}/${endpoint.id}`);
  });

  it("creates an endpoint, shows the secret once and never lists it", async () => {
    const created = await createEndpoint();
    expect(created.secret).toMatch(/^whsec_/);
    const list = await json<{ endpoints: Array<Record<string, unknown>> }>(
      call(owner, "GET", base(orgA)),
      200,
    );
    const listed = list.endpoints.find((e) => e.id === created.endpoint.id);
    expect(listed).toBeDefined();
    expect(JSON.stringify(list)).not.toContain(created.secret);
    expect(listed).not.toHaveProperty("encryptedSecret");
    await call(owner, "DELETE", `${base(orgA)}/${created.endpoint.id}`);
  });

  it("refuses a second settings endpoint with the same address and events", async () => {
    const url = `https://hooks.example.com/${RUN_ID}/twice`;
    const add = (
      events: string[],
      { actor = owner, org = orgA }: { actor?: Actor; org?: string } = {},
    ) => call(actor, "POST", base(org), { url, events });
    const first = await json<{ endpoint: { id: string } }>(
      add(["lead.created", "conversation.created"]),
      201,
    );
    // The order of the events makes no difference, nor does asking at once.
    const again = await Promise.all([
      json<{ code: string }>(
        add(["conversation.created", "lead.created"]),
        409,
      ),
      json<{ code: string }>(
        add(["lead.created", "conversation.created"]),
        409,
      ),
    ]);
    expect(again.map(({ code }) => code)).toEqual([
      "webhooks.duplicate",
      "webhooks.duplicate",
    ]);
    // Other events are another endpoint, and so is another workspace.
    const other = await json<{ endpoint: { id: string } }>(
      add(["lead.created"]),
      201,
    );
    const elsewhere = await json<{ endpoint: { id: string } }>(
      add(["lead.created"], { actor: stranger, org: orgB }),
      201,
    );
    expect(await statusOf(add(["lead.created"], { actor: stranger }))).toBe(
      403,
    );
    for (const { endpoint } of [first, other]) {
      await call(owner, "DELETE", `${base(orgA)}/${endpoint.id}`);
    }
    await call(stranger, "DELETE", `${base(orgB)}/${elsewhere.endpoint.id}`);
  });

  it("scopes endpoints to the workspace", async () => {
    const { endpoint } = await createEndpoint();
    expect(await statusOf(call(stranger, "GET", base(orgA)))).toBe(403);
    expect(
      await statusOf(
        call(stranger, "POST", `${base(orgA)}/${endpoint.id}/test`),
      ),
    ).toBe(403);
    // The stranger's own workspace cannot reach orgA's endpoint either.
    expect(
      await statusOf(
        call(stranger, "POST", `${base(orgB)}/${endpoint.id}/test`),
      ),
    ).toBe(404);
    expect(
      await statusOf(
        call(stranger, "GET", `${base(orgB)}/${endpoint.id}/deliveries`),
      ),
    ).toBe(404);
    await call(owner, "DELETE", `${base(orgA)}/${endpoint.id}`);
  });

  it("enqueues in the caller's transaction: a rollback drops the event", async () => {
    const { endpoint } = await createEndpoint();
    await expect(
      db.transaction(async (tx) => {
        await enqueueWebhookEvent(tx, {
          workspaceId: orgA,
          type: "message.created",
          data: { text: "rolled back" },
        });
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    const rows = await db
      .select()
      .from(outboxEvent)
      .where(eq(outboxEvent.endpointId, endpoint.id));
    expect(rows).toHaveLength(0);
    await call(owner, "DELETE", `${base(orgA)}/${endpoint.id}`);
  });

  it("delivers a signed test event, keeping the event id across retries", async () => {
    const { endpoint, secret } = await createEndpoint();
    const { eventId } = await json<{ eventId: string }>(
      call(owner, "POST", `${base(orgA)}/${endpoint.id}/test`),
      202,
    );
    expect(eventId).toMatch(/^evt_/);

    const { sent, deps } = receiver([500, 503, 200]);
    let now = new Date(Date.now() + 1000);
    const first = await dispatchDueWebhookEvents(
      { workspaceId: orgA },
      deps(now),
    );
    expect(first).toMatchObject({ claimed: 1, retry: 1, delivered: 0 });

    // Not due yet: nothing is sent before the backoff passes.
    const early = await dispatchDueWebhookEvents(
      { workspaceId: orgA },
      deps(new Date(now.getTime() + 1000)),
    );
    expect(early.claimed).toBe(0);

    now = new Date(now.getTime() + webhookRetryDelayMs(1) + 1);
    await dispatchDueWebhookEvents({ workspaceId: orgA }, deps(now));
    now = new Date(now.getTime() + webhookRetryDelayMs(2) + 1);
    const last = await dispatchDueWebhookEvents(
      { workspaceId: orgA },
      deps(now),
    );
    expect(last.delivered).toBe(1);

    expect(sent).toHaveLength(3);
    for (const request of sent) {
      expect(request.url).toBe(`https://hooks.example.com/${RUN_ID}`);
      expect(request.headers["X-Baynun-Event-Id"]).toBe(eventId);
      expect(request.headers["X-Baynun-Event-Type"]).toBe("webhook.test");
      expect(request.body).toBe(sent[0]!.body);
      expect(JSON.parse(request.body ?? "{}")).toMatchObject({
        id: eventId,
        type: "webhook.test",
        workspaceId: orgA,
      });
      expect(
        verifyWebhookSignature(
          secret,
          request.body ?? "",
          request.headers["X-Baynun-Signature"] ?? "",
        ),
      ).toBe(true);
    }

    const log = await json<{
      deliveries: Array<{
        eventId: string;
        status: string;
        attempts: number;
        lastStatusCode: number;
      }>;
    }>(call(owner, "GET", `${base(orgA)}/${endpoint.id}/deliveries`), 200);
    expect(log.deliveries[0]).toMatchObject({
      eventId,
      status: "delivered",
      attempts: 3,
      lastStatusCode: 200,
    });
    await call(owner, "DELETE", `${base(orgA)}/${endpoint.id}`);
  });

  it("dead-letters an event after the maximum attempts", async () => {
    const { endpoint } = await createEndpoint();
    await enqueueWebhookEvent(db, {
      workspaceId: orgA,
      type: "message.created",
      data: { text: "hi" },
    });
    const { sent, deps } = receiver([500]);
    let now = new Date(Date.now() + 1000);
    for (let attempt = 1; attempt <= MAX_WEBHOOK_ATTEMPTS; attempt++) {
      await dispatchDueWebhookEvents({ workspaceId: orgA }, deps(now));
      now = new Date(now.getTime() + WEBHOOK_RETRY_MAX_DELAY_MS + 1);
    }
    // Past the limit nothing is sent again.
    const after = await dispatchDueWebhookEvents(
      { workspaceId: orgA },
      deps(now),
    );
    expect(after.claimed).toBe(0);
    expect(sent).toHaveLength(MAX_WEBHOOK_ATTEMPTS);
    const [row] = await db
      .select()
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.endpointId, endpoint.id),
          eq(outboxEvent.type, "message.created"),
        ),
      );
    expect(row).toMatchObject({
      status: "dead",
      attempts: MAX_WEBHOOK_ATTEMPTS,
      lastStatusCode: 500,
    });
    await call(owner, "DELETE", `${base(orgA)}/${endpoint.id}`);
  });

  it("removes a REST hook whose URL answers 410 Gone, not a settings endpoint (issue #495)", async () => {
    // API-added hooks only get events while the Zapier app is on.
    setZapierEnabledForTest(true);
    onTestFinished(() => setZapierEnabledForTest(null));
    const hook = await createEndpoint(
      ["lead.created"],
      `https://hooks.example.com/${RUN_ID}/zap`,
    );
    await db
      .update(webhookEndpoint)
      .set({ origin: "api" })
      .where(eq(webhookEndpoint.id, hook.endpoint.id));
    const settings = await createEndpoint(
      ["lead.created"],
      `https://hooks.example.com/${RUN_ID}/settings`,
    );
    try {
      // Two events: the second one for the gone hook is never sent.
      for (const leadId of ["lead-1", "lead-2"]) {
        await enqueueWebhookEvent(db, {
          workspaceId: orgA,
          type: "lead.created",
          data: { leadId },
        });
      }
      const { sent, deps } = receiver([410]);
      const result = await dispatchDueWebhookEvents(
        { workspaceId: orgA },
        deps(new Date(Date.now() + 1000)),
      );

      expect(sent.filter((r) => r.url.endsWith("/zap"))).toHaveLength(1);
      expect(sent.filter((r) => r.url.endsWith("/settings"))).toHaveLength(2);
      expect(result).toMatchObject({ delivered: 0, retry: 2 });
      const left = await db
        .select({ id: webhookEndpoint.id })
        .from(webhookEndpoint)
        .where(
          inArray(webhookEndpoint.id, [hook.endpoint.id, settings.endpoint.id]),
        );
      expect(left).toEqual([{ id: settings.endpoint.id }]);
      const [audit] = await db
        .select()
        .from(auditEvent)
        .where(
          and(
            eq(auditEvent.resourceId, hook.endpoint.id),
            eq(auditEvent.action, "webhook_endpoint.deleted"),
          ),
        );
      expect(audit).toMatchObject({ workspaceId: orgA, actorType: "system" });
      // The settings endpoint keeps its retries.
      const rows = await db
        .select({ status: outboxEvent.status })
        .from(outboxEvent)
        .where(eq(outboxEvent.endpointId, settings.endpoint.id));
      expect(rows.map((r) => r.status)).toEqual(["pending", "pending"]);
    } finally {
      await db
        .delete(webhookEndpoint)
        .where(
          inArray(webhookEndpoint.id, [hook.endpoint.id, settings.endpoint.id]),
        );
    }
  });

  it("holds events queued for a REST hook once ZAPIER_ENABLED turns off (issue #771)", async () => {
    setZapierEnabledForTest(true);
    onTestFinished(() => setZapierEnabledForTest(null));
    const hook = await createEndpoint(
      ["lead.created"],
      `https://hooks.example.com/${RUN_ID}/zap-off`,
    );
    await db
      .update(webhookEndpoint)
      .set({ origin: "api" })
      .where(eq(webhookEndpoint.id, hook.endpoint.id));
    const settings = await createEndpoint(
      ["lead.created"],
      `https://hooks.example.com/${RUN_ID}/settings-off`,
    );
    try {
      // Queued while the app was on...
      await enqueueWebhookEvent(db, {
        workspaceId: orgA,
        type: "lead.created",
        data: { leadId: "lead-queued" },
      });
      // ...and the flag turned off before the worker ran.
      setZapierEnabledForTest(false);
      const { sent, deps } = receiver([200]);
      const result = await dispatchDueWebhookEvents(
        { workspaceId: orgA },
        deps(new Date(Date.now() + 1000)),
      );

      expect(sent.map((r) => r.url)).toEqual([
        `https://hooks.example.com/${RUN_ID}/settings-off`,
      ]);
      expect(result).toMatchObject({ claimed: 2, delivered: 1 });
      // Held without spending an attempt, like a disabled endpoint.
      const [held] = await db
        .select()
        .from(outboxEvent)
        .where(eq(outboxEvent.endpointId, hook.endpoint.id));
      expect(held).toMatchObject({ status: "pending", attempts: 0 });
    } finally {
      await db
        .delete(webhookEndpoint)
        .where(
          inArray(webhookEndpoint.id, [hook.endpoint.id, settings.endpoint.id]),
        );
    }
  });

  it("keeps a slow batch leased and ignores writes from a lost lease", async () => {
    const { endpoint } = await createEndpoint();
    await enqueueWebhookEvent(db, {
      workspaceId: orgA,
      type: "message.created",
      data: {},
    });
    const now = new Date(Date.now() + 1000);
    let rival: Awaited<ReturnType<typeof dispatchDueWebhookEvents>> | null =
      null;
    const { deps } = receiver([200]);
    const fast = deps(now);
    const slow: WebhookDeliveryDeps = {
      now: fast.now,
      http: { ...fast.http, requestImpl: slowRequest },
    };
    async function slowRequest(
      input: SafeHttpRequestDispatchInput,
    ): Promise<SafeHttpRawResponse> {
      // A second pass 90s later (past the old 60s lease) must not reclaim it.
      rival = await dispatchDueWebhookEvents(
        { workspaceId: orgA },
        deps(new Date(now.getTime() + 90_000)),
      );
      // Simulate the lease being taken over before this pass writes back.
      await db
        .update(outboxEvent)
        .set({ lockedUntil: new Date(now.getTime() + 999_000) })
        .where(eq(outboxEvent.endpointId, endpoint.id));
      const send = fast.http?.requestImpl;
      if (!send) throw new Error("missing transport");
      return send(input);
    }
    await dispatchDueWebhookEvents({ workspaceId: orgA }, slow);
    expect(rival).toMatchObject({ claimed: 0 });
    const [row] = await db
      .select()
      .from(outboxEvent)
      .where(eq(outboxEvent.endpointId, endpoint.id));
    expect(row).toMatchObject({ status: "pending", attempts: 0 });
    await call(owner, "DELETE", `${base(orgA)}/${endpoint.id}`);
  });

  it("re-queues parked deliveries when an endpoint is enabled again", async () => {
    const { endpoint } = await createEndpoint();
    const path = `${base(orgA)}/${endpoint.id}`;
    expect(await statusOf(call(owner, "PATCH", path, { enabled: false }))).toBe(
      200,
    );
    await json(call(owner, "POST", `${path}/test`), 202);
    const { sent, deps } = receiver([200]);
    const parked = await dispatchDueWebhookEvents(
      { workspaceId: orgA },
      deps(new Date(Date.now() + 1000)),
    );
    expect(parked).toMatchObject({ claimed: 1, delivered: 0 });
    expect(sent).toHaveLength(0);

    expect(await statusOf(call(owner, "PATCH", path, { enabled: true }))).toBe(
      200,
    );
    const resumed = await dispatchDueWebhookEvents(
      { workspaceId: orgA },
      deps(new Date(Date.now() + 1000)),
    );
    expect(resumed.delivered).toBe(1);
    expect(sent).toHaveLength(1);
    await call(owner, "DELETE", path);
  });

  it("sends the default selection an event for a real customer chat (#1082)", async () => {
    const [bot] = await db
      .insert(agent)
      .values({
        workspaceId: orgA,
        name: "Default",
        slug: `wh-default-${RUN_ID}`,
        status: "active",
      })
      .returning({ id: agent.id });
    const site = `https://${RUN_ID}.default-hook.example.com`;
    await db
      .insert(allowedDomain)
      .values({ agentId: bot!.id, domain: new URL(site).host });
    const { endpoint } = await createEndpoint([...DEFAULT_WEBHOOK_EVENTS]);

    const res = await appRouter.request(
      `${ORIGIN}/api/widget/${bot!.id}/chat/stream`,
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: site },
        body: JSON.stringify({
          messages: [{ role: "user", content: "Are you open today?" }],
        }),
      },
    );
    expect(res.status).toBe(200);
    await res.text();

    const queued = await db
      .select({ type: outboxEvent.type })
      .from(outboxEvent)
      .where(eq(outboxEvent.endpointId, endpoint.id));
    expect(queued).toEqual([{ type: "conversation.created" }]);
  }, 30_000);

  it("only enqueues for enabled endpoints subscribed to the event", async () => {
    const subscribed = await createEndpoint(["message.created"]);
    const other = await createEndpoint(["webhook.test"]);
    const disabled = await createEndpoint(
      ["message.created"],
      `https://hooks.example.com/${RUN_ID}/disabled`,
    );
    expect(
      await statusOf(
        call(owner, "PATCH", `${base(orgA)}/${disabled.endpoint.id}`, {
          enabled: false,
        }),
      ),
    ).toBe(200);
    const { enqueued } = await enqueueWebhookEvent(db, {
      workspaceId: orgA,
      type: "message.created",
      data: {},
    });
    expect(enqueued).toBe(1);
    const rows = await db
      .select({ endpointId: outboxEvent.endpointId })
      .from(outboxEvent)
      .where(eq(outboxEvent.workspaceId, orgA));
    expect(rows.map((r) => r.endpointId)).toContain(subscribed.endpoint.id);
    expect(rows.map((r) => r.endpointId)).not.toContain(other.endpoint.id);
    expect(rows.map((r) => r.endpointId)).not.toContain(disabled.endpoint.id);
    for (const e of [subscribed, other, disabled]) {
      await call(owner, "DELETE", `${base(orgA)}/${e.endpoint.id}`);
    }
  });
});
