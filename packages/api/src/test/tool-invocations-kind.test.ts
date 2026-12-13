import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { inArray } from "@workspace/db";
import {
  agentTool,
  organization,
  toolInvocation,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { appRouter } from "../index";

/**
 * Issue #411: "Recent calls" must not lose HTTP action calls behind the
 * 100-row limit when other tools (MCP) were called more recently.
 */

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);

const createdOrgIds: string[] = [];
const createdUserIds: string[] = [];

const invocationsSchema = z.object({
  invocations: z.array(z.object({ id: z.string(), toolId: z.string() })),
});

describe("GET /agents/:agentId/tools/invocations?kind=", () => {
  let cookie = "";
  let orgId = "";
  let agentId = "";
  let httpToolId = "";
  let httpInvocationId = "";

  beforeAll(async () => {
    const signUp = await auth.api.signUpEmail({
      body: {
        email: `inv-kind-${RUN_ID}@example.com`,
        password: PASSWORD,
        name: "Invocation Kind Owner",
      },
    });
    createdUserIds.push(signUp.user.id);
    await db
      .update(user)
      .set({ emailVerified: true })
      .where(inArray(user.id, [signUp.user.id]));

    const signIn = await appRouter.request(`${ORIGIN}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({
        email: `inv-kind-${RUN_ID}@example.com`,
        password: PASSWORD,
      }),
    });
    cookie = signIn.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");

    const org = await auth.api.createOrganization({
      body: {
        name: `Invocation Kind ${RUN_ID}`,
        slug: `inv-kind-${RUN_ID}`,
        userId: signUp.user.id,
      },
    });
    if (!org) throw new Error("Failed to create org");
    orgId = org.id;
    createdOrgIds.push(orgId);

    const agentRes = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents`,
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN, cookie },
        body: JSON.stringify({ name: "Kind Agent", slug: `kind-${RUN_ID}` }),
      },
    );
    if (agentRes.status !== 201) {
      throw new Error(`Agent creation failed: ${agentRes.status}`);
    }
    agentId = z
      .object({ agent: z.object({ id: z.string() }) })
      .parse(await agentRes.json()).agent.id;

    const toolBase = {
      workspaceId: orgId,
      agentId,
      description: "test",
      riskLevel: "read" as const,
      requiresApproval: false,
      enabled: true,
      inputSchema: { properties: {} },
    };
    httpToolId = generateId();
    const mcpToolId = generateId();
    await db.insert(agentTool).values([
      {
        ...toolBase,
        id: httpToolId,
        name: "lookup_order",
        displayName: "Lookup order",
        kind: "http_action",
        config: {
          kind: "http_action",
          method: "GET",
          urlTemplate: "https://api.example.com/orders",
          allowedHosts: ["api.example.com"],
        },
      },
      {
        ...toolBase,
        id: mcpToolId,
        name: "mcp_search",
        displayName: "MCP search",
        kind: "mcp",
        config: {
          kind: "mcp",
          serverUrl: "https://mcp.example.com",
          toolName: "search",
          allowedHosts: ["mcp.example.com"],
        },
      },
    ]);

    // One old HTTP call, then 100 newer MCP calls.
    const base = Date.now() - 1_000_000;
    httpInvocationId = generateId();
    const invocationBase = {
      workspaceId: orgId,
      agentId,
      status: "executed" as const,
      riskLevel: "read" as const,
      inputArgs: {},
    };
    await db.insert(toolInvocation).values([
      {
        ...invocationBase,
        id: httpInvocationId,
        toolId: httpToolId,
        createdAt: new Date(base),
      },
      ...Array.from({ length: 100 }, (_, index) => ({
        ...invocationBase,
        toolId: mcpToolId,
        createdAt: new Date(base + (index + 1) * 1000),
      })),
    ]);
  }, 30_000);

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await db
        .delete(organization)
        .where(inArray(organization.id, createdOrgIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(user).where(inArray(user.id, createdUserIds));
    }
  }, 30_000);

  const list = async (query: string) => {
    const res = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/tools/invocations${query}`,
      { headers: { origin: ORIGIN, cookie } },
    );
    return { status: res.status, body: await res.json() };
  };

  it("without a kind, the 100-row limit hides the older HTTP call", async () => {
    const { status, body } = await list("");
    expect(status).toBe(200);
    const { invocations } = invocationsSchema.parse(body);
    expect(invocations).toHaveLength(100);
    expect(invocations.map((row) => row.id)).not.toContain(httpInvocationId);
  });

  it("kind=http_action filters before the limit", async () => {
    const { status, body } = await list("?kind=http_action");
    expect(status).toBe(200);
    const { invocations } = invocationsSchema.parse(body);
    expect(invocations.map((row) => row.id)).toEqual([httpInvocationId]);
    expect(invocations.every((row) => row.toolId === httpToolId)).toBe(true);
  });

  it("rejects an unknown kind", async () => {
    const { status } = await list("?kind=nope");
    expect(status).toBe(422);
  });
});
