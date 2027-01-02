/**
 * Issue #1074: a member tries the unpublished draft in the test chat, visitors
 * keep the published version, and restoring a version brings back all of its
 * settings. The model is faked: no paid provider.
 */
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { and, desc, eq, inArray } from "@workspace/db";
import {
  agentVersion,
  allowedDomain,
  conversation,
  customer,
  dataSource,
  ingestionJob,
  message,
  organization,
  unresolvedInquiry,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { issueVisitorToken } from "../modules/widget/visitor-token";

type CallOptions = Parameters<MockLanguageModelV4["doStream"]>[0];

/** Every prompt the fake model was asked to answer. */
const model = vi.hoisted(() => ({ prompts: [] as string[], answer: "Okay." }));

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
              model.prompts.push(JSON.stringify(options.prompt));
              return {
                stream: simulateReadableStream({
                  chunks: [
                    { type: "text-start" as const, id: "t1" },
                    {
                      type: "text-delta" as const,
                      id: "t1",
                      delta: model.answer,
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

vi.mock("../modules/retrieval/retrieval-service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../modules/retrieval/retrieval-service")
  >()),
  retrieveWorkspaceChunks: async () => ({
    chunks: [
      {
        chunkId: "chunk-hours",
        sourceId: "source-hours",
        content: "The shop opens at nine.",
        score: 0.9,
        denseScore: 0.9,
      },
    ],
    maxDenseScore: 0.9,
    retrievalMs: 1,
  }),
}));

const ORIGIN = "http://localhost:3000";
const SITE = "https://shop.draft-example.com";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const LIVE = "LIVE-INSTRUCTIONS: greet as the shop.";
const DRAFT = "DRAFT-INSTRUCTIONS: greet as the new shop.";

const agentSchema = z.object({ agent: z.object({ id: z.string() }) });

describe("draft in the test chat (issue #1074)", () => {
  let cookie = "";
  let userId = "";
  let orgId = "";
  let agentId = "";

  const request = async (method: string, path: string, body?: unknown) =>
    appRouter.request(`${ORIGIN}/api/organizations/${orgId}/agents${path}`, {
      method,
      headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    });

  const latest = async () => {
    const [row] = await db
      .select()
      .from(agentVersion)
      .where(eq(agentVersion.agentId, agentId))
      .orderBy(desc(agentVersion.versionNumber))
      .limit(1);
    if (!row) throw new Error("no version");
    return row;
  };

  /** The prompt the model got for one test chat turn. */
  const testChat = async (extra: Record<string, unknown>) => {
    const res = await request("POST", `/${agentId}/chat/stream`, {
      messages: [{ role: "user", content: "When do you open?" }],
      locale: "en",
      ...extra,
    });
    expect({ status: res.status, body: await res.text() }).toMatchObject({
      status: 200,
    });
    return model.prompts.at(-1) ?? "";
  };

  beforeAll(async () => {
    const email = `draft-${RUN_ID}@example.com`;
    const signUp = await auth.api.signUpEmail({
      body: { email, password: PASSWORD, name: "Draft owner" },
    });
    userId = signUp.user.id;
    await db
      .update(user)
      .set({ emailVerified: true })
      .where(eq(user.id, userId));
    const signIn = await appRouter.request(`${ORIGIN}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    cookie = signIn.headers
      .getSetCookie()
      .map((entry) => entry.split(";")[0])
      .filter((entry) => !entry?.includes("session_data"))
      .join("; ");
    const org = await auth.api.createOrganization({
      body: { name: `Draft ${RUN_ID}`, slug: `draft-${RUN_ID}`, userId },
    });
    if (!org) throw new Error("Failed to create organization");
    orgId = org.id;
    const created = await request("POST", "", { name: "Shop desk" });
    if (created.status !== 201) throw new Error("Failed to create the agent");
    agentId = agentSchema.parse(await created.json()).agent.id;
    await db
      .insert(allowedDomain)
      .values({ agentId, domain: new URL(SITE).host });

    await request("PATCH", `/${agentId}`, { systemPrompt: LIVE });
    const published = await request("POST", `/${agentId}/releases`);
    if (published.status !== 201) throw new Error("Failed to publish");
    await request("PATCH", `/${agentId}`, { systemPrompt: DRAFT });
  }, 60_000);

  beforeEach(() => {
    model.prompts.length = 0;
    model.answer = "Okay.";
  });

  afterAll(async () => {
    if (orgId) {
      await db.delete(customer).where(inArray(customer.referenceId, [orgId]));
      await db.delete(organization).where(eq(organization.id, orgId));
    }
    if (userId) await db.delete(user).where(eq(user.id, userId));
  }, 30_000);

  it("answers with the draft only when the test chat asks for it", async () => {
    const live = await testChat({});
    expect(live).toContain(LIVE);
    expect(live).not.toContain(DRAFT);

    const draft = await testChat({ draft: true });
    expect(draft).toContain(DRAFT);
    expect(draft).not.toContain(LIVE);
  }, 60_000);

  it("never shows a visitor the draft", async () => {
    const visitorId = `vis_${RUN_ID}`;
    const [conv] = await db
      .insert(conversation)
      .values({ workspaceId: orgId, agentId, visitorId, channel: "widget" })
      .returning({ id: conversation.id });
    const conversationId = conv?.id ?? "";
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
          draft: true,
          messages: [{ role: "user", content: "When do you open?" }],
        }),
      },
    );
    expect({ status: res.status, body: await res.text() }).toMatchObject({
      status: 200,
    });
    expect(model.prompts.at(-1)).toContain(LIVE);
    expect(model.prompts.at(-1)).not.toContain(DRAFT);
  }, 60_000);

  it.each([{}, { draft: true }])(
    "the test chat only continues test chats (%o)",
    async (extra) => {
      const visitorId = `vis_other_${crypto.randomUUID().slice(0, 8)}`;
      const [conv] = await db
        .insert(conversation)
        .values({ workspaceId: orgId, agentId, visitorId, channel: "widget" })
        .returning();
      if (!conv) throw new Error("conversation insert failed");
      const ask = (conversationId: string) =>
        request("POST", `/${agentId}/chat/stream`, {
          conversationId,
          messages: [{ role: "user", content: "When do you open?" }],
          ...extra,
        });

      // The same answer as for a conversation that does not exist.
      const refused = await ask(conv.id);
      const unknown = await ask("no-such-conversation");
      expect(refused.status).toBe(404);
      expect(unknown.status).toBe(404);
      const errorSchema = z.object({ code: z.string(), message: z.string() });
      expect(errorSchema.parse(await refused.json())).toEqual(
        errorSchema.parse(await unknown.json()),
      );
      expect(model.prompts).toEqual([]);

      // Nothing was stored, and the visitor's own feed stays empty.
      const [after] = await db
        .select()
        .from(conversation)
        .where(eq(conversation.id, conv.id));
      expect(after).toEqual(conv);
      expect(
        await db
          .select()
          .from(message)
          .where(eq(message.conversationId, conv.id)),
      ).toEqual([]);
      const feed = await appRouter.request(
        `${ORIGIN}/api/widget/${agentId}/conversations/${conv.id}/messages`,
        {
          headers: {
            origin: SITE,
            "x-visitor-token": issueVisitorToken(
              { workspaceId: orgId, agentId, conversationId: conv.id },
              visitorId,
            ),
          },
        },
      );
      expect(feed.status).toBe(200);
      expect(await feed.json()).toMatchObject({ messages: [] });

      // A test chat still continues.
      const first = await request("POST", `/${agentId}/chat/stream`, {
        messages: [{ role: "user", content: "When do you open?" }],
        ...extra,
      });
      await first.text();
      const testChatId = first.headers.get("x-conversation-id") ?? "";
      const next = await ask(testChatId);
      expect(next.status).toBe(200);
      await next.text();
      expect(next.headers.get("x-conversation-id")).toBe(testChatId);
    },
    60_000,
  );

  it("the test chat only hands off test chats; the inbox still takes over (#1236)", async () => {
    const [widgetChat] = await db
      .insert(conversation)
      .values({
        workspaceId: orgId,
        agentId,
        visitorId: `vis_handoff_${RUN_ID}`,
        channel: "widget",
      })
      .returning();
    if (!widgetChat) throw new Error("conversation insert failed");
    const handoff = (conversationId: string) =>
      request(
        "POST",
        `/${agentId}/chat/conversations/${conversationId}/escalate`,
        { reason: "user_request", visitorEmail: "v@draft.example" },
      );

    // The same answer as for a conversation that does not exist.
    const refused = await handoff(widgetChat.id);
    const unknown = await handoff("no-such-conversation");
    expect(refused.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(await refused.json()).toMatchObject({ code: "error.not_found" });
    const [after] = await db
      .select()
      .from(conversation)
      .where(eq(conversation.id, widgetChat.id));
    expect(after).toEqual(widgetChat);

    const takeover = await appRouter.request(
      `${ORIGIN}/api/organizations/${orgId}/inbox/conversations/${widgetChat.id}/takeover`,
      { method: "POST", headers: { cookie, origin: ORIGIN } },
    );
    expect(takeover.status).toBe(200);

    const first = await request("POST", `/${agentId}/chat/stream`, {
      messages: [{ role: "user", content: "When do you open?" }],
    });
    await first.text();
    const handed = await handoff(first.headers.get("x-conversation-id") ?? "");
    expect(handed.status).toBe(200);
    expect(await handed.json()).toMatchObject({ status: "escalated" });
  }, 60_000);

  it("a refused draft answer opens no knowledge gap", async () => {
    model.answer = (await latest()).refusalPhrase;
    const gaps = () =>
      db
        .select({ id: unresolvedInquiry.id })
        .from(unresolvedInquiry)
        .where(eq(unresolvedInquiry.agentId, agentId));
    await testChat({ draft: true });
    // Written as the stream ends, like the reply itself.
    await expect
      .poll(async () => {
        const rows = await db
          .select({ isRefusal: message.isRefusal })
          .from(message)
          .innerJoin(conversation, eq(conversation.id, message.conversationId))
          .where(eq(conversation.agentId, agentId));
        return rows.some((row) => row.isRefusal);
      })
      .toBe(true);
    expect(await gaps()).toEqual([]);

    // The live version's refusals still count.
    await testChat({});
    await expect.poll(async () => (await gaps()).length).toBe(1);
  }, 60_000);

  it("a test chat before the first release opens no knowledge gap", async () => {
    const created = await request("POST", "", { name: "New desk" });
    const newId = agentSchema.parse(await created.json()).agent.id;
    const [version] = await db
      .select({ refusalPhrase: agentVersion.refusalPhrase })
      .from(agentVersion)
      .where(eq(agentVersion.agentId, newId));
    if (!version) throw new Error("no version");
    model.answer = version.refusalPhrase;
    const res = await request("POST", `/${newId}/chat/stream`, {
      messages: [{ role: "user", content: "When do you open?" }],
      locale: "en",
    });
    expect(res.status).toBe(200);
    await res.text();
    await expect
      .poll(() =>
        db
          .select({ isRefusal: message.isRefusal })
          .from(message)
          .innerJoin(conversation, eq(conversation.id, message.conversationId))
          .where(
            and(
              eq(conversation.agentId, newId),
              eq(message.senderType, "agent"),
            ),
          ),
      )
      .toEqual([{ isRefusal: true }]);
    expect(
      await db
        .select({ id: unresolvedInquiry.id })
        .from(unresolvedInquiry)
        .where(eq(unresolvedInquiry.agentId, newId)),
    ).toEqual([]);
  }, 60_000);

  it("restores every setting of an earlier version as a new draft", async () => {
    const settings = {
      systemPrompt: "Old instructions",
      temperature: 0.7,
      maxTokens: 555,
      refusalPhrase: "I will ask the team.",
      replyStyle: "saudi" as const,
      procedures: [
        {
          id: "returns",
          name: "Returns",
          trigger: "A customer wants to return an order",
          steps: [{ instruction: "Ask for the order number." }],
        },
      ],
    };
    const current = await latest();
    const [old] = await db
      .insert(agentVersion)
      .values({
        ...settings,
        agentId,
        versionNumber: current.versionNumber + 1,
        modelName: current.modelName,
      })
      .returning();
    await db.insert(agentVersion).values({
      agentId,
      versionNumber: current.versionNumber + 2,
      systemPrompt: "Newer instructions",
      refusalPhrase: "No.",
      modelName: current.modelName,
    });

    const res = await request(
      "POST",
      `/${agentId}/versions/${old?.id ?? ""}/restore`,
      { scope: "all" },
    );
    expect(res.status).toBe(201);
    expect(await latest()).toMatchObject({
      ...settings,
      versionNumber: current.versionNumber + 3,
      modelName: old?.modelName,
    });
    // Still a draft: the test chat's live answers did not change.
    expect(await testChat({})).toContain(LIVE);
    expect(await testChat({ draft: true })).toContain("Old instructions");
  }, 60_000);

  // "Refresh now" (issue #1074) uses the call that also retries a source.
  it("reads a healthy website again while its current text keeps answering", async () => {
    const [source] = await db
      .insert(dataSource)
      .values({
        workspaceId: orgId,
        agentId,
        type: "url",
        name: SITE,
        status: "ready",
        contentHash: `refresh-${RUN_ID}`,
        metadata: { seedUrl: SITE },
      })
      .returning({ id: dataSource.id });
    const sourceId = source?.id ?? "";
    const res = await request(
      "POST",
      `/${agentId}/sources/${sourceId}/process`,
    );
    expect(res.status).toBe(202);
    const [job] = await db
      .select({ type: ingestionJob.type, status: ingestionJob.status })
      .from(ingestionJob)
      .where(eq(ingestionJob.sourceId, sourceId));
    // No worker may pick it up.
    await db.delete(ingestionJob).where(eq(ingestionJob.sourceId, sourceId));
    expect(job).toEqual({ type: "crawl", status: "queued" });
    const [after] = await db
      .select({ status: dataSource.status })
      .from(dataSource)
      .where(eq(dataSource.id, sourceId));
    // Search only uses ready sources.
    expect(after?.status).toBe("ready");
  }, 60_000);
});
