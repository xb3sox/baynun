/**
 * Issue #515: per-agent country allow/block list for the public widget. The
 * country comes only from the proxy header TRUSTED_PROXY_PROVIDER names; a
 * refused visitor gets a localized 403 before any model call, and an unknown
 * country is allowed and logged. Owners in another workspace cannot change
 * the rule.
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
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { logger } from "@workspace/shared/logger";

import { appRouter } from "../index";
import { COUNTRY_BLOCKED_CODE } from "../modules/abuse/country";
import { setTrustedProxyProviderForTest } from "../modules/abuse/rate-limiter";

const modelCalls = vi.hoisted(() => ({ count: 0 }));

vi.mock("../modules/chat/model-gateway", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/chat/model-gateway")>();
  return {
    ...actual,
    createDefaultModelGateway: () =>
      actual.createVercelModelGateway(
        () =>
          new MockLanguageModelV4({
            doStream: async () => {
              modelCalls.count += 1;
              return {
                stream: simulateReadableStream({
                  chunks: [
                    { type: "text-start" as const, id: "t1" },
                    { type: "text-delta" as const, id: "t1", delta: "Hi." },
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
          content: "We ship across the Gulf.",
          sourceId: "src-fake",
        },
      ],
      maxDenseScore: 0.99,
      retrievalMs: 1,
    }),
  };
});

const ORIGIN = "http://localhost:3000";
const SITE = "https://shop.country-example.com";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const orgIds: string[] = [];
const userIds: string[] = [];

const refusalSchema = z.object({ code: z.string(), message: z.string() });
const countryAccessOf = z.object({
  agent: z.object({ countryAccess: z.unknown() }),
});

async function signUpOwner(label: string) {
  const email = `country-${label}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: `Country ${label}` },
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
      name: `Country Org ${label} ${RUN_ID}`,
      slug: `country-${label}-${RUN_ID}`,
      userId: signUp.user.id,
    },
  });
  if (!org) throw new Error("Failed to create test organization");
  orgIds.push(org.id);
  return { cookie, workspaceId: org.id };
}

describe("widget country access", () => {
  let cookie = "";
  let workspaceId = "";
  let agentId = "";
  let other = { cookie: "", workspaceId: "" };

  const patchAccess = (
    countryAccess: unknown,
    as: { cookie: string; workspaceId: string } = { cookie, workspaceId },
  ) =>
    appRouter.request(
      `${ORIGIN}/api/organizations/${as.workspaceId}/agents/${agentId}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: as.cookie,
        },
        body: JSON.stringify({ countryAccess }),
      },
    );

  const savedAccess = async () =>
    countryAccessOf.parse(
      await (
        await appRouter.request(
          `${ORIGIN}/api/organizations/${workspaceId}/agents/${agentId}`,
          { headers: { origin: ORIGIN, cookie } },
        )
      ).json(),
    ).agent.countryAccess;

  const startTurn = (visitorId: string, headers: Record<string, string> = {}) =>
    appRouter.request(`${ORIGIN}/api/widget/${agentId}/chat/stream`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: SITE, ...headers },
      body: JSON.stringify({
        channel: "widget",
        visitorId,
        messages: [{ role: "user", content: "Do you ship to me?" }],
      }),
    });

  const conversationsOf = (visitorId: string) =>
    db
      .select({ id: conversation.id })
      .from(conversation)
      .where(
        and(
          eq(conversation.agentId, agentId),
          eq(conversation.visitorId, visitorId),
        ),
      );

  beforeAll(async () => {
    const owner = await signUpOwner("owner");
    cookie = owner.cookie;
    workspaceId = owner.workspaceId;
    other = await signUpOwner("other");

    const res = await appRouter.request(
      `${ORIGIN}/api/organizations/${workspaceId}/agents`,
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN, cookie },
        body: JSON.stringify({
          name: "Country Bot",
          slug: `country-bot-${RUN_ID}`,
          systemPrompt: "Answer from verified sources only.",
        }),
      },
    );
    if (res.status !== 201) throw new Error(`agent create ${res.status}`);
    agentId = z
      .object({ agent: z.object({ id: z.string() }) })
      .parse(await res.json()).agent.id;
    await db
      .update(agent)
      .set({ status: "active" })
      .where(eq(agent.id, agentId));
    await db
      .insert(allowedDomain)
      .values({ agentId, domain: new URL(SITE).host });
    setTrustedProxyProviderForTest("cloudflare");
  }, 30_000);

  afterAll(async () => {
    setTrustedProxyProviderForTest(null);
    if (orgIds.length > 0) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length > 0) {
      await db.delete(user).where(inArray(user.id, userIds));
    }
  }, 30_000);

  it("is off by default", async () => {
    expect(await savedAccess()).toBeNull();
    const res = await startTurn(`vis_default${RUN_ID}`, {
      "cf-ipcountry": "EG",
    });
    expect(res.status).toBe(200);
    await res.text();
  });

  it("rejects a malformed rule", async () => {
    expect((await patchAccess({ mode: "allow", countries: [] })).status).toBe(
      422,
    );
    expect(
      (await patchAccess({ mode: "block", countries: ["Egypt"] })).status,
    ).toBe(422);
    expect(await savedAccess()).toBeNull();
  });

  it("an owner in another workspace cannot change the rule", async () => {
    const rule = { mode: "block", countries: ["SA"] };
    // Through their own workspace: the agent is not there.
    expect((await patchAccess(rule, other)).status).toBe(404);
    // Through this workspace: not a member.
    expect(
      (
        await patchAccess(rule, {
          cookie: other.cookie,
          workspaceId,
        })
      ).status,
    ).toBe(403);
    expect(await savedAccess()).toBeNull();
  });

  // Tests in a describe run in order: the first one saves the rule.
  describe("block list", () => {
    it("saves the rule upper-cased", async () => {
      const res = await patchAccess({ mode: "block", countries: ["eg"] });
      expect(res.status).toBe(200);
      expect(await savedAccess()).toEqual({
        mode: "block",
        countries: ["EG"],
      });
    });

    it("refuses a blocked country before the model is called", async () => {
      const visitorId = `vis_blocked${RUN_ID}`;
      const before = modelCalls.count;
      const res = await startTurn(visitorId, {
        "cf-ipcountry": "EG",
        "accept-language": "ar",
      });
      expect(res.status).toBe(403);
      const body = refusalSchema.parse(await res.json());
      expect(body.code).toBe(COUNTRY_BLOCKED_CODE);
      // Localized: Arabic copy, not the code.
      expect(body.message).toMatch(/[؀-ۿ]/);
      expect(modelCalls.count).toBe(before);
      expect(await conversationsOf(visitorId)).toHaveLength(0);
    });

    it("serves an allowed country", async () => {
      const before = modelCalls.count;
      const res = await startTurn(`vis_allowed${RUN_ID}`, {
        "cf-ipcountry": "SA",
      });
      expect(res.status).toBe(200);
      await res.text();
      expect(modelCalls.count).toBe(before + 1);
    });

    it("allows and logs an unknown country", async () => {
      const warn = vi.spyOn(logger, "warn");
      const res = await startTurn(`vis_unknown${RUN_ID}`, {
        "cf-ipcountry": "XX",
      });
      expect(res.status).toBe(200);
      await res.text();
      expect(
        warn.mock.calls.some(
          ([, meta]) =>
            typeof meta === "object" &&
            meta !== null &&
            "agentId" in meta &&
            meta.agentId === agentId,
        ),
      ).toBe(true);
      warn.mockRestore();
    });

    it("never trusts the header when the provider is none", async () => {
      setTrustedProxyProviderForTest("none");
      try {
        const res = await startTurn(`vis_none${RUN_ID}`, {
          "cf-ipcountry": "EG",
        });
        expect(res.status).toBe(200);
        await res.text();
      } finally {
        setTrustedProxyProviderForTest("cloudflare");
      }
    });

    it("guards the other widget actions too", async () => {
      const visitorId = `vis_action${RUN_ID}`;
      const started = await startTurn(visitorId, { "cf-ipcountry": "SA" });
      expect(started.status).toBe(200);
      await started.text();
      const conversationId = started.headers.get("X-Conversation-Id") ?? "";
      const token = started.headers.get("X-Visitor-Token") ?? "";
      expect(conversationId).not.toBe("");

      const rate = (country: string) =>
        appRouter.request(
          `${ORIGIN}/api/widget/${agentId}/conversations/${conversationId}/csat`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              origin: SITE,
              "x-visitor-token": token,
              "cf-ipcountry": country,
            },
            body: JSON.stringify({ rating: "up" }),
          },
        );

      const blocked = await rate("EG");
      expect(blocked.status).toBe(403);
      expect(refusalSchema.parse(await blocked.json()).code).toBe(
        COUNTRY_BLOCKED_CODE,
      );
      // Same request from an allowed country reaches the handler (the
      // conversation is open, so it cannot be rated yet).
      expect((await rate("SA")).status).toBe(409);
    });
  });

  describe("allow list", () => {
    it("saves the rule", async () => {
      expect(
        (await patchAccess({ mode: "allow", countries: ["SA", "AE"] })).status,
      ).toBe(200);
    });

    it("serves only the listed countries", async () => {
      const before = modelCalls.count;
      const refused = await startTurn(`vis_allow_eg${RUN_ID}`, {
        "cf-ipcountry": "EG",
      });
      expect(refused.status).toBe(403);
      expect(refusalSchema.parse(await refused.json()).code).toBe(
        COUNTRY_BLOCKED_CODE,
      );
      expect(modelCalls.count).toBe(before);

      const served = await startTurn(`vis_allow_ae${RUN_ID}`, {
        "cf-ipcountry": "AE",
      });
      expect(served.status).toBe(200);
      await served.text();
      expect(modelCalls.count).toBe(before + 1);
    });

    it("turning the rule off serves everyone again", async () => {
      expect(
        (await patchAccess({ mode: "off", countries: ["SA", "AE"] })).status,
      ).toBe(200);
      const res = await startTurn(`vis_off${RUN_ID}`, {
        "cf-ipcountry": "EG",
      });
      expect(res.status).toBe(200);
      await res.text();
    });
  });
});
