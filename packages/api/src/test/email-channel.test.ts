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
import { createHmac, generateKeyPairSync, sign } from "node:crypto";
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
import { and, asc, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  auditEvent,
  cannedResponse,
  chatwootMapping,
  contact,
  conversation,
  emailChannel,
  emailMailbox,
  message,
  organization,
  user,
  lead as leadTable,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  INBOUND_SIGNATURE_HEADER,
  SENDGRID_SIGNATURE_HEADER,
  SENDGRID_TIMESTAMP_HEADER,
  signInboundDelivery,
} from "../modules/channels/email/inbound-auth";
import { sweepEmailOutbox } from "../modules/channels/email/outbound";
import {
  createEmailChannelRouter,
  createEmailInboundRouter,
} from "../modules/channels/email/router";
import {
  recordVisitorMessage,
  transitionConversation,
} from "../modules/escalation/handoff";
import { createEscalationRouter } from "../modules/escalation/webhook";
import { retryMessageSend } from "../modules/inbox/service";
import { onError } from "../utils/on-error";
import {
  handedOff,
  MEDIA_NOTICE,
  mediaNoticesOf,
  repliesOf,
  staffStateOf,
  TEAM_REPLY,
  withAgentStatus,
} from "./staff-alerts";

import type { StreamGenerationInput } from "../modules/core/contracts";

const AI_TEXT = "We open at 9.";

const spy = vi.hoisted(() => ({
  modelCalls: [] as StreamGenerationInput[],
  sent: [] as Array<Record<string, unknown>>,
  /** The mail transport refuses the next send. */
  failNext: false,
  /** Mail the platform transport accepted (staff replies through the app). */
  mail: [] as Array<Record<string, unknown>>,
  /** What the platform transport throws, until cleared. */
  mailError: null as Error | null,
  /** Runs inside each platform send, before it is accepted. */
  onMail: null as (() => Promise<void>) | null,
  /** The next claim of a reply fails, as on a database error. */
  failNextClaim: false,
}));

vi.mock("../modules/channels/email/mailbox/send", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../modules/channels/email/mailbox/send")
    >();
  return {
    ...actual,
    // Read inside the claim's transaction.
    mailboxSenderFor: async (
      ...args: Parameters<typeof actual.mailboxSenderFor>
    ) => {
      if (spy.failNextClaim) {
        spy.failNextClaim = false;
        throw new Error("Connection terminated unexpectedly");
      }
      return actual.mailboxSenderFor(...args);
    },
  };
});

vi.mock("@workspace/email/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/email/server")>()),
  sendRawEmail: async (email: Record<string, unknown>) => {
    await spy.onMail?.();
    if (spy.mailError) throw spy.mailError;
    spy.mail.push(email);
  },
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
    throw refusal();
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

  it("puts an email to an agent that is not live in the waiting list, once (issue #1061)", async () => {
    const mail = {
      from: `noura-${RUN_ID}@example.com`,
      subject: "Hours",
      text: "Open today?",
      messageId: `<p1-${RUN_ID}@mail.example.com>`,
    };
    let stored: { conversationId: string } | undefined;
    await withAgentStatus(agentA, "paused", async () => {
      stored = await json<{ conversationId: string }>(
        postInbound(token, mail),
        200,
      );
      await postInbound(token, mail);
    });
    expect(await staffStateOf(stored!.conversationId)).toEqual(
      handedOff("agent_not_live"),
    );
    // Like any reply here, it waits as a draft.
    expect(await repliesOf(stored!.conversationId)).toEqual([TEAM_REPLY.en]);
    expect(spy.modelCalls).toHaveLength(0);

    // An out-of-office answer is never one to hand over.
    await withAgentStatus(agentA, "paused", async () => {
      stored = await json<{ conversationId: string }>(
        postInbound(token, {
          ...mail,
          from: `away-${RUN_ID}@example.com`,
          messageId: `<p2-${RUN_ID}@mail.example.com>`,
          autoSubmitted: "auto-replied",
        }),
        200,
      );
    });
    expect((await staffStateOf(stored!.conversationId)).alerts).toEqual([]);
  });

  it("leaves a phone in an email to a paused agent in the message: it may be the business's own", async () => {
    let stored: { conversationId: string } | undefined;
    await withAgentStatus(agentA, "paused", async () => {
      stored = await json<{ conversationId: string }>(
        postInbound(token, {
          from: `signed-${RUN_ID}@example.com`,
          subject: "Hours",
          text: "Open today?\n\nمن: متجرنا\nللتواصل 0551234567",
          messageId: `<p3-${RUN_ID}@mail.example.com>`,
        }),
        200,
      );
    });
    const leads = await db
      .select({ phone: leadTable.phone })
      .from(leadTable)
      .where(eq(leadTable.conversationId, stored!.conversationId));
    expect(leads.filter((row) => row.phone)).toEqual([]);
  });

  it.each([
    { title: "with only a subject", subject: "Invoice", content: "Invoice" },
    { title: "with only a file", hasAttachments: true, content: "[file]" },
  ])(
    "hands an email $title to an agent that is not live to staff, once (issue #1061)",
    async ({ title: _title, content, ...parts }) => {
      const id = `file-paused-${content.length}-${RUN_ID}`;
      const mail = {
        ...parts,
        from: `${id}@example.com`,
        text: "",
        messageId: `<${id}@mail.example.com>`,
      };
      let conversationId = "";
      await withAgentStatus(agentA, "paused", async () => {
        const stored = await json<{ conversationId: string }>(
          postInbound(token, mail),
          200,
        );
        conversationId = stored.conversationId;
        await json(postInbound(token, mail), 200);
      });
      expect((await messagesOf(conversationId))[0]).toMatchObject({
        senderType: "visitor",
        content,
      });
      expect(await staffStateOf(conversationId)).toEqual(
        handedOff("agent_not_live"),
      );
      expect(spy.modelCalls).toHaveLength(0);
    },
  );

  it.each([
    { act: "approving", isMerged: false },
    { act: "approving", isMerged: true },
    { act: "re-sending", isMerged: false },
    { act: "re-sending", isMerged: true },
  ])(
    "$act a draft clears the sender's alert, so the next message alerts again (issue #1061, merged: $isMerged)",
    async ({ act, isMerged }) => {
      const key = `alerts-${act}-${isMerged}-${RUN_ID}`;
      const receive = async (from: string, id: string) => {
        const { conversationId } = await json<{ conversationId: string }>(
          postInbound(token, {
            from: `${from}-${key}@example.com`,
            subject: "Hours",
            text: "When do you open?",
            messageId: `<${from}-${id}-${key}@mail.example.com>`,
          }),
          200,
        );
        return conversationId;
      };
      const source = await receive("lama", "1");
      const draft = (await messagesOf(source)).find(
        (m) => m.senderType === "agent",
      );
      // The thread staff see: the merge target, once merged.
      const target = isMerged ? await receive("lama2", "1") : source;
      if (isMerged) {
        await db
          .update(conversation)
          .set({ mergedIntoId: target })
          .where(eq(conversation.id, source));
      }
      await db
        .update(conversation)
        .set({
          status: "human_handling",
          handlingMode: "human",
          assignedUserId: member.id,
        })
        .where(eq(conversation.id, target));
      const write = () =>
        recordVisitorMessage({
          workspaceId: orgA,
          conversationId: source,
          content: "Hello?",
        });
      const alerts = async () => {
        const { notifications } = await json<{
          notifications: Array<{ title: string; resourceRef: string | null }>;
        }>(
          appRouter.request(
            `${ORIGIN}/api/organizations/${orgA}/inbox/notifications?unread=true&limit=100`,
            { headers: { cookie: member.cookie, origin: ORIGIN } },
          ),
          200,
        );
        return notifications
          .filter((row) => row.resourceRef === target)
          .map((row) => row.title);
      };
      const replied = "A customer wrote in a conversation you handle";
      await write();
      expect(await alerts()).toEqual([replied]);
      if (act === "approving") {
        await json(call(member, "POST", approvePath(orgA, draft!.id), {}), 200);
      } else {
        await db
          .update(message)
          .set({ deliveryStatus: "failed" })
          .where(eq(message.id, draft!.id));
        await retryMessageSend(
          { workspaceId: orgA, userId: member.id },
          source,
          draft!.id,
        );
      }
      expect(await alerts()).toEqual([]);
      await write();
      expect(await alerts()).toEqual([replied]);
    },
  );

  it.each([
    { title: "with only a subject", subject: "Invoice", content: "Invoice" },
    { title: "with only a file", hasAttachments: true, content: "[file]" },
  ])(
    "hands an email $title to staff once (issue #1062)",
    async ({ title: _title, content, ...parts }) => {
      const id = `file-live-${content.length}-${RUN_ID}`;
      const mail = {
        ...parts,
        from: `${id}@example.com`,
        text: "",
        messageId: `<${id}@mail.example.com>`,
      };
      const { conversationId: live } = await json<{ conversationId: string }>(
        postInbound(token, mail),
        200,
      );
      await json(postInbound(token, mail), 200);
      expect((await messagesOf(live))[0]).toMatchObject({
        senderType: "visitor",
        content,
      });
      expect(await staffStateOf(live)).toEqual(handedOff("media_only"));
      expect(await mediaNoticesOf(live)).toHaveLength(1);
      // Like any AI reply here, the notice is a draft until staff approve it.
      const notice = (await messagesOf(live)).find(
        (m) => m.senderType === "agent",
      );
      expect(notice!.metadata?.email).toMatchObject({ state: "draft" });
      expect(Object.values(MEDIA_NOTICE)).toContain(notice!.content);
      expect(spy.modelCalls).toHaveLength(0);
      expect(spy.sent).toHaveLength(0);
    },
  );

  it.each(["approving", "re-sending"])(
    "%s a draft in a waiting chat: the customer's next message alerts again (issue #1061)",
    async (act) => {
      const key = `waiting-${act}-${RUN_ID}`;
      const receive = (id: string) =>
        json<{ conversationId: string }>(
          postInbound(token, {
            from: `${key}@example.com`,
            subject: "Hours",
            text: "When do you open?",
            messageId: `<${id}-${key}@mail.example.com>`,
            ...(id === "1" ? {} : { inReplyTo: `<1-${key}@mail.example.com>` }),
          }),
          200,
        );
      const { conversationId } = await receive("1");
      const draft = (await messagesOf(conversationId)).find(
        (m) => m.senderType === "agent",
      );
      await transitionConversation({
        workspaceId: orgA,
        conversationId,
        event: "escalate",
        actor: { type: "system" },
      });
      const alertsOf = async (actor: Actor) => {
        const { notifications } = await json<{
          notifications: Array<{ title: string; resourceRef: string | null }>;
        }>(
          appRouter.request(
            `${ORIGIN}/api/organizations/${orgA}/inbox/notifications?unread=true&limit=100`,
            { headers: { cookie: actor.cookie, origin: ORIGIN } },
          ),
          200,
        );
        return notifications
          .filter((row) => row.resourceRef === conversationId)
          .map((row) => row.title);
      };
      const handoff = "A conversation needs a person";
      expect(await alertsOf(member)).toEqual([handoff]);
      if (act === "approving") {
        await json(call(member, "POST", approvePath(orgA, draft!.id), {}), 200);
      } else {
        await db
          .update(message)
          .set({ deliveryStatus: "failed" })
          .where(eq(message.id, draft!.id));
        await retryMessageSend(
          { workspaceId: orgA, userId: member.id },
          conversationId,
          draft!.id,
        );
      }
      expect(await alertsOf(member)).toEqual([]);
      expect(await receive("2")).toMatchObject({ conversationId });
      await receive("3");
      expect(await alertsOf(member)).toEqual([
        "A customer wrote in a conversation you handle",
      ]);
      // Who had not looked yet keeps the one alert they had.
      expect(await alertsOf(owner)).toEqual([handoff]);
      const [chat] = await db
        .select({
          status: conversation.status,
          assignedUserId: conversation.assignedUserId,
        })
        .from(conversation)
        .where(eq(conversation.id, conversationId));
      expect(chat).toEqual({ status: "waiting", assignedUserId: null });
    },
  );

  it.each([
    { from: "Gmail", text: "[image: IMG_2041.jpg]" },
    {
      from: "Outlook",
      text: "[cid:image001.png@01DC7A00.1B2C3D40]",
      subject: "Invoice",
    },
  ])(
    "hands an email with only an inline picture to staff once: $from (issue #1062)",
    async ({ from, ...parts }) => {
      const id = `inline-${from.toLowerCase()}-${RUN_ID}`;
      const post = (n: number, text: string) =>
        json<{ conversationId: string }>(
          postInbound(token, {
            ...parts,
            text,
            from: `${id}@example.com`,
            messageId: `<${n}-${id}@mail.example.com>`,
          }),
          200,
        );
      await db
        .update(agent)
        .set({ branding: { language: "ar" } })
        .where(eq(agent.id, agentA));
      try {
        const { conversationId } = await post(1, `${parts.text}\r\n`);
        await post(1, `${parts.text}\r\n`);
        // Staff see which picture it was.
        expect((await messagesOf(conversationId))[0]).toMatchObject({
          senderType: "visitor",
          content: parts.text,
        });
        expect(await staffStateOf(conversationId)).toEqual(
          handedOff("media_only"),
        );
        // A file name says nothing about the customer's language.
        expect(await mediaNoticesOf(conversationId)).toEqual([MEDIA_NOTICE.ar]);
        expect(spy.modelCalls).toHaveLength(0);
      } finally {
        await db
          .update(agent)
          .set({ branding: null })
          .where(eq(agent.id, agentA));
      }
    },
  );

  it.each([
    {
      from: "Gmail",
      picture: "[image: IMG_2041.jpg]",
      quote:
        "On Thu, Dec 31, 2026 at 12:00 PM Shop Support <help@shop.example.com>\r\nwrote:\r\n\r\n> We open at 9.",
    },
    {
      from: "Outlook",
      picture: "[cid:image001.png@01DC7A00.1B2C3D40]",
      quote:
        "________________________________\r\nFrom: Shop Support <help@shop.example.com>\r\nSent: Thursday\r\n\r\nWe open at 9.",
    },
  ])(
    "hands a reply with only an inline picture to staff: $from (issue #1062)",
    async ({ from, picture, quote }) => {
      const id = `inline-reply-${from.toLowerCase()}-${RUN_ID}`;
      const post = (n: number, parts: Record<string, unknown>) =>
        json<{ conversationId: string }>(
          postInbound(token, {
            ...parts,
            from: `${id}@example.com`,
            messageId: `<${n}-${id}@mail.example.com>`,
          }),
          200,
        );
      const { conversationId } = await post(1, { text: "When do you open?" });
      expect(spy.modelCalls).toHaveLength(1);
      const reply = await post(2, {
        text: `${picture}\r\n\r\n${quote}`,
        inReplyTo: `<1-${id}@mail.example.com>`,
        hasAttachments: true,
      });
      expect(reply.conversationId).toBe(conversationId);
      expect(spy.modelCalls).toHaveLength(1);
      expect(
        (await messagesOf(conversationId))
          .filter((m) => m.senderType === "visitor")
          .map((m) => m.content),
      ).toEqual(["When do you open?", picture]);
      expect(await staffStateOf(conversationId)).toEqual(
        handedOff("media_only"),
      );
    },
  );

  const quote =
    "On Thu, Dec 31, 2026 at 12:00 PM Shop <help@shop.example.com> wrote:\r\n> We open at 9.";

  it("hands a file above quoted history to staff exactly once (#1284)", async () => {
    const id = `file-reply-${RUN_ID}`;
    const from = `${id}@example.com`;
    const messageId = `<1-${id}@mail.example.com>`;
    const { conversationId } = await json<{ conversationId: string }>(
      postInbound(token, { from, messageId, text: "When do you open?" }),
      200,
    );
    expect(spy.modelCalls).toHaveLength(1);
    const reply = {
      from,
      messageId: `<2-${id}@mail.example.com>`,
      inReplyTo: messageId,
      text: `\r\n${quote}`,
      hasAttachments: true,
    };
    await json(postInbound(token, reply), 200);
    await json(postInbound(token, reply), 200);
    expect(await staffStateOf(conversationId)).toEqual(handedOff("media_only"));
    expect(await mediaNoticesOf(conversationId)).toHaveLength(1);
    expect(spy.modelCalls).toHaveLength(1);
    expect(
      (await messagesOf(conversationId))
        .filter((m) => m.senderType === "visitor")
        .map((m) => m.content),
    ).toEqual(["When do you open?", "[file]"]);
  });

  it("answers the customer's words above a quote with a file (#1284)", async () => {
    const id = `file-words-${RUN_ID}`;
    const words = "Can you check my invoice?";
    const { conversationId } = await json<{ conversationId: string }>(
      postInbound(token, {
        from: `${id}@example.com`,
        messageId: `<${id}@mail.example.com>`,
        text: `${words}\r\n\r\n${quote}`,
        hasAttachments: true,
      }),
      200,
    );
    expect((await messagesOf(conversationId))[0]?.content).toBe(words);
    expect(spy.modelCalls).toHaveLength(1);
    expect(await staffStateOf(conversationId)).toMatchObject({
      status: "active",
      alerts: [],
    });
  });

  it("answers the words beside an inline picture (issue #1062)", async () => {
    const id = `words-${RUN_ID}`;
    const text = "When do you open?\n\n[image: IMG_2041.jpg]";
    const { conversationId } = await json<{ conversationId: string }>(
      postInbound(token, {
        from: `${id}@example.com`,
        text,
        messageId: `<${id}@mail.example.com>`,
      }),
      200,
    );
    expect((await messagesOf(conversationId))[0]).toMatchObject({
      content: text,
    });
    expect(await staffStateOf(conversationId)).toMatchObject({
      status: "active",
      alerts: [],
    });
    expect(spy.modelCalls).toHaveLength(1);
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

const rowOf = async (id: string) => {
  const [row] = await db.select().from(message).where(eq(message.id, id));
  return row!;
};
/** The mail server answers with a refusal: the email certainly did not go. */
const refusal = () =>
  Object.assign(new Error("Invalid login: 535"), {
    code: "EAUTH",
    responseCode: 535,
  });

describe("Staff replies on an email conversation are emailed", () => {
  let lead: Actor;
  let teammate: Actor;
  let stranger: Actor;
  let orgE: string;
  let inbox: { id: string; token: string };
  const address = `staff-${RUN_ID}@shop.example.com`;

  const conversationPath = (id: string) =>
    `/api/organizations/${orgE}/inbox/conversations/${id}`;
  const reply = (
    actor: Actor,
    conversationId: string,
    body: Record<string, unknown> = {},
  ) =>
    call(
      actor,
      "POST",
      `${conversationPath(conversationId)}/messages`,
      { content: "A person here: yes, we do.", ...body },
      appRouter,
    );
  const retry = (
    actor: Actor,
    conversationId: string,
    messageId: string,
    body: Record<string, unknown> = {},
  ) =>
    call(
      actor,
      "POST",
      `${conversationPath(conversationId)}/messages/${messageId}/retry`,
      body,
      appRouter,
    );
  const questionId = (label: string) => `<${label}-${RUN_ID}@mail.example.com>`;
  const customerOf = (label: string) => `${label}-${RUN_ID}@customer.example`;
  /** A customer's email whose conversation waits for a teammate. */
  const ask = async (label: string, from = customerOf(label)) => {
    const { conversationId } = await json<{ conversationId: string }>(
      postInbound(inbox.token, {
        from,
        subject: `Delivery ${label}`,
        text: "Do you deliver on Friday?",
        messageId: questionId(label),
        references: `<root-${label}-${RUN_ID}@mail.example.com>`,
      }),
      200,
    );
    await db
      .update(conversation)
      .set({ status: "waiting", handlingMode: "human" })
      .where(eq(conversation.id, conversationId));
    return conversationId;
  };
  beforeAll(async () => {
    [lead, teammate, stranger] = await Promise.all([
      signIn("lead"),
      signIn("teammate"),
      signIn("stranger"),
    ]);
    orgE = await createOrg(lead, `em-e-${RUN_ID}`);
    await createOrg(stranger, `em-f-${RUN_ID}`);
    await auth.api.addMember({
      body: { userId: teammate.id, organizationId: orgE, role: "member" },
    });
    const [created] = await db
      .insert(agent)
      .values({ workspaceId: orgE, name: "E", slug: "em-e", status: "active" })
      .returning();
    const res = await json<{ inbox: { id: string }; inboundToken: string }>(
      call(lead, "POST", inboxesPath(orgE), { agentId: created!.id, address }),
      201,
    );
    inbox = { id: res.inbox.id, token: res.inboundToken };
  }, 60_000);

  beforeEach(() => {
    spy.modelCalls.length = 0;
    spy.sent.length = 0;
    spy.mail.length = 0;
    spy.mailError = null;
    spy.onMail = null;
    spy.failNextClaim = false;
  });

  it("sends exactly one email in the customer's thread, and their answer comes back to it", async () => {
    const conversationId = await ask("thread");
    const { message: saved } = await json<{
      message: { id: string; deliveryStatus: string };
    }>(reply(teammate, conversationId), 201);

    expect(spy.mail).toHaveLength(1);
    expect(spy.mail[0]).toMatchObject({
      to: customerOf("thread"),
      subject: "Re: Delivery thread",
      text: "A person here: yes, we do.",
      inReplyTo: questionId("thread"),
      references: [
        `<root-thread-${RUN_ID}@mail.example.com>`,
        questionId("thread"),
      ],
      replyTo: address,
    });
    expect(saved.deliveryStatus).toBe("sent");
    const row = await rowOf(saved.id);
    expect(row).toMatchObject({
      senderType: "human",
      senderRef: teammate.id,
      deliveryStatus: "sent",
    });
    expect(emailStateOf(row)).toBe("sent");
    // Replying took the waiting conversation over.
    const [conv] = await db
      .select()
      .from(conversation)
      .where(eq(conversation.id, conversationId));
    expect(conv).toMatchObject({
      status: "human_handling",
      handlingMode: "human",
    });

    // The customer answers it: same conversation, and the AI stays silent.
    spy.modelCalls.length = 0;
    const answer = await json<{ conversationId: string }>(
      postInbound(inbox.token, {
        from: customerOf("thread"),
        subject: "Re: Delivery thread",
        text: "Great, thanks",
        messageId: questionId("thread-2"),
        inReplyTo: spy.mail[0]!.messageId as string,
      }),
      200,
    );
    expect(answer.conversationId).toBe(conversationId);
    expect(spy.modelCalls).toHaveLength(0);
    expect(spy.sent).toHaveLength(0);

    // The next reply answers the newest email.
    await json(reply(teammate, conversationId, { content: "Welcome!" }), 201);
    expect(spy.mail).toHaveLength(2);
    expect(spy.mail[1]).toMatchObject({ inReplyTo: questionId("thread-2") });
  });

  it("shows a refused send as failed, and a retry sends it once", async () => {
    const conversationId = await ask("refused");
    spy.mailError = refusal();
    const { message: saved } = await json<{
      message: { id: string; deliveryStatus: string; metadata: unknown };
    }>(reply(teammate, conversationId), 201);
    expect(saved.deliveryStatus).toBe("failed");
    expect(saved.metadata).toMatchObject({
      deliveryError: { code: "refused" },
    });
    expect(spy.mail).toHaveLength(0);

    // Another workspace's member cannot retry it.
    await json(retry(stranger, conversationId, saved.id), 403);

    // A double click on Retry sends once.
    spy.mailError = null;
    const statuses = (
      await Promise.all([
        retry(teammate, conversationId, saved.id),
        retry(lead, conversationId, saved.id),
      ])
    ).map((res) => res.status);
    expect(statuses).toHaveLength(2);
    expect(statuses).toEqual(expect.arrayContaining([200, 409]));
    expect(spy.mail).toHaveLength(1);
    const row = await rowOf(saved.id);
    expect(row.deliveryStatus).toBe("sent");
    expect(row.metadata).not.toHaveProperty("deliveryError");
    await json(retry(teammate, conversationId, saved.id), 409);
    expect(spy.mail).toHaveLength(1);
  });

  it.each([
    ["CONNECT_TIMEOUT", "refused"],
    ["GREETING_TIMEOUT", "refused"],
    ["SOCKET_TIMEOUT", "delivery_unconfirmed"],
  ])("records a nodemailer %s as %s", async (timeoutType, code) => {
    const conversationId = await ask(`stalled-${timeoutType}`);
    // Every nodemailer timeout has this code and command.
    spy.mailError = Object.assign(new Error("Timeout"), {
      code: "ETIMEDOUT",
      command: "CONN",
      timeoutType,
    });
    const { message: saved } = await json<{
      message: { deliveryStatus: string; metadata: unknown };
    }>(reply(teammate, conversationId), 201);
    expect(saved).toMatchObject({
      deliveryStatus: "failed",
      metadata: { deliveryError: { code } },
    });
  });

  it("asks before re-sending when the mail server never confirmed", async () => {
    const conversationId = await ask("dropped");
    spy.mailError = Object.assign(new Error("Timeout"), { code: "ETIMEDOUT" });
    const { message: saved } = await json<{
      message: { id: string; metadata: { email: { messageId: string } } };
    }>(reply(teammate, conversationId), 201);
    expect(saved).toMatchObject({
      deliveryStatus: "failed",
      metadata: { deliveryError: { code: "delivery_unconfirmed" } },
    });
    spy.mailError = null;
    const refused = await json<{ code: string }>(
      retry(teammate, conversationId, saved.id),
      409,
    );
    expect(refused.code).toBe("message.delivery_unconfirmed");
    expect(spy.mail).toHaveLength(0);
    await json(
      retry(teammate, conversationId, saved.id, { acceptDuplicateRisk: true }),
      200,
    );
    // Same Message-ID, so a mail client can tell it is the same email.
    expect(spy.mail).toHaveLength(1);
    expect(spy.mail[0]!.messageId).toBe(saved.metadata.email.messageId);
  });

  it("refuses another workspace's member and never emails a note", async () => {
    const conversationId = await ask("private");
    await json(reply(stranger, conversationId), 403);
    await json(
      call(
        teammate,
        "POST",
        `${conversationPath(conversationId)}/notes`,
        { content: "He always asks this" },
        appRouter,
      ),
      201,
    );
    await sweepEmailOutbox({ workspaceId: orgE });
    expect(spy.mail).toHaveLength(0);
  });

  it("holds a reply back when a teammate answered first", async () => {
    const conversationId = await ask("collision");
    const seen = (await messagesOf(conversationId)).at(-1)!.id;
    await json(
      reply(lead, conversationId, { seenThroughMessageId: seen }),
      201,
    );
    const refused = await json<{ code: string }>(
      reply(teammate, conversationId, { seenThroughMessageId: seen }),
      409,
    );
    expect(refused.code).toBe("inbox.reply_collision");
    expect(spy.mail).toHaveLength(1);
  });

  it("the worker sends a reply whose push never ran, once, and never re-sends one cut off mid-send", async () => {
    const conversationId = await ask("crash");
    spy.mailError = refusal();
    const { message: saved } = await json<{ message: { id: string } }>(
      reply(teammate, conversationId),
      201,
    );
    spy.mailError = null;
    // As if the process died right after the reply was stored.
    await db
      .update(message)
      .set({
        deliveryStatus: "pending",
        createdAt: sql`${message.createdAt} - interval '1 minute'`,
      })
      .where(eq(message.id, saved.id));
    // Two workers and a slow mail server: still one email.
    spy.onMail = () => new Promise((resolve) => setTimeout(resolve, 50));
    await Promise.all([
      sweepEmailOutbox({ workspaceId: orgE }),
      sweepEmailOutbox({ workspaceId: orgE }),
    ]);
    spy.onMail = null;
    expect(spy.mail).toHaveLength(1);
    expect((await rowOf(saved.id)).deliveryStatus).toBe("sent");

    // As if it died between the send and recording it.
    await db
      .update(message)
      .set({
        deliveryStatus: "pending",
        metadata: sql`jsonb_set(jsonb_set(${message.metadata}, '{email,state}', '"sending"'::jsonb), '{email,sendingAt}', to_jsonb(clock_timestamp() - interval '1 hour'))`,
      })
      .where(eq(message.id, saved.id));
    await sweepEmailOutbox({ workspaceId: orgE });
    expect(spy.mail).toHaveLength(1);
    const cutOff = await rowOf(saved.id);
    expect(cutOff).toMatchObject({
      deliveryStatus: "failed",
      metadata: { deliveryError: { code: "delivery_unconfirmed" } },
    });
    // It may have arrived: the customer's answer still finds the thread.
    const answer = await json<{ conversationId: string }>(
      postInbound(inbox.token, {
        from: customerOf("crash"),
        subject: "Re: Delivery crash",
        text: "Got it",
        messageId: questionId("crash-2"),
        inReplyTo: spy.mail[0]!.messageId as string,
      }),
      200,
    );
    expect(answer.conversationId).toBe(conversationId);
  });

  it("keeps a stored reply queued when its push fails, so staff do not send it again", async () => {
    const conversationId = await ask("push-fails");
    spy.failNextClaim = true;
    const { message: saved } = await json<{
      message: { id: string; deliveryStatus: string };
    }>(reply(teammate, conversationId), 201);
    expect(saved.deliveryStatus).toBe("pending");
    expect(spy.mail).toHaveLength(0);

    // The worker finishes it.
    await db
      .update(message)
      .set({ createdAt: sql`${message.createdAt} - interval '1 minute'` })
      .where(eq(message.id, saved.id));
    await sweepEmailOutbox({ workspaceId: orgE });
    await sweepEmailOutbox({ workspaceId: orgE });
    expect(spy.mail).toHaveLength(1);
    expect((await rowOf(saved.id)).deliveryStatus).toBe("sent");
  });

  it("answers the newest email of the whole thread after a merge", async () => {
    const from = customerOf("merge");
    const target = await ask("merge-a", from);
    const source = await ask("merge-b", from);
    await json(
      call(
        lead,
        "POST",
        `${conversationPath(target)}/merge`,
        { sourceConversationId: source },
        appRouter,
      ),
      200,
    );
    // The customer writes again in the merged conversation.
    const again = await json<{ conversationId: string }>(
      postInbound(inbox.token, {
        from,
        subject: "Re: Delivery merge-b",
        text: "Any news?",
        messageId: questionId("merge-b-2"),
        inReplyTo: questionId("merge-b"),
      }),
      200,
    );
    expect(again.conversationId).toBe(source);
    await json(reply(teammate, target), 201);
    expect(spy.mail).toHaveLength(1);
    expect(spy.mail[0]).toMatchObject({
      to: from,
      subject: "Re: Delivery merge-b",
      inReplyTo: questionId("merge-b-2"),
    });
  });

  it("says the inbox is disconnected when its mailbox was revoked", async () => {
    const conversationId = await ask("revoked");
    await db.insert(emailMailbox).values({
      workspaceId: orgE,
      emailChannelId: inbox.id,
      provider: "gmail",
      accountEmail: address,
      accountId: address,
      tokensEncrypted: "revoked",
      accessTokenExpiresAt: new Date(),
      scope: "mail",
      status: "disabled",
      disabledReason: "token_revoked",
    });
    try {
      const { message: saved } = await json<{ message: unknown }>(
        reply(teammate, conversationId),
        201,
      );
      expect(saved).toMatchObject({
        deliveryStatus: "failed",
        metadata: { deliveryError: { code: "channel_disconnected" } },
      });
      expect(spy.mail).toHaveLength(0);
    } finally {
      await db
        .delete(emailMailbox)
        .where(eq(emailMailbox.emailChannelId, inbox.id));
    }
  });

  it("marks a reply stored before email had a sender as not sent, without sending it late", async () => {
    const conversationId = await ask("legacy");
    const [old] = await db
      .insert(message)
      .values({
        conversationId,
        senderType: "human",
        senderRef: teammate.id,
        content: "An old reply",
        deliveryStatus: "pending",
        createdAt: new Date(Date.now() - 86_400_000),
      })
      .returning();
    // An appointment notice belongs to its own email outbox.
    const [notice] = await db
      .insert(message)
      .values({
        conversationId,
        senderType: "human",
        content: "Your appointment is confirmed",
        deliveryStatus: "pending",
        nextAttemptAt: new Date(),
        metadata: { appointmentNotice: { appointmentRequestId: "none" } },
        createdAt: new Date(Date.now() - 86_400_000),
      })
      .returning();
    await sweepEmailOutbox({ workspaceId: orgE });
    expect(spy.mail).toHaveLength(0);
    expect(await rowOf(old!.id)).toMatchObject({
      deliveryStatus: "failed",
      metadata: { deliveryError: { code: "stale_pending" } },
    });
    expect((await rowOf(notice!.id)).deliveryStatus).toBe("pending");
    await db
      .update(message)
      .set({ deliveryStatus: "failed", nextAttemptAt: null })
      .where(eq(message.id, notice!.id));
    await json(retry(teammate, conversationId, notice!.id), 409);

    // Staff decide to send it after all.
    await json(retry(teammate, conversationId, old!.id), 200);
    expect(spy.mail).toHaveLength(1);
    expect(spy.mail[0]).toMatchObject({
      to: customerOf("legacy"),
      text: "An old reply",
      inReplyTo: questionId("legacy"),
    });
  });

  it("fails visibly when the inbox is disabled or no email is on the thread", async () => {
    const conversationId = await ask("disabled");
    await db
      .update(emailChannel)
      .set({ status: "disabled" })
      .where(eq(emailChannel.id, inbox.id));
    try {
      const { message: saved } = await json<{ message: unknown }>(
        reply(teammate, conversationId),
        201,
      );
      expect(saved).toMatchObject({
        deliveryStatus: "failed",
        metadata: { deliveryError: { code: "channel_disconnected" } },
      });
    } finally {
      await db
        .update(emailChannel)
        .set({ status: "connected" })
        .where(eq(emailChannel.id, inbox.id));
    }
    await db
      .update(message)
      .set({ metadata: null })
      .where(
        and(
          eq(message.conversationId, conversationId),
          eq(message.senderType, "visitor"),
        ),
      );
    const { message: lost } = await json<{ message: unknown }>(
      reply(teammate, conversationId),
      201,
    );
    expect(lost).toMatchObject({
      deliveryStatus: "failed",
      metadata: { deliveryError: { code: "no_recipient" } },
    });
    expect(spy.mail).toHaveLength(0);
  });

  it("an agent's reply in Chatwoot reaches the email thread once, not as a notification too", async () => {
    const conversationId = await ask("chatwoot");
    await db
      .update(conversation)
      .set({ status: "escalated", escalatedTo: customerOf("chatwoot") })
      .where(eq(conversation.id, conversationId));
    await db.insert(chatwootMapping).values({
      workspaceId: orgE,
      conversationId,
      chatwootAccountId: `acct-${RUN_ID}`,
      chatwootInboxId: "1",
      chatwootConversationId: `cw-${RUN_ID}`,
    });
    const secret = `chatwoot-${RUN_ID}`;
    const post = (id: string, extra: Record<string, unknown> = {}) => {
      const body = JSON.stringify({
        id: `${id}-${RUN_ID}`,
        event: "message_created",
        account: { id: `acct-${RUN_ID}` },
        conversation: { id: `cw-${RUN_ID}` },
        content: "Reply written in Chatwoot",
        message_type: "outgoing",
        ...extra,
      });
      return Promise.resolve(
        createEscalationRouter(secret).request(
          "http://localhost/webhooks/chatwoot",
          {
            method: "POST",
            headers: {
              "x-chatwoot-signature": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
              "x-chatwoot-timestamp": String(Math.floor(Date.now() / 1000)),
            },
            body,
          },
        ),
      );
    };
    await json(post("one"), 200);
    await json(post("one"), 200);
    await json(post("private", { private: true }), 200);
    expect(spy.mail).toHaveLength(1);
    expect(spy.mail[0]).toMatchObject({
      to: customerOf("chatwoot"),
      subject: "Re: Delivery chatwoot",
      text: "Reply written in Chatwoot",
      inReplyTo: questionId("chatwoot"),
    });

    // No email to answer: it shows as failed, never as sent.
    await db
      .update(message)
      .set({ metadata: null })
      .where(
        and(
          eq(message.conversationId, conversationId),
          eq(message.senderType, "visitor"),
        ),
      );
    await json(post("lost", { content: "Nobody to email" }), 200);
    const [lost] = await db
      .select()
      .from(message)
      .where(
        and(
          eq(message.conversationId, conversationId),
          eq(message.content, "Nobody to email"),
        ),
      );
    expect(lost).toMatchObject({
      deliveryStatus: "failed",
      metadata: { deliveryError: { code: "no_recipient" } },
    });
    expect(spy.mail).toHaveLength(1);
  });

  it("a macro's reply is emailed too", async () => {
    const [canned] = await db
      .insert(cannedResponse)
      .values({
        workspaceId: orgE,
        title: "Friday",
        body: "Yes, on Fridays too.",
      })
      .returning();
    const conversationId = await ask("macro");
    const { macro } = await json<{ macro: { id: string } }>(
      call(
        lead,
        "POST",
        `/api/organizations/${orgE}/automation/macros`,
        {
          name: `Friday ${RUN_ID}`,
          actions: [
            { type: "send_canned_reply", cannedResponseId: canned!.id },
          ],
        },
        appRouter,
      ),
      201,
    );
    const run = await json<{ status: string }>(
      call(
        teammate,
        "POST",
        `/api/organizations/${orgE}/automation/macros/${macro.id}/run`,
        { conversationId },
        appRouter,
      ),
      200,
    );
    expect(run.status).toBe("succeeded");
    expect(spy.mail).toHaveLength(1);
    expect(spy.mail[0]).toMatchObject({
      to: customerOf("macro"),
      text: "Yes, on Fridays too.",
      inReplyTo: questionId("macro"),
    });
  });
});
