import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
/**
 * Issue #494, end to end: owners save flows on a new agent version (publish
 * makes them live, restore brings old ones back as a draft), and visitor
 * turns run them on the widget and WhatsApp: buttons (quick replies and
 * WhatsApp interactive replies), questions saved to variables and the lead,
 * an HTTP action through the action gate, a handoff, and a hand back to the
 * AI, answered by a fake model. No paid provider: the model, the partner
 * API and WhatsApp are faked. Another workspace can neither read nor change
 * the flows or versions.
 */
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { and, desc, eq, inArray } from "@workspace/db";
import {
  agent,
  agentTool,
  agentVersion,
  allowedDomain,
  contact,
  conversation,
  customer,
  lead,
  message,
  organization,
  user,
  whatsappSendJob,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { requestBodyLimit } from "../modules/abuse/body-limit";
import { executeGroundedChatTurn } from "../modules/chat/service";
import { processNextWhatsAppSendJob } from "../modules/whatsapp/outbox";
import { computeMetaSignature } from "../modules/whatsapp/service";
import { createSimulatorProvider } from "../modules/whatsapp/simulator-provider";
import { createWhatsAppWebhookRouter } from "../modules/whatsapp/webhook";
import { issueVisitorToken } from "../modules/widget/visitor-token";
import { onError } from "../utils/on-error";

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

/** The fake model's answers, in order; every call is recorded. */
const scenario = vi.hoisted(() => ({
  answers: [] as string[],
  prompts: [] as unknown[],
  httpRequests: [] as string[],
}));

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
              const text = scenario.answers.shift() ?? "Okay.";
              return {
                stream: simulateReadableStream({
                  chunks: [
                    { type: "text-start" as const, id: "t1" },
                    { type: "text-delta" as const, id: "t1", delta: text },
                    { type: "text-end" as const, id: "t1" },
                    {
                      type: "finish" as const,
                      finishReason: {
                        unified: "stop" as const,
                        raw: undefined,
                      },
                      usage,
                    },
                  ],
                }),
              };
            },
          }),
      ),
  };
});

// No knowledge: a hand back reaches the model on its own.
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

// The partner API: an order lookup over the guarded HTTP client.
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
          const found = String(req.url).endsWith("/A-100");
          return {
            status: found ? 200 : 404,
            headers: { "content-type": "application/json" },
            bodyBuffer: Buffer.from(
              JSON.stringify(found ? { status: "delivered" } : {}),
              "utf8",
            ),
          };
        },
        ...deps,
      }),
  };
});

const ORIGIN = "http://localhost:3000";
const SITE = "https://shop.flows-example.com";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const RUN_DIGITS = `${Date.now()}`.slice(-9);
const WA_SECRET = `flows-secret-${RUN_ID}`;
const orgIds: string[] = [];
const userIds: string[] = [];

const MENU_TEXT = "Hi! What can we help you with?";
const HANDOFF_TEXT = "Connecting you to our team.";

const flowSchema = z.object({
  id: z.string(),
  name: z.string(),
  enabled: z.boolean(),
  trigger: z.object({ type: z.string() }).loose(),
  nodes: z.array(z.object({ id: z.string(), type: z.string() }).loose()),
  edges: z.array(z.object({ id: z.string() }).loose()),
});
const versionSchema = z.object({
  id: z.string(),
  versionNumber: z.number(),
  systemPrompt: z.string(),
  flows: z.array(flowSchema),
});
const versionsSchema = z.object({
  liveVersionId: z.string().nullable(),
  flowsDraftChanged: z.boolean(),
  versions: z.array(
    z.object({
      id: z.string(),
      versionNumber: z.number(),
      flowCount: z.number(),
      isLive: z.boolean(),
    }),
  ),
});
const publicMessagesSchema = z.object({
  messages: z.array(
    z.object({
      id: z.string(),
      senderType: z.string(),
      content: z.string(),
      buttons: z.array(z.object({ id: z.string(), label: z.string() })),
    }),
  ),
});

interface Actor {
  userId: string;
  cookie: string;
}

async function signIn(label: string): Promise<Actor> {
  const email = `flows-${label}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: `Flows ${label}` },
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

async function createWorkspace(owner: Actor, label: string) {
  const org = await auth.api.createOrganization({
    body: {
      name: `Flows ${label} ${RUN_ID}`,
      slug: `flows-${label}-${RUN_ID}`,
      userId: owner.userId,
    },
  });
  if (!org) throw new Error("Failed to create organization");
  orgIds.push(org.id);
  return org.id;
}

function request(
  actor: Actor,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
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

async function createAgent(actor: Actor, orgId: string, name: string) {
  const res = await request(
    actor,
    "POST",
    `/api/organizations/${orgId}/agents`,
    {
      name,
    },
  );
  if (res.status !== 201) throw new Error(`agent create failed ${res.status}`);
  return z
    .object({ agent: z.object({ id: z.string() }) })
    .parse(await res.json()).agent.id;
}

/** Edges in order: [source, exit, target]. */
const edges = (list: Array<[string, string, string]>) =>
  list.map(([source, sourceHandle, target]) => ({
    id: `${source}-${sourceHandle}`,
    source,
    sourceHandle,
    target,
  }));

const at = (row: number) => ({ x: 0, y: row * 150 });

/** Menu on every new conversation: track, a person, or anything else. */
function menuFlow(lookupToolId: string) {
  return {
    name: "Menu",
    trigger: { type: "conversation_start" },
    nodes: [
      { id: "start", type: "start", position: at(0), data: {} },
      {
        id: "menu",
        type: "buttons",
        position: at(1),
        data: {
          text: MENU_TEXT,
          buttons: [
            { id: "track", label: "Track order" },
            { id: "person", label: "Talk to a person" },
            { id: "other", label: "Something else" },
          ],
        },
      },
      {
        id: "ask_order",
        type: "question",
        position: at(2),
        data: {
          text: "What is your order number?",
          variable: "orderId",
          validation: "text",
        },
      },
      {
        id: "lookup",
        type: "http",
        position: at(3),
        data: { toolId: lookupToolId, saveAs: "order" },
      },
      {
        id: "found",
        type: "end",
        position: at(4),
        data: { text: "Order {{orderId}} is {{order_status}}." },
      },
      {
        id: "missing",
        type: "end",
        position: at(4),
        data: { text: "We could not find order {{orderId}}." },
      },
      {
        id: "handoff",
        type: "handoff",
        position: at(2),
        data: { text: HANDOFF_TEXT },
      },
      { id: "to_ai", type: "ai", position: at(2), data: {} },
    ],
    edges: edges([
      ["start", "next", "menu"],
      ["menu", "track", "ask_order"],
      ["menu", "person", "handoff"],
      ["menu", "other", "to_ai"],
      ["ask_order", "next", "lookup"],
      ["lookup", "success", "found"],
      ["lookup", "failure", "missing"],
    ]),
  };
}

/** A starter button that asks for a name and email (a lead). */
const leadFlow = {
  name: "Lead capture",
  trigger: { type: "button", label: "Get a quote" },
  nodes: [
    { id: "start", type: "start", position: at(0), data: {} },
    {
      id: "ask_name",
      type: "question",
      position: at(1),
      data: {
        text: "What is your name?",
        variable: "name",
        validation: "text",
      },
    },
    {
      id: "ask_email",
      type: "question",
      position: at(2),
      data: {
        text: "Thanks, {{name}}. What is your email?",
        variable: "email",
        validation: "email",
        retryText: "Please send a valid email address.",
      },
    },
    {
      id: "done",
      type: "end",
      position: at(3),
      data: { text: "Thanks, {{name}}! We will be in touch." },
    },
  ],
  edges: edges([
    ["start", "next", "ask_name"],
    ["ask_name", "next", "ask_email"],
    ["ask_email", "next", "done"],
  ]),
};

async function flowState(conversationId: string) {
  const [row] = await db
    .select({ metadata: conversation.metadata, status: conversation.status })
    .from(conversation)
    .where(eq(conversation.id, conversationId));
  return { flow: row?.metadata?.flow ?? null, status: row?.status };
}

function httpTool(
  workspaceId: string,
  forAgent: string,
  name: string,
  enabled: boolean,
) {
  return {
    workspaceId,
    agentId: forAgent,
    name,
    displayName: name,
    description: "Looks up an order",
    kind: "http_action" as const,
    riskLevel: "read" as const,
    requiresApproval: false,
    enabled,
    inputSchema: {
      properties: { orderId: { type: "string" as const, required: true } },
    },
    config: {
      kind: "http_action" as const,
      method: "GET" as const,
      urlTemplate: "https://api.flows-partner.example/orders/{{orderId}}",
      allowedHosts: ["api.flows-partner.example"],
    },
  };
}

describe("agent flows (issue #494)", () => {
  let owner: Actor;
  let stranger: Actor;
  let orgId = "";
  let otherOrgId = "";
  let agentId = "";
  let otherAgentId = "";
  let lookupToolId = "";
  let disabledToolId = "";
  let otherToolId = "";
  let publishedVersionId = "";
  const visitorId = `vis_flow${RUN_ID}`;

  const agentPath = (path = "") =>
    `/api/organizations/${orgId}/agents/${agentId}${path}`;

  async function latestVersion() {
    const res = await request(owner, "GET", agentPath());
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

  const visitorToken = (conversationId: string) =>
    issueVisitorToken(
      { workspaceId: orgId, agentId, conversationId },
      visitorId,
    );

  async function sendTurn(conversationId: string, text: string) {
    const res = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: SITE,
          "x-visitor-token": visitorToken(conversationId),
        },
        body: JSON.stringify({
          conversationId,
          messages: [{ role: "user", content: text }],
        }),
      },
    );
    const body = await res.text();
    expect({ status: res.status, body }).toMatchObject({ status: 200 });
    return { body, escalated: res.headers.get("x-escalated") === "true" };
  }

  async function publicMessages(conversationId: string) {
    const res = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/conversations/${conversationId}/messages`,
      {
        headers: {
          origin: SITE,
          "x-visitor-token": visitorToken(conversationId),
        },
      },
    );
    expect(res.status).toBe(200);
    return publicMessagesSchema.parse(await res.json()).messages;
  }

  beforeAll(async () => {
    owner = await signIn("owner");
    stranger = await signIn("stranger");
    orgId = await createWorkspace(owner, "a");
    otherOrgId = await createWorkspace(stranger, "b");
    agentId = await createAgent(owner, orgId, "Shop desk");
    otherAgentId = await createAgent(stranger, otherOrgId, "Other desk");
    await db
      .insert(allowedDomain)
      .values({ agentId, domain: new URL(SITE).host });

    const tools = await db
      .insert(agentTool)
      .values([
        httpTool(orgId, agentId, "order_status", true),
        httpTool(orgId, agentId, "refund", false),
        httpTool(otherOrgId, otherAgentId, "other_lookup", true),
      ])
      .returning({ id: agentTool.id, name: agentTool.name });
    lookupToolId = tools.find((t) => t.name === "order_status")?.id ?? "";
    disabledToolId = tools.find((t) => t.name === "refund")?.id ?? "";
    otherToolId = tools.find((t) => t.name === "other_lookup")?.id ?? "";
  }, 60_000);

  afterAll(async () => {
    if (orgIds.length > 0) {
      await db.delete(customer).where(inArray(customer.referenceId, orgIds));
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length > 0) {
      await db.delete(user).where(inArray(user.id, userIds));
    }
  }, 30_000);

  it("saves flows on a new version; publish makes them live", async () => {
    const before = await latestVersion();
    const save = (flows: unknown[]) =>
      request(owner, "PATCH", agentPath(), { flows });

    // An HTTP node may only use an enabled action of this agent.
    for (const toolId of [disabledToolId, otherToolId]) {
      const refused = await save([menuFlow(toolId)]);
      expect(refused.status).toBe(422);
      expect(await refused.json()).toMatchObject({
        code: "agent.flow_tool_unavailable",
      });
    }
    // A broken graph is refused too: nothing leads back into the start.
    const broken = menuFlow(lookupToolId);
    const invalid = await save([
      {
        ...broken,
        edges: [
          ...broken.edges,
          {
            id: "loop",
            source: "menu",
            sourceHandle: "track",
            target: "start",
          },
        ],
      },
    ]);
    expect(invalid.status).toBe(422);
    expect((await latestVersion()).versionNumber).toBe(before.versionNumber);

    const saved = await save([menuFlow(lookupToolId), leadFlow]);
    expect(saved.status).toBe(200);
    const draft = await latestVersion();
    expect(draft.versionNumber).toBe(before.versionNumber + 1);
    expect(draft.flows.map((f) => [f.name, f.enabled])).toEqual([
      ["Menu", true],
      ["Lead capture", true],
    ]);
    expect(draft.flows[0]?.id).toMatch(/\S+/);

    // Other edits carry the flows forward.
    await request(owner, "PATCH", agentPath(), {
      systemPrompt: "You help customers of the shop.",
    });
    const carried = await latestVersion();
    expect(carried.flows).toEqual(draft.flows);

    const published = await request(owner, "POST", agentPath("/releases"), {});
    expect(published.status).toBe(201);
    expect(await published.json()).toMatchObject({
      diff: { flowsChanged: true },
    });
    publishedVersionId = carried.id;

    const versions = versionsSchema.parse(
      await (await request(owner, "GET", agentPath("/versions"))).json(),
    );
    expect(versions.liveVersionId).toBe(publishedVersionId);
    expect(versions.flowsDraftChanged).toBe(false);
    expect(versions.versions[0]).toMatchObject({
      id: publishedVersionId,
      flowCount: 2,
      isLive: true,
    });

    // The starter button shows with the widget's starter questions.
    const config = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/config`,
      {
        headers: { origin: SITE },
      },
    );
    expect(config.status).toBe(200);
    expect(await config.json()).toMatchObject({
      agent: { suggestedPrompts: expect.arrayContaining(["Get a quote"]) },
    });
  }, 60_000);

  it("shows the menu's buttons, then hands free text back to the AI", async () => {
    scenario.prompts.length = 0;
    scenario.answers = ["Our prices start at 10 SAR."];
    const conversationId = await newConversation();

    const first = await sendTurn(conversationId, "Hello");
    expect(first.body).toContain(MENU_TEXT);
    // A flow reply needs no model call.
    expect(scenario.prompts).toHaveLength(0);
    const shown = await publicMessages(conversationId);
    expect(shown.at(-1)).toMatchObject({
      senderType: "agent",
      content: MENU_TEXT,
      buttons: [
        { id: "track", label: "Track order" },
        { id: "person", label: "Talk to a person" },
        { id: "other", label: "Something else" },
      ],
    });
    expect((await flowState(conversationId)).flow).toMatchObject({
      nodeId: "menu",
      status: "waiting",
    });

    // Text no button matches: the AI answers, with the conversation so far.
    const second = await sendTurn(conversationId, "How much is shipping?");
    expect(second.body).toContain("Our prices start at 10 SAR.");
    expect(scenario.prompts).toHaveLength(1);
    expect(
      JSON.stringify((scenario.prompts[0] as CallOptions).prompt),
    ).toContain("How much is shipping?");
    expect((await flowState(conversationId)).flow).toMatchObject({
      status: "handed_back",
    });
    const after = await publicMessages(conversationId);
    expect(after.at(-1)?.buttons).toEqual([]);
  }, 60_000);

  it("leaves the Public API and email to the AI", async () => {
    // Neither can show buttons or carry a reply back into a run: an API call
    // starts a new conversation each time, and email has no quick replies.
    scenario.prompts.length = 0;
    scenario.answers = ["We ship in 2 days.", "Shipping takes 2 days."];
    const created = await request(
      owner,
      "POST",
      `/api/organizations/${orgId}/api-keys`,
      { name: "Server" },
    );
    expect(created.status).toBe(201);
    const { secret } = z
      .object({ secret: z.string() })
      .parse(await created.json());
    const res = await appRouter.request(`${ORIGIN}/api/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify({ publicId: agentId, message: "Hello" }),
    });
    const api = z
      .object({ conversationId: z.string(), answer: z.string() })
      .parse(await res.json());
    expect(api.answer).toBe("We ship in 2 days.");
    expect((await flowState(api.conversationId)).flow).toBeNull();

    // The first email of a new thread, as the email channel runs it.
    const [found] = await db.select().from(agent).where(eq(agent.id, agentId));
    if (!found) throw new Error("agent not found");
    const email = await executeGroundedChatTurn({
      foundAgent: found,
      workspaceId: orgId,
      visitorId: "",
      channel: "email",
      messages: [{ role: "user", content: "Hello" }],
    });
    await email.text();
    const emailConversationId = email.headers.get("x-conversation-id") ?? "";
    const replies = await db
      .select({ content: message.content })
      .from(message)
      .where(
        and(
          eq(message.conversationId, emailConversationId),
          eq(message.senderType, "agent"),
        ),
      );
    expect(replies.map((reply) => reply.content)).toEqual([
      "Shipping takes 2 days.",
    ]);
    expect((await flowState(emailConversationId)).flow).toBeNull();
    expect(scenario.prompts).toHaveLength(2);
  }, 60_000);

  it("hands back to the AI from an AI step", async () => {
    scenario.prompts.length = 0;
    scenario.answers = ["Sure, ask me anything."];
    const conversationId = await newConversation();
    await sendTurn(conversationId, "Hi");
    const reply = await sendTurn(conversationId, "something else");
    expect(reply.body).toContain("Sure, ask me anything.");
    expect(scenario.prompts).toHaveLength(1);
    expect((await flowState(conversationId)).flow).toMatchObject({
      nodeId: "to_ai",
      status: "handed_back",
    });
  }, 60_000);

  it("asks a question, runs the HTTP action and answers with its result", async () => {
    scenario.prompts.length = 0;
    scenario.httpRequests.length = 0;
    const conversationId = await newConversation();
    await sendTurn(conversationId, "Hi");
    expect((await sendTurn(conversationId, "Track order")).body).toContain(
      "What is your order number?",
    );
    const found = await sendTurn(conversationId, "A-100");
    expect(found.body).toContain("Order A-100 is delivered.");
    expect(scenario.httpRequests).toEqual([
      "GET https://api.flows-partner.example/orders/A-100",
    ]);
    expect(scenario.prompts).toHaveLength(0);
    const state = await flowState(conversationId);
    expect(state.flow).toMatchObject({
      status: "completed",
      variables: { orderId: "A-100", order_status: "delivered" },
    });
    // The call is on the reply, as for the AI's actions.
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
    expect(JSON.stringify(reply?.metadata)).toContain(lookupToolId);

    // A failed lookup takes the failure exit.
    const other = await newConversation();
    await sendTurn(other, "Hi");
    await sendTurn(other, "Track order");
    expect((await sendTurn(other, "B-200")).body).toContain(
      "We could not find order B-200.",
    );
  }, 60_000);

  it("saves the answers as a lead and asks again for an invalid email", async () => {
    scenario.prompts.length = 0;
    const conversationId = await newConversation();
    // A starter button outranks the conversation-start menu.
    expect((await sendTurn(conversationId, "Get a quote")).body).toContain(
      "What is your name?",
    );
    expect((await sendTurn(conversationId, "Sara")).body).toContain(
      "Thanks, Sara. What is your email?",
    );
    expect((await sendTurn(conversationId, "not an email")).body).toContain(
      "Please send a valid email address.",
    );
    expect((await sendTurn(conversationId, "sara@example.com")).body).toContain(
      "Thanks, Sara! We will be in touch.",
    );
    expect(scenario.prompts).toHaveLength(0);
    const [saved] = await db
      .select({
        name: lead.name,
        email: lead.email,
        workspaceId: lead.workspaceId,
      })
      .from(lead)
      .where(eq(lead.conversationId, conversationId));
    expect(saved).toEqual({
      name: "Sara",
      email: "sara@example.com",
      workspaceId: orgId,
    });
  }, 60_000);

  it("hands off to a teammate", async () => {
    const conversationId = await newConversation();
    await sendTurn(conversationId, "Hi");
    const reply = await sendTurn(conversationId, "talk to a person");
    expect(reply.body).toContain(HANDOFF_TEXT);
    expect(reply.escalated).toBe(true);
    const state = await flowState(conversationId);
    expect(state.status).toBe("waiting");
    expect(state.flow).toMatchObject({
      nodeId: "handoff",
      status: "handed_off",
    });
  }, 60_000);

  it("sends the buttons as WhatsApp interactive replies and follows a tap", async () => {
    const phoneNumberId = `6${RUN_DIGITS}0001`;
    const connection = await request(
      owner,
      "POST",
      `/api/organizations/${orgId}/whatsapp/connections`,
      {
        agentId,
        phoneNumberId,
        appSecret: WA_SECRET,
        accessToken: `tok-${RUN_ID}`,
      },
    );
    expect(connection.status).toBe(201);

    const pending: Promise<void>[] = [];
    const webhook = new Hono<{ Variables: { locale: string } }>()
      .basePath("/api")
      .use(requestBodyLimit)
      .route(
        "/whatsapp",
        createWhatsAppWebhookRouter({
          schedule: (task) => pending.push(task()),
        }),
      )
      .onError(onError);
    const from = `9665${RUN_DIGITS.slice(-4)}0002`;
    let seq = 0;
    const inbound = async (msg: Record<string, unknown>) => {
      seq += 1;
      const raw = JSON.stringify({
        object: "whatsapp_business_account",
        entry: [
          {
            id: "waba",
            changes: [
              {
                field: "messages",
                value: {
                  messaging_product: "whatsapp",
                  metadata: { phone_number_id: phoneNumberId },
                  messages: [
                    {
                      from,
                      id: `wamid.flows.${RUN_ID}.${seq}`,
                      timestamp: String(Math.floor(Date.now() / 1000)),
                      ...msg,
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      const res = await webhook.request(`${ORIGIN}/api/whatsapp/webhook`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": computeMetaSignature(
            Buffer.from(raw, "utf8"),
            WA_SECRET,
          ),
        },
        body: raw,
      });
      expect(res.status).toBe(200);
      while (pending.length > 0) await Promise.all(pending.splice(0));
    };
    const sim = createSimulatorProvider();
    const sendLatest = async () => {
      const [job] = await db
        .select({ id: whatsappSendJob.id })
        .from(whatsappSendJob)
        .innerJoin(message, eq(message.id, whatsappSendJob.messageId))
        .innerJoin(conversation, eq(conversation.id, message.conversationId))
        .innerJoin(contact, eq(contact.id, conversation.contactId))
        .where(
          and(
            eq(whatsappSendJob.workspaceId, orgId),
            eq(contact.phone, `+${from}`),
          ),
        )
        .orderBy(desc(whatsappSendJob.createdAt))
        .limit(1);
      if (!job) throw new Error("no queued WhatsApp send");
      const outcome = await processNextWhatsAppSendJob(
        { resolveProvider: () => sim },
        { workspaceId: orgId, jobId: job.id },
      );
      expect(outcome).toMatchObject({ result: "sent" });
      return sim.sent.at(-1);
    };

    await inbound({ type: "text", text: { body: "Hello" } });
    expect(await sendLatest()).toMatchObject({
      to: `+${from}`,
      text: MENU_TEXT,
      buttons: [
        { id: "track", label: "Track order" },
        { id: "person", label: "Talk to a person" },
        { id: "other", label: "Something else" },
      ],
    });

    // The customer taps a reply button: its title is the answer.
    await inbound({
      type: "interactive",
      interactive: {
        type: "button_reply",
        button_reply: { id: "person", title: "Talk to a person" },
      },
    });
    const handoff = await sendLatest();
    expect(handoff?.text).toBe(HANDOFF_TEXT);
    expect(handoff?.buttons).toBeUndefined();
  }, 60_000);

  it("restores an earlier version's flows as a new draft", async () => {
    const cleared = await request(owner, "PATCH", agentPath(), { flows: [] });
    expect(cleared.status).toBe(200);
    const emptied = await latestVersion();
    expect(emptied.flows).toEqual([]);
    const draft = versionsSchema.parse(
      await (await request(owner, "GET", agentPath("/versions"))).json(),
    );
    expect(draft.flowsDraftChanged).toBe(true);

    // Another agent's version (here: another workspace's) is not found.
    const [foreign] = await db
      .select({ id: agentVersion.id })
      .from(agentVersion)
      .where(eq(agentVersion.agentId, otherAgentId))
      .limit(1);
    expect(foreign).toBeDefined();
    const refused = await request(
      owner,
      "POST",
      agentPath(`/versions/${foreign?.id ?? ""}/restore`),
      { scope: "flows" },
    );
    expect(refused.status).toBe(404);
    const missing = await request(
      owner,
      "POST",
      agentPath("/versions/nope/restore"),
      {
        scope: "flows",
      },
    );
    expect(missing.status).toBe(404);

    const restored = await request(
      owner,
      "POST",
      agentPath(`/versions/${publishedVersionId}/restore`),
      { scope: "flows" },
    );
    expect(restored.status).toBe(201);
    const latest = await latestVersion();
    expect(latest.versionNumber).toBe(emptied.versionNumber + 1);
    expect(latest.flows.map((f) => f.name)).toEqual(["Menu", "Lead capture"]);
    expect(latest.systemPrompt).toBe(emptied.systemPrompt);
  }, 60_000);

  /** Issue #136: OpenAI retired the model the old version was saved with. */
  it("restores a whole version saved with a retired model on the default one", async () => {
    await db
      .update(agentVersion)
      .set({ modelName: "gpt-4o-mini" })
      .where(eq(agentVersion.id, publishedVersionId));
    const restored = await request(
      owner,
      "POST",
      agentPath(`/versions/${publishedVersionId}/restore`),
      { scope: "all" },
    );
    expect(restored.status).toBe(201);
    const latest = await latestVersion();
    const [target] = await db
      .select()
      .from(agentVersion)
      .where(eq(agentVersion.id, publishedVersionId));
    const [stored] = await db
      .select({ modelName: agentVersion.modelName })
      .from(agentVersion)
      .where(eq(agentVersion.id, latest.id));
    expect(stored?.modelName).toBe("gpt-6-luna");
    expect(latest.systemPrompt).toBe(target!.systemPrompt);
    expect(latest.flows.map((f) => f.name)).toEqual(["Menu", "Lead capture"]);
  }, 60_000);

  it("keeps flows and versions to their workspace", async () => {
    const asStranger = (method: string, path: string, body?: unknown) =>
      request(stranger, method, path, body);

    // Not a member of the owner's workspace.
    expect((await asStranger("GET", agentPath("/versions"))).status).toBe(403);
    expect((await asStranger("PATCH", agentPath(), { flows: [] })).status).toBe(
      403,
    );
    expect(
      (
        await asStranger(
          "POST",
          agentPath(`/versions/${publishedVersionId}/restore`),
          {
            scope: "flows",
          },
        )
      ).status,
    ).toBe(403);

    // Through their own workspace, the owner's agent does not exist.
    const viaOwn = `/api/organizations/${otherOrgId}/agents/${agentId}`;
    expect((await asStranger("GET", `${viaOwn}/versions`)).status).toBe(404);
    expect((await asStranger("PATCH", viaOwn, { flows: [] })).status).toBe(404);
    expect(
      (
        await asStranger(
          "POST",
          `${viaOwn}/versions/${publishedVersionId}/restore`,
          {
            scope: "flows",
          },
        )
      ).status,
    ).toBe(404);

    // Nothing changed for the owner.
    expect((await latestVersion()).flows).toHaveLength(2);
  }, 60_000);
});
