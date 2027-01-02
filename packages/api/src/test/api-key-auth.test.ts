/**
 * Issue #75: workspace API keys and the public `POST /api/v1/messages`.
 * The model and retrieval are mocked at their interfaces; keys, rate
 * limits, the chat engine's persistence and the outbox run for real against
 * Postgres, scoped to this run's workspaces (the database is shared).
 */
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  apiKey,
  auditEvent,
  message,
  organization,
  outboxEvent,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { setTrustedProxyProviderForTest } from "../modules/abuse/rate-limiter";
import { authenticateApiKey, hashApiKey } from "../modules/public-api/api-keys";
import { PUBLIC_V1_OPENAPI } from "../modules/public-api/openapi";
import { PUBLIC_V1_REQUESTS_PER_MINUTE } from "../modules/public-api/v1";

import type { StreamGenerationInput } from "../modules/core/contracts";

const AI_TEXT = "We open at 9.";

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
  const email = `ak-${label}-${RUN_ID}@example.com`;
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

const keysPath = (orgId: string) => `/api/organizations/${orgId}/api-keys`;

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

/** A fresh client IP per call site, so per-IP buckets never collide. */
function nextIp(): string {
  ipSeq += 1;
  const digits = Number.parseInt(RUN_ID.slice(0, 4), 16) % 250;
  return `198.${digits}.${Math.floor(ipSeq / 250)}.${ipSeq % 250}`;
}

function sendMessage(
  key: string | null,
  body: unknown,
  ip: string = nextIp(),
): Promise<Response> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-forwarded-for": ip,
  };
  if (key) headers.authorization = `Bearer ${key}`;
  return Promise.resolve(
    appRouter.request(`${ORIGIN}/api/v1/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
  );
}

describe("API keys and public v1 messages (issue #75)", () => {
  let owner: Actor;
  let stranger: Actor;
  let orgA: string;
  let orgB: string;
  let agentA: string;
  let agentB: string;

  beforeAll(async () => {
    owner = await signIn("owner");
    stranger = await signIn("stranger");
    orgA = await createOrg(owner, `ak-a-${RUN_ID}`);
    orgB = await createOrg(stranger, `ak-b-${RUN_ID}`);
    const agents = await db
      .insert(agent)
      .values([
        { workspaceId: orgA, name: "A", slug: "ak-a", status: "active" },
        { workspaceId: orgB, name: "B", slug: "ak-b", status: "active" },
      ])
      .returning();
    agentA = agents[0]!.id;
    agentB = agents[1]!.id;
  });

  afterAll(async () => {
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  async function createKey(name = "Server") {
    return json<{ key: { id: string; prefix: string }; secret: string }>(
      call(owner, "POST", keysPath(orgA), { name }),
      201,
    );
  }

  it("stores only a hash and shows the key once", async () => {
    const created = await createKey();
    expect(created.secret).toMatch(/^baynun_[A-Za-z0-9_-]{40,}$/);
    expect(created.secret.startsWith(created.key.prefix)).toBe(true);

    const [row] = await db
      .select()
      .from(apiKey)
      .where(eq(apiKey.id, created.key.id));
    expect(row?.keyHash).toBe(hashApiKey(created.secret));
    expect(JSON.stringify(row)).not.toContain(created.secret);

    const list = await json<{ keys: unknown[] }>(
      call(owner, "GET", keysPath(orgA)),
      200,
    );
    expect(JSON.stringify(list)).not.toContain(created.secret);
    expect(JSON.stringify(list)).not.toContain(row?.keyHash ?? "-");
  });

  it("answers with a key and persists the turn on the api channel", async () => {
    const { secret } = await createKey();
    const endpoint = await json<{ endpoint: { id: string } }>(
      call(owner, "POST", `/api/organizations/${orgA}/webhooks`, {
        url: `https://hooks.example.com/${RUN_ID}`,
        events: ["message.created", "conversation.created"],
      }),
      201,
    );

    const result = await json<{
      conversationId: string;
      messageId: string | null;
      answer: string;
      citations: unknown[];
    }>(
      sendMessage(secret, { publicId: agentA, message: "When do you open?" }),
      200,
    );
    expect(result.answer).toBe(AI_TEXT);
    expect(result.citations).toEqual([]);
    expect(result.conversationId).toBeTruthy();
    expect(result.messageId).toBeTruthy();

    const [stored] = await db
      .select()
      .from(message)
      .where(eq(message.id, result.messageId ?? ""));
    expect(stored).toMatchObject({
      conversationId: result.conversationId,
      senderType: "agent",
    });

    const events = await db
      .select()
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.endpointId, endpoint.endpoint.id),
          eq(outboxEvent.type, "message.created"),
        ),
      );
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0]!.body)).toMatchObject({
      type: "message.created",
      data: { conversationId: result.conversationId, text: AI_TEXT },
    });

    // Issue #495: API conversations are not announced as new conversations
    // (the caller started them; a Zap could loop on itself).
    const created = await db
      .select()
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.endpointId, endpoint.endpoint.id),
          eq(outboxEvent.type, "conversation.created"),
        ),
      );
    expect(created).toHaveLength(0);
  });

  it("refuses missing, malformed and unknown keys with 401", async () => {
    const body = { publicId: agentA, message: "hi" };
    expect(await statusOf(sendMessage(null, body))).toBe(401);
    expect(await statusOf(sendMessage("not-a-key", body))).toBe(401);
    expect(await statusOf(sendMessage(`baynun_${"x".repeat(43)}`, body))).toBe(
      401,
    );
  });

  it("scopes a key to its workspace", async () => {
    const { secret } = await createKey();
    expect(
      await statusOf(sendMessage(secret, { publicId: agentB, message: "hi" })),
    ).toBe(404);
    expect(await statusOf(call(stranger, "GET", keysPath(orgA)))).toBe(403);
    expect(
      await statusOf(call(stranger, "POST", keysPath(orgA), { name: "x" })),
    ).toBe(403);
  });

  it("revokes a key: it stops working at once", async () => {
    const { key, secret } = await createKey();
    expect(
      await statusOf(call(stranger, "DELETE", `${keysPath(orgA)}/${key.id}`)),
    ).toBe(403);
    // Another workspace cannot revoke it through its own route either.
    expect(
      await statusOf(call(stranger, "DELETE", `${keysPath(orgB)}/${key.id}`)),
    ).toBe(404);
    expect(
      await statusOf(call(owner, "DELETE", `${keysPath(orgA)}/${key.id}`)),
    ).toBe(200);
    expect(
      await statusOf(sendMessage(secret, { publicId: agentA, message: "hi" })),
    ).toBe(401);
    expect(
      await statusOf(call(owner, "DELETE", `${keysPath(orgA)}/${key.id}`)),
    ).toBe(404);
    const [entry] = await db
      .select({ diff: auditEvent.diff })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgA),
          eq(auditEvent.resourceId, key.id),
          eq(auditEvent.action, "api_key.revoked"),
        ),
      );
    expect(entry?.diff).toEqual({ name: "Server" });
  });

  it("refuses a key without the messages:send scope with 403", async () => {
    const { key, secret } = await createKey();
    await db
      .update(apiKey)
      .set({ scopes: ["other:scope"] })
      .where(eq(apiKey.id, key.id));
    expect(
      await statusOf(sendMessage(secret, { publicId: agentA, message: "hi" })),
    ).toBe(403);
  });

  it("expires keys: never by default, optional expiry, audited (#914)", async () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const byDefault = await createKey("Default expiry");
    const never = await json<{ key: { id: string; expiresAt: string | null } }>(
      call(owner, "POST", keysPath(orgA), {
        name: "Never expires",
        expiresInDays: null,
      }),
      201,
    );
    const quarter = await json<{ key: { id: string } }>(
      call(owner, "POST", keysPath(orgA), {
        name: "90 days",
        expiresInDays: 90,
      }),
      201,
    );
    const month = await json<{ key: { id: string; expiresAt: string } }>(
      call(owner, "POST", keysPath(orgA), {
        name: "30 days",
        expiresInDays: 30,
      }),
      201,
    );

    const rows = await db
      .select()
      .from(apiKey)
      .where(
        inArray(apiKey.id, [
          byDefault.key.id,
          never.key.id,
          quarter.key.id,
          month.key.id,
        ]),
      );
    const byId = new Map(rows.map((row) => [row.id, row]));
    const days = (id: string) => {
      const row = byId.get(id);
      return row?.expiresAt
        ? (row.expiresAt.getTime() - row.createdAt.getTime()) / DAY_MS
        : null;
    };
    expect(days(byDefault.key.id)).toBeNull();
    expect(days(quarter.key.id)).toBeCloseTo(90, 2);
    expect(days(month.key.id)).toBeCloseTo(30, 2);
    expect(days(never.key.id)).toBeNull();
    expect(never.key.expiresAt).toBeNull();

    const [audit] = await db
      .select({ diff: auditEvent.diff })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.resourceId, month.key.id),
          eq(auditEvent.action, "api_key.created"),
        ),
      );
    expect(audit?.diff).toMatchObject({
      expiresAt: byId.get(month.key.id)?.expiresAt?.toISOString(),
    });

    const list = await json<{
      keys: { id: string; expiresAt: string | null }[];
    }>(call(owner, "GET", keysPath(orgA)), 200);
    const listed = new Map(list.keys.map((k) => [k.id, k.expiresAt]));
    expect(listed.get(never.key.id)).toBeNull();
    expect(listed.get(month.key.id)).toBe(month.key.expiresAt);

    expect(
      await statusOf(
        call(owner, "POST", keysPath(orgA), { name: "x", expiresInDays: 7 }),
      ),
    ).toBe(422);
  });

  it("refuses an expired key with 401 api.unauthorized (#914)", async () => {
    const { key, secret } = await createKey("Expiring");
    const expiresAt = new Date("2030-01-01T00:00:00.000Z");
    await db.update(apiKey).set({ expiresAt }).where(eq(apiKey.id, key.id));

    // Fixed clock: valid up to the instant before expiry, refused from it on.
    const authorization = `Bearer ${secret}`;
    await expect(
      authenticateApiKey(authorization, new Date(expiresAt.getTime() - 1)),
    ).resolves.toMatchObject({ id: key.id });
    await expect(
      authenticateApiKey(authorization, expiresAt),
    ).rejects.toMatchObject({ status: 401 });

    await db
      .update(apiKey)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(apiKey.id, key.id));
    const res = await sendMessage(secret, { publicId: agentA, message: "hi" });
    const body = await json<{ code: string }>(res, 401);
    expect(body.code).toBe("api.unauthorized");
  });

  it("validates the body strictly", async () => {
    const { secret } = await createKey();
    expect(await statusOf(sendMessage(secret, { publicId: agentA }))).toBe(422);
    expect(
      await statusOf(
        sendMessage(secret, { publicId: agentA, message: "hi", extra: 1 }),
      ),
    ).toBe(422);
  });

  it("rate limits failed key attempts per client IP", async () => {
    // The client IP comes from X-Forwarded-For only behind a trusted proxy.
    setTrustedProxyProviderForTest("forwarded");
    // The limit counts per clock minute: hold the clock so none starts midway.
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    try {
      const ip = nextIp();
      const body = { publicId: agentA, message: "hi" };
      for (let i = 0; i < PUBLIC_V1_REQUESTS_PER_MINUTE; i++) {
        expect(await statusOf(sendMessage(null, body, ip))).toBe(401);
      }
      const limited = await sendMessage(null, body, ip);
      expect(limited.status).toBe(429);
      expect(limited.headers.get("retry-after")).toBeTruthy();
      // A valid key on that (shared) address is unaffected: someone else's
      // bad key never throttles it.
      const { secret } = await createKey();
      expect(
        await statusOf(
          sendMessage(secret, { publicId: agentA, message: "hi", x: 1 }, ip),
        ),
      ).toBe(422);
      expect(await statusOf(sendMessage("baynun_wrong", body, ip))).toBe(429);
      // Another client is unaffected.
      expect(await statusOf(sendMessage(null, body))).toBe(401);
    } finally {
      clock.mockRestore();
      setTrustedProxyProviderForTest(null);
    }
  });

  it("limits valid keys per key, not per shared client IP", async () => {
    // Zapier calls for every customer from a small pool of addresses: one
    // integration's traffic must not use up another's budget.
    setTrustedProxyProviderForTest("forwarded");
    try {
      const ip = nextIp();
      const keys = [(await createKey()).secret, (await createKey()).secret];
      const invalid = { publicId: agentA, message: "hi", extra: 1 };
      const statuses: number[] = [];
      for (let i = 0; i < 20; i++) {
        for (const key of keys) {
          statuses.push(await statusOf(sendMessage(key, invalid, ip)));
        }
      }
      // 40 calls from one address, 20 per key: all reach validation.
      expect(statuses.every((status) => status === 422)).toBe(true);
    } finally {
      setTrustedProxyProviderForTest(null);
    }
  });

  it("serves the OpenAPI contract, in sync with docs/api/public-v1.yaml", async () => {
    const res = await appRouter.request(`${ORIGIN}/api/v1/openapi.json`);
    const served = await json<typeof PUBLIC_V1_OPENAPI>(res, 200);
    expect(served.openapi).toBe("3.0.3");

    const yaml = await readFile(
      new URL("../../../../docs/api/public-v1.yaml", import.meta.url),
      "utf8",
    );
    expect(yaml).toContain(`version: "${served.info.version}"`);
    for (const [path, ops] of Object.entries(served.paths)) {
      expect(yaml).toContain(`  ${path}:`);
      for (const op of Object.values(ops)) {
        expect(yaml).toContain(`operationId: ${op.operationId}`);
      }
    }
    for (const name of Object.keys(served.components.schemas)) {
      expect(yaml).toContain(`    ${name}:`);
    }
  });
});
