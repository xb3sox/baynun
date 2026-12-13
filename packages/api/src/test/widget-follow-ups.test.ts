/**
 * Issue #101: suggested follow-up replies after an AI answer. Runs the real
 * gateway against a mock model that ends its reply with a `[[SUGGEST]]`
 * line: the visitor never streams that line, and the messages read carries
 * the cleaned suggestions only while the agent's toggle is on.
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
  conversation,
  message,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { issueVisitorToken } from "../modules/widget/visitor-token";

// No citation: the mocked chunk is not a stored row a source could reference.
const ANSWER = "We are open from nine to five.";
const SUGGEST_LINE =
  "[[SUGGEST]] Do you open on Fridays? | Call me on 0501234567 | Is parking free? | Any offers? | One too many?";

/** The system prompt of every model call, newest last. */
const systemPrompts: string[] = [];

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
              systemPrompts.push(
                prompt
                  .filter((m) => m.role === "system")
                  .map((m) => m.content)
                  .join("\n"),
              );
              return {
                stream: simulateReadableStream({
                  chunks: [
                    { type: "text-start" as const, id: "t1" },
                    // Split mid-token: the scrubber must still hide it.
                    {
                      type: "text-delta" as const,
                      id: "t1",
                      delta: `${ANSWER}\n[[SUG`,
                    },
                    {
                      type: "text-delta" as const,
                      id: "t1",
                      delta: SUGGEST_LINE.slice(5),
                    },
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
          content: "Opening hours: nine to five.",
          sourceId: "src-fake",
        },
      ],
      maxDenseScore: 0.99,
      retrievalMs: 1,
    }),
  };
});

const ORIGIN = "http://localhost:3000";
const SITE = "https://shop.follow-ups-example.com";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const orgIds: string[] = [];
const userIds: string[] = [];

const readSchema = z.object({
  messages: z.array(
    z.object({
      id: z.string(),
      senderType: z.string(),
      content: z.string(),
      suggestions: z.array(z.string()),
    }),
  ),
});

describe("follow-up suggestions (issue #101)", () => {
  let found: typeof agent.$inferSelect;
  let orgId = "";
  let cookie = "";

  async function newConversation(visitorId: string) {
    const [conv] = await db
      .insert(conversation)
      .values({
        workspaceId: orgId,
        agentId: found.id,
        visitorId,
        channel: "widget",
      })
      .returning({ id: conversation.id });
    if (!conv) throw new Error("conversation insert failed");
    const token = issueVisitorToken(
      { workspaceId: orgId, agentId: found.id, conversationId: conv.id },
      visitorId,
    );
    return { id: conv.id, token };
  }

  async function sendTurn(conv: { id: string; token: string }) {
    const res = await appRouter.request(
      `${ORIGIN}/api/widget/${found.id}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: SITE,
          "x-visitor-token": conv.token,
        },
        body: JSON.stringify({
          conversationId: conv.id,
          messages: [{ role: "user", content: "When are you open?" }],
        }),
      },
    );
    expect(res.status).toBe(200);
    return res.text();
  }

  async function readMessages(conv: { id: string; token: string }) {
    const res = await appRouter.request(
      `${ORIGIN}/api/widget/${found.id}/conversations/${conv.id}/messages`,
      { headers: { origin: SITE, "x-visitor-token": conv.token } },
    );
    expect(res.status).toBe(200);
    return readSchema.parse(await res.json()).messages;
  }

  async function setToggle(on: boolean) {
    const res = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/agents/${found.id}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie,
        },
        body: JSON.stringify({ followUpSuggestions: on }),
      },
    );
    expect(res.status).toBe(200);
    const [saved] = await db
      .select({ on: agent.followUpSuggestions })
      .from(agent)
      .where(eq(agent.id, found.id));
    expect(saved?.on).toBe(on);
  }

  beforeAll(async () => {
    const email = `follow-ups-${RUN_ID}@example.com`;
    const signUp = await auth.api.signUpEmail({
      body: { email, password: PASSWORD, name: "Follow-ups Owner" },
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
    if (!signIn.ok) throw new Error(`Sign-in failed: ${signIn.status}`);
    cookie = signIn.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");

    const org = await auth.api.createOrganization({
      body: {
        name: `Follow-ups Org ${RUN_ID}`,
        slug: `follow-ups-${RUN_ID}`,
        userId: signUp.user.id,
      },
    });
    if (!org) throw new Error("Failed to create test organization");
    orgIds.push(org.id);
    orgId = org.id;
    const [created] = await db
      .insert(agent)
      .values({
        workspaceId: org.id,
        name: "Follow-ups",
        slug: `follow-ups-${RUN_ID}`,
        status: "active",
      })
      .returning();
    if (!created) throw new Error("agent insert failed");
    found = created;
    await db
      .insert(allowedDomain)
      .values({ agentId: found.id, domain: new URL(SITE).host });
  }, 30_000);

  afterAll(async () => {
    if (orgIds.length > 0) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length > 0) {
      await db.delete(user).where(inArray(user.id, userIds));
    }
  }, 30_000);

  it("is off for a new agent", () => {
    expect(found.followUpSuggestions).toBe(false);
  });

  it("toggle on: asks the model, hides the line, serves up to 3 clean suggestions", async () => {
    await setToggle(true);
    const conv = await newConversation(`vis_fu_on${RUN_ID}`);

    const body = await sendTurn(conv);
    expect(systemPrompts.at(-1)).toContain("[[SUGGEST]]");
    expect(body).toContain("nine to five");
    expect(body).not.toContain("SUGGEST");
    expect(body).not.toContain("SUG");
    expect(body).not.toContain("Fridays");

    const messages = await readMessages(conv);
    const reply = messages.find((m) => m.senderType === "agent");
    expect(reply?.content).toBe(ANSWER);
    expect(reply?.suggestions).toEqual([
      "Do you open on Fridays?",
      "Is parking free?",
      "Any offers?",
    ]);
    const visitor = messages.find((m) => m.senderType === "visitor");
    expect(visitor?.suggestions).toEqual([]);
  });

  it("toggle off: no instruction, nothing stored, stored ones hidden", async () => {
    await setToggle(true);
    const earlier = await newConversation(`vis_fu_early${RUN_ID}`);
    await sendTurn(earlier);
    const served = await readMessages(earlier);
    expect(
      served.find((m) => m.senderType === "agent")?.suggestions.length,
    ).toBeGreaterThan(0);
    await setToggle(false);

    const conv = await newConversation(`vis_fu_off${RUN_ID}`);
    const body = await sendTurn(conv);
    expect(systemPrompts.at(-1)).not.toContain("[[SUGGEST]]");
    // A model that writes the line anyway is still scrubbed.
    expect(body).not.toContain("SUGGEST");

    const messages = await readMessages(conv);
    expect(messages.length).toBeGreaterThan(0);
    expect(messages.every((m) => m.suggestions.length === 0)).toBe(true);
    const [stored] = await db
      .select({ metadata: message.metadata })
      .from(message)
      .where(
        and(
          eq(message.conversationId, conv.id),
          eq(message.senderType, "agent"),
        ),
      );
    expect(stored?.metadata).not.toHaveProperty("followUpSuggestions");

    // Suggestions stored while the toggle was on are not served any more.
    const before = await readMessages(earlier);
    expect(before.every((m) => m.suggestions.length === 0)).toBe(true);
  });
});
