/**
 * Issue #105: Analytics per agent and range, and the CSV export. Real HTTP
 * calls through `appRouter` for auth, membership and tenant scoping; the
 * service is called directly with a fixed clock for the period boundaries.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { eq, inArray } from "@workspace/db";
import {
  agent,
  conversation,
  lead,
  message,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { getWorkspaceOverview } from "../modules/overview/service";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const userIds: string[] = [];
const orgIds: string[] = [];

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(label: string): Promise<Actor> {
  const email = `analytics-${label}-${RUN_ID}@example.com`;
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

async function call(actor: Actor, path: string) {
  return appRouter.request(`${ORIGIN}${path}`, {
    headers: { cookie: actor.cookie, origin: ORIGIN },
  });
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
  const { id } = (await res.json()) as { id: string };
  orgIds.push(id);
  return id;
}

let owner: Actor;
let outsider: Actor;
let orgA: string;
let orgB: string;
let agentA: string;
let agentB: string;
let agentOther: string;

describe("Issue #105: analytics per agent and CSV export", () => {
  beforeAll(async () => {
    [owner, outsider] = await Promise.all([
      signIn("owner"),
      signIn("outsider"),
    ]);
    orgA = await createOrg(owner, `analytics-a-${RUN_ID}`);
    orgB = await createOrg(outsider, `analytics-b-${RUN_ID}`);
    const [a, b, other] = await db
      .insert(agent)
      .values([
        { workspaceId: orgA, name: "Sales", slug: `an-a-${RUN_ID}` },
        { workspaceId: orgA, name: "=Support", slug: `an-b-${RUN_ID}` },
        { workspaceId: orgB, name: "Other", slug: `an-o-${RUN_ID}` },
      ])
      .returning();
    agentA = a!.id;
    agentB = b!.id;
    agentOther = other!.id;

    const [convA] = await db
      .insert(conversation)
      .values([
        {
          workspaceId: orgA,
          agentId: agentA,
          visitorId: "va",
          channel: "widget",
          csatRating: "up",
          csatAt: new Date(),
        },
        {
          workspaceId: orgA,
          agentId: agentB,
          visitorId: "vb1",
          channel: "whatsapp",
          csatRating: "down",
          csatAt: new Date(),
        },
        {
          workspaceId: orgA,
          agentId: agentB,
          visitorId: "vb2",
          channel: "widget",
        },
      ])
      .returning();
    await db.insert(message).values([
      { conversationId: convA!.id, senderType: "agent", content: "hi" },
      {
        conversationId: convA!.id,
        senderType: "agent",
        content: "sorry",
        isRefusal: true,
      },
      {
        // Refused while embeddings were down: not a knowledge gap (#982).
        conversationId: convA!.id,
        senderType: "agent",
        content: "sorry",
        isRefusal: true,
        metadata: { degraded: "timeout" },
      },
    ]);
    await db.insert(lead).values({
      workspaceId: orgA,
      agentId: agentB,
      visitorId: "vb1",
      phone: "+966500000105",
    });
  }, 60_000);

  afterAll(async () => {
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  it("scopes the period numbers to one agent", async () => {
    const all = await getWorkspaceOverview(orgA, 7);
    expect(all.totals).toMatchObject({ conversations: 3, leads: 1 });
    expect(all.csat).toEqual({ up: 1, down: 1 });
    expect(all.agents).toEqual(
      expect.arrayContaining([
        { id: agentA, name: "Sales" },
        { id: agentB, name: "=Support" },
      ]),
    );

    const sales = await getWorkspaceOverview(orgA, 7, new Date(), agentA);
    expect(sales.filter).toEqual({ agentId: agentA });
    expect(sales.totals).toEqual({
      conversations: 1,
      handedOff: 0,
      leads: 0,
      appointments: 0,
      aiReplies: 3,
      unanswered: 1,
      // Seeded replies carry no model metadata (issue #102).
      aiModelReplies: 0,
      aiCostUsd: 0,
      aiCredits: 0,
    });
    expect(sales.csat).toEqual({ up: 1, down: 0 });
    expect(sales.channels).toEqual([{ channel: "widget", conversations: 1 }]);

    const support = await getWorkspaceOverview(orgA, 7, new Date(), agentB);
    expect(support.totals).toMatchObject({
      conversations: 2,
      leads: 1,
      aiReplies: 0,
    });
    expect(support.csat).toEqual({ up: 0, down: 1 });
  }, 30_000);

  it("leaves refusals during an outage out of the agent's count", async () => {
    const res = await call(
      owner,
      `/api/organizations/${orgA}/agents/${agentA}/analytics`,
    );
    expect(res.status).toBe(200);
    expect(JSON.stringify(await res.json())).toContain('"refusalCount":1,');
  });

  it("accepts an agent filter over HTTP, only for the workspace's agents", async () => {
    const ok = await call(
      owner,
      `/api/organizations/${orgA}/overview?days=30&agentId=${agentA}`,
    );
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as {
      filter: { agentId: string | null };
      totals: { conversations: number };
    };
    expect(body.filter).toEqual({ agentId: agentA });
    expect(body.totals.conversations).toBe(1);

    // Another workspace's agent is not found, never an empty report.
    const foreign = await call(
      owner,
      `/api/organizations/${orgA}/overview?agentId=${agentOther}`,
    );
    expect(foreign.status).toBe(404);
  }, 30_000);

  it("exports the report as CSV for members only", async () => {
    const path = `/api/organizations/${orgA}/overview/export?days=7&agentId=${agentB}`;
    expect((await call(outsider, path)).status).toBe(403);

    const res = await call(owner, path);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toMatch(
      /^attachment; filename="analytics-7d-.+\.csv"$/,
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
    const lines = (await res.text()).trim().split("\r\n");
    expect(lines[0]).toBe("metric,value,previous_period");
    // Formula-looking agent names are neutralised.
    expect(lines).toContain("agent,'=Support,");
    expect(lines).toContain("conversations,2,0");
    expect(lines).toContain("leads,1,0");
    expect(lines).toContain("csat_down,1,");
    // Daily rows follow the summary.
    expect(lines).toContain("date,conversations,handed_off");
    expect(
      lines.filter((line) => /^\d{4}-\d{2}-\d{2},/.test(line)),
    ).toHaveLength(7);

    const foreign = await call(
      owner,
      `/api/organizations/${orgA}/overview/export?agentId=${agentOther}`,
    );
    expect(foreign.status).toBe(404);
  }, 30_000);
});
