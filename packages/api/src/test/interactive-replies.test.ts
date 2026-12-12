/**
 * Issue #510, end to end: the AI (not only a flow) shows tappable choices
 * with its answer through the `ShowChoices` tool. On the widget the
 * messages read carries them (quick replies for every client, the list or
 * cards for new ones); a step that wrote the answer and showed choices
 * ends the turn without a second model call. On WhatsApp they go out as a
 * list message, and a tap on a reply (even on a shortened row title) comes
 * back as that reply's choice; a typed number does only when the reply went
 * out as numbered text. No paid provider: the model and WhatsApp are faked.
 */
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { and, desc, eq, inArray } from "@workspace/db";
import {
  allowedDomain,
  contact,
  conversation,
  customer,
  message,
  organization,
  user,
  whatsappSendJob,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { requestBodyLimit } from "../modules/abuse/body-limit";
import { createVercelModelGateway } from "../modules/chat/model-gateway";
import { processNextWhatsAppSendJob } from "../modules/whatsapp/outbox";
import { computeMetaSignature } from "../modules/whatsapp/service";
import { createSimulatorProvider } from "../modules/whatsapp/simulator-provider";
import { createWhatsAppWebhookRouter } from "../modules/whatsapp/webhook";
import { issueVisitorToken } from "../modules/widget/visitor-token";
import { onError } from "../utils/on-error";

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

interface Step {
  text?: string;
  calls?: Array<{ name: string; input: Record<string, unknown> }>;
}

/** The model's steps, in order; then a plain answer. Every call is kept. */
const scenario = vi.hoisted(() => ({
  steps: [] as Step[],
  prompts: [] as unknown[],
}));

function toStream(step: Step) {
  const calls = step.calls ?? [];
  return simulateReadableStream({
    chunks: [
      ...(step.text
        ? [
            { type: "text-start" as const, id: "t1" },
            { type: "text-delta" as const, id: "t1", delta: step.text },
            { type: "text-end" as const, id: "t1" },
          ]
        : []),
      ...calls.map((call, index) => ({
        type: "tool-call" as const,
        toolCallId: `call_${crypto.randomUUID().slice(0, 8)}_${index}`,
        toolName: call.name,
        input: JSON.stringify(call.input),
      })),
      {
        type: "finish" as const,
        finishReason: {
          unified:
            calls.length > 0 ? ("tool-calls" as const) : ("stop" as const),
          raw: undefined,
        },
        usage,
      },
    ],
  });
}

// The number check on connect (#669) never reaches Meta: unproven numbers.
vi.mock("../modules/whatsapp/graph-provider", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../modules/whatsapp/graph-provider")
  >()),
  verifyWhatsAppNumber: async () => null,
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
              return {
                stream: toStream(scenario.steps.shift() ?? { text: "Okay." }),
              };
            },
          }),
      ),
  };
});

const PRODUCT_URL = "https://shop.choices-example.com/p/desk-lamp";
const IMAGE_URL = "https://cdn.choices-example.com/desk-lamp.png";

// One grounded source with the products, their page and image.
vi.mock("../modules/retrieval/retrieval-service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../modules/retrieval/retrieval-service")
  >()),
  retrieveWorkspaceChunks: async () => ({
    chunks: [
      {
        chunkId: "chunk-fake",
        score: 0.99,
        denseScore: 0.99,
        content: `Desk lamp, 120 SAR: ${PRODUCT_URL} (photo ${IMAGE_URL}). Floor lamp, 300 SAR. Branches: Riyadh Olaya, Jeddah Tahlia.`,
        sourceId: "src-fake",
      },
    ],
    maxDenseScore: 0.99,
    retrievalMs: 1,
  }),
}));

const ORIGIN = "http://localhost:3000";
const SITE = "https://shop.choices-example.com";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const RUN_DIGITS = `${Date.now()}`.slice(-9);
const WA_SECRET = `choices-secret-${RUN_ID}`;
const orgIds: string[] = [];
const userIds: string[] = [];

const LAMPS = {
  name: "ShowChoices",
  input: {
    type: "cards",
    options: [
      {
        label: "Desk lamp",
        price: "120 SAR",
        url: PRODUCT_URL,
        imageUrl: IMAGE_URL,
      },
      {
        label: "Floor lamp",
        price: "300 SAR",
        // Not in what the model read: dropped.
        url: "https://shop.choices-example.com/p/floor-lamp",
      },
    ],
  },
};

const BRANCHES = {
  name: "ShowChoices",
  input: {
    type: "list",
    options: [
      { label: "Riyadh - Olaya", description: "9 am to 11 pm" },
      { label: "Jeddah - Tahlia Street branch", description: "10 am to 10 pm" },
    ],
  },
};

const readSchema = z.object({
  messages: z.array(
    z.object({
      id: z.string(),
      senderType: z.string(),
      content: z.string(),
      buttons: z.array(z.object({ id: z.string(), label: z.string() })),
      interactive: z.unknown(),
    }),
  ),
});

async function signIn() {
  const email = `choices-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: "Choices Owner" },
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

const offeredTools = (index: number) =>
  ((scenario.prompts[index] as CallOptions | undefined)?.tools ?? [])
    .map((t) => t.name)
    .sort();

function systemPromptOf(index: number): string {
  const options = scenario.prompts[index] as CallOptions;
  const system = options.prompt.find((m) => m.role === "system");
  return typeof system?.content === "string" ? system.content : "";
}

/** The AI replies of a conversation, oldest first, once there are `count`. */
async function agentReplies(conversationId: string, count: number) {
  let rows: Array<{
    content: string;
    metadata: Record<string, unknown> | null;
  }> = [];
  await expect
    .poll(async () => {
      rows = await db
        .select({ content: message.content, metadata: message.metadata })
        .from(message)
        .where(
          and(
            eq(message.conversationId, conversationId),
            eq(message.senderType, "agent"),
          ),
        )
        .orderBy(message.createdAt);
      return rows.length;
    })
    .toBe(count);
  return rows;
}

describe("interactive replies (issue #510)", () => {
  let cookie = "";
  let orgId = "";
  let agentId = "";
  const visitorId = `vis_choice${RUN_ID}`;

  async function newConversation() {
    const [conv] = await db
      .insert(conversation)
      .values({ workspaceId: orgId, agentId, visitorId, channel: "widget" })
      .returning({ id: conversation.id });
    if (!conv) throw new Error("conversation insert failed");
    return conv.id;
  }

  const token = (conversationId: string) =>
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
          "x-visitor-token": token(conversationId),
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

  async function readMessages(conversationId: string) {
    const res = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/conversations/${conversationId}/messages`,
      { headers: { origin: SITE, "x-visitor-token": token(conversationId) } },
    );
    expect(res.status).toBe(200);
    return readSchema.parse(await res.json()).messages;
  }

  beforeAll(async () => {
    const owner = await signIn();
    cookie = owner.cookie;
    const org = await auth.api.createOrganization({
      body: {
        name: `Choices ${RUN_ID}`,
        slug: `choices-${RUN_ID}`,
        userId: owner.userId,
      },
    });
    if (!org) throw new Error("Failed to create organization");
    orgIds.push(org.id);
    orgId = org.id;
    const created = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents`,
      {
        method: "POST",
        headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ name: "Lamp shop" }),
      },
    );
    if (created.status !== 201) throw new Error("agent create failed");
    agentId = z
      .object({ agent: z.object({ id: z.string() }) })
      .parse(await created.json()).agent.id;
    // Publishing makes the agent live on the widget and WhatsApp.
    const published = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${agentId}/releases`,
      {
        method: "POST",
        headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
        body: "{}",
      },
    );
    if (published.status !== 201) throw new Error("agent publish failed");
    await db
      .insert(allowedDomain)
      .values({ agentId, domain: new URL(SITE).host });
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

  it("shows product cards with the answer, in one model call", async () => {
    scenario.prompts.length = 0;
    scenario.steps = [{ text: "Here are our lamps.", calls: [LAMPS] }];
    const conversationId = await newConversation();

    const body = await sendTurn(conversationId, "Which lamps do you sell?");
    expect(body).toContain("Here are our lamps.");
    // The tool call never reaches the visitor's stream.
    expect(body).not.toContain("ShowChoices");
    // The answer was written with the choices: no second model call.
    expect(scenario.prompts).toHaveLength(1);
    expect(offeredTools(0)).toEqual(["ShowChoices"]);
    expect(systemPromptOf(0)).toContain("ShowChoices");

    await agentReplies(conversationId, 1);
    const reply = (await readMessages(conversationId)).at(-1);
    expect(reply).toMatchObject({
      senderType: "agent",
      content: "Here are our lamps.",
      buttons: [
        { id: "c1", label: "Desk lamp" },
        { id: "c2", label: "Floor lamp" },
      ],
      interactive: {
        type: "cards",
        items: [
          {
            id: "c1",
            label: "Desk lamp",
            price: "120 SAR",
            url: PRODUCT_URL,
            imageUrl: IMAGE_URL,
          },
          { id: "c2", label: "Floor lamp", price: "300 SAR" },
        ],
      },
    });

    // A tap is the visitor's own message; the choices go with the turn.
    scenario.steps = [{ text: "The desk lamp is 120 SAR." }];
    await sendTurn(conversationId, "Desk lamp");
    await agentReplies(conversationId, 2);
    const after = await readMessages(conversationId);
    expect(after.at(-2)).toMatchObject({
      senderType: "visitor",
      content: "Desk lamp",
    });
    expect(after.at(-1)).toMatchObject({ buttons: [], interactive: null });
  }, 60_000);

  it("writes the answer after showing buttons when it called the tool first", async () => {
    scenario.prompts.length = 0;
    scenario.steps = [
      {
        calls: [
          {
            name: "ShowChoices",
            input: {
              type: "buttons",
              options: [{ label: "نعم" }, { label: "لا" }],
            },
          },
        ],
      },
      { text: "هل تريد التوصيل؟" },
    ];
    const conversationId = await newConversation();
    await sendTurn(conversationId, "أبي أطلب مصباح");
    expect(scenario.prompts).toHaveLength(2);
    const [stored] = await agentReplies(conversationId, 1);
    expect(stored?.content).toBe("هل تريد التوصيل؟");
    expect(stored?.metadata?.interactive).toEqual({
      type: "buttons",
      items: [
        { id: "c1", label: "نعم" },
        { id: "c2", label: "لا" },
      ],
    });
  }, 60_000);

  it("answers after choices shown with no text of their own", async () => {
    // A tool round with a preamble, then only choices: the reply is not
    // written yet, so the turn goes on (the preamble is no answer).
    scenario.prompts.length = 0;
    scenario.steps = [
      { text: "Let me check.", calls: [{ name: "Lookup", input: {} }] },
      { calls: [BRANCHES] },
      { text: "Pick your branch." },
    ];
    let reply = "";
    const model = new MockLanguageModelV4({
      doStream: async (options: CallOptions) => {
        scenario.prompts.push(options);
        return { stream: toStream(scenario.steps.shift() ?? { text: "" }) };
      },
    });
    const out = await createVercelModelGateway(() => model).streamText({
      workspaceId: orgId,
      agentId,
      model: "gpt-4o-mini",
      temperature: 0,
      maxTokens: 100,
      systemInstructions: "system",
      messages: [{ role: "user", content: "Where are you?" }],
      tools: {
        Lookup: {
          inputSchema: z.object({}),
          execute: async () => "Riyadh, Jeddah",
        },
        ShowChoices: {
          inputSchema: z.object({}).passthrough(),
          execute: async () => "shown",
        },
      },
      maxSteps: 4,
      finalTools: ["ShowChoices"],
      onFinish: async (finished) => {
        reply = finished.text;
      },
    });
    for await (const _ of out.textStream) {
      // drain
    }
    await out.getMetrics();
    expect(scenario.prompts).toHaveLength(3);
    expect(reply).toContain("Pick your branch.");
  }, 60_000);

  it("sends a list on WhatsApp; a tap or a number maps to the same choice", async () => {
    const phoneNumberId = `7${RUN_DIGITS}0001`;
    const connection = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/whatsapp/connections`,
      {
        method: "POST",
        headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({
          agentId,
          phoneNumberId,
          appSecret: WA_SECRET,
          accessToken: `tok-${RUN_ID}`,
        }),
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
    const from = `9665${RUN_DIGITS.slice(-4)}0003`;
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
                      id: `wamid.choices.${RUN_ID}.${seq}`,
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
    /** Sends the newest queued reply; `failed`: the send is refused. */
    const sendLatest = async (options: { failed?: boolean } = {}) => {
      const [job] = await db
        .select({
          id: whatsappSendJob.id,
          messageId: whatsappSendJob.messageId,
        })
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
      if (options.failed) {
        sim.failNext({
          kind: "permanent",
          code: "test_refused",
          message: "Refused by the test",
        });
      }
      const outcome = await processNextWhatsAppSendJob(
        { resolveProvider: () => sim },
        { workspaceId: orgId, jobId: job.id },
      );
      expect(outcome).toMatchObject({
        result: options.failed ? "failed" : "sent",
      });
      const [stored] = await db
        .select({ metadata: message.metadata })
        .from(message)
        .where(eq(message.id, job.messageId));
      return { sent: sim.sent.at(-1), metadata: stored?.metadata };
    };
    const lastVisitorMessage = async () => {
      const [row] = await db
        .select({ content: message.content, metadata: message.metadata })
        .from(message)
        .innerJoin(conversation, eq(conversation.id, message.conversationId))
        .innerJoin(contact, eq(contact.id, conversation.contactId))
        .where(
          and(eq(contact.phone, `+${from}`), eq(message.senderType, "visitor")),
        )
        .orderBy(desc(message.createdAt))
        .limit(1);
      return row;
    };
    const lastPrompt = () =>
      JSON.stringify((scenario.prompts.at(-1) as CallOptions).prompt);
    const tap = (
      kind: "button_reply" | "list_reply",
      reply: { id: string; title: string },
      replyTo: string | undefined,
    ) =>
      inbound({
        type: "interactive",
        ...(replyTo ? { context: { from: phoneNumberId, id: replyTo } } : {}),
        interactive: { type: kind, [kind]: reply },
      });
    const STOP_OR_HOURS = {
      name: "ShowChoices",
      input: {
        type: "buttons",
        options: [{ label: "Stop" }, { label: "Opening hours" }],
      },
    };

    scenario.prompts.length = 0;
    scenario.steps = [{ text: "Which branch suits you?", calls: [BRANCHES] }];
    await inbound({ type: "text", text: { body: "Where are you?" } });
    expect(offeredTools(0)).toEqual(["ShowChoices"]);
    const branches = await sendLatest();
    expect(branches.sent).toMatchObject({
      text: "Which branch suits you?",
      asList: true,
      buttons: [
        { id: "c1", label: "Riyadh - Olaya", description: "9 am to 11 pm" },
        {
          id: "c2",
          label: "Jeddah - Tahlia Street branch",
          description: "10 am to 10 pm",
        },
      ],
    });
    // How it went out is kept: only numbered text takes a typed number.
    expect(branches.metadata).toMatchObject({ choicesSentAs: "list" });
    const branchesId = branches.sent?.providerMessageId;

    // WhatsApp shortens a list row's title to 24 characters: the reply the
    // tap answers (Meta's context id) brings back the full choice, for the
    // AI and the inbox alike.
    scenario.steps = [
      { text: "Great. Anything else?", calls: [STOP_OR_HOURS] },
    ];
    await tap(
      "list_reply",
      { id: "c2", title: "Jeddah - Tahlia Street…" },
      branchesId,
    );
    expect(await lastVisitorMessage()).toMatchObject({
      content: "Jeddah - Tahlia Street branch",
      metadata: { choiceId: "c2", originalText: "Jeddah - Tahlia Street…" },
    });
    expect(lastPrompt()).toContain("Jeddah - Tahlia Street branch");
    const buttons = await sendLatest();
    expect(buttons.sent).toMatchObject({
      text: "Great. Anything else?",
      buttons: [
        { id: "c1", label: "Stop" },
        { id: "c2", label: "Opening hours" },
      ],
    });
    expect(buttons.metadata).toMatchObject({ choicesSentAs: "buttons" });

    // A tap on the older list is that list's choice, not the newer
    // reply's choice with the same position.
    await tap("list_reply", { id: "c1", title: "Riyadh - Olaya" }, branchesId);
    expect(await lastVisitorMessage()).toMatchObject({
      content: "Riyadh - Olaya",
      metadata: { choiceId: "c1" },
    });
    // No reply to match, or a title that is not that choice's: the tapped
    // title is kept as it came.
    await tap("list_reply", { id: "c1", title: "Riyadh - Olaya" }, undefined);
    const unmatched = await lastVisitorMessage();
    expect(unmatched?.content).toBe("Riyadh - Olaya");
    expect(unmatched?.metadata?.choiceId).toBeUndefined();
    await tap(
      "button_reply",
      { id: "c1", title: "Opening hours" },
      buttons.sent?.providerMessageId,
    );
    const forged = await lastVisitorMessage();
    expect(forged?.content).toBe("Opening hours");
    expect(forged?.metadata?.choiceId).toBeUndefined();

    // A typed number is no choice when the reply showed no numbers.
    const longText = `Here is everything about our branches. ${"Details. ".repeat(120)}`;
    scenario.steps = [{ text: longText, calls: [STOP_OR_HOURS] }];
    let calls = scenario.prompts.length;
    await inbound({ type: "text", text: { body: "1" } });
    const typed = await lastVisitorMessage();
    expect(typed?.content).toBe("1");
    expect(typed?.metadata?.choiceId).toBeUndefined();
    expect(scenario.prompts).toHaveLength(calls + 1);
    // Numbered text that never arrived does not count either.
    const refused = await sendLatest({ failed: true });
    expect(refused.metadata).toMatchObject({ choicesSentAs: "numbered" });
    scenario.steps = [{ text: longText, calls: [STOP_OR_HOURS] }];
    await inbound({ type: "text", text: { body: "1" } });
    expect((await lastVisitorMessage())?.metadata?.choiceId).toBeUndefined();

    // Delivered as numbered text: the number is that choice, and the
    // original text is kept. A choice is never an opt-out keyword, so the
    // AI still answers it.
    const numbered = await sendLatest();
    expect(numbered.metadata).toMatchObject({ choicesSentAs: "numbered" });
    expect(numbered.sent?.text).toBe(longText.trim());
    calls = scenario.prompts.length;
    await inbound({ type: "text", text: { body: "١" } });
    expect(await lastVisitorMessage()).toMatchObject({
      content: "Stop",
      metadata: { choiceId: "c1", originalText: "١" },
    });
    expect(scenario.prompts).toHaveLength(calls + 1);
    expect(lastPrompt()).toContain("Stop");
  }, 90_000);
});
