/**
 * Issue #523 slice 2: new mail in a connected Gmail or Outlook mailbox
 * arrives by push, is verified, and flows through the email channel: stored
 * on the inbox's conversation, answered by the agent as a draft. Real HTTP
 * through Hono against Postgres; Google, Microsoft and the model are fakes.
 */
import { Hono } from "hono";
import { generateKeyPairSync, sign } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  conversation,
  emailChannel,
  emailMailbox,
  message,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { setMailboxRuntimeForTest } from "../modules/channels/email/mailbox/clients";
import {
  setMailboxOAuthConfigForTest,
  setMailboxOAuthEnabledForTest,
} from "../modules/channels/email/mailbox/config";
import {
  createMailboxMailClient,
  decodeEncodedWords,
} from "../modules/channels/email/mailbox/mail-api";
import { createMailboxAdapter } from "../modules/channels/email/mailbox/providers";
import { hashGraphClientState } from "../modules/channels/email/mailbox/push-auth";
import { createMailboxOAuthRouter } from "../modules/channels/email/mailbox/router";
import {
  disconnectMailbox,
  runMailboxMaintenance,
  syncMailbox,
  withMailboxLock,
} from "../modules/channels/email/mailbox/sync";
import { encryptMailboxTokens } from "../modules/channels/email/mailbox/tokens";
import { sendEmailReply } from "../modules/channels/email/service";
import { onError } from "../utils/on-error";

import type { MailboxOAuthClient } from "../modules/channels/email/mailbox/config";
import type { MailboxRuntime } from "../modules/channels/email/mailbox/sync";
import type { StreamGenerationInput } from "../modules/core/contracts";

const AI_TEXT = "We open at 9.";

const spy = vi.hoisted(() => ({
  modelCalls: [] as StreamGenerationInput[],
  sent: [] as Array<Record<string, unknown>>,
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
const RUN_ID = crypto.randomUUID().slice(0, 8);
const GMAIL_ADDRESS = `support-${RUN_ID}@shop.example`;
const OUTLOOK_ADDRESS = `help-${RUN_ID}@contoso.example`;
const AUDIENCE = `${ORIGIN}/api/channels/email/mailbox/push/gmail`;
const PUSH_ACCOUNT = "gmail-push@baynun-test.iam.gserviceaccount.com";
const CLIENT_STATE = `client-state-${RUN_ID}-0123456789abcdef`;
const userIds: string[] = [];
const orgIds: string[] = [];

const CLIENTS: Record<string, MailboxOAuthClient> = {
  gmail: { provider: "gmail", clientId: "g-id", clientSecret: "g-secret" },
  outlook: {
    provider: "outlook",
    clientId: "o-id",
    clientSecret: "o-secret",
    tenant: "common",
  },
};

// Google's Pub/Sub signing key, as a fixture.
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256" };

function segment(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function pubsubToken(claims: Record<string, unknown> = {}): string {
  const now = Math.floor(Date.now() / 1000);
  const input = `${segment({ alg: "RS256", kid: "k1", typ: "JWT" })}.${segment({
    iss: "https://accounts.google.com",
    aud: AUDIENCE,
    email: PUSH_ACCOUNT,
    email_verified: true,
    iat: now,
    exp: now + 3600,
    ...claims,
  })}`;
  return `${input}.${sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url")}`;
}

function reply(body: unknown, status = 200): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64url");

/** Google and Microsoft, as fixtures; `requests` records each call. */
const fixtures = {
  requests: [] as string[],
  refreshFails: false,
  /** Gmail refuses users.watch (renewal fails). */
  watchFails: false,
  /** Gmail history records added since any cursor. */
  gmailHistory: [{ id: "125", messages: ["gm1"] }] as Array<{
    id: string;
    messages: string[];
  }>,
  /** Extra Gmail messages by id: a status alone fails the fetch. */
  gmailMessages: {} as Record<string, { status: number } | { text: string }>,
  /** Replies the mailboxes sent, as the MIME they carried. */
  sent: [] as Array<{
    provider: "gmail" | "outlook";
    mime: string;
    threadId?: string;
  }>,
  /** The status the mailbox answers a send with; null: it sends. */
  sendFails: null as number | null,
};

/** A promise and the function that settles it. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: (() => void) | null = null;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve: () => resolve?.() };
}

/** A fake request's body (the clients only send strings). */
function bodyText(init: RequestInit): string {
  return typeof init.body === "string" ? init.body : "";
}

/** One MIME header by name (headers are single lines). */
function mimeHeader(mime: string, name: string): string | undefined {
  // Unfolded: a continuation line joins the one before it.
  const head = (mime.split("\r\n\r\n")[0] ?? "").replace(/\r\n(?=[ \t])/g, "");
  const line = head
    .split("\r\n")
    .find((l) => l.toLowerCase().startsWith(`${name.toLowerCase()}:`));
  return line?.slice(name.length + 1).trim();
}

function gmailMessageBody(id: string, text: string) {
  return {
    id,
    labelIds: ["INBOX"],
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "From", value: `Sara <sara-${RUN_ID}@customer.example>` },
        { name: "Subject", value: "Opening hours?" },
        { name: "Message-ID", value: `<${id}-${RUN_ID}@customer.example>` },
      ],
      body: { data: b64(text) },
    },
  };
}

const fakeFetch = async (url: string, init: RequestInit): Promise<Response> => {
  const method = init.method ?? "GET";
  fixtures.requests.push(`${method} ${url.split("?")[0]}`);
  if (url === "https://oauth2.googleapis.com/token") {
    if (fixtures.refreshFails) return reply({ error: "invalid_grant" }, 400);
    return reply({
      access_token: "g-access-new",
      expires_in: 3600,
      scope: "https://www.googleapis.com/auth/gmail.modify",
    });
  }
  if (url.startsWith("https://oauth2.googleapis.com/revoke")) {
    return reply(undefined, 200);
  }
  const gmail = "https://gmail.googleapis.com/gmail/v1/users/me";
  if (url.startsWith(`${gmail}/history`)) {
    return reply({
      historyId: "130",
      history: fixtures.gmailHistory.map((record) => ({
        id: record.id,
        messagesAdded: record.messages.map((id) => ({
          message: { id, labelIds: ["INBOX"] },
        })),
      })),
    });
  }
  if (url.startsWith(`${gmail}/messages/gm1`)) {
    return reply(gmailMessageBody("gm1", "When do you open?"));
  }
  const extra = /\/messages\/([^?]+)/.exec(url)?.[1];
  if (
    url.startsWith(`${gmail}/messages/`) &&
    extra &&
    fixtures.gmailMessages[extra]
  ) {
    const fixture = fixtures.gmailMessages[extra];
    return "status" in fixture
      ? reply({ error: { code: fixture.status } }, fixture.status)
      : reply(gmailMessageBody(extra, fixture.text));
  }
  if (url.startsWith(`${gmail}/messages?`) && method === "GET") {
    // Thread lookup by the Message-ID a reply answers.
    return reply({ messages: [{ id: "gm1", threadId: `thread-${RUN_ID}` }] });
  }
  if (url === `${gmail}/watch`) {
    if (fixtures.watchFails) return reply({ error: { code: 403 } }, 403);
    return reply({
      historyId: "500",
      expiration: String(Date.now() + 6 * 86_400_000),
    });
  }
  if (url === `${gmail}/stop`) return reply(undefined, 204);
  if (url === `${gmail}/messages/send` && method === "POST") {
    if (fixtures.sendFails) {
      return reply({ error: {} }, fixtures.sendFails);
    }
    const { raw, threadId } = JSON.parse(bodyText(init)) as {
      raw: string;
      threadId?: string;
    };
    fixtures.sent.push({
      provider: "gmail",
      threadId,
      mime: Buffer.from(raw, "base64url").toString("utf8"),
    });
    return reply({ id: "sent-1", threadId: "t1" });
  }
  if (
    url === "https://graph.microsoft.com/v1.0/me/sendMail" &&
    method === "POST"
  ) {
    if (fixtures.sendFails) {
      return reply({ error: {} }, fixtures.sendFails);
    }
    fixtures.sent.push({
      provider: "outlook",
      mime: Buffer.from(bodyText(init), "base64").toString("utf8"),
    });
    return reply(undefined, 202);
  }
  const graph = "https://graph.microsoft.com/v1.0";
  if (url.startsWith(`${graph}/me/mailFolders('inbox')/messages/delta`)) {
    return reply({
      value: [{ id: "om1" }],
      "@odata.deltaLink": `${graph}/me/mailFolders('inbox')/messages/delta?$deltatoken=t-${RUN_ID}`,
    });
  }
  if (url.startsWith(`${graph}/me/messages/om1`)) {
    return reply({
      isDraft: false,
      subject: "Refund",
      from: {
        emailAddress: {
          name: "Omar",
          address: `omar-${RUN_ID}@customer.example`,
        },
      },
      body: { content: "Where is my refund?" },
      internetMessageId: `<om1-${RUN_ID}@customer.example>`,
      internetMessageHeaders: [],
    });
  }
  if (url === `${graph}/subscriptions` && method === "POST") {
    return reply(
      {
        id: `sub-new-${RUN_ID}`,
        expirationDateTime: new Date(Date.now() + 5 * 86_400_000).toISOString(),
      },
      201,
    );
  }
  if (url.startsWith(`${graph}/subscriptions/`) && method === "DELETE") {
    return reply(undefined, 204);
  }
  throw new Error(`unexpected ${method} ${url}`);
};

const pendingTasks: Promise<void>[] = [];
const runtime: MailboxRuntime = {
  adapterFor: (client) => createMailboxAdapter(client, fakeFetch),
  mailClientFor: (provider, targets) =>
    createMailboxMailClient(provider, targets, fakeFetch),
  schedule: (task) => pendingTasks.push(task()),
  send: async (email) => {
    spy.sent.push(email as unknown as Record<string, unknown>);
  },
};

async function flush() {
  while (pendingTasks.length > 0) await Promise.all(pendingTasks.splice(0));
}

const testApp = new Hono<{ Variables: { locale: string } }>()
  .basePath("/api")
  .route(
    "/channels/email/mailbox",
    createMailboxOAuthRouter({
      ...runtime,
      gmailKeyResolver: async (kid) => (kid === "k1" ? jwk : null),
    }),
  )
  .onError(onError);

function post(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return Promise.resolve(
    testApp.request(`${ORIGIN}/api/channels/email/mailbox${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    }),
  );
}

function gmailPush(historyId: string, emailAddress = GMAIL_ADDRESS) {
  return {
    message: {
      data: Buffer.from(JSON.stringify({ emailAddress, historyId })).toString(
        "base64",
      ),
      messageId: "1",
    },
    subscription: "projects/baynun-test/subscriptions/gmail-push",
  };
}

let orgId: string;
let agentId: string;
let ownerId: string;
let gmailInboxId: string;
let gmailMailboxId: string;
let outlookInboxId: string;
let outlookMailboxId: string;

async function insertMailbox(input: {
  provider: "gmail" | "outlook";
  address: string;
  replyMode: "draft" | "auto";
  syncCursor?: string;
  pushSubscriptionId?: string;
}) {
  const [inbox] = await db
    .insert(emailChannel)
    .values({
      workspaceId: orgId,
      agentId,
      address: input.address,
      inboundTokenHash: `push-${RUN_ID}-${input.provider}`,
      replyMode: input.replyMode,
    })
    .returning();
  const id = `mbx-${input.provider}-${RUN_ID}`;
  await db.insert(emailMailbox).values({
    id,
    workspaceId: orgId,
    emailChannelId: inbox!.id,
    provider: input.provider,
    accountEmail: input.address,
    accountId: input.provider === "gmail" ? input.address : `oid-${RUN_ID}`,
    tokensEncrypted: encryptMailboxTokens(orgId, id, {
      accessToken: `${input.provider}-access`,
      refreshToken: `${input.provider}-refresh`,
    }),
    accessTokenExpiresAt: new Date(Date.now() + 60 * 60_000),
    scope: "test",
    syncCursor: input.syncCursor ?? null,
    pushSubscriptionId: input.pushSubscriptionId ?? null,
    pushClientStateHash: input.pushSubscriptionId
      ? hashGraphClientState(CLIENT_STATE)
      : null,
    pushExpiresAt: new Date(Date.now() + 5 * 86_400_000),
  });
  return { inboxId: inbox!.id, mailboxId: id };
}

async function inboxMessages(inboxId: string) {
  const conversations = await db
    .select({ id: conversation.id })
    .from(conversation)
    .where(
      and(
        eq(conversation.workspaceId, orgId),
        eq(conversation.channel, "email"),
      ),
    );
  if (conversations.length === 0) return [];
  const rows = await db
    .select()
    .from(message)
    .where(
      inArray(
        message.conversationId,
        conversations.map((c) => c.id),
      ),
    );
  return rows.filter((row) => {
    const meta = row.metadata as { email?: { channelId?: string } } | null;
    return meta?.email?.channelId === inboxId || row.senderType === "agent";
  });
}

describe("Issue #523: mailbox push ingest", () => {
  beforeAll(async () => {
    const signUp = await auth.api.signUpEmail({
      body: {
        email: `mbx-push-${RUN_ID}@example.com`,
        password: "TestPassword123!",
        name: "owner",
      },
    });
    ownerId = signUp.user.id;
    userIds.push(ownerId);
    const [org] = await db
      .insert(organization)
      .values({
        id: `org-push-${RUN_ID}`,
        name: `push-${RUN_ID}`,
        slug: `mbx-push-${RUN_ID}`,
        createdAt: new Date(),
      })
      .returning();
    orgId = org!.id;
    orgIds.push(orgId);
    const [created] = await db
      .insert(agent)
      .values({
        workspaceId: orgId,
        name: "A",
        slug: "mbx-push",
        status: "active",
      })
      .returning();
    agentId = created!.id;
    // `auto` on purpose: until replies go out through the mailbox, a pushed
    // email is only ever answered as a draft.
    ({ inboxId: gmailInboxId, mailboxId: gmailMailboxId } = await insertMailbox(
      {
        provider: "gmail",
        address: GMAIL_ADDRESS,
        replyMode: "auto",
        syncCursor: "100",
      },
    ));
    ({ inboxId: outlookInboxId, mailboxId: outlookMailboxId } =
      await insertMailbox({
        provider: "outlook",
        address: OUTLOOK_ADDRESS,
        replyMode: "draft",
        pushSubscriptionId: `sub-${RUN_ID}`,
      }));
    setMailboxOAuthEnabledForTest(true);
    // Replies the email service sends go through these fixtures too.
    setMailboxRuntimeForTest(runtime);
    setMailboxOAuthConfigForTest({
      baseUrl: ORIGIN,
      stateSecret: `state-${RUN_ID}-0123456789abcdef`,
      clients: CLIENTS,
      push: {
        gmail: {
          audience: AUDIENCE,
          serviceAccountEmail: PUSH_ACCOUNT,
          topic: "projects/baynun-test/topics/gmail-push",
        },
        outlookNotificationUrl: `${ORIGIN}/api/channels/email/mailbox/push/outlook`,
      },
    });
  }, 60_000);

  beforeEach(() => {
    fixtures.requests.length = 0;
    fixtures.refreshFails = false;
    fixtures.watchFails = false;
    fixtures.gmailHistory = [{ id: "125", messages: ["gm1"] }];
    fixtures.gmailMessages = {};
    fixtures.sent = [];
    fixtures.sendFails = null;
    spy.sent.length = 0;
  });

  afterEach(async () => {
    setMailboxOAuthEnabledForTest(true);
    await flush();
  });

  afterAll(async () => {
    setMailboxOAuthEnabledForTest(null);
    setMailboxOAuthConfigForTest(undefined);
    setMailboxRuntimeForTest(null);
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  it("acks pushes without reading anything while the flag is off", async () => {
    // A watch still live when the flag went off must not be redelivered
    // for days: acked, dropped, nothing read.
    setMailboxOAuthEnabledForTest(false);
    expect(
      (
        await post("/push/gmail", gmailPush("130"), {
          authorization: `Bearer ${pubsubToken()}`,
        })
      ).status,
    ).toBe(204);
    expect(
      (
        await post("/push/outlook", {
          value: [
            {
              subscriptionId: `sub-${RUN_ID}`,
              clientState: CLIENT_STATE,
              changeType: "created",
              resourceData: { id: "om1" },
            },
          ],
        })
      ).status,
    ).toBe(202);
    await flush();
    expect(fixtures.requests).toEqual([]);
  });

  it("refuses a Gmail push that Pub/Sub did not sign for us", async () => {
    for (const authorization of [
      undefined,
      `Bearer ${pubsubToken({ aud: "https://evil.example" })}`,
      `Bearer ${pubsubToken({ email: "attacker@evil.example" })}`,
    ]) {
      const res = await post(
        "/push/gmail",
        gmailPush("130"),
        authorization ? { authorization } : {},
      );
      expect(res.status).toBe(401);
    }
    await flush();
    expect(fixtures.requests).toEqual([]);
  });

  it("stores new Gmail mail and, in an auto inbox, replies from the mailbox", async () => {
    const res = await post("/push/gmail", gmailPush("130"), {
      authorization: `Bearer ${pubsubToken()}`,
    });
    expect(res.status).toBe(204);
    await flush();

    const rows = await inboxMessages(gmailInboxId);
    const inbound = rows.find((r) => r.senderType === "visitor");
    expect(inbound?.content).toBe("When do you open?");
    const answer = rows.find(
      (r) =>
        r.senderType === "agent" &&
        r.conversationId === inbound?.conversationId,
    );
    expect(answer?.content).toBe(AI_TEXT);
    expect(answer?.metadata).toMatchObject({ email: { state: "sent" } });
    // Sent as the Gmail mailbox, threaded on the customer's message; the
    // platform's own transport is not used.
    expect(spy.sent).toEqual([]);
    expect(fixtures.sent).toHaveLength(1);
    const mime = fixtures.sent[0]?.mime ?? "";
    expect(fixtures.sent[0]?.provider).toBe("gmail");
    // Filed in the owner's Gmail thread too.
    expect(fixtures.sent[0]?.threadId).toBe(`thread-${RUN_ID}`);
    expect(mimeHeader(mime, "From")).toBe(GMAIL_ADDRESS);
    expect(mimeHeader(mime, "To")).toBe(`sara-${RUN_ID}@customer.example`);
    expect(mimeHeader(mime, "In-Reply-To")).toBe(
      `<gm1-${RUN_ID}@customer.example>`,
    );
    expect(mimeHeader(mime, "References")).toBe(
      `<gm1-${RUN_ID}@customer.example>`,
    );
    const sentMeta = (
      answer?.metadata as { email?: { messageId?: string } } | undefined
    )?.email;
    expect(mimeHeader(mime, "Message-ID")).toBe(sentMeta?.messageId);
    expect(decodeEncodedWords(mimeHeader(mime, "Subject") ?? "")).toBe(
      "Re: Opening hours?",
    );

    const [row] = await db
      .select()
      .from(emailMailbox)
      .where(eq(emailMailbox.id, gmailMailboxId));
    expect(row?.syncCursor).toBe("130");

    // A redelivered push for the same history stores nothing twice.
    await post("/push/gmail", gmailPush("130"), {
      authorization: `Bearer ${pubsubToken()}`,
    });
    await flush();
    expect(
      (await inboxMessages(gmailInboxId)).filter(
        (r) => r.senderType === "visitor",
      ),
    ).toHaveLength(1);
  });

  it("acknowledges a push for a mailbox nobody connected, fetching nothing", async () => {
    const res = await post(
      "/push/gmail",
      gmailPush("130", `nobody-${RUN_ID}@shop.example`),
      { authorization: `Bearer ${pubsubToken()}` },
    );
    expect(res.status).toBe(204);
    await flush();
    expect(fixtures.requests).toEqual([]);
  });

  it("echoes Graph's validation handshake as plain text", async () => {
    const res = await testApp.request(
      `${ORIGIN}/api/channels/email/mailbox/push/outlook?validationToken=${encodeURIComponent("Validation: abc-123")}`,
      { method: "POST" },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/plain");
    expect(await res.text()).toBe("Validation: abc-123");
  });

  it("is exempt from CSRF in the app: providers post without an Origin", async () => {
    const res = await appRouter.request(
      `${ORIGIN}/api/channels/email/mailbox/push/outlook?validationToken=ok-1`,
      { method: "POST", headers: { "content-type": "text/plain" } },
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok-1");
  });

  it("refuses a Graph notification with the wrong clientState", async () => {
    const res = await post("/push/outlook", {
      value: [
        {
          subscriptionId: `sub-${RUN_ID}`,
          clientState: "guessed",
          changeType: "created",
          resource: "Users/x/Messages/om1",
          resourceData: { id: "om1" },
        },
      ],
    });
    expect(res.status).toBe(401);
    await flush();
    expect(fixtures.requests).toEqual([]);
  });

  it("stores new Outlook mail named by a verified notification", async () => {
    const res = await post("/push/outlook", {
      value: [
        {
          subscriptionId: `sub-${RUN_ID}`,
          clientState: CLIENT_STATE,
          changeType: "created",
          resource: "Users/x/Messages/om1",
          resourceData: { id: "om1" },
        },
      ],
    });
    expect(res.status).toBe(202);
    await flush();
    const inbound = (await inboxMessages(outlookInboxId)).find(
      (r) =>
        r.senderType === "visitor" &&
        (r.metadata as { email?: { channelId?: string } }).email?.channelId ===
          outlookInboxId,
    );
    expect(inbound?.content).toBe("Where is my refund?");
  });

  it("skips a message that is gone, and holds the cursor on a transient failure", async () => {
    await db
      .update(emailMailbox)
      .set({ syncCursor: "130" })
      .where(eq(emailMailbox.id, gmailMailboxId));
    // gone (404) is skipped; ok is stored; flaky (503) stops the sync there.
    fixtures.gmailHistory = [
      { id: "131", messages: ["gone"] },
      { id: "132", messages: ["ok"] },
      { id: "133", messages: ["flaky"] },
      { id: "134", messages: ["later"] },
    ];
    fixtures.gmailMessages = {
      gone: { status: 404 },
      ok: { text: "Second question" },
      flaky: { status: 503 },
      later: { text: "Third question" },
    };
    await post("/push/gmail", gmailPush("140"), {
      authorization: `Bearer ${pubsubToken()}`,
    });
    await flush();
    const texts = (await inboxMessages(gmailInboxId))
      .filter((r) => r.senderType === "visitor")
      .map((r) => r.content);
    expect(texts).toContain("Second question");
    expect(texts).not.toContain("Third question");
    const [row] = await db
      .select()
      .from(emailMailbox)
      .where(eq(emailMailbox.id, gmailMailboxId));
    // Resumes at the record before the failed one: "flaky" is retried.
    expect(row?.syncCursor).toBe("132");
  });

  it("runs one sync per mailbox at a time: concurrent pushes store once", async () => {
    await db
      .update(emailMailbox)
      .set({ syncCursor: "200" })
      .where(eq(emailMailbox.id, gmailMailboxId));
    fixtures.gmailHistory = [{ id: "201", messages: ["race"] }];
    fixtures.gmailMessages = { race: { text: "Racing question" } };
    const results = await Promise.all([
      syncMailbox(gmailMailboxId, runtime),
      syncMailbox(gmailMailboxId, runtime),
      syncMailbox(gmailMailboxId, runtime),
    ]);
    await flush();
    const stored = (await inboxMessages(gmailInboxId)).filter(
      (r) => r.content === "Racing question",
    );
    expect(stored).toHaveLength(1);
    expect(results.reduce((a, b) => a + b, 0)).toBe(1);
  });

  it("holds the cursor when the token expires mid-sync (401), so nothing is lost", async () => {
    await db
      .update(emailMailbox)
      .set({ syncCursor: "110" })
      .where(eq(emailMailbox.id, gmailMailboxId));
    fixtures.gmailHistory = [
      { id: "111", messages: ["before401"] },
      { id: "112", messages: ["expired"] },
      { id: "113", messages: ["after401"] },
    ];
    fixtures.gmailMessages = {
      before401: { text: "Before the expiry" },
      expired: { status: 401 },
      after401: { text: "After the expiry" },
    };
    await syncMailbox(gmailMailboxId, runtime);
    await flush();
    const texts = (await inboxMessages(gmailInboxId)).map((r) => r.content);
    expect(texts).toContain("Before the expiry");
    expect(texts).not.toContain("After the expiry");
    const [row] = await db
      .select()
      .from(emailMailbox)
      .where(eq(emailMailbox.id, gmailMailboxId));
    // Resumes at the record before the 401: "expired" is fetched again.
    expect(row?.syncCursor).toBe("111");
  });

  it("catches up in the worker pass on mail a failed sync left behind", async () => {
    // A sync stopped on a transient error: the push was acked, and no more
    // mail arrives for this mailbox. The maintenance pass picks it up.
    await db
      .update(emailMailbox)
      .set({ syncCursor: "120" })
      .where(eq(emailMailbox.id, gmailMailboxId));
    fixtures.gmailHistory = [{ id: "121", messages: ["leftover"] }];
    fixtures.gmailMessages = { leftover: { status: 503 } };
    await syncMailbox(gmailMailboxId, runtime);
    await flush();
    fixtures.gmailMessages = { leftover: { text: "Left behind" } };
    const result = await runMailboxMaintenance({ workspaceId: orgId }, runtime);
    await flush();
    expect(result.synced).toBeGreaterThanOrEqual(1);
    const texts = (await inboxMessages(gmailInboxId)).map((r) => r.content);
    expect(texts).toContain("Left behind");
  });

  it("stops between emails when the worker stops, and the next pass answers the rest once (#1142)", async () => {
    fixtures.gmailHistory = [
      { id: "123", messages: ["stop-a"] },
      { id: "124", messages: ["stop-b"] },
    ];
    fixtures.gmailMessages = {
      "stop-a": { text: "First before the stop" },
      "stop-b": { text: "Second after the stop" },
    };
    const passOnGmail = async (signal?: AbortSignal, onReply?: () => void) => {
      await db
        .update(emailMailbox)
        .set({ updatedAt: new Date(0) })
        .where(eq(emailMailbox.id, gmailMailboxId));
      await runMailboxMaintenance(
        { workspaceId: orgId, batchSize: 1 },
        {
          ...runtime,
          signal,
          schedule: (task) => {
            onReply?.();
            pendingTasks.push(task());
          },
        },
      );
      await flush();
    };
    const answered = () =>
      fixtures.sent.map(({ mime }) => mimeHeader(mime, "In-Reply-To"));
    await db
      .update(emailMailbox)
      .set({ syncCursor: "122" })
      .where(eq(emailMailbox.id, gmailMailboxId));

    // The worker is told to stop while the first reply is being written.
    const stop = new AbortController();
    await passOnGmail(stop.signal, () => stop.abort());
    expect(answered()).toEqual([`<stop-a-${RUN_ID}@customer.example>`]);
    const [held] = await db
      .select({ syncCursor: emailMailbox.syncCursor })
      .from(emailMailbox)
      .where(eq(emailMailbox.id, gmailMailboxId));
    expect(held?.syncCursor).toBe("123");

    // Gmail lists the first email again: it is not answered twice.
    await passOnGmail();
    await passOnGmail();
    expect(answered()).toEqual([
      `<stop-a-${RUN_ID}@customer.example>`,
      `<stop-b-${RUN_ID}@customer.example>`,
    ]);
  });

  it("still catches up a mailbox whose push renewal keeps failing", async () => {
    // Batch of one: the Gmail mailbox (renewal refused, mail waiting) was
    // attempted longest ago. Renewal must not push it out of the catch-up
    // batch by touching it first.
    await db
      .update(emailMailbox)
      .set({
        syncCursor: "140",
        pushExpiresAt: new Date(Date.now() + 60_000),
        updatedAt: new Date(Date.now() - 60 * 60_000),
      })
      .where(eq(emailMailbox.id, gmailMailboxId));
    await db
      .update(emailMailbox)
      .set({ updatedAt: new Date(Date.now() - 30 * 60_000) })
      .where(eq(emailMailbox.id, outlookMailboxId));
    fixtures.watchFails = true;
    fixtures.gmailHistory = [{ id: "141", messages: ["polled"] }];
    fixtures.gmailMessages = { polled: { text: "Found by polling" } };
    const result = await runMailboxMaintenance(
      { workspaceId: orgId, batchSize: 1 },
      runtime,
    );
    await flush();
    expect(result.failed).toBe(1);
    const texts = (await inboxMessages(gmailInboxId)).map((r) => r.content);
    expect(texts).toContain("Found by polling");
  });

  it("acks an authentic notification for a disabled mailbox (no Graph retries)", async () => {
    await db
      .update(emailMailbox)
      .set({ status: "disabled" })
      .where(eq(emailMailbox.id, outlookMailboxId));
    const res = await post("/push/outlook", {
      value: [
        {
          subscriptionId: `sub-${RUN_ID}`,
          clientState: CLIENT_STATE,
          changeType: "created",
          resourceData: { id: "om1" },
        },
      ],
    });
    expect(res.status).toBe(202);
    await flush();
    expect(fixtures.requests).toEqual([]);
    await db
      .update(emailMailbox)
      .set({ status: "connected" })
      .where(eq(emailMailbox.id, outlookMailboxId));
  });

  it("disables a mailbox whose owner revoked access", async () => {
    await db
      .update(emailMailbox)
      .set({ accessTokenExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(emailMailbox.id, gmailMailboxId));
    fixtures.refreshFails = true;
    await post("/push/gmail", gmailPush("140"), {
      authorization: `Bearer ${pubsubToken()}`,
    });
    await flush();
    const [row] = await db
      .select()
      .from(emailMailbox)
      .where(eq(emailMailbox.id, gmailMailboxId));
    expect(row).toMatchObject({
      status: "disabled",
      disabledReason: "token_revoked",
    });
    // Restore for the next tests.
    await db
      .update(emailMailbox)
      .set({
        status: "connected",
        disabledReason: null,
        accessTokenExpiresAt: new Date(Date.now() + 60 * 60_000),
      })
      .where(eq(emailMailbox.id, gmailMailboxId));
  });

  it("renews push that is about to expire, storing Graph's new secret hashed", async () => {
    await db
      .update(emailMailbox)
      .set({ pushExpiresAt: new Date(Date.now() + 60_000) })
      .where(inArray(emailMailbox.id, [gmailMailboxId, outlookMailboxId]));
    // The Graph subscription was lost: renewal makes a new one.
    await db
      .update(emailMailbox)
      .set({ pushSubscriptionId: null })
      .where(eq(emailMailbox.id, outlookMailboxId));

    const [before] = await db
      .select({ syncCursor: emailMailbox.syncCursor })
      .from(emailMailbox)
      .where(eq(emailMailbox.id, gmailMailboxId));
    fixtures.gmailHistory = [];
    const result = await runMailboxMaintenance({ workspaceId: orgId }, runtime);
    expect(result).toMatchObject({ renewed: 2, failed: 0 });

    const rows = await db
      .select()
      .from(emailMailbox)
      .where(inArray(emailMailbox.id, [gmailMailboxId, outlookMailboxId]));
    const gmail = rows.find((r) => r.provider === "gmail");
    const outlook = rows.find((r) => r.provider === "outlook");
    expect(gmail?.pushExpiresAt?.getTime()).toBeGreaterThan(
      Date.now() + 86_400_000,
    );
    // An existing cursor is kept: no mail between the two is skipped.
    // (The catch-up sync found nothing new, so it moved to Gmail's id.)
    expect(BigInt(gmail?.syncCursor ?? "0")).toBeGreaterThanOrEqual(
      BigInt(before?.syncCursor ?? "0"),
    );
    expect(gmail?.syncCursor).not.toBe("500");
    expect(outlook?.pushSubscriptionId).toBe(`sub-new-${RUN_ID}`);
    expect(outlook?.pushClientStateHash).toMatch(/^[0-9a-f]{64}$/);
    expect(outlook?.pushClientStateHash).not.toBe(
      hashGraphClientState(CLIENT_STATE),
    );
  });

  it("sends an approved Outlook draft from the mailbox, threaded", async () => {
    const draft = (await inboxMessages(outlookInboxId)).find(
      (r) =>
        r.senderType === "agent" &&
        (r.metadata as { email?: { channelId?: string; state?: string } }).email
          ?.channelId === outlookInboxId,
    );
    expect(draft?.metadata).toMatchObject({ email: { state: "draft" } });
    const sent = await sendEmailReply(
      { workspaceId: orgId, messageId: draft!.id, approvedBy: ownerId },
      { send: runtime.send },
    );
    expect(spy.sent).toEqual([]);
    const mime =
      fixtures.sent.find((s) => s.provider === "outlook")?.mime ?? "";
    expect(mimeHeader(mime, "From")).toBe(OUTLOOK_ADDRESS);
    expect(mimeHeader(mime, "In-Reply-To")).toBe(
      `<om1-${RUN_ID}@customer.example>`,
    );
    expect(mimeHeader(mime, "Message-ID")).toBe(sent.emailMessageId);
  });

  it("keeps the draft when the mailbox refuses to send", async () => {
    fixtures.gmailHistory = [{ id: "300", messages: ["failsend"] }];
    fixtures.gmailMessages = { failsend: { text: "Will this fail?" } };
    await db
      .update(emailMailbox)
      .set({ syncCursor: "299" })
      .where(eq(emailMailbox.id, gmailMailboxId));
    await db
      .update(emailChannel)
      .set({ replyMode: "draft" })
      .where(eq(emailChannel.id, gmailInboxId));
    await post("/push/gmail", gmailPush("300"), {
      authorization: `Bearer ${pubsubToken()}`,
    });
    await flush();
    const inbound = (await inboxMessages(gmailInboxId)).find(
      (r) => r.content === "Will this fail?",
    );
    const draft = (await inboxMessages(gmailInboxId)).find(
      (r) =>
        r.senderType === "agent" &&
        r.conversationId === inbound?.conversationId &&
        (r.metadata as { email?: { state?: string } }).email?.state === "draft",
    );
    expect(draft).toBeDefined();
    fixtures.sendFails = 403;
    await expect(
      sendEmailReply(
        { workspaceId: orgId, messageId: draft!.id, approvedBy: ownerId },
        { send: runtime.send },
      ),
    ).rejects.toMatchObject({ status: 502 });
    const [after] = await db
      .select()
      .from(message)
      .where(eq(message.id, draft!.id));
    expect(after?.metadata).toMatchObject({
      email: { state: "draft", lastError: "MailboxProviderError" },
    });
    // Never falls back to the platform transport.
    expect(spy.sent).toEqual([]);
  });

  it("says the email may have been sent when the mailbox breaks mid-send (#1093)", async () => {
    const [inbound] = await db
      .select({ conversationId: message.conversationId })
      .from(message)
      .where(eq(message.content, "Will this fail?"))
      .limit(1);
    const [draft] = await db
      .insert(message)
      .values({
        conversationId: inbound!.conversationId,
        senderType: "agent",
        content: "Maybe",
        deliveryStatus: "pending",
        metadata: {
          email: {
            state: "draft",
            channelId: gmailInboxId,
            to: `sara-${RUN_ID}@customer.example`,
            subject: "Re: Opening hours?",
            inReplyTo: null,
            references: [],
          },
        },
      })
      .returning({ id: message.id });
    fixtures.sendFails = 503;
    await expect(
      sendEmailReply(
        { workspaceId: orgId, messageId: draft!.id, approvedBy: ownerId },
        { send: runtime.send },
      ),
    ).rejects.toMatchObject({
      status: 502,
      code: "email.delivery_unconfirmed",
    });
    const [after] = await db
      .select()
      .from(message)
      .where(eq(message.id, draft!.id));
    expect(after).toMatchObject({
      deliveryStatus: "failed",
      metadata: { deliveryError: { code: "delivery_unconfirmed" } },
    });
    // Never falls back to the platform transport.
    expect(spy.sent).toEqual([]);
    await db.delete(message).where(eq(message.id, draft!.id));
  });

  it("refuses to send while the feature is off, never through the platform", async () => {
    const [draft] = await db
      .select()
      .from(message)
      .where(
        and(
          eq(message.senderType, "agent"),
          sql`${message.metadata} -> 'email' ->> 'channelId' = ${gmailInboxId}`,
          sql`${message.metadata} -> 'email' ->> 'state' = 'draft'`,
        ),
      )
      .limit(1);
    expect(draft).toBeDefined();
    setMailboxOAuthEnabledForTest(false);
    await expect(
      sendEmailReply(
        { workspaceId: orgId, messageId: draft!.id, approvedBy: ownerId },
        { send: runtime.send },
      ),
    ).rejects.toMatchObject({ status: 502 });
    expect(spy.sent).toEqual([]);
    expect(fixtures.sent).toEqual([]);
  });

  it("holds the mailbox lock through a sync longer than the idle timeout", async () => {
    // The lock's transaction is idle while the work runs on other
    // connections; Postgres ends idle transactions (60 s in production,
    // 1 s here), and the lock with it, unless the heartbeat keeps it busy.
    let isLockedMeanwhile: boolean | null = null;
    const result = await withMailboxLock(
      `lock-${RUN_ID}`,
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 2500));
        const second = await withMailboxLock(
          `lock-${RUN_ID}`,
          async () => true,
        );
        isLockedMeanwhile = second === null;
        return "done";
      },
      { heartbeatMs: 200, idleTimeoutMs: 1000 },
    );
    expect(result).toBe("done");
    expect(isLockedMeanwhile).toBe(true);
  }, 15_000);

  it("never lets mailbox locks exhaust the connection pool", async () => {
    // More concurrent syncs than the pool has connections (10), each
    // querying through the pool while it holds its lock: without a bound
    // on lock holders, every connection holds a lock and waits forever.
    let active = 0;
    let peak = 0;
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        withMailboxLock(`pool-${RUN_ID}-${i}`, async () => {
          active += 1;
          peak = Math.max(peak, active);
          await db.select({ id: emailMailbox.id }).from(emailMailbox).limit(1);
          await new Promise((resolve) => setTimeout(resolve, 50));
          active -= 1;
          return i;
        }),
      ),
    );
    expect(results).toEqual(Array.from({ length: 12 }, (_, i) => i));
    expect(peak).toBeLessThanOrEqual(2);
  }, 20_000);

  it("gets past a Gmail history record holding more messages than the cap", async () => {
    await db
      .update(emailMailbox)
      .set({ syncCursor: "100" })
      .where(eq(emailMailbox.id, gmailMailboxId));
    const ids = Array.from({ length: 55 }, (_, i) => `bulk${i}`);
    // One record, below the fixture's history id (130).
    fixtures.gmailHistory = [{ id: "101", messages: ids }];
    fixtures.gmailMessages = Object.fromEntries(
      ids.map((id) => [id, { text: `Bulk question ${id}` }]),
    );
    await syncMailbox(gmailMailboxId, runtime);
    await flush();
    const stored = (await inboxMessages(gmailInboxId)).filter((r) =>
      r.content.startsWith("Bulk question"),
    );
    expect(stored).toHaveLength(55);
    const [row] = await db
      .select()
      .from(emailMailbox)
      .where(eq(emailMailbox.id, gmailMailboxId));
    expect(row?.syncCursor).toBe("130");
  }, 60_000);

  it("stops push and revokes Google's grant on disconnect", async () => {
    expect(
      await disconnectMailbox(
        orgId,
        gmailMailboxId,
        { userId: ownerId },
        runtime,
      ),
    ).toBe(true);
    expect(fixtures.requests).toEqual(
      expect.arrayContaining([
        "POST https://gmail.googleapis.com/gmail/v1/users/me/stop",
        "POST https://oauth2.googleapis.com/revoke",
      ]),
    );
    expect(
      await db
        .select()
        .from(emailMailbox)
        .where(eq(emailMailbox.id, gmailMailboxId)),
    ).toEqual([]);
    // The inbox is paused, so its drafts never leave from another address.
    const [inbox] = await db
      .select({ status: emailChannel.status })
      .from(emailChannel)
      .where(eq(emailChannel.id, gmailInboxId));
    expect(inbox?.status).toBe("disabled");
    const [draft] = await db
      .select()
      .from(message)
      .where(
        and(
          sql`${message.metadata} -> 'email' ->> 'channelId' = ${gmailInboxId}`,
          sql`${message.metadata} -> 'email' ->> 'state' = 'draft'`,
        ),
      )
      .limit(1);
    await expect(
      sendEmailReply(
        { workspaceId: orgId, messageId: draft!.id, approvedBy: ownerId },
        { send: runtime.send },
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(spy.sent).toEqual([]);

    fixtures.requests.length = 0;
    expect(
      await disconnectMailbox(
        orgId,
        outlookMailboxId,
        { userId: ownerId },
        runtime,
      ),
    ).toBe(true);
    expect(fixtures.requests).toContain(
      `DELETE https://graph.microsoft.com/v1.0/subscriptions/sub-new-${RUN_ID}`,
    );
  });

  it("never falls back to the platform when a disconnect races a send", async () => {
    // A fresh mailbox-backed inbox with one draft, in an existing thread.
    const address = `race-${RUN_ID}@shop.example`;
    const [inbox] = await db
      .insert(emailChannel)
      .values({
        workspaceId: orgId,
        agentId,
        address,
        inboundTokenHash: `push-${RUN_ID}-race`,
        replyMode: "draft",
      })
      .returning();
    const mailboxId = `mbx-race-${RUN_ID}`;
    await db.insert(emailMailbox).values({
      id: mailboxId,
      workspaceId: orgId,
      emailChannelId: inbox!.id,
      provider: "gmail",
      accountEmail: address,
      accountId: address,
      tokensEncrypted: encryptMailboxTokens(orgId, mailboxId, {
        accessToken: "race-access",
        refreshToken: "race-refresh",
      }),
      accessTokenExpiresAt: new Date(Date.now() + 60 * 60_000),
      scope: "test",
    });
    const [thread] = await db
      .select({ conversationId: message.conversationId })
      .from(message)
      .where(
        sql`${message.metadata} -> 'email' ->> 'channelId' = ${gmailInboxId}`,
      )
      .limit(1);
    const [draft] = await db
      .insert(message)
      .values({
        conversationId: thread!.conversationId,
        senderType: "agent",
        content: "Racing reply",
        deliveryStatus: "pending",
        metadata: {
          email: {
            state: "draft",
            channelId: inbox!.id,
            to: `sara-${RUN_ID}@customer.example`,
            subject: "Re: Race",
            inReplyTo: `<race-${RUN_ID}@customer.example>`,
            references: [`<race-${RUN_ID}@customer.example>`],
          },
        },
      })
      .returning();

    // A disconnect in flight: it holds the inbox, then removes the mailbox
    // and pauses the inbox once the send has started.
    const { promise: gate, resolve: release } = deferred();
    const { promise: held, resolve: isHeld } = deferred();
    const disconnect = db.transaction(async (tx) => {
      await tx
        .select({ id: emailChannel.id })
        .from(emailChannel)
        .where(eq(emailChannel.id, inbox!.id))
        .for("update");
      isHeld();
      await gate;
      await tx.delete(emailMailbox).where(eq(emailMailbox.id, mailboxId));
      await tx
        .update(emailChannel)
        .set({ status: "disabled" })
        .where(eq(emailChannel.id, inbox!.id));
    });
    await held;
    const sending = sendEmailReply(
      { workspaceId: orgId, messageId: draft!.id },
      { send: runtime.send },
    ).then(
      () => "sent",
      (error: { status?: number }) => error.status,
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await disconnect;
    // The send waited for the disconnect, then saw the inbox paused.
    expect(await sending).toBe(409);
    expect(spy.sent).toEqual([]);
    expect(fixtures.sent).toEqual([]);
  }, 20_000);
});
