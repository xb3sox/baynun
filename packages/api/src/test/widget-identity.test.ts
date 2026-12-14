/**
 * Issue #514: identity verification for logged-in website users. The site
 * signs its user id with the workspace's secret (HMAC-SHA256, hex); the
 * widget sends id + signature. A valid signature links the conversation to
 * the workspace's contact for that user; a missing or bad one is anonymous.
 * Chat turns run the real gateway against a mock model.
 */
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  allowedDomain,
  contact,
  contactMemory,
  conversation,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { setContactMemoryEnabledForTest } from "../modules/contacts/memory";
import {
  linkVerifiedIdentity,
  signWidgetIdentity,
  verifyWidgetIdentitySignature,
} from "../modules/widget/identity";
import { issueVisitorToken } from "../modules/widget/visitor-token";

/** The prompts the mock model was sent, for the memory check (#603). */
const modelPrompts = vi.hoisted(() => [] as string[]);

vi.mock("../modules/chat/model-gateway", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/chat/model-gateway")>();
  return {
    ...actual,
    createDefaultModelGateway: () =>
      actual.createVercelModelGateway(
        () =>
          new MockLanguageModelV4({
            doStream: async ({ prompt }) => {
              modelPrompts.push(JSON.stringify(prompt));
              return {
                stream: simulateReadableStream({
                  chunks: [
                    { type: "text-start" as const, id: "t1" },
                    { type: "text-delta" as const, id: "t1", delta: "Hello." },
                    { type: "text-end" as const, id: "t1" },
                    {
                      type: "finish" as const,
                      finishReason: {
                        unified: "stop" as const,
                        raw: undefined,
                      },
                      usage: {
                        inputTokens: {
                          total: 10,
                          noCache: 10,
                          cacheRead: undefined,
                          cacheWrite: undefined,
                        },
                        outputTokens: {
                          total: 5,
                          text: 5,
                          reasoning: undefined,
                        },
                      },
                    },
                  ],
                }),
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
          chunkId: "chunk-fake",
          score: 0.99,
          denseScore: 0.99,
          content: "We are open from nine to five.",
          sourceId: "src-fake",
        },
      ],
      maxDenseScore: 0.99,
      retrievalMs: 1,
    }),
  };
});

const ORIGIN = "http://localhost:3000";
const SITE = "https://shop.identity-example.com";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const orgIds: string[] = [];
const userIds: string[] = [];

const secretSchema = z.object({ secret: z.string().min(32) });

interface Workspace {
  id: string;
  agentId: string;
}

describe("widget identity signatures", () => {
  const secret = "s".repeat(48);

  it("verifies its own signature and nothing else", () => {
    const sig = signWidgetIdentity(secret, "user-42");
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyWidgetIdentitySignature(secret, "user-42", sig)).toBe(true);
    // Upper-case hex is the same signature.
    expect(
      verifyWidgetIdentitySignature(secret, "user-42", sig.toUpperCase()),
    ).toBe(true);
  });

  it("rejects a tampered id, signature or secret", () => {
    const sig = signWidgetIdentity(secret, "user-42");
    const flipped = `${sig.slice(0, -1)}${sig.endsWith("0") ? "1" : "0"}`;
    expect(verifyWidgetIdentitySignature(secret, "user-43", sig)).toBe(false);
    expect(verifyWidgetIdentitySignature(secret, "user-42", flipped)).toBe(
      false,
    );
    expect(verifyWidgetIdentitySignature("x".repeat(48), "user-42", sig)).toBe(
      false,
    );
    for (const bad of [
      "",
      "zz",
      sig.slice(2),
      `${sig}00`,
      `g${sig.slice(1)}`,
    ]) {
      expect(verifyWidgetIdentitySignature(secret, "user-42", bad)).toBe(false);
    }
  });
});

describe("widget identity over CORS", () => {
  it("lets customer sites send the identity headers", async () => {
    const res = await appRouter.request(
      `${ORIGIN}/api/widget/agent-x/conversations/c-1/messages`,
      {
        method: "OPTIONS",
        headers: {
          origin: SITE,
          "access-control-request-method": "GET",
          "access-control-request-headers":
            "x-visitor-token,x-widget-user-id,x-widget-user-signature",
        },
      },
    );
    const allowed = (res.headers.get("access-control-allow-headers") ?? "")
      .toLowerCase()
      .split(/\s*,\s*/);
    expect(allowed).toEqual(
      expect.arrayContaining([
        "x-visitor-token",
        "x-widget-user-id",
        "x-widget-user-signature",
      ]),
    );
  });
});

describe("identity verification through the widget routes", () => {
  let cookie = "";
  const ws: Workspace[] = [];

  const secretOf = async (workspaceId: string) => {
    const res = await appRouter.request(
      `${ORIGIN}/api/organizations/${workspaceId}/widget-identity`,
      { headers: { origin: ORIGIN, cookie } },
    );
    expect(res.status).toBe(200);
    return secretSchema.parse(await res.json()).secret;
  };

  const startTurn = (
    w: Workspace,
    body: Record<string, unknown>,
    token?: string,
  ) =>
    appRouter.request(`${ORIGIN}/api/widget/${w.agentId}/chat/stream`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: SITE,
        ...(token ? { "x-visitor-token": token } : {}),
      },
      body: JSON.stringify({
        channel: "widget",
        messages: [{ role: "user", content: "When are you open?" }],
        ...body,
      }),
    });

  /** One turn; the new conversation's linked contact (or null). */
  const turnContact = async (w: Workspace, body: Record<string, unknown>) => {
    const res = await startTurn(w, body);
    expect(res.status).toBe(200);
    await res.text();
    const conversationId = res.headers.get("x-conversation-id") ?? "";
    const [conv] = await db
      .select({ contactId: conversation.contactId })
      .from(conversation)
      .where(eq(conversation.id, conversationId));
    if (!conv?.contactId) return { conversationId, contact: null, res };
    const [linked] = await db
      .select()
      .from(contact)
      .where(eq(contact.id, conv.contactId));
    return { conversationId, contact: linked ?? null, res };
  };

  const createWorkspace = async (n: number): Promise<Workspace> => {
    const org = await auth.api.createOrganization({
      body: {
        name: `Identity Org ${n} ${RUN_ID}`,
        slug: `identity-${n}-${RUN_ID}`,
        userId: userIds[0] ?? "",
      },
    });
    if (!org) throw new Error("Failed to create test organization");
    orgIds.push(org.id);
    const res = await appRouter.request(
      `${ORIGIN}/api/organizations/${org.id}/agents`,
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN, cookie },
        body: JSON.stringify({
          name: "Identity Bot",
          slug: `identity-bot-${n}-${RUN_ID}`,
          systemPrompt: "Answer from verified sources only.",
        }),
      },
    );
    if (res.status !== 201) throw new Error(`agent create ${res.status}`);
    const agentId = z
      .object({ agent: z.object({ id: z.string() }) })
      .parse(await res.json()).agent.id;
    await db
      .update(agent)
      .set({ status: "active" })
      .where(eq(agent.id, agentId));
    await db
      .insert(allowedDomain)
      .values({ agentId, domain: new URL(SITE).host });
    return { id: org.id, agentId };
  };

  beforeAll(async () => {
    const email = `identity-${RUN_ID}@example.com`;
    const signUp = await auth.api.signUpEmail({
      body: { email, password: PASSWORD, name: "Identity Owner" },
    });
    userIds.push(signUp.user.id);
    await db
      .update(user)
      .set({ emailVerified: true })
      .where(eq(user.id, signUp.user.id));
    const signIn = await appRouter.request(`${ORIGIN}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    cookie = signIn.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    ws.push(await createWorkspace(1), await createWorkspace(2));
  }, 30_000);

  afterAll(async () => {
    if (orgIds.length > 0) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length > 0) {
      await db.delete(user).where(inArray(user.id, userIds));
    }
  }, 30_000);

  it("gives each workspace its own stable secret", async () => {
    const [a, b] = ws as [Workspace, Workspace];
    const secretA = await secretOf(a.id);
    expect(await secretOf(a.id)).toBe(secretA);
    expect(await secretOf(b.id)).not.toBe(secretA);
  });

  it("is refused without a session", async () => {
    const res = await appRouter.request(
      `${ORIGIN}/api/organizations/${ws[0]?.id}/widget-identity`,
      { headers: { origin: ORIGIN } },
    );
    expect(res.status).toBe(401);
  });

  it("links a valid identity to one contact per user, across conversations", async () => {
    const w = ws[0] as Workspace;
    const secret = await secretOf(w.id);
    const identity = {
      userId: "user-42",
      signature: signWidgetIdentity(secret, "user-42"),
    };
    const first = await turnContact(w, {
      visitorId: `vis_a${RUN_ID}`,
      identity,
    });
    expect(first.res.headers.get("x-identity-verified")).toBe("true");
    expect(first.contact).toMatchObject({
      workspaceId: w.id,
      externalId: "user-42",
    });

    // Another device, another conversation: the same contact.
    const second = await turnContact(w, {
      visitorId: `vis_b${RUN_ID}`,
      identity,
    });
    expect(second.contact?.id).toBe(first.contact?.id);

    // The inbox shows the verified identity.
    const detail = await appRouter.request(
      `${ORIGIN}/api/organizations/${w.id}/inbox/conversations/${first.conversationId}`,
      { headers: { origin: ORIGIN, cookie } },
    );
    expect(detail.status).toBe(200);
    const body = z
      .object({
        conversation: z.object({
          contact: z.object({ externalId: z.string().nullable() }).nullable(),
        }),
      })
      .parse(await detail.json());
    expect(body.conversation.contact?.externalId).toBe("user-42");
  });

  it("reads a returning verified user's memory on a new conversation's first turn (#603)", async () => {
    setContactMemoryEnabledForTest(true);
    try {
      const w = ws[0] as Workspace;
      const secret = await secretOf(w.id);
      const identity = {
        userId: "user-memory",
        signature: signWidgetIdentity(secret, "user-memory"),
      };
      const first = await turnContact(w, {
        visitorId: `vis_m1${RUN_ID}`,
        identity,
      });
      await db.insert(contactMemory).values({
        workspaceId: w.id,
        contactId: first.contact!.id,
        conversationId: first.conversationId,
        happened: `Asked about opening hours ${RUN_ID}`,
        why: "Planning a visit",
        nextStep: "Confirm Friday hours",
      });
      modelPrompts.length = 0;
      const second = await turnContact(w, {
        visitorId: `vis_m2${RUN_ID}`,
        identity,
      });
      expect(second.contact?.id).toBe(first.contact?.id);
      expect(modelPrompts.join("\n")).toContain(
        `Asked about opening hours ${RUN_ID}`,
      );
    } finally {
      setContactMemoryEnabledForTest(null);
    }
  });

  it("links a conversation that started anonymous on a later verified turn", async () => {
    const w = ws[0] as Workspace;
    const secret = await secretOf(w.id);
    const visitorId = `vis_late${RUN_ID}`;
    const anon = await turnContact(w, { visitorId });
    expect(anon.contact).toBeNull();

    const token = issueVisitorToken(
      {
        workspaceId: w.id,
        agentId: w.agentId,
        conversationId: anon.conversationId,
      },
      visitorId,
    );
    const next = await startTurn(
      w,
      {
        conversationId: anon.conversationId,
        identity: {
          userId: "user-late",
          signature: signWidgetIdentity(secret, "user-late"),
        },
      },
      token,
    );
    expect(next.status).toBe(200);
    await next.text();
    const [conv] = await db
      .select({ contactId: conversation.contactId })
      .from(conversation)
      .where(eq(conversation.id, anon.conversationId));
    const [linked] = await db
      .select({ externalId: contact.externalId })
      .from(contact)
      .where(eq(contact.id, conv?.contactId ?? ""));
    expect(linked?.externalId).toBe("user-late");
  });

  it("refuses another user's (or a logged-out) turn on a verified conversation", async () => {
    const w = ws[0] as Workspace;
    const secret = await secretOf(w.id);
    const visitorId = `vis_shared${RUN_ID}`;
    const first = await turnContact(w, {
      visitorId,
      identity: {
        userId: "user-x",
        signature: signWidgetIdentity(secret, "user-x"),
      },
    });
    expect(first.contact?.externalId).toBe("user-x");
    const token = issueVisitorToken(
      {
        workspaceId: w.id,
        agentId: w.agentId,
        conversationId: first.conversationId,
      },
      visitorId,
    );
    const asY = await startTurn(
      w,
      {
        conversationId: first.conversationId,
        identity: {
          userId: "user-y",
          signature: signWidgetIdentity(secret, "user-y"),
        },
      },
      token,
    );
    expect(asY.status).toBe(409);
    expect(z.object({ code: z.string() }).parse(await asY.json()).code).toBe(
      "widget.identity_mismatch",
    );

    const loggedOut = await startTurn(
      w,
      { conversationId: first.conversationId },
      token,
    );
    expect(loggedOut.status).toBe(409);
    await loggedOut.text();

    const sameUser = await startTurn(
      w,
      {
        conversationId: first.conversationId,
        identity: {
          userId: "user-x",
          signature: signWidgetIdentity(secret, "user-x"),
        },
      },
      token,
    );
    expect(sameUser.status).toBe(200);
    await sameUser.text();
  });

  it("guards history reads and concurrent binds of a verified conversation", async () => {
    const w = ws[0] as Workspace;
    const secret = await secretOf(w.id);
    const visitorId = `vis_hist${RUN_ID}`;
    const first = await turnContact(w, {
      visitorId,
      identity: {
        userId: "user-h",
        signature: signWidgetIdentity(secret, "user-h"),
      },
    });
    const token = issueVisitorToken(
      {
        workspaceId: w.id,
        agentId: w.agentId,
        conversationId: first.conversationId,
      },
      visitorId,
    );
    const read = (headers: Record<string, string>) =>
      appRouter.request(
        `${ORIGIN}/api/widget/${w.agentId}/conversations/${first.conversationId}/messages`,
        { headers: { origin: SITE, "x-visitor-token": token, ...headers } },
      );
    expect((await read({})).status).toBe(409);
    expect(
      (
        await read({
          "x-widget-user-id": "user-other",
          "x-widget-user-signature": signWidgetIdentity(secret, "user-other"),
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await read({
          "x-widget-user-id": "user-h",
          "x-widget-user-signature": signWidgetIdentity(secret, "user-h"),
        })
      ).status,
    ).toBe(200);

    // A bind racing past the route check is refused under the row lock.
    expect(
      await linkVerifiedIdentity({
        workspaceId: w.id,
        agentId: w.agentId,
        conversationId: first.conversationId,
        externalId: "user-other",
      }),
    ).toBe("conflict");
  });

  it("reads a percent-encoded Unicode user id from headers", async () => {
    const w = ws[0] as Workspace;
    const secret = await secretOf(w.id);
    const userId = "مستخدم-42";
    const visitorId = `vis_uni${RUN_ID}`;
    const headers = {
      "x-widget-user-id": encodeURIComponent(userId),
      "x-widget-user-signature": signWidgetIdentity(secret, userId),
    };
    const res = await appRouter.request(
      `${ORIGIN}/api/widget/${w.agentId}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: SITE,
          ...headers,
        },
        body: JSON.stringify({
          channel: "widget",
          visitorId,
          messages: [{ role: "user", content: "When are you open?" }],
        }),
      },
    );
    expect(res.status).toBe(200);
    await res.text();
    expect(res.headers.get("x-identity-verified")).toBe("true");
    const conversationId = res.headers.get("x-conversation-id") ?? "";
    const [conv] = await db
      .select({ externalId: contact.externalId })
      .from(conversation)
      .innerJoin(contact, eq(contact.id, conversation.contactId))
      .where(eq(conversation.id, conversationId));
    expect(conv?.externalId).toBe(userId);

    const token = issueVisitorToken(
      { workspaceId: w.id, agentId: w.agentId, conversationId },
      visitorId,
    );
    const read = await appRouter.request(
      `${ORIGIN}/api/widget/${w.agentId}/conversations/${conversationId}/messages`,
      { headers: { origin: SITE, "x-visitor-token": token, ...headers } },
    );
    expect(read.status).toBe(200);
  });

  it("keeps verified identities through contact merges", async () => {
    const w = ws[0] as Workspace;
    const merge = (targetId: string, sourceContactId: string) =>
      appRouter.request(
        `${ORIGIN}/api/organizations/${w.id}/contacts/${targetId}/merge`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: ORIGIN,
            cookie,
          },
          body: JSON.stringify({ sourceContactId }),
        },
      );
    const [anonTarget, verifiedSource, otherVerified] = await db
      .insert(contact)
      .values([
        { workspaceId: w.id, name: "Anon" },
        { workspaceId: w.id, externalId: `merge-a-${RUN_ID}` },
        { workspaceId: w.id, externalId: `merge-b-${RUN_ID}` },
      ])
      .returning();

    const moved = await merge(anonTarget?.id ?? "", verifiedSource?.id ?? "");
    expect(moved.status).toBe(200);
    const [kept] = await db
      .select({ externalId: contact.externalId })
      .from(contact)
      .where(eq(contact.id, anonTarget?.id ?? ""));
    expect(kept?.externalId).toBe(`merge-a-${RUN_ID}`);

    const refused = await merge(anonTarget?.id ?? "", otherVerified?.id ?? "");
    expect(refused.status).toBe(409);
  });

  it("verifies an anonymous contact in place, leaving no orphan", async () => {
    const w = ws[0] as Workspace;
    const secret = await secretOf(w.id);
    const visitorId = `vis_anon${RUN_ID}`;
    const anon = await turnContact(w, { visitorId });
    const [anonContact] = await db
      .insert(contact)
      .values({ workspaceId: w.id, name: "Sara", visitorId, channel: "widget" })
      .returning();
    await db
      .update(conversation)
      .set({ contactId: anonContact?.id })
      .where(eq(conversation.id, anon.conversationId));

    const token = issueVisitorToken(
      {
        workspaceId: w.id,
        agentId: w.agentId,
        conversationId: anon.conversationId,
      },
      visitorId,
    );
    const next = await startTurn(
      w,
      {
        conversationId: anon.conversationId,
        identity: {
          userId: "user-sara",
          signature: signWidgetIdentity(secret, "user-sara"),
        },
      },
      token,
    );
    expect(next.status).toBe(200);
    await next.text();
    const [promoted] = await db
      .select()
      .from(contact)
      .where(eq(contact.id, anonContact?.id ?? ""));
    expect(promoted).toMatchObject({ name: "Sara", externalId: "user-sara" });
  });

  it("treats a tampered or missing signature as anonymous", async () => {
    const w = ws[0] as Workspace;
    const secret = await secretOf(w.id);
    const tampered = await turnContact(w, {
      visitorId: `vis_t${RUN_ID}`,
      identity: {
        userId: "user-admin",
        signature: signWidgetIdentity(secret, "user-42"),
      },
    });
    expect(tampered.res.headers.get("x-identity-verified")).toBeNull();
    expect(tampered.contact).toBeNull();

    const missing = await turnContact(w, {
      visitorId: `vis_m${RUN_ID}`,
      identity: { userId: "user-42" },
    });
    expect(missing.contact).toBeNull();

    const malformed = await turnContact(w, {
      visitorId: `vis_x${RUN_ID}`,
      identity: "user-42",
    });
    expect(malformed.contact).toBeNull();
  });

  it("refuses the old secret's signatures once rotated", async () => {
    const w = ws[0] as Workspace;
    const oldSecret = await secretOf(w.id);
    const rotated = await appRouter.request(
      `${ORIGIN}/api/organizations/${w.id}/widget-identity/rotate`,
      { method: "POST", headers: { origin: ORIGIN, cookie } },
    );
    expect(rotated.status).toBe(200);
    const newSecret = secretSchema.parse(await rotated.json()).secret;
    expect(newSecret).not.toBe(oldSecret);
    expect(await secretOf(w.id)).toBe(newSecret);

    const old = await turnContact(w, {
      visitorId: `vis_o${RUN_ID}`,
      identity: {
        userId: "user-rot",
        signature: signWidgetIdentity(oldSecret, "user-rot"),
      },
    });
    expect(old.contact).toBeNull();

    const fresh = await turnContact(w, {
      visitorId: `vis_n${RUN_ID}`,
      identity: {
        userId: "user-rot",
        signature: signWidgetIdentity(newSecret, "user-rot"),
      },
    });
    expect(fresh.contact?.externalId).toBe("user-rot");
  });

  it("keeps identities inside their workspace", async () => {
    const [a, b] = ws as [Workspace, Workspace];
    const secretA = await secretOf(a.id);
    const secretB = await secretOf(b.id);

    // Workspace A's signature means nothing to workspace B.
    const crossed = await turnContact(b, {
      visitorId: `vis_c${RUN_ID}`,
      identity: {
        userId: "user-42",
        signature: signWidgetIdentity(secretA, "user-42"),
      },
    });
    expect(crossed.contact).toBeNull();

    // The same user id in B is B's own contact, never A's.
    const own = await turnContact(b, {
      visitorId: `vis_d${RUN_ID}`,
      identity: {
        userId: "user-42",
        signature: signWidgetIdentity(secretB, "user-42"),
      },
    });
    expect(own.contact).toMatchObject({
      workspaceId: b.id,
      externalId: "user-42",
    });
    const inA = await db
      .select({ id: contact.id })
      .from(contact)
      .where(
        and(eq(contact.workspaceId, a.id), eq(contact.externalId, "user-42")),
      );
    expect(inA).toHaveLength(1);
    expect(inA[0]?.id).not.toBe(own.contact?.id);
  });
});
