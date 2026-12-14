/**
 * Issue #708: the widget chat stream sends `X-Ai-Offline: true` only while
 * chat and embeddings both run offline, so the staging load test can refuse
 * to start when a turn could reach a paid model. Issue #741: widget config
 * sends it too, so the probe never needs a chat turn.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { inArray } from "@workspace/db";
import { agent, allowedDomain, organization, user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";

const state = vi.hoisted(() => ({ offline: true }));

vi.mock("../modules/ai/provider", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/ai/provider")>();
  return { ...actual, isAiOffline: () => state.offline };
});

// No vector search: the header does not depend on what retrieval finds.
vi.mock("../modules/retrieval/retrieval-service", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../modules/retrieval/retrieval-service")
    >();
  return {
    ...actual,
    retrieveWorkspaceChunks: async () => ({
      chunks: [],
      maxDenseScore: 0,
      retrievalMs: 1,
    }),
  };
});

const ORIGIN = "http://localhost:3000";
const SITE = "https://shop.offline-header.example.com";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const orgIds: string[] = [];
const userIds: string[] = [];

describe("widget chat X-Ai-Offline header", () => {
  let agentId = "";

  beforeAll(async () => {
    const signUp = await auth.api.signUpEmail({
      body: {
        email: `offline-header-${RUN_ID}@example.com`,
        password: "TestPassword123!",
        name: "Offline Header Owner",
      },
    });
    userIds.push(signUp.user.id);
    const org = await auth.api.createOrganization({
      body: {
        name: `Offline Header Org ${RUN_ID}`,
        slug: `offline-header-${RUN_ID}`,
        userId: signUp.user.id,
      },
    });
    if (!org) throw new Error("Failed to create test organization");
    orgIds.push(org.id);
    const [created] = await db
      .insert(agent)
      .values({
        workspaceId: org.id,
        name: "Offline Header",
        slug: `offline-header-${RUN_ID}`,
        status: "active",
      })
      .returning();
    if (!created) throw new Error("agent insert failed");
    agentId = created.id;
    await db
      .insert(allowedDomain)
      .values({ agentId, domain: new URL(SITE).host });
  }, 30_000);

  afterAll(async () => {
    if (orgIds.length > 0) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length > 0) {
      await db.delete(user).where(inArray(user.id, userIds));
    }
  }, 30_000);

  const sendTurn = async (visitorId: string) => {
    const res = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/chat/stream`,
      {
        method: "POST",
        headers: { "content-type": "application/json", origin: SITE },
        body: JSON.stringify({
          visitorId,
          messages: [{ role: "user", content: "What are your opening hours?" }],
        }),
      },
    );
    await res.text();
    return res;
  };

  it("is set while chat and embeddings run offline", async () => {
    state.offline = true;
    const res = await sendTurn(`vis_off${RUN_ID}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-ai-offline")).toBe("true");
  });

  it("is absent when a live provider is configured", async () => {
    state.offline = false;
    const res = await sendTurn(`vis_live${RUN_ID}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-ai-offline")).toBeNull();
  });

  const getConfig = () =>
    appRouter.request(`${ORIGIN}/api/widget/${agentId}/config`, {
      headers: { origin: SITE },
    });

  it("widget config says offline without a model call (#741)", async () => {
    state.offline = true;
    const res = await getConfig();
    expect(res.status).toBe(200);
    expect(res.headers.get("x-ai-offline")).toBe("true");
  });

  it("widget config omits it when a live provider is configured (#741)", async () => {
    state.offline = false;
    const res = await getConfig();
    expect(res.status).toBe(200);
    expect(res.headers.get("x-ai-offline")).toBeNull();
  });
});
