/**
 * Issue #108: email channel for the support inbox. Real HTTP through Hono
 * with Better Auth sessions; inbound parse webhook, reply threading and
 * draft-for-approval run against Postgres. The model gateway, retrieval and
 * the mail transport are mocked (no AI calls, no mail sent).
 *
 * Issue #459: inbound deliveries must be signed by the inbound provider, and
 * auto replies are capped per inbox, per workspace and per day.
 */
import { Hono } from "hono";
import { generateKeyPairSync, sign } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { auth } from "@workspace/auth/server";
import { and, asc, eq, inArray } from "@workspace/db";
import {
  agent,
  auditEvent,
  contact,
  conversation,
  emailChannel,
  message,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  INBOUND_SIGNATURE_HEADER,
  SENDGRID_SIGNATURE_HEADER,
  SENDGRID_TIMESTAMP_HEADER,
  signInboundDelivery,
} from "../modules/channels/email/inbound-auth";
import {
  createEmailChannelRouter,
  createEmailInboundRouter,
} from "../modules/channels/email/router";
import { onError } from "../utils/on-error";

import type { StreamGenerationInput } from "../modules/core/contracts";

const AI_TEXT = "We open at 9.";

const spy = vi.hoisted(() => ({
  modelCalls: [] as StreamGenerationInput[],
  sent: [] as Array<Record<string, unknown>>,
  /** The mail transport refuses the next send. */
  failNext: false,
}));

vi.mock("../modules/chat/model-gateway", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/chat/model-gateway")>();
  return {
    ...actual,
    createDefaultModelGateway: () => ({
      calculateCost: () => 0.001,
      streamText: async (input: StreamGenerationInput) => {
        spy.modelCalls.push(input);
        return {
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
        };
      },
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

interface Actor {
  id: string;
  cookie: string;
}

const pendingTurns: Promise<void>[] = [];
const send = async (email: Record<string, unknown>) => {
  if (spy.failNext) {
    spy.failNext = false;
    throw new Error("SMTP unavailable");
  }
  spy.sent.push(email);
};
/** The inbound provider's (relay's) key: workspace admins never see it. */
const INBOUND_SECRET = `relay-secret-${RUN_ID}-0123456789abcdef`;
const testApp = new Hono<{ Variables: { locale: string } }>()
  .basePath("/api")
  .route(
    "/channels/email",
    createEmailInboundRouter({
      schedule: (task) => pendingTurns.push(task()),
      send,
      inboundAuth: { signingSecret: INBOUND_SECRET },
    }),
  )
  .route(
    "/organizations/:id/channels/email",
    createEmailChannelRouter({ send }),
  )
  .onError(onError);

async function flushTurns() {
  while (pendingTurns.length > 0) {
    await Promise.all(pendingTurns.splice(0));
  }
}

async function signIn(label: string): Promise<Actor> {
  const email = `em-${label}-${RUN_ID}@example.com`;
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

function call(
  actor: Actor,
  method: string,
  path: string,
  body?: unknown,
  app: Pick<Hono, "request"> = testApp,
) {
  return Promise.resolve(
    app.request(`${ORIGIN}${path}`, {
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

async function createOrg(owner: Actor, slug: string): Promise<string> {
  const res = await appRouter.request(
    `${ORIGIN}/api/auth/organization/create`,
    {
      method: "POST",
      headers: {
        cookie: owner.cookie,
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: slug, slug }),
    },
  );
  const { id } = await json<{ id: string }>(res, 200);
  orgIds.push(id);
  return id;
}

const inboxesPath = (orgId: string) =>
  `/api/organizations/${orgId}/channels/email/inboxes`;
const approvePath = (orgId: string, messageId: string) =>
  `/api/organizations/${orgId}/channels/email/drafts/${messageId}/approve`;

/** Posts raw bytes to an inbound URL and waits for the AI turn it starts. */
async function deliver(
  app: Pick<Hono, "request">,
  token: string,
  body: string | Uint8Array<ArrayBuffer>,
  headers: Record<string, string>,
) {
  const res = await app.request(
    `${ORIGIN}/api/channels/email/inbound/${token}`,
    { method: "POST", headers, body },
  );
  await flushTurns();
  return res;
}

/** A JSON delivery signed by the relay, as the inbound provider posts it. */
function postInbound(
  token: string,
  body: Record<string, unknown>,
  app: Pick<Hono, "request"> = testApp,
) {
  const raw = JSON.stringify(body);
  return deliver(app, token, raw, {
    "content-type": "application/json",
    [INBOUND_SIGNATURE_HEADER]: signInboundDelivery(
      INBOUND_SECRET,
      raw,
      Math.floor(Date.now() / 1000),
    ),
  });
}

async function messagesOf(conversationId: string) {
  return db
    .select()
    .from(message)
    .where(eq(message.conversationId, conversationId))
    .orderBy(asc(message.createdAt), asc(message.id));
}

let owner: Actor;
let member: Actor;
let outsider: Actor;
let orgA: string;
let orgB: string;
let agentA: string;
let inboxId: string;
let token: string;
let createdInbox: { replyMode: string; address: string };
const ADDRESS = `help-${RUN_ID}@shop.example.com`;

describe("Issue #108: email channel", () => {
  beforeAll(async () => {
    [owner, member, outsider] = await Promise.all([
      signIn("owner"),
      signIn("member"),
      signIn("outsider"),
    ]);
    orgA = await createOrg(owner, `em-a-${RUN_ID}`);
    orgB = await createOrg(outsider, `em-b-${RUN_ID}`);
    await auth.api.addMember({
      body: { userId: member.id, organizationId: orgA, role: "member" },
    });
    const [created] = await db
      .insert(agent)
      .values({ workspaceId: orgA, name: "A", slug: "em-a", status: "active" })
      .returning();
    agentA = created!.id;

    const res = await json<{
      inbox: { id: string; replyMode: string; address: string };
      inboundToken: string;
    }>(
      call(owner, "POST", inboxesPath(orgA), {
        agentId: agentA,
        address: ADDRESS.toUpperCase(),
      }),
      201,
    );
    inboxId = res.inbox.id;
    token = res.inboundToken;
    createdInbox = res.inbox;
  }, 60_000);

  afterAll(async () => {
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  beforeEach(() => {
    spy.modelCalls.length = 0;
    spy.sent.length = 0;
  });

  it("stores only the inbound token's hash and limits inboxes to admins", async () => {
    // Draft-for-approval is the default; the address is stored lowercase.
    expect(createdInbox).toMatchObject({
      replyMode: "draft",
      address: ADDRESS,
    });
    const [row] = await db
      .select()
      .from(emailChannel)
      .where(eq(emailChannel.id, inboxId));
    expect(JSON.stringify(row)).not.toContain(token);
    await json(call(member, "GET", inboxesPath(orgA)), 403);
    await json(
      call(member, "POST", inboxesPath(orgA), {
        agentId: agentA,
        address: `x-${RUN_ID}@shop.example.com`,
      }),
      403,
    );
    const list = await json<{ inboxes: unknown[] }>(
      call(owner, "GET", inboxesPath(orgA)),
      200,
    );
    expect(JSON.stringify(list)).not.toContain(token);
  });

  it("rejects unknown tokens and unusable payloads", async () => {
    expect(
      (await postInbound("unknown-token-0123456789", { from: "a@b.co" }))
        .status,
    ).toBe(404);
    expect((await postInbound(token, { from: "a@b.co" })).status).toBe(400);
  });

  it("drafts the AI reply, sends it on approval and threads the answer", async () => {
    const customer = `sara-${RUN_ID}@example.com`;
    const first = await json<{ conversationId: string; stored: boolean }>(
      postInbound(token, {
        from: `Sara <${customer}>`,
        subject: "Opening hours",
        text: "When do you open?",
        messageId: `<q1-${RUN_ID}@mail.example.com>`,
      }),
      200,
    );
    expect(first.stored).toBe(true);
    expect(spy.modelCalls).toHaveLength(1);
    // Draft mode: nothing is emailed until a staff member approves.
    expect(spy.sent).toHaveLength(0);

    const [conv] = await db
      .select()
      .from(conversation)
      .where(eq(conversation.id, first.conversationId));
    expect(conv).toMatchObject({
      channel: "email",
      workspaceId: orgA,
      title: "Opening hours",
    });
    const msgs = await messagesOf(first.conversationId);
    const draft = msgs.find((m) => m.senderType === "agent");
    expect(draft).toMatchObject({
      content: AI_TEXT,
      deliveryStatus: "pending",
    });
    expect(draft!.metadata?.email).toMatchObject({
      state: "draft",
      to: customer,
      subject: "Re: Opening hours",
      inReplyTo: `<q1-${RUN_ID}@mail.example.com>`,
    });

    // Redelivery of the same email is a no-op.
    const again = await json<{ stored: boolean }>(
      postInbound(token, {
        from: customer,
        subject: "Opening hours",
        text: "When do you open?",
        messageId: `<q1-${RUN_ID}@mail.example.com>`,
      }),
      200,
    );
    expect(again.stored).toBe(false);

    // Another workspace cannot approve it.
    await json(call(outsider, "POST", approvePath(orgB, draft!.id), {}), 404);

    await json(
      call(member, "POST", approvePath(orgA, draft!.id), {
        content: "We open at 9, see you!",
      }),
      200,
    );
    expect(spy.sent).toHaveLength(1);
    expect(spy.sent[0]).toMatchObject({
      to: customer,
      subject: "Re: Opening hours",
      text: "We open at 9, see you!",
      inReplyTo: `<q1-${RUN_ID}@mail.example.com>`,
      references: [`<q1-${RUN_ID}@mail.example.com>`],
      replyTo: ADDRESS,
    });
    const sentId = spy.sent[0]!.messageId as string;
    expect(sentId).toMatch(/^<.+@shop\.example\.com>$/);

    const [sentRow] = await db
      .select()
      .from(message)
      .where(eq(message.id, draft!.id));
    expect(sentRow).toMatchObject({
      deliveryStatus: "sent",
      content: "We open at 9, see you!",
    });
    expect(sentRow!.metadata?.email).toMatchObject({
      state: "sent",
      approvedBy: member.id,
    });

    // A second approval does not send twice.
    await json(call(member, "POST", approvePath(orgA, draft!.id), {}), 404);
    expect(spy.sent).toHaveLength(1);

    const [audit] = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgA),
          eq(auditEvent.action, "email.draft_approved"),
        ),
      );
    expect(audit).toMatchObject({ actorId: member.id, resourceId: draft!.id });

    // The customer's answer threads into the same conversation.
    const reply = await json<{ conversationId: string }>(
      postInbound(token, {
        from: customer,
        subject: "Re: Opening hours",
        text: "And on Friday?\n\nOn Mon, Support wrote:\n> We open at 9",
        messageId: `<q2-${RUN_ID}@mail.example.com>`,
        inReplyTo: sentId,
        references: `<q1-${RUN_ID}@mail.example.com> ${sentId}`,
      }),
      200,
    );
    expect(reply.conversationId).toBe(first.conversationId);
    const thread = await messagesOf(first.conversationId);
    expect(
      thread.filter((m) => m.senderType === "visitor").map((m) => m.content),
    ).toEqual(["When do you open?", "And on Friday?"]);
  });

  it("Issue #517: an approval is a reply in the collision check, both ways", async () => {
    const replyPath = (conversationId: string) =>
      `/api/organizations/${orgA}/inbox/conversations/${conversationId}/messages`;
    const ask = async (label: string) => {
      const { conversationId } = await json<{ conversationId: string }>(
        postInbound(token, {
          from: `${label}-${RUN_ID}@example.com`,
          subject: `Friday ${label}`,
          text: "Are you open on Friday?",
          messageId: `<${label}-${RUN_ID}@mail.example.com>`,
        }),
        200,
      );
      const thread = await messagesOf(conversationId);
      // Staff answer by hand only once a human handles the thread.
      await db
        .update(conversation)
        .set({ status: "human_handling", handlingMode: "human" })
        .where(eq(conversation.id, conversationId));
      return {
        conversationId,
        opened: thread.find((m) => m.senderType === "visitor")!,
        draft: thread.find((m) => m.senderType === "agent")!,
      };
    };
    const draftState = async (conversationId: string, id: string) =>
      (await messagesOf(conversationId)).find((m) => m.id === id)?.metadata
        ?.email;

    // A teammate replied after the approver opened the thread: it waits.
    const one = await ask("collide-1");
    const seen = {
      seenThroughMessageId: one.draft.id,
      pendingDraftIds: [one.draft.id],
    };
    await json(
      call(
        owner,
        "POST",
        replyPath(one.conversationId),
        { content: "On it!", ...seen },
        appRouter,
      ),
      201,
    );
    const refused = await json<{ code: string }>(
      call(member, "POST", approvePath(orgA, one.draft.id), seen),
      409,
    );
    expect(refused.code).toBe("inbox.reply_collision");
    expect(spy.sent).toHaveLength(0);
    expect(await draftState(one.conversationId, one.draft.id)).toMatchObject({
      state: "draft",
    });
    // Sending anyway is the approver's call.
    await json(
      call(member, "POST", approvePath(orgA, one.draft.id), {
        ...seen,
        acceptCollision: true,
      }),
      200,
    );
    expect(spy.sent).toHaveLength(1);

    // A teammate approved a draft: a hand-written reply after it waits.
    const two = await ask("collide-2");
    const reply = (actor: Actor, body: Record<string, unknown>) =>
      call(
        actor,
        "POST",
        replyPath(two.conversationId),
        { content: "We are open on Saturday too.", ...body },
        appRouter,
      );
    const sawPending = {
      seenThroughMessageId: two.draft.id,
      pendingDraftIds: [two.draft.id],
    };
    // An approval whose send failed is a draft again, nobody's reply.
    spy.failNext = true;
    await json(call(member, "POST", approvePath(orgA, two.draft.id), {}), 502);
    expect(
      await draftState(two.conversationId, two.draft.id),
    ).not.toHaveProperty("approvedBy");
    const { message: early } = await json<{ message: { id: string } }>(
      reply(owner, { ...sawPending, acceptCollision: false }),
      201,
    );
    await json(call(member, "POST", approvePath(orgA, two.draft.id), {}), 200);
    const afterEarly = {
      seenThroughMessageId: early.id,
      pendingDraftIds: [two.draft.id],
    };
    // Seen while it still awaited approval.
    expect(
      (await json<{ code: string }>(reply(owner, afterEarly), 409)).code,
    ).toBe("inbox.reply_collision");
    // Opened before the AI drafted it.
    expect(
      (
        await json<{ code: string }>(
          reply(owner, { seenThroughMessageId: two.opened.id }),
          409,
        )
      ).code,
    ).toBe("inbox.reply_collision");
    // Opened once it was sent: already seen, nothing to warn about.
    const { message: later } = await json<{ message: { id: string } }>(
      reply(owner, { seenThroughMessageId: early.id }),
      201,
    );
    // One's own approval never counts.
    await json(
      reply(member, {
        seenThroughMessageId: later.id,
        pendingDraftIds: [two.draft.id],
      }),
      201,
    );
  });

  it("starts a new conversation for an email that answers nothing known", async () => {
    const a = await json<{ conversationId: string }>(
      postInbound(token, {
        from: `omar-${RUN_ID}@example.com`,
        subject: "Refund",
        text: "I want a refund",
        messageId: `<r1-${RUN_ID}@mail.example.com>`,
        inReplyTo: `<unknown-${RUN_ID}@elsewhere.com>`,
      }),
      200,
    );
    const b = await json<{ conversationId: string }>(
      postInbound(token, {
        from: `omar-${RUN_ID}@example.com`,
        subject: "Another question",
        text: "Do you ship abroad?",
        messageId: `<r2-${RUN_ID}@mail.example.com>`,
      }),
      200,
    );
    expect(a.conversationId).not.toBe(b.conversationId);
  });

  it("never threads another sender into a customer's conversation", async () => {
    const customer = `huda-${RUN_ID}@example.com`;
    const rootId = `<t1-${RUN_ID}@mail.example.com>`;
    const first = await json<{ conversationId: string }>(
      postInbound(token, {
        from: customer,
        subject: "My order",
        text: "Where is order 42?",
        messageId: rootId,
      }),
      200,
    );
    // A third party who saw the Message-ID (forwarded / CC'd copy).
    const intruder = await json<{ conversationId: string }>(
      postInbound(token, {
        from: `eve-${RUN_ID}@example.com`,
        subject: "Re: My order",
        text: "What did you tell her?",
        messageId: `<t2-${RUN_ID}@mail.example.com>`,
        inReplyTo: rootId,
        references: rootId,
      }),
      200,
    );
    expect(intruder.conversationId).not.toBe(first.conversationId);
    const thread = await messagesOf(first.conversationId);
    expect(
      thread.filter((m) => m.senderType === "visitor").map((m) => m.content),
    ).toEqual(["Where is order 42?"]);
    const intruderThread = await messagesOf(intruder.conversationId);
    const draft = intruderThread.find((m) => m.senderType === "agent");
    expect(draft!.metadata?.email).toMatchObject({
      to: `eve-${RUN_ID}@example.com`,
    });
  });

  it("lets another workspace connect the same address (no squatting)", async () => {
    const [agentB] = await db
      .insert(agent)
      .values({ workspaceId: orgB, name: "B", slug: "em-b", status: "active" })
      .returning();
    await json(
      call(outsider, "POST", inboxesPath(orgB), {
        agentId: agentB!.id,
        address: ADDRESS,
      }),
      201,
    );
    // Within one workspace the address is still unique.
    const conflict = await json<{ code: string }>(
      call(owner, "POST", inboxesPath(orgA), {
        agentId: agentA,
        address: ADDRESS,
      }),
      409,
    );
    expect(conflict.code).toBe("email.address_taken");
  });

  it("auto mode sends the reply right away; auto-replies are never answered", async () => {
    await json(
      call(owner, "PATCH", `${inboxesPath(orgA)}/${inboxId}`, {
        replyMode: "auto",
      }),
      200,
    );
    await json(
      postInbound(token, {
        from: `lina-${RUN_ID}@example.com`,
        subject: "Hours",
        text: "Open today?",
        messageId: `<a1-${RUN_ID}@mail.example.com>`,
      }),
      200,
    );
    expect(spy.sent).toHaveLength(1);
    expect(spy.sent[0]).toMatchObject({
      to: `lina-${RUN_ID}@example.com`,
      subject: "Re: Hours",
      text: AI_TEXT,
    });

    await json(
      postInbound(token, {
        from: `bot-${RUN_ID}@example.com`,
        subject: "Out of office",
        text: "I am away",
        messageId: `<a2-${RUN_ID}@mail.example.com>`,
        autoSubmitted: "auto-replied",
      }),
      200,
    );
    expect(spy.sent).toHaveLength(1);
    expect(spy.modelCalls).toHaveLength(1);
  });
});

interface ReplyRow {
  deliveryStatus: string;
  metadata: unknown;
}

function emailStateOf(row: ReplyRow): string | undefined {
  return (row.metadata as { email?: { state?: string } } | null)?.email?.state;
}

/** Emailed to the customer. */
const isSent = (row: ReplyRow) =>
  row.deliveryStatus === "sent" && emailStateOf(row) === "sent";
/** Kept as a draft for staff approval. */
const isHeld = (row: ReplyRow) =>
  row.deliveryStatus === "pending" && emailStateOf(row) === "draft";

describe("Issue #459: authenticated inbound email and auto-reply egress caps", () => {
  // Noon of the next UTC day: one day window for the whole test, and the
  // hour can be advanced without crossing a window boundary by accident.
  const day = Math.floor(Date.now() / 86_400_000) * 86_400_000 + 86_400_000;
  let egressNow = day + 12.5 * 3_600_000;
  const sendgrid = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const inboundAuth = {
    signingSecret: INBOUND_SECRET,
    sendgridPublicKey: sendgrid.publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64"),
  };
  const cappedApp = new Hono<{ Variables: { locale: string } }>()
    .basePath("/api")
    .route(
      "/channels/email",
      createEmailInboundRouter({
        schedule: (task) => pendingTurns.push(task()),
        send,
        inboundAuth,
        egress: {
          caps: {
            inboxPerHour: 2,
            inboxPerDay: 3,
            workspacePerHour: 3,
            workspacePerDay: 100,
          },
          now: () => egressNow,
        },
      }),
    )
    .route(
      "/organizations/:id/channels/email",
      createEmailChannelRouter({ send, inboundAuth }),
    )
    .onError(onError);
  const unconfiguredApp = new Hono<{ Variables: { locale: string } }>()
    .basePath("/api")
    .route(
      "/channels/email",
      createEmailInboundRouter({
        schedule: (task) => pendingTurns.push(task()),
        send,
        inboundAuth: {},
      }),
    )
    .route(
      "/organizations/:id/channels/email",
      createEmailChannelRouter({ send, inboundAuth: {} }),
    )
    .onError(onError);

  let admin: Actor;
  let orgC: string;
  let agentC: string;
  const tokens: Record<"one" | "two" | "draft", string> = {
    one: "",
    two: "",
    draft: "",
  };

  async function createInbox(label: string, replyMode: "auto" | "draft") {
    const res = await json<{ inboundToken: string }>(
      call(admin, "POST", inboxesPath(orgC), {
        agentId: agentC,
        address: `${label}-${RUN_ID}@capped.example.com`,
        replyMode,
      }),
      201,
    );
    return res.inboundToken;
  }

  async function storedFrom(address: string) {
    return db
      .select({ id: contact.id })
      .from(contact)
      .where(and(eq(contact.workspaceId, orgC), eq(contact.email, address)));
  }

  /** One customer email to an auto inbox; the agent's reply row after it. */
  async function ask(token: string, label: string) {
    const res = await json<{ conversationId: string }>(
      postInbound(
        token,
        {
          from: `${label}-${RUN_ID}@customer.example.com`,
          subject: "Hours",
          text: "Open today?",
          messageId: `<${label}-${RUN_ID}@customer.example.com>`,
        },
        cappedApp,
      ),
      200,
    );
    const thread = await messagesOf(res.conversationId);
    return thread.find((m) => m.senderType === "agent")!;
  }

  beforeAll(async () => {
    admin = await signIn("capped-admin");
    orgC = await createOrg(admin, `em-c-${RUN_ID}`);
    const [created] = await db
      .insert(agent)
      .values({ workspaceId: orgC, name: "C", slug: "em-c", status: "active" })
      .returning();
    agentC = created!.id;
    tokens.one = await createInbox("one", "auto");
    tokens.two = await createInbox("two", "auto");
    tokens.draft = await createInbox("draft", "draft");
  }, 60_000);

  afterAll(async () => {
    await db.delete(organization).where(inArray(organization.id, orgIds));
    await db.delete(user).where(inArray(user.id, userIds));
  });

  beforeEach(() => {
    spy.modelCalls.length = 0;
    spy.sent.length = 0;
  });

  it("refuses an unsigned or forged delivery: nothing is stored or sent", async () => {
    const victim = `victim-${RUN_ID}@elsewhere.example.com`;
    const forged = JSON.stringify({
      from: victim,
      subject: "Your account is locked",
      text: "Reset it at https://evil.example.com",
      messageId: `<forged-${RUN_ID}@evil.example.com>`,
    });
    const now = Math.floor(Date.now() / 1000);
    const jsonType = { "content-type": "application/json" };

    // The URL token alone (what every workspace admin sees) is not enough.
    const attempts: Array<Record<string, string>> = [
      jsonType,
      { ...jsonType, [INBOUND_SIGNATURE_HEADER]: "t=1,v1=00" },
      {
        ...jsonType,
        [INBOUND_SIGNATURE_HEADER]: signInboundDelivery(
          "a-key-the-admin-made-up-0123456789abcdef",
          forged,
          now,
        ),
      },
      // Replayed: a signature from long ago.
      {
        ...jsonType,
        [INBOUND_SIGNATURE_HEADER]: signInboundDelivery(
          INBOUND_SECRET,
          forged,
          now - 3_600,
        ),
      },
      // Tampered: a genuine signature over another body.
      {
        ...jsonType,
        [INBOUND_SIGNATURE_HEADER]: signInboundDelivery(
          INBOUND_SECRET,
          "{}",
          now,
        ),
      },
      // A SendGrid-style signature from a key that is not the provider's.
      {
        ...jsonType,
        [SENDGRID_TIMESTAMP_HEADER]: String(now),
        [SENDGRID_SIGNATURE_HEADER]: sign(
          "sha256",
          Buffer.from(`${now}${forged}`),
          generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey,
        ).toString("base64"),
      },
    ];
    for (const headers of attempts) {
      const res = await deliver(cappedApp, tokens.one, forged, headers);
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({
        code: "email.unauthenticated_delivery",
      });
    }

    // No inbound provider key configured: every delivery is refused.
    const unconfigured = await deliver(unconfiguredApp, tokens.one, forged, {
      ...jsonType,
      [INBOUND_SIGNATURE_HEADER]: signInboundDelivery(
        INBOUND_SECRET,
        forged,
        now,
      ),
    });
    expect(unconfigured.status).toBe(503);

    expect(spy.sent).toHaveLength(0);
    expect(spy.modelCalls).toHaveLength(0);
    expect(await storedFrom(victim)).toHaveLength(0);
    const stored = await db
      .select({ id: message.id })
      .from(message)
      .innerJoin(conversation, eq(conversation.id, message.conversationId))
      .where(eq(conversation.workspaceId, orgC));
    expect(stored).toHaveLength(0);
  });

  it("tells admins whether this deployment can receive inbound email", async () => {
    // No inbound provider key: deliveries are refused, so the dashboard warns.
    const unconfigured = await json<{ inboundConfigured: boolean }>(
      call(admin, "GET", inboxesPath(orgC), undefined, unconfiguredApp),
      200,
    );
    expect(unconfigured.inboundConfigured).toBe(false);
    const configured = await json<{ inboundConfigured: boolean }>(
      call(admin, "GET", inboxesPath(orgC), undefined, cappedApp),
      200,
    );
    expect(configured.inboundConfigured).toBe(true);
    // Only whether a key is set, never the key itself.
    const text = JSON.stringify(configured);
    expect(text).not.toContain(INBOUND_SECRET);
    expect(text).not.toContain(inboundAuth.sendgridPublicKey);
  });

  it("accepts a SendGrid Inbound Parse delivery signed by the provider", async () => {
    const customer = `sg-${RUN_ID}@customer.example.com`;
    const form = new FormData();
    form.set("from", `Customer <${customer}>`);
    form.set("subject", "Delivery");
    form.set("text", "Where is my parcel?");
    form.set(
      "headers",
      `Message-ID: <sg-${RUN_ID}@customer.example.com>\r\nSubject: Delivery`,
    );
    const encoded = new Request(ORIGIN, { method: "POST", body: form });
    const raw = new Uint8Array(await encoded.arrayBuffer());
    const timestamp = String(Math.floor(Date.now() / 1000));
    const res = await json<{ stored: boolean }>(
      deliver(cappedApp, tokens.draft, raw, {
        "content-type": encoded.headers.get("content-type") ?? "",
        [SENDGRID_TIMESTAMP_HEADER]: timestamp,
        [SENDGRID_SIGNATURE_HEADER]: sign(
          "sha256",
          Buffer.concat([Buffer.from(timestamp), raw]),
          sendgrid.privateKey,
        ).toString("base64"),
      }),
      200,
    );
    expect(res.stored).toBe(true);
    expect(await storedFrom(customer)).toHaveLength(1);
    // Draft inbox: nothing is emailed until staff approve.
    expect(spy.sent).toHaveLength(0);
  });

  it("caps auto replies per inbox, per workspace and per day; over a cap the reply waits as a draft", async () => {
    // Inbox one: 2 per hour.
    expect(isSent(await ask(tokens.one, "b1"))).toBe(true);
    expect(isSent(await ask(tokens.one, "b2"))).toBe(true);
    const overInbox = await ask(tokens.one, "b3");
    expect(isHeld(overInbox)).toBe(true);
    // Inbox two shares the workspace's 3 per hour.
    expect(isSent(await ask(tokens.two, "c1"))).toBe(true);
    expect(isHeld(await ask(tokens.two, "c2"))).toBe(true);
    expect(spy.sent).toHaveLength(3);

    // Next hour: inbox one has 1 left of its 3 per day.
    egressNow += 3_600_000;
    expect(isSent(await ask(tokens.one, "b4"))).toBe(true);
    expect(isHeld(await ask(tokens.one, "b5"))).toBe(true);
    expect(spy.sent).toHaveLength(4);
    expect(spy.modelCalls).toHaveLength(7);

    // A held reply is an ordinary draft: staff can still approve it.
    await json(call(admin, "POST", approvePath(orgC, overInbox.id), {}), 200);
    expect(spy.sent).toHaveLength(5);
    expect(spy.sent[4]).toMatchObject({
      to: `b3-${RUN_ID}@customer.example.com`,
    });
  });
});
