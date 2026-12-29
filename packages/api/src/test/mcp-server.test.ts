/**
 * Issue #591: the Baynun MCP server on the public API. Keys, scopes, rate
 * limits, the audit log and knowledge queueing run for real against
 * Postgres, scoped to this run's workspaces (the database is shared).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  apiKey,
  auditEvent,
  dataSource,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { hashApiKey } from "../modules/public-api/api-keys";
import { PUBLIC_V1_REQUESTS_PER_MINUTE } from "../modules/public-api/v1";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const PROTOCOL = "2025-06-18";
const userIds: string[] = [];
const orgIds: string[] = [];
let ipSeq = 0;

interface Actor {
  id: string;
  cookie: string;
}

interface RpcReply {
  result?: {
    tools?: { name: string }[];
    isError?: boolean;
    content?: { type: string; text: string }[];
    structuredContent?: Record<string, unknown>;
    serverInfo?: { name: string };
  };
  error?: { code: number; message: string };
}

async function signIn(label: string): Promise<Actor> {
  const email = `mcp-${label}-${RUN_ID}@example.com`;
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

async function callJson<T>(
  actor: Actor,
  path: string,
  body: unknown,
  status: number,
): Promise<T> {
  const res = await appRouter.request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: {
      cookie: actor.cookie,
      origin: ORIGIN,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  expect({ status: res.status, text }).toMatchObject({ status });
  return JSON.parse(text) as T;
}

/** A fresh client IP per call site, so per-IP buckets never collide. */
function nextIp(): string {
  ipSeq += 1;
  const digits = Number.parseInt(RUN_ID.slice(0, 4), 16) % 250;
  return `198.${digits}.${100 + Math.floor(ipSeq / 250)}.${ipSeq % 250}`;
}

function mcp(
  key: string | null,
  method: string,
  params: Record<string, unknown> = {},
  ip: string = nextIp(),
): Promise<Response> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": PROTOCOL,
    "x-forwarded-for": ip,
  };
  if (key) headers.authorization = `Bearer ${key}`;
  return Promise.resolve(
    appRouter.request(`${ORIGIN}/api/v1/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
}

async function rpc(
  key: string,
  method: string,
  params?: Record<string, unknown>,
): Promise<RpcReply> {
  const res = await mcp(key, method, params);
  const text = await res.text();
  expect({ status: res.status, text }).toMatchObject({ status: 200 });
  // Streamable HTTP answers with JSON or a one-message SSE stream.
  const data = text.startsWith("{")
    ? text
    : text
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .join("");
  return JSON.parse(data) as RpcReply;
}

const callTool = (key: string, name: string, args: Record<string, unknown>) =>
  rpc(key, "tools/call", { name, arguments: args });

describe("MCP server (issue #591)", () => {
  let owner: Actor;
  let orgA: string;
  let orgB: string;
  let agentA: string;
  let agentB: string;

  async function createKey(scopes?: string[]): Promise<string> {
    const { secret } = await callJson<{ secret: string }>(
      owner,
      `/api/organizations/${orgA}/api-keys`,
      scopes ? { name: "MCP", scopes } : { name: "MCP" },
      201,
    );
    return secret;
  }

  beforeAll(async () => {
    owner = await signIn("owner");
    orgA = (
      await callJson<{ id: string }>(
        owner,
        "/api/auth/organization/create",
        { name: `mcp-a-${RUN_ID}`, slug: `mcp-a-${RUN_ID}` },
        200,
      )
    ).id;
    orgB = (
      await callJson<{ id: string }>(
        owner,
        "/api/auth/organization/create",
        { name: `mcp-b-${RUN_ID}`, slug: `mcp-b-${RUN_ID}` },
        200,
      )
    ).id;
    orgIds.push(orgA, orgB);
    const agents = await db
      .insert(agent)
      .values([
        { workspaceId: orgA, name: "Shop", slug: "mcp-a", status: "active" },
        { workspaceId: orgB, name: "Other", slug: "mcp-b", status: "active" },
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

  it("refuses requests without a valid key", async () => {
    expect((await mcp(null, "tools/list")).status).toBe(401);
    expect((await mcp(`baynun_${"x".repeat(43)}`, "tools/list")).status).toBe(
      401,
    );
  });

  it("refuses unscoped (legacy) keys", async () => {
    const secret = await createKey(["messages:send"]);
    // A key whose scopes were cleared behaves like a pre-scopes key.
    await db
      .update(apiKey)
      .set({ scopes: [] })
      .where(eq(apiKey.keyHash, hashApiKey(secret)));
    expect((await mcp(secret, "tools/list")).status).toBe(403);
  });

  it("lists only the tools the key's scopes allow", async () => {
    const readOnly = await createKey(["agents:read"]);
    const init = await rpc(readOnly, "initialize", {
      protocolVersion: PROTOCOL,
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(init.result?.serverInfo?.name).toBe("baynun");

    const list = await rpc(readOnly, "tools/list");
    expect(list.result?.tools?.map((tool) => tool.name)).toEqual([
      "list_agents",
    ]);

    const messagesOnly = await createKey(["messages:send"]);
    const none = await rpc(messagesOnly, "tools/list");
    expect(none.result?.tools ?? []).toEqual([]);
  });

  it("lists this workspace's agents only", async () => {
    const key = await createKey(["agents:read"]);
    const reply = await callTool(key, "list_agents", {});
    expect(reply.result?.isError).toBeFalsy();
    const agents = reply.result?.structuredContent?.agents as {
      id: string;
    }[];
    expect(agents.map((row) => row.id)).toEqual([agentA]);
  });

  it("refuses a tool outside the key's scopes", async () => {
    const key = await createKey(["agents:read"]);
    const reply = await callTool(key, "get_conversation_stats", {});
    expect(reply.error ?? reply.result?.isError).toBeTruthy();

    const events = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgA),
          eq(auditEvent.action, "mcp.tool_called"),
        ),
      );
    expect(
      events.some((event) =>
        JSON.stringify(event.diff).includes('"outcome":"forbidden"'),
      ),
    ).toBe(true);
  });

  it("audits a tool call rejected by input validation once", async () => {
    const key = await createKey(["knowledge:write"]);
    const reply = await callTool(key, "add_knowledge_source", {
      agentId: agentA,
      name: "No content",
    });
    expect(reply.error ?? reply.result?.isError).toBeTruthy();

    const [row] = await db
      .select({ id: apiKey.id })
      .from(apiKey)
      .where(eq(apiKey.keyHash, hashApiKey(key)));
    const events = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.action, "mcp.tool_called"),
          eq(auditEvent.resourceId, row!.id),
        ),
      );
    expect(events).toHaveLength(1);
    expect(events[0]!.diff).toMatchObject({
      tool: "add_knowledge_source",
      outcome: "invalid",
    });
  });

  it("refuses JSON-RPC batches (one call per rate-limited request)", async () => {
    const key = await createKey(["agents:read"]);
    const call = { jsonrpc: "2.0", method: "tools/list", params: {} };
    const res = await appRouter.request(`${ORIGIN}/api/v1/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": PROTOCOL,
        authorization: `Bearer ${key}`,
      },
      body: JSON.stringify([
        { ...call, id: 1 },
        { ...call, id: 2 },
      ]),
    });
    await res.body?.cancel();
    expect(res.status).toBe(400);
  });

  it("adds a text knowledge source and audits the call", async () => {
    const key = await createKey(["knowledge:write"]);
    const reply = await callTool(key, "add_knowledge_source", {
      agentId: agentA,
      name: "Opening hours",
      content: "We open at 9 and close at 5.",
    });
    expect(reply.result?.isError).toBeFalsy();
    const sourceId = reply.result?.structuredContent?.sourceId as string;
    const [source] = await db
      .select()
      .from(dataSource)
      .where(eq(dataSource.id, sourceId));
    expect(source).toMatchObject({
      workspaceId: orgA,
      agentId: agentA,
      type: "text",
      name: "Opening hours",
    });

    const events = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgA),
          eq(auditEvent.action, "mcp.tool_called"),
        ),
      );
    expect(
      events.some(
        (event) =>
          event.actorType === "system" &&
          JSON.stringify(event.diff).includes("add_knowledge_source"),
      ),
    ).toBe(true);
  });

  it("never adds knowledge to another workspace's agent", async () => {
    const key = await createKey(["knowledge:write"]);
    const reply = await callTool(key, "add_knowledge_source", {
      agentId: agentB,
      name: "x",
      content: "y",
    });
    expect(reply.result?.isError).toBe(true);
    const sources = await db
      .select({ id: dataSource.id })
      .from(dataSource)
      .where(eq(dataSource.agentId, agentB));
    expect(sources).toEqual([]);

    const [failed] = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgA),
          eq(auditEvent.action, "mcp.tool_called"),
        ),
      )
      .orderBy(auditEvent.sequenceNumber)
      .then((rows) => rows.slice(-1));
    expect(JSON.stringify(failed?.diff)).toContain('"outcome":"error"');
  });

  it("reads conversation stats per agent", async () => {
    const key = await createKey(["stats:read"]);
    const reply = await callTool(key, "get_conversation_stats", { days: 7 });
    expect(reply.result?.isError).toBeFalsy();
    expect(reply.result?.structuredContent).toMatchObject({
      days: 7,
      agents: [{ agentId: agentA, conversations: 0, aiReplies: 0 }],
    });

    const other = await callTool(key, "get_conversation_stats", {
      agentId: agentB,
    });
    expect(other.result?.isError).toBe(true);
  });

  it("rate limits each key", async () => {
    const key = await createKey(["agents:read"]);
    const statuses: number[] = [];
    // The limit counts per clock minute: hold the clock so none starts midway.
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    try {
      for (let i = 0; i <= PUBLIC_V1_REQUESTS_PER_MINUTE; i += 1) {
        const res = await mcp(key, "tools/list");
        await res.body?.cancel();
        statuses.push(res.status);
      }
    } finally {
      clock.mockRestore();
    }
    expect(statuses.slice(0, -1).every((status) => status === 200)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });
});
