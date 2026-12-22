/**
 * Issue #495: business webhook events and REST-hook subscriptions on the
 * public API (what the Zapier app, Make and n8n build on). Runs against
 * Postgres, scoped to this run's workspaces (the database is shared).
 * Nothing is delivered: events stay in the outbox.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  conversation,
  dataSource,
  organization,
  outboxEvent,
  user,
  webhookEndpoint,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  transitionConversation,
  webhookEventFor,
} from "../modules/escalation/handoff";
import { upsertConversationLead } from "../modules/leads/service";
import { hasApiKeyScope } from "../modules/public-api/api-keys";
import { setZapierEnabledForTest } from "../modules/public-api/zapier-flag";
import {
  enqueueConversationCreated,
  enqueueWebhookEvent,
  SUBSCRIBABLE_WEBHOOK_EVENT_TYPES,
} from "../modules/webhooks/outbox";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const userIds: string[] = [];
const orgIds: string[] = [];
let ipSeq = 0;

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(label: string): Promise<Actor> {
  const email = `rh-${label}-${RUN_ID}@example.com`;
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

/** A fresh client IP per call, so per-IP buckets never collide. */
function nextIp(): string {
  ipSeq += 1;
  const digits = Number.parseInt(RUN_ID.slice(0, 4), 16) % 250;
  return `203.${digits}.${Math.floor(ipSeq / 250)}.${ipSeq % 250}`;
}

function v1(
  key: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  return Promise.resolve(
    appRouter.request(`${ORIGIN}/api/v1${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": nextIp(),
        authorization: `Bearer ${key}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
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

async function statusOf(res: Promise<Response>): Promise<number> {
  const r = await res;
  await r.body?.cancel();
  return r.status;
}

async function eventsOf(endpointId: string, type: string) {
  const rows = await db
    .select()
    .from(outboxEvent)
    .where(
      and(eq(outboxEvent.endpointId, endpointId), eq(outboxEvent.type, type)),
    );
  return rows.map((row) => JSON.parse(row.body) as Record<string, unknown>);
}

describe("REST hooks and business webhook events (issue #495)", () => {
  let owner: Actor;
  let stranger: Actor;
  let orgA: string;
  let orgB: string;
  let agentA: string;
  let fullKey: string;
  let sendOnlyKey: string;
  let strangerKey: string;

  async function createKey(
    actor: Actor,
    orgId: string,
    scopes: string[],
  ): Promise<string> {
    const created = await json<{ secret: string }>(
      call(actor, "POST", `/api/organizations/${orgId}/api-keys`, {
        name: scopes.join(","),
        scopes,
      }),
      201,
    );
    return created.secret;
  }

  async function newConversation(
    channel: "widget" | "playground" = "widget",
  ): Promise<string> {
    const [row] = await db
      .insert(conversation)
      .values({
        workspaceId: orgA,
        agentId: agentA,
        visitorId: `rh-${crypto.randomUUID()}`,
        channel,
        status: "active",
      })
      .returning({ id: conversation.id });
    return row!.id;
  }

  async function subscribe(events: string[]) {
    return json<{ id: string; url: string; events: string[]; secret: string }>(
      v1(fullKey, "POST", "/hooks", {
        url: `https://hooks.zapier.example/${RUN_ID}/${crypto.randomUUID()}`,
        events,
      }),
      201,
    );
  }

  beforeAll(async () => {
    setZapierEnabledForTest(true);
    owner = await signIn("owner");
    stranger = await signIn("stranger");
    const orgs = await Promise.all(
      [
        [owner, `rh-a-${RUN_ID}`],
        [stranger, `rh-b-${RUN_ID}`],
      ].map(async ([actor, slug]) => {
        const { id } = await json<{ id: string }>(
          call(actor as Actor, "POST", "/api/auth/organization/create", {
            name: slug,
            slug,
          }),
          200,
        );
        orgIds.push(id);
        return id;
      }),
    );
    orgA = orgs[0]!;
    orgB = orgs[1]!;
    const [created] = await db
      .insert(agent)
      .values({ workspaceId: orgA, name: "A", slug: "rh-a", status: "active" })
      .returning();
    agentA = created!.id;
    fullKey = await createKey(owner, orgA, [
      "messages:send",
      "webhooks:manage",
      "knowledge:write",
    ]);
    sendOnlyKey = await createKey(owner, orgA, ["messages:send"]);
    strangerKey = await createKey(stranger, orgB, ["webhooks:manage"]);
  });

  afterAll(async () => {
    setZapierEnabledForTest(null);
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  it("hides the Zapier routes while ZAPIER_ENABLED is off", async () => {
    setZapierEnabledForTest(false);
    try {
      const routes: Array<[string, string, unknown?]> = [
        ["GET", "/me"],
        ["GET", "/agents"],
        [
          "POST",
          "/hooks",
          { url: "https://hooks.zapier.example/x", events: ["lead.created"] },
        ],
        ["GET", "/hooks/sample?event=lead.created"],
        ["POST", "/knowledge/text", { agentId: agentA, name: "n", text: "t" }],
      ];
      // Same answer as a route that does not exist, key or no key.
      const unknown = await v1(fullKey, "GET", "/no-such-route");
      const unknownBody = await unknown.text();
      expect(unknown.status).toBe(404);
      for (const [method, path, body] of routes) {
        for (const key of [fullKey, "baynun_not_a_key"]) {
          const res = await v1(key, method, path, body);
          expect([method, path, res.status, await res.text()]).toEqual([
            method,
            path,
            404,
            unknownBody,
          ]);
        }
      }
      // The contract does not advertise them either.
      const spec = await json<{ paths: Record<string, unknown> }>(
        appRouter.request(`${ORIGIN}/api/v1/openapi.json`),
        200,
      );
      expect(Object.keys(spec.paths).sort()).toEqual([
        "/api/v1/messages",
        "/api/v1/openapi.json",
      ]);
      // The pre-existing public API is unaffected.
      expect(
        await statusOf(v1(fullKey, "POST", "/messages", { publicId: agentA })),
      ).toBe(422);
    } finally {
      setZapierEnabledForTest(true);
    }
  });

  it("still unsubscribes, and stops delivering to API hooks, while off", async () => {
    const hook = await subscribe(["lead.created"]);
    const kept = await subscribe(["lead.created"]);
    const dashboard = await json<{ endpoint: { id: string } }>(
      call(owner, "POST", `/api/organizations/${orgA}/webhooks`, {
        url: `https://hooks.example.com/${RUN_ID}/dashboard-off`,
        events: ["lead.created"],
      }),
      201,
    );
    setZapierEnabledForTest(false);
    try {
      // Turning a Zap off must really remove its hook.
      await json(v1(fullKey, "DELETE", `/hooks/${hook.id}`), 200);
      // New events skip the hooks Zapier added; dashboard ones still get them.
      await db.transaction((tx) =>
        enqueueWebhookEvent(tx, {
          workspaceId: orgA,
          type: "lead.created",
          data: { leadId: `lead-off-${RUN_ID}` },
        }),
      );
      expect(await eventsOf(kept.id, "lead.created")).toEqual([]);
      expect(
        await eventsOf(dashboard.endpoint.id, "lead.created"),
      ).toHaveLength(1);
    } finally {
      setZapierEnabledForTest(true);
      await db
        .delete(webhookEndpoint)
        .where(inArray(webhookEndpoint.id, [kept.id, dashboard.endpoint.id]));
    }
  });

  it("refuses subscriber URLs that point inside the network (SSRF)", async () => {
    for (const url of [
      "https://127.0.0.1/hook",
      "https://169.254.169.254/latest/meta-data",
      "https://[::ffff:127.0.0.1]/hook",
      "https://2130706433/hook",
      "https://10.0.0.5/hook",
      "https://metadata.google.internal/hook",
      "https://foo.localhost/hook",
      "https://user:pass@hooks.zapier.example/x",
    ]) {
      expect([
        url,
        await statusOf(
          v1(fullKey, "POST", "/hooks", { url, events: ["lead.created"] }),
        ),
      ]).toEqual([url, 400]);
    }
  });

  it("offers the four new business events", () => {
    expect(SUBSCRIBABLE_WEBHOOK_EVENT_TYPES).toEqual(
      expect.arrayContaining([
        "conversation.created",
        "conversation.handed_off",
        "conversation.resolved",
        "lead.created",
      ]),
    );
  });

  it("keeps legacy unscoped keys to messages:send", () => {
    expect(hasApiKeyScope([], "messages:send")).toBe(true);
    expect(hasApiKeyScope([], "webhooks:manage")).toBe(false);
    expect(hasApiKeyScope([], "knowledge:write")).toBe(false);
    expect(hasApiKeyScope(["webhooks:manage"], "webhooks:manage")).toBe(true);
  });

  it("answers the connection test with the key's workspace", async () => {
    const me = await json<{
      workspace: { id: string; name: string };
      scopes: string[];
    }>(v1(fullKey, "GET", "/me"), 200);
    expect(me.workspace).toEqual({ id: orgA, name: `rh-a-${RUN_ID}` });
    expect(me.scopes).toContain("webhooks:manage");

    const list = await json<{ agents: { id: string }[] }>(
      v1(fullKey, "GET", "/agents"),
      200,
    );
    expect(list.agents.map((a) => a.id)).toEqual([agentA]);
    const other = await json<{ agents: unknown[] }>(
      v1(strangerKey, "GET", "/agents"),
      200,
    );
    expect(other.agents).toEqual([]);
  });

  it("subscribes and unsubscribes a REST hook", async () => {
    const hook = await subscribe(["lead.created"]);
    expect(hook.secret).toMatch(/^whsec_/);
    expect(hook.events).toEqual(["lead.created"]);
    const [row] = await db
      .select()
      .from(webhookEndpoint)
      .where(eq(webhookEndpoint.id, hook.id));
    expect(row).toMatchObject({ workspaceId: orgA, enabled: true });
    expect(JSON.stringify(row)).not.toContain(hook.secret);

    // Another workspace's key cannot remove it.
    await json(v1(strangerKey, "DELETE", `/hooks/${hook.id}`), 404);
    await json(v1(fullKey, "DELETE", `/hooks/${hook.id}`), 200);
    const gone = await db
      .select()
      .from(webhookEndpoint)
      .where(eq(webhookEndpoint.id, hook.id));
    expect(gone).toHaveLength(0);
  });

  it("never removes an endpoint a teammate added in settings", async () => {
    const created = await json<{ endpoint: { id: string } }>(
      call(owner, "POST", `/api/organizations/${orgA}/webhooks`, {
        url: `https://hooks.example.com/${RUN_ID}/dashboard`,
        events: ["message.created"],
      }),
      201,
    );
    expect(
      await statusOf(v1(fullKey, "DELETE", `/hooks/${created.endpoint.id}`)),
    ).toBe(404);
    // The creator's account is deleted (`created_by` set null): still a
    // dashboard endpoint, still not the API's to remove.
    await db
      .update(webhookEndpoint)
      .set({ createdBy: null })
      .where(eq(webhookEndpoint.id, created.endpoint.id));
    expect(
      await statusOf(v1(fullKey, "DELETE", `/hooks/${created.endpoint.id}`)),
    ).toBe(404);
    const [kept] = await db
      .select({ id: webhookEndpoint.id })
      .from(webhookEndpoint)
      .where(eq(webhookEndpoint.id, created.endpoint.id));
    expect(kept).toBeDefined();
  });

  it("refuses hooks without the scope, bad URLs and unknown events", async () => {
    expect(
      await statusOf(
        v1(sendOnlyKey, "POST", "/hooks", {
          url: "https://hooks.zapier.example/x",
          events: ["lead.created"],
        }),
      ),
    ).toBe(403);
    expect(
      await statusOf(
        v1(fullKey, "POST", "/hooks", {
          url: "http://hooks.zapier.example/x",
          events: ["lead.created"],
        }),
      ),
    ).toBe(400);
    expect(
      await statusOf(
        v1(fullKey, "POST", "/hooks", {
          url: "https://hooks.zapier.example/x",
          events: ["webhook.test"],
        }),
      ),
    ).toBe(422);
  });

  it("serves a sample event in the delivered envelope", async () => {
    const [sample] = await json<Record<string, unknown>[]>(
      v1(fullKey, "GET", "/hooks/sample?event=lead.created"),
      200,
    );
    expect(sample).toMatchObject({
      type: "lead.created",
      data: { leadId: expect.any(String), email: expect.any(String) },
    });
  });

  it("emits conversation.handed_off and conversation.resolved from the state machine", async () => {
    const hook = await subscribe([
      "conversation.handed_off",
      "conversation.resolved",
    ]);
    const conversationId = await newConversation();
    await transitionConversation({
      workspaceId: orgA,
      conversationId,
      event: "escalate",
      actor: { type: "system" },
      reason: "visitor_asked",
    });
    await transitionConversation({
      workspaceId: orgA,
      conversationId,
      event: "takeover",
      actor: { type: "user", id: owner.id },
    });
    await transitionConversation({
      workspaceId: orgA,
      conversationId,
      event: "close",
      actor: { type: "user", id: owner.id },
    });

    const handedOff = await eventsOf(hook.id, "conversation.handed_off");
    // Taking over a waiting conversation is not a second handoff.
    expect(handedOff).toHaveLength(1);
    expect(handedOff[0]).toMatchObject({
      workspaceId: orgA,
      data: {
        conversationId,
        agentId: agentA,
        channel: "widget",
        from: "active",
        to: "waiting",
        reason: "visitor_asked",
      },
    });
    const resolved = await eventsOf(hook.id, "conversation.resolved");
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatchObject({
      data: { conversationId, from: "human_handling", to: "closed" },
    });
  });

  it("emits conversation.created for customer channels only", async () => {
    const hook = await subscribe(["conversation.created"]);
    const emit = (channel: string) =>
      db.transaction((tx) =>
        enqueueConversationCreated(tx, {
          workspaceId: orgA,
          conversationId: `conv-${channel}`,
          agentId: agentA,
          channel,
        }),
      );
    expect(await emit("widget")).toEqual({ enqueued: 1 });
    expect(await emit("whatsapp")).toEqual({ enqueued: 1 });
    // Staff tests and the integrator's own API calls stay silent.
    expect(await emit("playground")).toEqual({ enqueued: 0 });
    expect(await emit("api")).toEqual({ enqueued: 0 });

    const events = await eventsOf(hook.id, "conversation.created");
    expect(
      events.map((e) => (e.data as { channel: string }).channel).sort(),
    ).toEqual(["whatsapp", "widget"]);
    expect(events[0]).toMatchObject({
      workspaceId: orgA,
      data: { agentId: agentA },
    });
  });

  it("keeps playground leads and handoffs silent", async () => {
    const hook = await subscribe([
      "lead.created",
      "conversation.handed_off",
      "conversation.resolved",
    ]);
    const conversationId = await newConversation("playground");
    await db.transaction((tx) =>
      upsertConversationLead(tx, {
        workspaceId: orgA,
        agentId: agentA,
        conversationId,
        visitorId: "rh-playground",
        channel: "playground",
        lead: { email: `playground-${RUN_ID}@example.com` },
        capture: { by: "pre_chat" },
      }),
    );
    for (const event of ["escalate", "close"] as const) {
      await transitionConversation({
        workspaceId: orgA,
        conversationId,
        event,
        actor: { type: "user", id: owner.id },
      });
    }

    for (const type of [
      "lead.created",
      "conversation.handed_off",
      "conversation.resolved",
    ]) {
      expect(await eventsOf(hook.id, type)).toEqual([]);
    }
  });

  it("maps transitions to events", () => {
    expect(webhookEventFor("active", "waiting")).toBe(
      "conversation.handed_off",
    );
    expect(webhookEventFor("active", "escalated")).toBe(
      "conversation.handed_off",
    );
    expect(webhookEventFor("active", "human_handling")).toBe(
      "conversation.handed_off",
    );
    expect(webhookEventFor("waiting", "human_handling")).toBeNull();
    expect(webhookEventFor("human_handling", "active")).toBeNull();
    expect(webhookEventFor("closed", "active")).toBeNull();
    expect(webhookEventFor("waiting", "closed")).toBe("conversation.resolved");
  });

  it("emits lead.created once, not on a later update", async () => {
    const hook = await subscribe(["lead.created"]);
    const conversationId = await newConversation();
    const capture = (email: string, name?: string) =>
      db.transaction((tx) =>
        upsertConversationLead(tx, {
          workspaceId: orgA,
          agentId: agentA,
          conversationId,
          visitorId: "rh-visitor",
          channel: "widget",
          lead: { email, name },
          capture: { by: "pre_chat" },
        }),
      );
    const first = await capture(`lead-${RUN_ID}@example.com`);
    await capture(`lead-${RUN_ID}@example.com`, "Sara");

    const events = await eventsOf(hook.id, "lead.created");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      data: {
        leadId: first.leadId,
        agentId: agentA,
        conversationId,
        email: `lead-${RUN_ID}@example.com`,
        source: "widget",
      },
    });
  });

  it("adds text to an agent's knowledge with knowledge:write", async () => {
    const queued = await json<{ sourceId: string; status: string }>(
      v1(fullKey, "POST", "/knowledge/text", {
        agentId: agentA,
        name: "Opening hours",
        text: "We open at 9 and close at 5.",
      }),
      202,
    );
    expect(queued.status).toBe("queued");
    const [source] = await db
      .select()
      .from(dataSource)
      .where(eq(dataSource.id, queued.sourceId));
    expect(source).toMatchObject({
      workspaceId: orgA,
      agentId: agentA,
      type: "text",
      name: "Opening hours",
    });

    await json(
      v1(sendOnlyKey, "POST", "/knowledge/text", {
        agentId: agentA,
        name: "x",
        text: "y",
      }),
      403,
    );
    // An agent of another workspace is never reachable.
    const strangerFull = await createKey(stranger, orgB, ["knowledge:write"]);
    const res = await v1(strangerFull, "POST", "/knowledge/text", {
      agentId: agentA,
      name: "x",
      text: "y",
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    await res.body?.cancel();
  });
});
