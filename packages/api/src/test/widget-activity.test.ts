import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as z from "zod";

import { auth } from "@workspace/auth/server";
import { eq, inArray } from "@workspace/db";
import { agent, conversation, organization, user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);

const createdOrgIds: string[] = [];
const createdUserIds: string[] = [];

async function createOwner(label: string) {
  const email = `wa-${label}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: `Widget Activity ${label}` },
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
      name: `WA Org ${label} ${RUN_ID}`,
      slug: `wa-${label}-${RUN_ID}`,
      userId: signUp.user.id,
    },
  });
  if (!org) throw new Error("Failed to create test organization");
  createdOrgIds.push(org.id);
  return { cookie, orgId: org.id };
}

describe("agent widget-activity", () => {
  let a: { cookie: string; orgId: string };
  let b: { cookie: string; orgId: string };
  let agentId = "";

  const get = (ctx: { cookie: string; orgId: string }) =>
    appRouter.request(
      `${ORIGIN}/api/organizations/${ctx.orgId}/agents/${agentId}/widget-activity`,
      { headers: { origin: ORIGIN, cookie: ctx.cookie } },
    );

  beforeAll(async () => {
    a = await createOwner("a");
    b = await createOwner("b");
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
          name: "Activity Bot",
          slug: `wa-bot-${RUN_ID}`,
          systemPrompt: "Answer from verified sources only.",
        }),
      },
    );
    if (res.status !== 201) throw new Error(`agent create ${res.status}`);
    agentId = z
      .object({ agent: z.object({ id: z.string() }) })
      .parse(await res.json()).agent.id;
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

  it("is null until a widget conversation exists, ignoring other channels", async () => {
    await db.insert(conversation).values({
      workspaceId: a.orgId,
      agentId,
      visitorId: `vis_${RUN_ID}_pg`,
      channel: "playground",
    });
    const empty = await get(a);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({
      lastConversationAt: null,
      embed: null,
    });
  });

  it("returns the newest widget conversation, ignoring newer hosted ones", async () => {
    const older = new Date("2026-01-01T10:00:00.000Z");
    const newest = new Date("2026-01-02T10:00:00.000Z");
    const hosted = new Date("2026-01-03T10:00:00.000Z");
    await db.insert(conversation).values([
      {
        workspaceId: a.orgId,
        agentId,
        visitorId: `vis_${RUN_ID}_w1`,
        channel: "widget",
        createdAt: older,
      },
      {
        workspaceId: a.orgId,
        agentId,
        visitorId: `vis_${RUN_ID}_w2`,
        channel: "widget",
        createdAt: newest,
      },
      {
        workspaceId: a.orgId,
        agentId,
        visitorId: `vis_${RUN_ID}_h`,
        channel: "hosted",
        createdAt: hosted,
      },
    ]);
    const res = await get(a);
    expect(res.status).toBe(200);
    const body = z
      .object({ lastConversationAt: z.string() })
      .parse(await res.json());
    expect(new Date(body.lastConversationAt).toISOString()).toBe(
      newest.toISOString(),
    );
  });

  it("does not leak across workspaces", async () => {
    const res = await appRouter.request(
      `${ORIGIN}/api/organizations/${a.orgId}/agents/${agentId}/widget-activity`,
      { headers: { origin: ORIGIN, cookie: b.cookie } },
    );
    expect(res.status).toBe(403);
    const crossOrg = await get(b);
    expect([403, 404]).toContain(crossOrg.status);
  });

  it("records the allowlisted embedding origin and last-seen, never a refused one", async () => {
    await db
      .update(agent)
      .set({ status: "active" })
      .where(eq(agent.id, agentId));
    const domains = `${ORIGIN}/api/organizations/${a.orgId}/agents/${agentId}/domains`;
    const added = await appRouter.request(domains, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        cookie: a.cookie,
      },
      body: JSON.stringify({ domain: "shop.embed-origin.example.com" }),
    });
    expect(added.status).toBe(201);

    const config = (origin: string) =>
      appRouter.request(`${ORIGIN}/api/widget/${agentId}/config`, {
        headers: { origin },
      });
    const embedSchema = z.object({
      embed: z.object({ origin: z.string(), lastSeenAt: z.string() }),
    });

    const before = Date.now();
    const allowed = await config("https://shop.embed-origin.example.com");
    expect(allowed.status).toBe(200);

    const first = embedSchema.parse(await (await get(a)).json()).embed;
    expect(first.origin).toBe("https://shop.embed-origin.example.com");
    expect(new Date(first.lastSeenAt).getTime()).toBeGreaterThanOrEqual(
      before - 5_000,
    );

    // Refused origins and the app's own preview never overwrite the record.
    expect((await config("https://evil.example.com")).status).toBe(403);
    expect((await config(ORIGIN)).status).toBe(200);
    const after = embedSchema.parse(await (await get(a)).json()).embed;
    expect(after.origin).toBe("https://shop.embed-origin.example.com");

    // Moving to another allowlisted site updates it straight away.
    const second = await appRouter.request(domains, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        cookie: a.cookie,
      },
      body: JSON.stringify({ domain: "blog.embed-origin.example.com" }),
    });
    expect(second.status).toBe(201);
    expect((await config("https://blog.embed-origin.example.com")).status).toBe(
      200,
    );
    const moved = embedSchema.parse(await (await get(a)).json()).embed;
    expect(moved.origin).toBe("https://blog.embed-origin.example.com");

    // Another workspace cannot read it.
    const crossOrg = await get(b);
    expect([403, 404]).toContain(crossOrg.status);
  });

  it("clears the embed record when its domain leaves the allowlist", async () => {
    const domains = `${ORIGIN}/api/organizations/${a.orgId}/agents/${agentId}/domains`;
    const headers = {
      "content-type": "application/json",
      origin: ORIGIN,
      cookie: a.cookie,
    };
    const list = z
      .object({
        domains: z.array(z.object({ id: z.string(), domain: z.string() })),
      })
      .parse(await (await appRouter.request(domains, { headers })).json());
    const idOf = (name: string) => {
      const entry = list.domains.find((d) => d.domain === name);
      if (!entry) throw new Error(`missing domain ${name}`);
      return entry.id;
    };
    const embedOrigin = async () =>
      z
        .object({ embed: z.object({ origin: z.string() }).nullable() })
        .parse(await (await get(a)).json()).embed?.origin ?? null;

    expect(await embedOrigin()).toBe("https://blog.embed-origin.example.com");

    // Removing an unrelated domain keeps the record.
    const unrelated = await appRouter.request(
      `${domains}/${idOf("shop.embed-origin.example.com")}`,
      { method: "DELETE", headers },
    );
    expect(unrelated.status).toBe(200);
    expect(await embedOrigin()).toBe("https://blog.embed-origin.example.com");

    // Removing the embedding domain clears it.
    const removed = await appRouter.request(
      `${domains}/${idOf("blog.embed-origin.example.com")}`,
      { method: "DELETE", headers },
    );
    expect(removed.status).toBe(200);
    expect(await embedOrigin()).toBeNull();
  });

  it("lists, adds and removes allowed domains for the Deploy tab", async () => {
    const base = `${ORIGIN}/api/organizations/${a.orgId}/agents/${agentId}/domains`;
    const headers = {
      "content-type": "application/json",
      origin: ORIGIN,
      cookie: a.cookie,
    };
    const added = await appRouter.request(base, {
      method: "POST",
      headers,
      body: JSON.stringify({ domain: "shop.deploy-tab.example.com" }),
    });
    expect(added.status).toBe(201);
    const { domain } = z
      .object({ domain: z.object({ id: z.string() }) })
      .parse(await added.json());

    const dup = await appRouter.request(base, {
      method: "POST",
      headers,
      body: JSON.stringify({ domain: "shop.deploy-tab.example.com" }),
    });
    expect(dup.status).toBe(409);

    const list = await appRouter.request(base, { headers });
    expect(list.status).toBe(200);

    const removed = await appRouter.request(`${base}/${domain.id}`, {
      method: "DELETE",
      headers,
    });
    expect(removed.status).toBe(200);
  });
});
