import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { eq, inArray } from "@workspace/db";
import {
  conversation,
  message,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);

const createdOrgIds: string[] = [];
const createdUserIds: string[] = [];

async function createOwner(label: string) {
  const email = `oa-${label}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: `Agent Stats ${label}` },
  });
  createdUserIds.push(signUp.user.id);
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
      name: `OA Org ${label} ${RUN_ID}`,
      slug: `oa-${label}-${RUN_ID}`,
      userId: signUp.user.id,
    },
  });
  if (!org) throw new Error("Failed to create test organization");
  createdOrgIds.push(org.id);
  return { cookie, orgId: org.id };
}

const statsSchema = z.object({
  days: z.number(),
  agents: z.array(
    z.object({
      agentId: z.string(),
      conversations: z.number(),
      aiReplies: z.number(),
      unanswered: z.number(),
      lastConversationAt: z.string().nullable(),
    }),
  ),
});

describe("overview per-agent stats", () => {
  let a: { cookie: string; orgId: string };
  let b: { cookie: string; orgId: string };
  let agentId = "";
  let quietAgentId = "";

  const get = (ctx: { cookie: string; orgId: string }) =>
    appRouter.request(
      `${ORIGIN}/api/organizations/${ctx.orgId}/overview/agents`,
      { headers: { origin: ORIGIN, cookie: ctx.cookie } },
    );

  const createAgent = async (name: string) => {
    const res = await appRouter.request(
      `${ORIGIN}/api/organizations/${a.orgId}/agents`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          cookie: a.cookie,
        },
        body: JSON.stringify({
          name,
          systemPrompt: "Answer from verified sources only.",
        }),
      },
    );
    if (res.status !== 201) throw new Error(`agent create ${res.status}`);
    return z
      .object({ agent: z.object({ id: z.string() }) })
      .parse(await res.json()).agent.id;
  };

  beforeAll(async () => {
    a = await createOwner("a");
    b = await createOwner("b");
    agentId = await createAgent("Busy Bot");
    quietAgentId = await createAgent("Quiet Bot");
  }, 30_000);

  afterAll(async () => {
    if (createdOrgIds.length > 0) {
      await db
        .delete(organization)
        .where(inArray(organization.id, createdOrgIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(user).where(inArray(user.id, createdUserIds));
    }
  }, 30_000);

  it("counts each agent's last-30-day conversations and AI replies, skipping the playground", async () => {
    const recent = new Date(Date.now() - 2 * 86_400_000);
    const old = new Date(Date.now() - 60 * 86_400_000);
    const [widget, hosted] = await db
      .insert(conversation)
      .values([
        {
          workspaceId: a.orgId,
          agentId,
          visitorId: `vis_${RUN_ID}_w`,
          channel: "widget",
          createdAt: recent,
        },
        {
          workspaceId: a.orgId,
          agentId,
          visitorId: `vis_${RUN_ID}_h`,
          channel: "hosted",
          createdAt: recent,
        },
        {
          workspaceId: a.orgId,
          agentId,
          visitorId: `vis_${RUN_ID}_old`,
          channel: "widget",
          createdAt: old,
        },
        {
          workspaceId: a.orgId,
          agentId,
          visitorId: `vis_${RUN_ID}_pg`,
          channel: "playground",
          createdAt: recent,
        },
      ])
      .returning({ id: conversation.id });
    if (!widget || !hosted) throw new Error("conversations not created");
    await db.insert(message).values([
      {
        conversationId: widget.id,
        senderType: "agent",
        content: "Answer",
        createdAt: recent,
      },
      {
        conversationId: hosted.id,
        senderType: "agent",
        content: "I do not know",
        isRefusal: true,
        createdAt: recent,
      },
      {
        // Refused while embeddings were down: not a knowledge gap (#982).
        conversationId: hosted.id,
        senderType: "agent",
        content: "I do not know",
        isRefusal: true,
        metadata: { degraded: "timeout" },
        createdAt: recent,
      },
      {
        // A stored quota notice is not an AI reply.
        conversationId: widget.id,
        senderType: "agent",
        content: "Quota notice",
        metadata: { quotaExceeded: true },
        createdAt: recent,
      },
    ]);

    const res = await get(a);
    expect(res.status).toBe(200);
    const body = statsSchema.parse(await res.json());
    expect(body.days).toBe(30);
    const busy = body.agents.find((s) => s.agentId === agentId);
    expect(busy).toMatchObject({
      conversations: 2,
      aiReplies: 3,
      unanswered: 1,
      // The same moment on a server in any time zone.
      lastConversationAt: recent.toISOString(),
    });
    expect(busy?.lastConversationAt).not.toBeNull();
    const quiet = body.agents.find((s) => s.agentId === quietAgentId);
    expect(quiet).toMatchObject({
      conversations: 0,
      aiReplies: 0,
      unanswered: 0,
      lastConversationAt: null,
    });
  });

  it("only lists the workspace's own agents, and members only", async () => {
    const other = statsSchema.parse(await (await get(b)).json());
    expect(other.agents.map((s) => s.agentId)).not.toContain(agentId);

    const outsider = await appRouter.request(
      `${ORIGIN}/api/organizations/${a.orgId}/overview/agents`,
      { headers: { origin: ORIGIN, cookie: b.cookie } },
    );
    expect(outsider.status).toBe(403);
  });
});
