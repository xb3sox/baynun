/**
 * Issue #476, end to end: owners save procedures on a new agent version
 * (publish makes them live), and a widget chat turn follows one with a fake
 * model: the model picks it with `StartProcedure`, reports finished steps
 * with `CompleteProcedureStep`, step tools run through the approval gate,
 * and the conversation (and the inbox thread) remembers the procedure and
 * step. No paid provider: the model and the partner API are faked.
 */
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { and, desc, eq, inArray } from "@workspace/db";
import {
  agentTool,
  allowedDomain,
  conversation,
  customer,
  message,
  organization,
  toolInvocation,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { issueVisitorToken } from "../modules/widget/visitor-token";

import type { SafeHttpRequestDispatchInput } from "../modules/core/safe-http";

type CallOptions = Parameters<MockLanguageModelV4["doStream"]>[0];

const usage = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

/** The model's steps, in order, for the next turn(s); then a plain answer. */
const scenario = vi.hoisted(() => ({
  steps: [] as Array<
    | { calls: Array<{ name: string; input: Record<string, unknown> }> }
    | { text: string }
  >,
  prompts: [] as unknown[],
  httpRequests: [] as string[],
}));

function toStream(step: (typeof scenario.steps)[number]) {
  if ("text" in step) {
    return simulateReadableStream({
      chunks: [
        { type: "text-start" as const, id: "t1" },
        { type: "text-delta" as const, id: "t1", delta: step.text },
        { type: "text-end" as const, id: "t1" },
        {
          type: "finish" as const,
          finishReason: { unified: "stop" as const, raw: undefined },
          usage,
        },
      ],
    });
  }
  return simulateReadableStream({
    chunks: [
      ...step.calls.map((call, index) => ({
        type: "tool-call" as const,
        toolCallId: `call_${crypto.randomUUID().slice(0, 8)}_${index}`,
        toolName: call.name,
        input: JSON.stringify(call.input),
      })),
      {
        type: "finish" as const,
        finishReason: { unified: "tool-calls" as const, raw: undefined },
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
            doStream: async (options: CallOptions) => {
              scenario.prompts.push(options);
              return {
                stream: toStream(scenario.steps.shift() ?? { text: "Okay." }),
              };
            },
          }),
      ),
  };
});

// No knowledge matches: procedures alone must still reach the model.
vi.mock("../modules/retrieval/retrieval-service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../modules/retrieval/retrieval-service")
  >()),
  retrieveWorkspaceChunks: async () => ({
    chunks: [],
    maxDenseScore: 0,
    retrievalMs: 1,
  }),
}));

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
          scenario.httpRequests.push(`${req.method} ${String(req.url)}`);
          return {
            status: 200,
            headers: { "content-type": "application/json" },
            bodyBuffer: Buffer.from(
              JSON.stringify({ status: "delivered", daysAgo: 3 }),
              "utf8",
            ),
          };
        },
        ...deps,
      }),
  };
});

const ORIGIN = "http://localhost:3000";
const SITE = "https://shop.procedures-example.com";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const orgIds: string[] = [];
const userIds: string[] = [];

const procedureSchema = z.object({
  id: z.string(),
  name: z.string(),
  trigger: z.string(),
  steps: z.array(
    z.object({ instruction: z.string(), toolId: z.string().optional() }),
  ),
});
const versionSchema = z.object({
  versionNumber: z.number(),
  systemPrompt: z.string(),
  procedures: z.array(procedureSchema),
});

async function signIn() {
  const email = `procedures-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: "Procedures Owner" },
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
  return { userId: signUp.user.id, cookie };
}

function actionConfig(path: string, method: "GET" | "POST") {
  return {
    kind: "http_action" as const,
    method,
    urlTemplate: `https://api.procedures-partner.example/${path}`,
    allowedHosts: ["api.procedures-partner.example"],
  };
}

/** The stored state once the conversation has `replies` AI replies. */
async function storedProcedure(conversationId: string, replies: number) {
  await expect
    .poll(async () => {
      const rows = await db
        .select({ id: message.id })
        .from(message)
        .where(
          and(
            eq(message.conversationId, conversationId),
            eq(message.senderType, "agent"),
          ),
        );
      return rows.length;
    })
    .toBe(replies);
  const [row] = await db
    .select({ metadata: conversation.metadata })
    .from(conversation)
    .where(eq(conversation.id, conversationId));
  return row?.metadata?.procedure ?? null;
}

describe("agent procedures (issue #476)", () => {
  let cookie = "";
  let orgId = "";
  let agentId = "";
  let lookupToolId = "";
  let cancelToolId = "";
  let disabledToolId = "";
  let returns: z.infer<typeof procedureSchema>;
  let cancel: z.infer<typeof procedureSchema>;
  const visitorId = `vis_proc${RUN_ID}`;

  const call = (path: string, init: { method?: string; body?: unknown }) =>
    appRouter.request(`${ORIGIN}/api/organizations/${orgId}${path}`, {
      method: init.method ?? "POST",
      headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
      body: init.method === "GET" ? undefined : JSON.stringify(init.body ?? {}),
    });

  async function latestVersion() {
    const res = await call(`/agents/${agentId}`, { method: "GET" });
    expect(res.status).toBe(200);
    return z.object({ latestVersion: versionSchema }).parse(await res.json())
      .latestVersion;
  }

  async function newConversation() {
    const [conv] = await db
      .insert(conversation)
      .values({ workspaceId: orgId, agentId, visitorId, channel: "widget" })
      .returning({ id: conversation.id });
    if (!conv) throw new Error("conversation insert failed");
    return conv.id;
  }

  async function sendTurn(conversationId: string, text: string) {
    const res = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: SITE,
          "x-visitor-token": issueVisitorToken(
            { workspaceId: orgId, agentId, conversationId },
            visitorId,
          ),
        },
        body: JSON.stringify({
          conversationId,
          messages: [{ role: "user", content: text }],
        }),
      },
    );
    const body = await res.text();
    expect({ status: res.status, body }).toMatchObject({ status: 200 });
    return body;
  }

  function systemPromptOf(index: number): string {
    const options = scenario.prompts[index] as CallOptions;
    const system = options.prompt.find((m) => m.role === "system");
    return typeof system?.content === "string" ? system.content : "";
  }

  function toolResults(index: number): string {
    const options = scenario.prompts[index] as CallOptions;
    return JSON.stringify(options.prompt.filter((m) => m.role === "tool"));
  }

  beforeAll(async () => {
    const owner = await signIn();
    cookie = owner.cookie;
    const org = await auth.api.createOrganization({
      body: {
        name: `Procedures ${RUN_ID}`,
        slug: `procedures-${RUN_ID}`,
        userId: owner.userId,
      },
    });
    if (!org) throw new Error("Failed to create organization");
    orgIds.push(org.id);
    orgId = org.id;

    const created = await call("/agents", { body: { name: "Returns desk" } });
    if (created.status !== 201) throw new Error("agent create failed");
    agentId = z
      .object({ agent: z.object({ id: z.string() }) })
      .parse(await created.json()).agent.id;
    await db
      .insert(allowedDomain)
      .values({ agentId, domain: new URL(SITE).host });

    const input = {
      properties: { orderId: { type: "string" as const, required: true } },
    };
    const tools = await db
      .insert(agentTool)
      .values([
        {
          workspaceId: orgId,
          agentId,
          name: "order_lookup",
          displayName: "Order lookup",
          description: "Looks up an order",
          kind: "http_action",
          riskLevel: "read",
          requiresApproval: false,
          enabled: true,
          inputSchema: input,
          config: actionConfig("orders/{{orderId}}", "GET"),
        },
        {
          workspaceId: orgId,
          agentId,
          name: "cancel_order",
          displayName: "Cancel order",
          description: "Cancels an order",
          kind: "http_action",
          riskLevel: "mutation",
          requiresApproval: true,
          enabled: true,
          inputSchema: input,
          config: actionConfig("orders/{{orderId}}/cancel", "POST"),
        },
        {
          workspaceId: orgId,
          agentId,
          name: "refund",
          displayName: "Refund",
          description: "Never offered",
          kind: "http_action",
          riskLevel: "mutation",
          requiresApproval: true,
          enabled: false,
          inputSchema: input,
          config: actionConfig("refunds/{{orderId}}", "POST"),
        },
      ])
      .returning({ id: agentTool.id, name: agentTool.name });
    lookupToolId = tools.find((t) => t.name === "order_lookup")?.id ?? "";
    cancelToolId = tools.find((t) => t.name === "cancel_order")?.id ?? "";
    disabledToolId = tools.find((t) => t.name === "refund")?.id ?? "";
  }, 30_000);

  afterAll(async () => {
    if (orgIds.length > 0) {
      await db.delete(customer).where(inArray(customer.referenceId, orgIds));
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length > 0) {
      await db.delete(user).where(inArray(user.id, userIds));
    }
  }, 30_000);

  it("saves procedures on a new version; publish makes them live", async () => {
    const before = await latestVersion();

    // A step may only name an enabled tool of this agent.
    const refused = await call(`/agents/${agentId}`, {
      method: "PATCH",
      body: {
        procedures: [
          {
            name: "Refund",
            trigger: "Wants money back",
            steps: [{ instruction: "Refund", toolId: disabledToolId }],
          },
        ],
      },
    });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({
      code: "agent.procedure_tool_unavailable",
    });

    const saved = await call(`/agents/${agentId}`, {
      method: "PATCH",
      body: {
        procedures: [
          {
            name: "Return request",
            trigger: "The customer wants to return an item",
            steps: [
              { instruction: "Ask for the order number" },
              { instruction: "Look up the order", toolId: lookupToolId },
              { instruction: "Confirm the return" },
            ],
          },
          {
            name: "Cancel order",
            trigger: "The customer wants to cancel an order",
            steps: [
              { instruction: "Cancel the order", toolId: cancelToolId },
              { instruction: "Tell them a teammate confirms it" },
            ],
          },
        ],
      },
    });
    expect(saved.status).toBe(200);
    const draft = await latestVersion();
    expect(draft.versionNumber).toBe(before.versionNumber + 1);
    expect(draft.procedures.map((p) => p.name)).toEqual([
      "Return request",
      "Cancel order",
    ]);
    [returns, cancel] = draft.procedures as [
      z.infer<typeof procedureSchema>,
      z.infer<typeof procedureSchema>,
    ];
    expect(returns.id).toMatch(/\S+/);
    expect(returns.steps[1]).toEqual({
      instruction: "Look up the order",
      toolId: lookupToolId,
    });

    // Other version edits carry the procedures forward.
    await call(`/agents/${agentId}`, {
      method: "PATCH",
      body: { systemPrompt: "You help customers of the shop." },
    });
    expect((await latestVersion()).procedures).toEqual(draft.procedures);

    const published = await call(`/agents/${agentId}/releases`, { body: {} });
    expect(published.status).toBe(201);
    expect(await published.json()).toMatchObject({
      diff: { proceduresChanged: true },
    });

    // An edit is a draft until the next release: chat keeps the released
    // procedures (checked in the chat tests below, which use both).
    const edited = await call(`/agents/${agentId}`, {
      method: "PATCH",
      body: {
        procedures: [{ ...returns, name: "Draft only" }, { ...cancel }],
      },
    });
    expect(edited.status).toBe(200);
    expect((await latestVersion()).procedures[0]?.id).toBe(returns.id);
  }, 30_000);

  it("picks a procedure, follows its steps in order and stores the step", async () => {
    scenario.prompts.length = 0;
    scenario.httpRequests.length = 0;
    const conversationId = await newConversation();

    // Turn 1: the model picks the procedure, then asks for the order.
    scenario.steps = [
      {
        calls: [{ name: "StartProcedure", input: { procedureId: returns.id } }],
      },
      { text: "Sure, what is your order number?" },
    ];
    await sendTurn(conversationId, "I want to return my shoes");

    const first = scenario.prompts[0] as CallOptions;
    // ShowChoices: the widget's tappable choices (issue #510).
    expect((first.tools ?? []).map((t) => t.name).sort()).toEqual([
      "CompleteProcedureStep",
      "ShowChoices",
      "StartProcedure",
      "cancel_order",
      "order_lookup",
    ]);
    // The released procedures answer, not the later draft edit.
    expect(systemPromptOf(0)).toContain("Return request");
    expect(systemPromptOf(0)).not.toContain("Draft only");
    expect(systemPromptOf(0)).toContain("The customer wants to return an item");
    expect(toolResults(1)).toContain("Ask for the order number");
    expect(await storedProcedure(conversationId, 1)).toMatchObject({
      procedureId: returns.id,
      name: "Return request",
      step: 1,
      stepCount: 3,
      status: "active",
    });

    // Turn 2: step 1 is done; the tool step is refused until its tool ran.
    scenario.prompts.length = 0;
    scenario.steps = [
      { calls: [{ name: "CompleteProcedureStep", input: { step: 1 } }] },
      { calls: [{ name: "CompleteProcedureStep", input: { step: 2 } }] },
      { calls: [{ name: "order_lookup", input: { orderId: "A-100" } }] },
      { calls: [{ name: "CompleteProcedureStep", input: { step: 2 } }] },
      { text: "Your order qualifies. Shall I confirm the return?" },
    ];
    const body = await sendTurn(conversationId, "It is order A-100");
    expect(body).toContain("Shall I confirm the return?");
    expect(body).not.toContain("CompleteProcedureStep");

    expect(systemPromptOf(0)).toContain(
      `ACTIVE PROCEDURE: "Return request" (id ${returns.id}), step 1 of 3`,
    );
    expect(toolResults(2)).toContain("procedure.tool_required");
    expect(scenario.httpRequests).toEqual([
      "GET https://api.procedures-partner.example/orders/A-100",
    ]);
    expect(toolResults(4)).toContain("Confirm the return");
    expect(await storedProcedure(conversationId, 2)).toMatchObject({
      procedureId: returns.id,
      step: 3,
      status: "active",
    });

    // Turn 3: the last step completes the procedure.
    scenario.steps = [
      { calls: [{ name: "CompleteProcedureStep", input: { step: 3 } }] },
      { text: "Your return is confirmed." },
    ];
    await sendTurn(conversationId, "Yes please");
    expect(await storedProcedure(conversationId, 3)).toMatchObject({
      step: 3,
      status: "completed",
    });
    const [reply] = await db
      .select({ metadata: message.metadata })
      .from(message)
      .where(
        and(
          eq(message.conversationId, conversationId),
          eq(message.senderType, "agent"),
        ),
      )
      .orderBy(desc(message.createdAt))
      .limit(1);
    expect(reply?.metadata).toMatchObject({
      procedure: { id: returns.id, step: 3, status: "completed" },
    });

    // The inbox thread shows the procedure and step.
    const thread = await call(`/inbox/conversations/${conversationId}`, {
      method: "GET",
    });
    expect(thread.status).toBe(200);
    expect(await thread.json()).toMatchObject({
      conversation: {
        procedure: {
          id: returns.id,
          name: "Return request",
          step: 3,
          stepCount: 3,
          status: "completed",
        },
      },
    });
  }, 60_000);

  it("reaches the model without knowledge or tools when procedures exist", async () => {
    const created = await call("/agents", { body: { name: "Plain desk" } });
    expect(created.status).toBe(201);
    const plainId = z
      .object({ agent: z.object({ id: z.string() }) })
      .parse(await created.json()).agent.id;
    await db
      .insert(allowedDomain)
      .values({ agentId: plainId, domain: new URL(SITE).host });
    const saved = await call(`/agents/${plainId}`, {
      method: "PATCH",
      body: {
        procedures: [
          {
            name: "Callback",
            trigger: "The customer wants a call back",
            steps: [{ instruction: "Ask for a phone number" }],
          },
        ],
      },
    });
    expect(saved.status).toBe(200);
    // The widget answers for a live agent only.
    expect(
      (await call(`/agents/${plainId}/releases`, { body: {} })).status,
    ).toBe(201);
    const [conv] = await db
      .insert(conversation)
      .values({
        workspaceId: orgId,
        agentId: plainId,
        visitorId,
        channel: "widget",
      })
      .returning({ id: conversation.id });
    if (!conv) throw new Error("conversation insert failed");

    scenario.prompts.length = 0;
    scenario.steps = [{ text: "Which number should we call?" }];
    const res = await appRouter.request(
      `${ORIGIN}/api/widget/${plainId}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: SITE,
          "x-visitor-token": issueVisitorToken(
            { workspaceId: orgId, agentId: plainId, conversationId: conv.id },
            visitorId,
          ),
        },
        body: JSON.stringify({
          conversationId: conv.id,
          messages: [{ role: "user", content: "Please call me back" }],
        }),
      },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Refusal")).toBeNull();
    expect(await res.text()).toContain("Which number should we call?");
    const first = scenario.prompts[0] as CallOptions;
    expect((first.tools ?? []).map((t) => t.name).sort()).toEqual([
      "CompleteProcedureStep",
      "ShowChoices",
      "StartProcedure",
    ]);
  }, 30_000);

  it("allows one procedure per turn and gates its tools", async () => {
    scenario.prompts.length = 0;
    scenario.httpRequests.length = 0;
    const conversationId = await newConversation();

    scenario.steps = [
      {
        calls: [
          { name: "StartProcedure", input: { procedureId: cancel.id } },
          { name: "StartProcedure", input: { procedureId: returns.id } },
        ],
      },
      { calls: [{ name: "cancel_order", input: { orderId: "B-200" } }] },
      { calls: [{ name: "CompleteProcedureStep", input: { step: 1 } }] },
      { text: "A teammate will confirm the cancellation." },
    ];
    await sendTurn(conversationId, "Cancel my order B-200");

    expect(toolResults(1)).toContain("procedure.one_per_turn");
    // The mutation waits for a person: nothing was sent to the partner.
    expect(scenario.httpRequests).toEqual([]);
    const invocations = await db
      .select({ status: toolInvocation.status })
      .from(toolInvocation)
      .where(
        and(
          eq(toolInvocation.toolId, cancelToolId),
          eq(toolInvocation.conversationId, conversationId),
        ),
      );
    expect(invocations).toEqual([{ status: "pending_approval" }]);
    expect(await storedProcedure(conversationId, 1)).toMatchObject({
      procedureId: cancel.id,
      step: 2,
      stepCount: 2,
      status: "active",
    });
  }, 30_000);

  it("finishes a tool step in a later turn without calling the tool again", async () => {
    scenario.prompts.length = 0;
    const conversationId = await newConversation();
    const cancelCalls = async () =>
      db
        .select({ status: toolInvocation.status })
        .from(toolInvocation)
        .where(
          and(
            eq(toolInvocation.toolId, cancelToolId),
            eq(toolInvocation.conversationId, conversationId),
          ),
        );

    // Turn 1: the mutation is queued, but the step is not reported.
    scenario.steps = [
      {
        calls: [{ name: "StartProcedure", input: { procedureId: cancel.id } }],
      },
      { calls: [{ name: "cancel_order", input: { orderId: "C-300" } }] },
      { text: "I asked a teammate to cancel order C-300." },
    ];
    await sendTurn(conversationId, "Cancel my order C-300");
    expect(await storedProcedure(conversationId, 1)).toMatchObject({
      procedureId: cancel.id,
      step: 1,
      status: "active",
    });
    expect(await cancelCalls()).toEqual([{ status: "pending_approval" }]);

    // Turn 2: the step counts as done; the model is told not to call again.
    scenario.prompts.length = 0;
    scenario.steps = [
      { calls: [{ name: "CompleteProcedureStep", input: { step: 1 } }] },
      { text: "A teammate will confirm the cancellation." },
    ];
    await sendTurn(conversationId, "Thanks, anything else?");
    expect(systemPromptOf(0)).toContain(
      "the tool cancel_order was already called for this step",
    );
    expect(toolResults(1)).not.toContain("procedure.tool_required");
    expect(toolResults(1)).toContain("Tell them a teammate confirms it");
    expect(await storedProcedure(conversationId, 2)).toMatchObject({
      procedureId: cancel.id,
      step: 2,
      status: "active",
    });
    expect(await cancelCalls()).toEqual([{ status: "pending_approval" }]);
  }, 60_000);

  it("keeps saving other procedures after a step's action is turned off", async () => {
    const created = await call("/agents", { body: { name: "Actions desk" } });
    expect(created.status).toBe(201);
    const deskId = z
      .object({ agent: z.object({ id: z.string() }) })
      .parse(await created.json()).agent.id;
    const [tool] = await db
      .insert(agentTool)
      .values({
        workspaceId: orgId,
        agentId: deskId,
        name: "order_lookup",
        displayName: "Order lookup",
        description: "Looks up an order",
        kind: "http_action",
        riskLevel: "read",
        requiresApproval: false,
        enabled: true,
        inputSchema: {
          properties: { orderId: { type: "string", required: true } },
        },
        config: actionConfig("orders/{{orderId}}", "GET"),
      })
      .returning({ id: agentTool.id });
    if (!tool) throw new Error("tool insert failed");
    const save = (procedures: unknown[]) =>
      call(`/agents/${deskId}`, { method: "PATCH", body: { procedures } });
    const versionProcedures = async () => {
      const res = await call(`/agents/${deskId}`, { method: "GET" });
      return z.object({ latestVersion: versionSchema }).parse(await res.json())
        .latestVersion.procedures;
    };

    expect(
      (
        await save([
          {
            name: "Track order",
            trigger: "Where is my order",
            steps: [{ instruction: "Look it up", toolId: tool.id }],
          },
          {
            name: "Callback",
            trigger: "Wants a call back",
            steps: [{ instruction: "Ask for a number" }],
          },
        ])
      ).status,
    ).toBe(200);
    const [track, callback] = (await versionProcedures()) as [
      z.infer<typeof procedureSchema>,
      z.infer<typeof procedureSchema>,
    ];

    // The owner turns the action off on the Actions tab.
    await db
      .update(agentTool)
      .set({ enabled: false })
      .where(eq(agentTool.id, tool.id));

    // Editing and deleting the other procedure still save.
    expect(
      (await save([track, { ...callback, name: "Call me back" }])).status,
    ).toBe(200);
    expect((await save([track])).status).toBe(200);
    expect((await versionProcedures()).map((p) => p.name)).toEqual([
      "Track order",
    ]);

    // A procedure newly naming the off action is still refused.
    const refused = await save([
      track,
      {
        name: "Recheck",
        trigger: "Check again",
        steps: [{ instruction: "Look it up", toolId: tool.id }],
      },
    ]);
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({
      code: "agent.procedure_tool_unavailable",
    });
  }, 30_000);
});
