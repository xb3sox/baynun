/**
 * Issue #45, end to end over the widget route (chat actions are #364's
 * `action-tools.ts`): a read HTTP action runs inside the turn and its
 * result reaches the model's next step; a requiresApproval tool only
 * creates a pending invocation; an action with a malformed stored schema
 * is skipped without breaking the turn. The reply's citations are stored
 * as for any other turn.
 */
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  agentTool,
  allowedDomain,
  conversation,
  dataSource,
  documentChunk,
  message,
  messageSource,
  organization,
  toolInvocation,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { issueVisitorToken } from "../modules/widget/visitor-token";

import type { SafeHttpRequestDispatchInput } from "../modules/core/safe-http";

type LanguageModelV4CallOptions = Parameters<
  MockLanguageModelV4["doStream"]
>[0];

const ORDER_STATUS = "ORDER-A100-SHIPS-TOMORROW";
const ANSWER = "Your order ships tomorrow. We are open nine to five [1].";

const usage = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

/** Which tool the mock model calls in its first step (per test). */
const scenario = vi.hoisted(() => ({
  chunkId: `chunk-tools-${crypto.randomUUID().slice(0, 8)}`,
  toolName: "",
  toolInput: "{}",
  prompts: [] as unknown[],
  httpRequests: [] as Array<{ url: string; method: string }>,
}));

function toolCallStep(toolName: string, input: string) {
  return simulateReadableStream({
    chunks: [
      {
        type: "tool-call" as const,
        toolCallId: "call_1",
        toolName,
        input,
      },
      {
        type: "finish" as const,
        finishReason: { unified: "tool-calls" as const, raw: undefined },
        usage,
      },
    ],
  });
}

function answerStep(text: string) {
  return simulateReadableStream({
    chunks: [
      { type: "text-start" as const, id: "t1" },
      { type: "text-delta" as const, id: "t1", delta: text },
      { type: "text-end" as const, id: "t1" },
      {
        type: "finish" as const,
        finishReason: { unified: "stop" as const, raw: undefined },
        usage,
      },
    ],
  });
}

vi.mock("../modules/chat/model-gateway", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/chat/model-gateway")>();
  return {
    ...actual,
    createDefaultModelGateway: () =>
      actual.createVercelModelGateway(
        () =>
          new MockLanguageModelV4({
            doStream: async (options: LanguageModelV4CallOptions) => {
              scenario.prompts.push(options);
              const hasToolResult = options.prompt.some(
                (m) => m.role === "tool",
              );
              return {
                stream: hasToolResult
                  ? answerStep(ANSWER)
                  : toolCallStep(scenario.toolName, scenario.toolInput),
              };
            },
          }),
      ),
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
          chunkId: scenario.chunkId,
          score: 0.99,
          denseScore: 0.99,
          content: "Opening hours: nine to five.",
          sourceId: `src-${scenario.chunkId}`,
        },
      ],
      maxDenseScore: 0.99,
      retrievalMs: 1,
    }),
  };
});

// The partner API: DNS and the request itself are faked (no network).
vi.mock("../modules/core/safe-http", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/core/safe-http")>();
  return {
    ...actual,
    safeHttpRequest: (
      input: Parameters<typeof actual.safeHttpRequest>[0],
      deps?: Parameters<typeof actual.safeHttpRequest>[1],
    ) =>
      actual.safeHttpRequest(input, {
        resolveDns: async () => [{ address: "93.184.216.34", family: 4 }],
        requestImpl: async (req: SafeHttpRequestDispatchInput) => {
          scenario.httpRequests.push({
            url: String(req.url),
            method: req.method,
          });
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            bodyBuffer: Buffer.from(
              JSON.stringify({ status: ORDER_STATUS }),
              "utf8",
            ),
          };
        },
        ...deps,
      }),
  };
});

const ORIGIN = "http://localhost:3000";
const SITE = "https://shop.tools-example.com";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const orgIds: string[] = [];
const userIds: string[] = [];

describe("chat turns offer enabled agent tools", () => {
  let found: typeof agent.$inferSelect;
  let readToolId = "";
  let mutationToolId = "";
  const visitorId = `vis_tools${RUN_ID}`;

  async function newConversation() {
    const [conv] = await db
      .insert(conversation)
      .values({
        workspaceId: found.workspaceId,
        agentId: found.id,
        visitorId,
        channel: "widget",
      })
      .returning({ id: conversation.id });
    if (!conv) throw new Error("conversation insert failed");
    return conv.id;
  }

  async function sendTurn(conversationId: string, text: string) {
    const res = await appRouter.request(
      `${ORIGIN}/api/widget/${found.id}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: SITE,
          "x-visitor-token": issueVisitorToken(
            {
              workspaceId: found.workspaceId,
              agentId: found.id,
              conversationId,
            },
            visitorId,
          ),
        },
        body: JSON.stringify({
          conversationId,
          messages: [{ role: "user", content: text }],
        }),
      },
    );
    return { status: res.status, body: await res.text() };
  }

  beforeAll(async () => {
    const signUp = await auth.api.signUpEmail({
      body: {
        email: `tools-${RUN_ID}@example.com`,
        password: "TestPassword123!",
        name: "Tools Owner",
      },
    });
    userIds.push(signUp.user.id);
    const org = await auth.api.createOrganization({
      body: {
        name: `Tools Org ${RUN_ID}`,
        slug: `tools-${RUN_ID}`,
        userId: signUp.user.id,
      },
    });
    if (!org) throw new Error("Failed to create test organization");
    orgIds.push(org.id);
    const [created] = await db
      .insert(agent)
      .values({
        workspaceId: org.id,
        name: "Tools",
        slug: `tools-${RUN_ID}`,
        status: "active",
      })
      .returning();
    if (!created) throw new Error("agent insert failed");
    found = created;
    await db
      .insert(allowedDomain)
      .values({ agentId: found.id, domain: new URL(SITE).host });
    // The chunk retrieval "finds" (citations reference stored chunks).
    await db.insert(dataSource).values({
      id: `src-${scenario.chunkId}`,
      workspaceId: org.id,
      agentId: found.id,
      type: "text",
      name: "hours.md",
      status: "ready",
      contentHash: scenario.chunkId,
    });
    await db.insert(documentChunk).values({
      id: scenario.chunkId,
      sourceId: `src-${scenario.chunkId}`,
      workspaceId: org.id,
      agentId: found.id,
      chunkIndex: 0,
      content: "Opening hours: nine to five.",
      tokenCount: 6,
      embedding: Array.from({ length: 1536 }, () => 0),
    });

    const tools = await db
      .insert(agentTool)
      .values([
        {
          workspaceId: org.id,
          agentId: found.id,
          name: "order_status",
          displayName: "Order status",
          description: "Looks up the shipping status of an order",
          kind: "http_action",
          riskLevel: "read",
          requiresApproval: false,
          enabled: true,
          inputSchema: {
            properties: { orderId: { type: "string", required: true } },
          },
          config: {
            kind: "http_action",
            method: "GET",
            urlTemplate: "https://api.tools-partner.example/orders/{{orderId}}",
            allowedHosts: ["api.tools-partner.example"],
          },
        },
        {
          workspaceId: org.id,
          agentId: found.id,
          name: "cancel_order",
          displayName: "Cancel order",
          description: "Cancels an order",
          kind: "http_action",
          riskLevel: "mutation",
          requiresApproval: true,
          enabled: true,
          inputSchema: {
            properties: { orderId: { type: "string", required: true } },
          },
          config: {
            kind: "http_action",
            method: "POST",
            urlTemplate:
              "https://api.tools-partner.example/orders/{{orderId}}/cancel",
            allowedHosts: ["api.tools-partner.example"],
          },
        },
        {
          workspaceId: org.id,
          agentId: found.id,
          name: "broken_tool",
          displayName: "Broken",
          description: "Its stored schema is corrupted below",
          kind: "http_action",
          riskLevel: "read",
          requiresApproval: false,
          enabled: true,
          inputSchema: { properties: {} },
          config: {
            kind: "http_action",
            method: "GET",
            urlTemplate: "https://api.tools-partner.example/broken",
            allowedHosts: ["api.tools-partner.example"],
          },
        },
        {
          workspaceId: org.id,
          agentId: found.id,
          name: "disabled_tool",
          displayName: "Disabled",
          description: "Never offered",
          kind: "http_action",
          riskLevel: "read",
          requiresApproval: false,
          enabled: false,
          inputSchema: { properties: {} },
          config: {
            kind: "http_action",
            method: "GET",
            urlTemplate: "https://api.tools-partner.example/never",
            allowedHosts: ["api.tools-partner.example"],
          },
        },
      ])
      .returning({ id: agentTool.id, name: agentTool.name });
    readToolId = tools.find((t) => t.name === "order_status")?.id ?? "";
    mutationToolId = tools.find((t) => t.name === "cancel_order")?.id ?? "";
    // A row written before validation tightened (no `properties`): its
    // schema cannot be built, so it is skipped, not fatal to the turn.
    const brokenToolId = tools.find((t) => t.name === "broken_tool")?.id ?? "";
    await db.execute(
      sql`UPDATE agent_tool SET input_schema = '{}'::jsonb WHERE id = ${brokenToolId}`,
    );
  }, 30_000);

  afterAll(async () => {
    if (orgIds.length > 0) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length > 0) {
      await db.delete(user).where(inArray(user.id, userIds));
    }
  }, 30_000);

  it("the model calls an HTTP action, its result feeds the reply, and citations are stored", async () => {
    scenario.toolName = "order_status";
    scenario.toolInput = JSON.stringify({ orderId: "A-100" });
    scenario.prompts.length = 0;
    scenario.httpRequests.length = 0;
    const conversationId = await newConversation();

    const { status, body } = await sendTurn(
      conversationId,
      "Where is my order A-100?",
    );
    expect(status).toBe(200);

    // Only enabled tools with a valid schema are offered to the model, next
    // to the widget's tappable choices (issue #510).
    const firstCall = scenario.prompts[0] as LanguageModelV4CallOptions;
    const offered = (firstCall.tools ?? []).map((t) => t.name).sort();
    expect(offered).toEqual(["ShowChoices", "cancel_order", "order_status"]);

    // The action ran once, through safe-http, and the model saw its result.
    expect(scenario.httpRequests).toEqual([
      {
        url: "https://api.tools-partner.example/orders/A-100",
        method: "GET",
      },
    ]);
    const secondCall = scenario.prompts[1] as LanguageModelV4CallOptions;
    expect(JSON.stringify(secondCall.prompt)).toContain(ORDER_STATUS);

    // The visitor gets the reply text; raw tool payloads are not streamed.
    expect(body).toContain("ships tomorrow");
    expect(body).not.toContain(ORDER_STATUS);
    expect(body).toContain("data: [DONE]");

    const [invocation] = await db
      .select()
      .from(toolInvocation)
      .where(eq(toolInvocation.toolId, readToolId));
    expect(invocation?.status).toBe("executed");
    expect(invocation?.conversationId).toBe(conversationId);
    expect(JSON.stringify(invocation?.outputResult)).toContain(ORDER_STATUS);

    // Citations are untouched by the tool step.
    await expect
      .poll(async () => {
        const [reply] = await db
          .select({ id: message.id, content: message.content })
          .from(message)
          .where(
            and(
              eq(message.conversationId, conversationId),
              eq(message.senderType, "agent"),
            ),
          );
        if (!reply) return null;
        const sources = await db
          .select({
            chunkId: messageSource.chunkId,
            citationIndex: messageSource.citationIndex,
          })
          .from(messageSource)
          .where(eq(messageSource.messageId, reply.id));
        return { content: reply.content, sources };
      })
      .toEqual({
        content: ANSWER,
        sources: [{ chunkId: scenario.chunkId, citationIndex: 1 }],
      });
  }, 30_000);

  it("a requiresApproval tool creates a pending invocation instead of executing", async () => {
    scenario.toolName = "cancel_order";
    scenario.toolInput = JSON.stringify({ orderId: "A-100" });
    scenario.prompts.length = 0;
    scenario.httpRequests.length = 0;
    const conversationId = await newConversation();

    const { status } = await sendTurn(conversationId, "Cancel order A-100");
    expect(status).toBe(200);

    expect(scenario.httpRequests).toEqual([]);
    const secondCall = scenario.prompts[1] as LanguageModelV4CallOptions;
    expect(JSON.stringify(secondCall.prompt)).toContain("pending_approval");

    const invocations = await db
      .select()
      .from(toolInvocation)
      .where(eq(toolInvocation.toolId, mutationToolId));
    expect(invocations).toHaveLength(1);
    expect(invocations[0]?.status).toBe("pending_approval");
    expect(invocations[0]?.conversationId).toBe(conversationId);
    expect(invocations[0]?.requestedBy).toBeNull();
  }, 30_000);
});
