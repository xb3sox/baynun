/**
 * The off switch of an agent: an owner or admin pauses a published agent and
 * turns it on again. While it is paused no model runs for a customer, whose
 * messages still arrive and wait for the team. The provider channels prove
 * the same in their own suites.
 */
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
  allowedDomain,
  auditEvent,
  conversation,
  message,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { getHostedChatFrame } from "../lib/hosted-chat-frame";
import { executeGroundedChatTurn } from "../modules/chat/service";
import { holdAuditChains } from "./audit-chain-hold";
import { handedOff, repliesOf, staffStateOf, TEAM_REPLY } from "./staff-alerts";

import type { StreamGenerationInput } from "../modules/core/contracts";

const ORIGIN = "http://localhost:3000";
const SITE = "https://shop.paused-example.com";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const AI_TEXT = "We open at 9.";

const spy = vi.hoisted(() => ({ modelCalls: 0 }));

vi.mock("../modules/chat/model-gateway", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../modules/chat/model-gateway")>();
  return {
    ...actual,
    createDefaultModelGateway: () => ({
      calculateCost: () => 0.001,
      streamText: async (input: StreamGenerationInput) => {
        spy.modelCalls += 1;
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

vi.mock("../modules/retrieval/retrieval-service", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../modules/retrieval/retrieval-service")
  >()),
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
  }),
}));

interface Actor {
  id: string;
  cookie: string;
}

const userIds: string[] = [];
const orgIds: string[] = [];
const agentSlug = `paused-${RUN_ID}`;
const workspaceSlug = `paused-a-${RUN_ID}`;
let owner: Actor;
let admin: Actor;
let member: Actor;
let outsider: Actor;
let orgId = "";
let otherOrgId = "";
let agentId = "";

async function signIn(label: string): Promise<Actor> {
  const email = `pause-${label}-${RUN_ID}@example.com`;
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

async function createWorkspace(slug: string, ownerId: string) {
  const created = await auth.api.createOrganization({
    body: { name: slug, slug, userId: ownerId },
  });
  if (!created) throw new Error(`Failed to create workspace ${slug}`);
  orgIds.push(created.id);
  return created.id;
}

const request = (actor: Actor, method: string, path: string, body: unknown) =>
  appRouter.request(`${ORIGIN}/api/organizations/${path}`, {
    method,
    headers: {
      cookie: actor.cookie,
      origin: ORIGIN,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

const setStatus = (actor: Actor, status: string, workspaceId = orgId) =>
  request(actor, "PUT", `${workspaceId}/agents/${agentId}/status`, { status });

const statusNow = async () => {
  const [row] = await db
    .select({ status: agent.status })
    .from(agent)
    .where(eq(agent.id, agentId));
  return row?.status;
};

const store = (patch: Partial<typeof agent.$inferInsert>) =>
  db.update(agent).set(patch).where(eq(agent.id, agentId));

interface Session {
  id: string;
  token: string;
}

function send(content: string, session?: Session, extra: object = {}) {
  return appRouter.request(`${ORIGIN}/api/widget/${agentId}/chat/stream`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: SITE,
      ...(session ? { "x-visitor-token": session.token } : {}),
    },
    body: JSON.stringify({
      ...(session ? { conversationId: session.id } : {}),
      locale: "en",
      messages: [{ role: "user", content }],
      ...extra,
    }),
  });
}

const sessionOf = (res: Response): Session => ({
  id: res.headers.get("X-Conversation-Id") ?? "",
  token: res.headers.get("X-Visitor-Token") ?? "",
});

beforeAll(async () => {
  owner = await signIn("owner");
  admin = await signIn("admin");
  member = await signIn("member");
  outsider = await signIn("outsider");
  orgId = await createWorkspace(workspaceSlug, owner.id);
  otherOrgId = await createWorkspace(`paused-b-${RUN_ID}`, outsider.id);
  for (const [actor, role] of [
    [admin, "admin"],
    [member, "member"],
  ] as const) {
    await auth.api.addMember({
      body: { userId: actor.id, organizationId: orgId, role },
    });
  }
  const [created] = await db
    .insert(agent)
    .values({
      workspaceId: orgId,
      name: "Support",
      slug: agentSlug,
      status: "active",
    })
    .returning({ id: agent.id });
  if (!created) throw new Error("agent insert failed");
  agentId = created.id;
  await db
    .insert(allowedDomain)
    .values({ agentId, domain: new URL(SITE).host });
}, 60_000);

beforeEach(async () => {
  spy.modelCalls = 0;
  await store({ status: "active", businessHours: null });
});

afterAll(async () => {
  await db.delete(organization).where(inArray(organization.id, orgIds));
  await db.delete(user).where(inArray(user.id, userIds));
});

describe("pausing an agent", () => {
  it("an owner or admin pauses it and turns it on again, audited once", async () => {
    for (const [actor, status] of [
      [admin, "paused"],
      // A second tap changes nothing.
      [owner, "paused"],
      [admin, "active"],
      [owner, "paused"],
    ] as const) {
      const res = await setStatus(actor, status);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status });
      expect(await statusNow()).toBe(status);
    }
    const events = await db
      .select({ action: auditEvent.action, actorId: auditEvent.actorId })
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgId),
          eq(auditEvent.resourceId, agentId),
        ),
      )
      .orderBy(asc(auditEvent.createdAt));
    expect(events).toEqual([
      { action: "agent.pause", actorId: admin.id },
      { action: "agent.resume", actorId: admin.id },
      { action: "agent.pause", actorId: owner.id },
    ]);
  });

  it("refuses a member and another workspace", async () => {
    expect((await setStatus(member, "paused")).status).toBe(403);
    expect((await setStatus(outsider, "paused")).status).toBe(403);
    // Their own workspace does not hold this agent.
    expect((await setStatus(outsider, "paused", otherOrgId)).status).toBe(404);
    expect(await statusNow()).toBe("active");
  });

  it.each(["draft", "archived"] as const)(
    "leaves a %s agent alone",
    async (status) => {
      await store({ status });
      for (const next of ["paused", "active"]) {
        expect((await setStatus(owner, next)).status).toBe(409);
      }
      expect(await statusNow()).toBe(status);
      expect((await setStatus(owner, status)).status).toBe(422);
    },
  );

  it("lets a new chat in while the switch waits for its audit entry", async () => {
    const hold = await holdAuditChains([orgId]);
    try {
      const paused = setStatus(owner, "paused");
      await hold.waitFor(1);
      // A turn that holds the audit chain and then needs the agent's row
      // would otherwise deadlock with the switch.
      await db.transaction(async (tx) => {
        await tx.execute(sql`set local lock_timeout = '2s'`);
        await tx.insert(conversation).values({
          workspaceId: orgId,
          agentId,
          visitorId: crypto.randomUUID(),
          channel: "widget",
        });
      });
      hold.release();
      expect((await paused).status).toBe(200);
    } finally {
      hold.release();
      await hold.done;
      await store({ status: "active" });
    }
  });
});

describe("a paused agent", () => {
  beforeEach(() => store({ status: "paused" }));

  it.each(["widget", "hosted"] as const)(
    "in the %s chat takes the message for the team, without the AI",
    async (channel) => {
      const res = await send("When do you open?", undefined, { channel });
      expect(res.status).toBe(200);
      expect(res.headers.get("X-Escalated")).toBe("true");
      expect(res.headers.get("X-Out-Of-Hours")).toBeNull();
      expect(await res.text()).toContain(TEAM_REPLY.en);
      const session = sessionOf(res);

      // The next message waits too; nobody is told or alerted twice.
      const next = await send("Hello?", session);
      expect(next.status).toBe(200);
      await next.text();
      expect(await staffStateOf(session.id)).toEqual(
        handedOff("agent_not_live"),
      );
      expect(await repliesOf(session.id)).toEqual([TEAM_REPLY.en]);
      expect(spy.modelCalls).toBe(0);
    },
  );

  it("answers in the customer's language", async () => {
    const res = await send("متى تفتحون؟");
    expect(await res.text()).toContain(TEAM_REPLY.ar);
  });

  it("takes over a chat the AI answered before, and the customer reads the staff reply", async () => {
    await store({ status: "active" });
    const first = await send("When do you open?");
    expect(await first.text()).toContain(AI_TEXT);
    expect(spy.modelCalls).toBe(1);
    const session = sessionOf(first);

    await store({ status: "paused" });
    await (await send("And on Friday?", session)).text();
    expect(spy.modelCalls).toBe(1);
    expect(await staffStateOf(session.id)).toEqual(handedOff("agent_not_live"));

    const replied = await request(
      admin,
      "POST",
      `${orgId}/inbox/conversations/${session.id}/takeover`,
      {},
    );
    expect(replied.status).toBe(200);
    await db.insert(message).values({
      conversationId: session.id,
      senderType: "human",
      content: "We open at 4 on Friday.",
    });
    const read = await appRouter.request(
      `${ORIGIN}/api/widget/${agentId}/conversations/${session.id}/messages`,
      { headers: { origin: SITE, "x-visitor-token": session.token } },
    );
    expect(read.status).toBe(200);
    expect(await read.text()).toContain("We open at 4 on Friday.");
  });

  it("keeps the chat open to customers, without the call button", async () => {
    for (const path of [
      `${agentId}/config`,
      `by-workspace/${workspaceSlug}/${agentSlug}`,
      `by-slug/${agentSlug}?workspace=${workspaceSlug}`,
    ]) {
      const res = await appRouter.request(`${ORIGIN}/api/widget/${path}`, {
        headers: { origin: SITE },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { agent: Record<string, unknown> };
      expect(body.agent).toMatchObject({ id: agentId, voice: false });
      // The dashboard's word for it is not the visitor's business.
      expect(body.agent).not.toHaveProperty("status");
    }
    expect(await getHostedChatFrame({ agentSlug, workspaceSlug })).toEqual({
      agentId,
      domains: [new URL(SITE).host],
    });
  });

  it("outside business hours says the shop is closed", async () => {
    await store({
      businessHours: {
        enabled: true,
        timezone: "UTC",
        schedule: [],
        outOfHoursMessage: "Back on Sunday",
      },
    });
    const res = await send("Hello?");
    expect(res.headers.get("X-Out-Of-Hours")).toBe("true");
    expect(await res.text()).toContain("Back on Sunday");
    expect(spy.modelCalls).toBe(0);
  });

  it("refuses a message through the public API", async () => {
    const created = await request(owner, "POST", `${orgId}/api-keys`, {
      name: "Shop",
    });
    expect(created.status).toBe(201);
    const { secret } = (await created.json()) as { secret: string };
    const res = await appRouter.request(`${ORIGIN}/api/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify({
        publicId: agentId,
        message: "When do you open?",
      }),
    });
    expect(res.status).toBe(409);
    expect(await res.text()).toContain("AGENT_PAUSED");
    expect(spy.modelCalls).toBe(0);
  });

  it("still answers its owner in the test chat", async () => {
    const [found] = await db.select().from(agent).where(eq(agent.id, agentId));
    const res = await executeGroundedChatTurn({
      foundAgent: found!,
      workspaceId: orgId,
      visitorId: "",
      channel: "playground",
      messages: [{ role: "user", content: "When do you open?" }],
    });
    expect(await res.text()).toContain(AI_TEXT);
    expect(spy.modelCalls).toBe(1);
  });

  it("answers customers again once it is on", async () => {
    expect((await setStatus(owner, "active")).status).toBe(200);
    const res = await send("When do you open?");
    expect(await res.text()).toContain(AI_TEXT);
    const [conv] = await db
      .select({ status: conversation.status })
      .from(conversation)
      .where(eq(conversation.id, sessionOf(res).id));
    expect(conv?.status).toBe("active");
  });
});

it("a draft agent has no public chat", async () => {
  await store({ status: "draft" });
  expect((await send("Hello?")).status).toBe(404);
  expect(spy.modelCalls).toBe(0);
});
