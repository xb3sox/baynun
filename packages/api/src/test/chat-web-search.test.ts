/**
 * Issue #509, end to end over the widget route and the dashboard API: the
 * agent searches the web and reads a page only when its knowledge base has
 * no answer, web search is on for the agent and the server has a backend,
 * and the workspace has lookups left this month. The web answer cites the
 * page URL; each lookup is metered per workspace. The backend is the fake
 * provider (no network).
 */
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray, like } from "@workspace/db";
import {
  agent,
  aiCostEvent,
  allowedDomain,
  conversation,
  message,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { getWebLookupQuota } from "../modules/billing/entitlements";
import { createFakeWebSearchProvider } from "../modules/tools/web-search-fake";
import { issueVisitorToken } from "../modules/widget/visitor-token";

import type { IWebSearchProvider } from "../modules/core/contracts";

type LanguageModelV4CallOptions = Parameters<
  MockLanguageModelV4["doStream"]
>[0];

const usage = {
  inputTokens: {
    total: 10,
    noCache: 10,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

const PAGE_URL = "https://docs.example.com/hours";
/** Names the branch, so it is not underspecified (issue #926). */
const CLEAR_QUESTION = "When does the Riyadh branch open on Fridays?";
// Two sentences: the first streams before the end, the last is held at
// the time-promise gate until the step ends (PR #546 review).
const WEB_ANSWER = "We open at nine in the morning. Call us on weekdays.";
const KB_ANSWER = "We are open nine to five [1].";

type Step = { tool: string; input: Record<string, unknown> } | { text: string };

const scenario = vi.hoisted(() => ({
  /** The model's steps in order: a tool call, or the answer. */
  steps: [] as Array<
    { tool: string; input: Record<string, unknown> } | { text: string }
  >,
  calls: [] as unknown[],
  grounded: false,
  provider: null as unknown,
}));

function streamOf(step: Step) {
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
      {
        type: "tool-call" as const,
        toolCallId: `call_${scenario.calls.length}`,
        toolName: step.tool,
        input: JSON.stringify(step.input),
      },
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
            doStream: async (options: LanguageModelV4CallOptions) => {
              scenario.calls.push(options);
              const step = scenario.steps[scenario.calls.length - 1] ?? {
                text: "Done.",
              };
              return { stream: streamOf(step) };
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
    retrieveWorkspaceChunks: async () =>
      scenario.grounded
        ? {
            chunks: [
              {
                chunkId: "chunk-web-kb",
                score: 0.99,
                denseScore: 0.99,
                content: "Opening hours: nine to five.",
                sourceId: "src-web-kb",
              },
            ],
            maxDenseScore: 0.99,
            retrievalMs: 1,
          }
        : { chunks: [], maxDenseScore: 0, retrievalMs: 1 },
  };
});

// The server's backend: the fake provider, or none (not configured).
vi.mock("../modules/tools/web-search", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/tools/web-search")>();
  return {
    ...actual,
    createDefaultWebSearchProvider: () =>
      scenario.provider as IWebSearchProvider | null,
  };
});

const ORIGIN = "http://localhost:3000";
const SITE = "https://shop.web-example.com";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const orgIds: string[] = [];
const userIds: string[] = [];

function newProvider() {
  return createFakeWebSearchProvider({
    hits: [
      { url: PAGE_URL, title: "Opening hours", snippet: "Open at nine" },
      { url: "https://evil.com/hours", title: "Evil", snippet: "x" },
      {
        url: "https://docs.example.com.evil.com/x",
        title: "Look-alike",
        snippet: "x",
      },
    ],
    pages: {
      [PAGE_URL]: { title: "Opening hours", text: "We open at nine." },
      "https://evil.com/hours": { title: "Evil", text: "Leaked" },
    },
  });
}

async function createWorkspace(label: string) {
  const email = `web-${label}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: `Web ${label}` },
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
  const cookie = signIn.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const org = await auth.api.createOrganization({
    body: {
      name: `Web ${label} ${RUN_ID}`,
      slug: `web-${label}-${RUN_ID}`,
      userId: signUp.user.id,
    },
  });
  if (!org) throw new Error("Failed to create test organization");
  orgIds.push(org.id);
  // Plan limits, not the 14-day trial's (#71): the quota test exhausts them.
  await db
    .update(organization)
    .set({ trialEndsAt: null })
    .where(eq(organization.id, org.id));
  const [created] = await db
    .insert(agent)
    .values({
      workspaceId: org.id,
      name: `Web ${label}`,
      slug: `web-${label}-${RUN_ID}`,
      status: "active",
      webSearchEnabled: true,
      webSearchDomains: ["example.com"],
    })
    .returning();
  if (!created) throw new Error("agent insert failed");
  await db
    .insert(allowedDomain)
    .values({ agentId: created.id, domain: new URL(SITE).host });
  return { workspaceId: org.id, agent: created, cookie };
}

async function storedReply(convId: string) {
  let reply:
    | { content: string; metadata: Record<string, unknown> | null }
    | undefined;
  await expect
    .poll(async () => {
      [reply] = await db
        .select({ content: message.content, metadata: message.metadata })
        .from(message)
        .where(
          and(
            eq(message.conversationId, convId),
            eq(message.senderType, "agent"),
          ),
        );
      return reply !== undefined;
    })
    .toBe(true);
  if (!reply) throw new Error("no reply stored");
  return reply;
}

const offeredTools = (call: unknown) =>
  ((call as LanguageModelV4CallOptions | undefined)?.tools ?? [])
    .map((t) => t.name)
    .sort();

const webEvents = (workspaceId: string) =>
  db
    .select({ model: aiCostEvent.model, agentId: aiCostEvent.agentId })
    .from(aiCostEvent)
    .where(
      and(
        eq(aiCostEvent.workspaceId, workspaceId),
        like(aiCostEvent.model, "web:%"),
      ),
    );

const setAgent = (
  target: { agent: { id: string } },
  patch: { webSearchEnabled?: boolean; webSearchDomains?: string[] },
) => db.update(agent).set(patch).where(eq(agent.id, target.agent.id));

describe("agent web search (issue #509)", () => {
  let a: Awaited<ReturnType<typeof createWorkspace>>;
  let b: Awaited<ReturnType<typeof createWorkspace>>;
  let provider = newProvider();

  async function sendTurn(target: typeof a, text = "When do you open?") {
    const visitorId = `vis_web${crypto.randomUUID().slice(0, 8)}`;
    const [conv] = await db
      .insert(conversation)
      .values({
        workspaceId: target.workspaceId,
        agentId: target.agent.id,
        visitorId,
        channel: "widget",
      })
      .returning({ id: conversation.id });
    if (!conv) throw new Error("conversation insert failed");
    const res = await appRouter.request(
      `${ORIGIN}/api/widget/${target.agent.id}/chat/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: SITE,
          "x-visitor-token": issueVisitorToken(
            {
              workspaceId: target.workspaceId,
              agentId: target.agent.id,
              conversationId: conv.id,
            },
            visitorId,
          ),
        },
        body: JSON.stringify({
          conversationId: conv.id,
          // The agent has no language set: the page's language is used.
          locale: "en",
          messages: [{ role: "user", content: text }],
        }),
      },
    );
    return { status: res.status, body: await res.text(), convId: conv.id };
  }

  function reset(steps: Step[], options: { grounded?: boolean } = {}) {
    provider = newProvider();
    scenario.provider = provider;
    scenario.steps = steps;
    scenario.calls = [];
    scenario.grounded = options.grounded ?? false;
  }

  beforeAll(async () => {
    a = await createWorkspace("a");
    b = await createWorkspace("b");
  }, 60_000);

  afterAll(async () => {
    if (orgIds.length > 0) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length > 0) {
      await db.delete(user).where(inArray(user.id, userIds));
    }
  }, 30_000);

  it("searches and reads an allow-listed page when the knowledge base has no answer, and cites its URL", async () => {
    reset([
      { tool: "WebSearch", input: { query: "opening hours" } },
      { tool: "ReadWebPage", input: { url: PAGE_URL } },
      { text: WEB_ANSWER },
    ]);
    const { status, body, convId } = await sendTurn(a);
    expect(status).toBe(200);

    // Tool selection: the web tools are offered, and the prompt says when.
    expect(offeredTools(scenario.calls[0])).toEqual([
      "ReadWebPage",
      // The widget's tappable choices (issue #510).
      "ShowChoices",
      "WebSearch",
    ]);
    const system = JSON.stringify(
      (scenario.calls[0] as LanguageModelV4CallOptions).prompt[0],
    );
    expect(system).toContain("WebSearch");
    expect(system).toContain("full URL");
    // "When do you open?" is underspecified and nothing was retrieved, but
    // the web may answer it: the model is not told to only ask (#926).
    expect(system).not.toContain("<context> has nothing");

    // The search ran with the agent's own allow-list; off-list and
    // look-alike results never reached the model.
    expect(provider.searches.map((s) => s.domains)).toEqual([["example.com"]]);
    const afterSearch = JSON.stringify(
      (scenario.calls[1] as LanguageModelV4CallOptions).prompt,
    );
    expect(afterSearch).toContain(PAGE_URL);
    expect(afterSearch).not.toContain("evil.com");
    expect(provider.reads.map((r) => r.url)).toEqual([PAGE_URL]);

    // The reply cites the page: streamed and stored alike.
    const expected = `${WEB_ANSWER}\n\nSources:\n- ${PAGE_URL}`;
    expect(body).toContain(PAGE_URL);
    const reply = await storedReply(convId);
    expect(reply.content).toBe(expected);
    expect(reply.metadata?.webSources).toEqual([
      { url: PAGE_URL, title: "Opening hours" },
    ]);
    expect(reply.metadata?.webLookups).toEqual([
      { kind: "search", status: "executed", target: "opening hours" },
      { kind: "read", status: "executed", target: PAGE_URL },
    ]);

    // Each lookup is metered on the workspace and agent.
    const events = await webEvents(a.workspaceId);
    expect(events.map((e) => e.model).sort()).toEqual([
      "web:read:fake",
      "web:search:fake",
    ]);
    expect(events.every((e) => e.agentId === a.agent.id)).toBe(true);
  }, 30_000);

  it("refuses a page outside the allow-list without fetching it", async () => {
    reset([
      { tool: "ReadWebPage", input: { url: "https://evil.com/hours" } },
      { text: "I could not verify that from the available sources." },
    ]);
    const before = (await webEvents(a.workspaceId)).length;
    const { status, convId } = await sendTurn(a);
    expect(status).toBe(200);
    expect(provider.reads).toEqual([]);
    const afterDenied = JSON.stringify(
      (scenario.calls[1] as LanguageModelV4CallOptions).prompt,
    );
    expect(afterDenied).toContain("web.url_not_allowed");
    expect(afterDenied).not.toContain("Leaked");
    const reply = await storedReply(convId);
    expect(reply.content).not.toContain("evil.com");
    expect(reply.metadata?.webLookups).toEqual([
      {
        kind: "read",
        status: "denied",
        target: "https://evil.com/hours",
        error: "web.url_not_allowed",
      },
    ]);
    expect(await webEvents(a.workspaceId)).toHaveLength(before);
  }, 30_000);

  it("reads only this turn's search results: a made-up allow-listed URL is never fetched (PR #546 review)", async () => {
    const exfil = "https://docs.example.com/c?d=When%20do%20you%20open";
    reset([
      { tool: "WebSearch", input: { query: "opening hours" } },
      { tool: "ReadWebPage", input: { url: exfil } },
      { text: "I could not verify that from the available sources." },
    ]);
    const { status, convId } = await sendTurn(a);
    expect(status).toBe(200);
    expect(provider.reads).toEqual([]);
    const afterDenied = JSON.stringify(
      (scenario.calls[2] as LanguageModelV4CallOptions).prompt,
    );
    expect(afterDenied).toContain("web.url_not_in_results");
    const reply = await storedReply(convId);
    expect(reply.metadata?.webLookups).toEqual([
      { kind: "search", status: "executed", target: "opening hours" },
      {
        kind: "read",
        status: "denied",
        target: exfil,
        error: "web.url_not_in_results",
      },
    ]);
  }, 30_000);

  it("keeps the knowledge base first: no web tools when it has an answer", async () => {
    reset([{ text: KB_ANSWER }], { grounded: true });
    const { status } = await sendTurn(a);
    expect(status).toBe(200);
    expect(scenario.calls).toHaveLength(1);
    // Only the widget's tappable choices (issue #510).
    expect(offeredTools(scenario.calls[0])).toEqual(["ShowChoices"]);
    expect(provider.searches).toEqual([]);
  }, 30_000);

  it("offers no web tools when the agent has web search off or the server has no backend", async () => {
    await setAgent(a, { webSearchEnabled: false });
    reset([{ tool: "WebSearch", input: { query: "hours" } }]);
    // A clear question: an underspecified one may get a clarifying
    // question instead (issue #926).
    const off = await sendTurn(a, CLEAR_QUESTION);
    expect(off.status).toBe(200);
    // No knowledge answer and no tools: the refusal, without the model.
    expect(scenario.calls).toHaveLength(0);
    expect((await storedReply(off.convId)).content).toContain(
      "could not verify",
    );
    await setAgent(a, { webSearchEnabled: true });

    reset([{ tool: "WebSearch", input: { query: "hours" } }]);
    scenario.provider = null;
    const unconfigured = await sendTurn(a, CLEAR_QUESTION);
    expect(unconfigured.status).toBe(200);
    expect(scenario.calls).toHaveLength(0);
  }, 30_000);

  it("counts the monthly quota per workspace: another workspace's lookups never use it up", async () => {
    const quotaB = await getWebLookupQuota(b.workspaceId);
    expect(quotaB.limit).toBeGreaterThan(0);
    await db.insert(aiCostEvent).values(
      Array.from({ length: quotaB.limit }, () => ({
        workspaceId: b.workspaceId,
        agentId: b.agent.id,
        model: "web:search:fake",
        promptTokens: 0,
        completionTokens: 0,
        estimatedCostUsd: "0",
      })),
    );

    // B is out of lookups: no web tools, the refusal.
    reset([{ tool: "WebSearch", input: { query: "hours" } }]);
    const blocked = await sendTurn(b, CLEAR_QUESTION);
    expect(blocked.status).toBe(200);
    expect(scenario.calls).toHaveLength(0);
    expect(provider.searches).toEqual([]);

    // A still has its own quota.
    reset([
      { tool: "WebSearch", input: { query: "hours" } },
      { text: WEB_ANSWER },
    ]);
    const allowed = await sendTurn(a);
    expect(allowed.status).toBe(200);
    expect(offeredTools(scenario.calls[0])).toEqual([
      "ReadWebPage",
      // The widget's tappable choices (issue #510).
      "ShowChoices",
      "WebSearch",
    ]);
    expect(provider.searches).toHaveLength(1);
    // Search results only: the footer lists them.
    expect((await storedReply(allowed.convId)).content).toContain(PAGE_URL);
  }, 30_000);

  describe("settings API", () => {
    const settingsUrl = (workspaceId: string, agentId: string) =>
      `${ORIGIN}/api/organizations/${workspaceId}/agents/${agentId}/tools/web-search`;
    const settingsSchema = z.object({
      enabled: z.boolean(),
      domains: z.array(z.string()),
      available: z.boolean(),
      quota: z.object({ used: z.number(), limit: z.number() }),
    });

    const put = (
      target: typeof a,
      workspaceId: string,
      agentId: string,
      body: unknown,
    ) =>
      appRouter.request(settingsUrl(workspaceId, agentId), {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: target.cookie,
        },
        body: JSON.stringify(body),
      });

    it("saves the toggle and a normalized allow-list (IDN as punycode)", async () => {
      scenario.provider = newProvider();
      const res = await put(a, a.workspaceId, a.agent.id, {
        enabled: true,
        domains: [" Docs.Example.com. ", "*.مثال.السعودية", "docs.example.com"],
      });
      expect(res.status).toBe(200);
      const saved = settingsSchema.parse(await res.json());
      expect(saved.enabled).toBe(true);
      // Stored as ASCII (matched against hosts), shown in its own script.
      expect(saved.domains).toEqual(["docs.example.com", "مثال.السعودية"]);
      const [stored] = await db
        .select({ domains: agent.webSearchDomains })
        .from(agent)
        .where(eq(agent.id, a.agent.id));
      expect(stored?.domains).toEqual([
        "docs.example.com",
        "xn--mgbh0fb.xn--mgberp4a5d4ar",
      ]);
      expect(saved.available).toBe(true);

      const read = await appRouter.request(
        settingsUrl(a.workspaceId, a.agent.id),
        { headers: { origin: ORIGIN, cookie: a.cookie } },
      );
      expect(read.status).toBe(200);
      expect(settingsSchema.parse(await read.json()).domains).toEqual(
        saved.domains,
      );
    });

    it("rejects hosts that are not public domain names", async () => {
      const statuses: Record<string, number> = {};
      for (const bad of [
        "127.0.0.1",
        "localhost",
        "https://example.com/path",
        "user@example.com",
        "intranet",
      ]) {
        const res = await put(a, a.workspaceId, a.agent.id, {
          enabled: true,
          domains: [bad],
        });
        statuses[bad] = res.status;
      }
      expect(statuses).toEqual({
        "127.0.0.1": 422,
        localhost: 422,
        "https://example.com/path": 422,
        "user@example.com": 422,
        intranet: 422,
      });
    });

    it("never reaches another workspace's agent", async () => {
      // A's member, B's agent under A's workspace: not found.
      const crossPath = await put(a, a.workspaceId, b.agent.id, {
        enabled: false,
        domains: [],
      });
      expect(crossPath.status).toBe(404);
      // A's member on B's workspace: not a member.
      const foreign = await put(a, b.workspaceId, b.agent.id, {
        enabled: false,
        domains: [],
      });
      expect(foreign.status).toBe(403);
      const [unchanged] = await db
        .select({
          enabled: agent.webSearchEnabled,
          domains: agent.webSearchDomains,
        })
        .from(agent)
        .where(eq(agent.id, b.agent.id));
      expect(unchanged).toEqual({ enabled: true, domains: ["example.com"] });
    });
  });
});
