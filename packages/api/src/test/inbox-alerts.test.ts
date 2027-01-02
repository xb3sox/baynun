/**
 * Issue #1061: every way a conversation lands on a person alerts that person
 * once in the bell. Real HTTP calls through `appRouter` with Better Auth
 * sessions, the real worker pass for rules and the real handoff transitions.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  allowedDomain,
  automationRule,
  conversation,
  member,
  message,
  notification,
  organization,
  team,
  teamMember,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  recordVisitorMessage,
  transitionConversation,
} from "../modules/escalation/handoff";
import { processDueAutomationEvents } from "../modules/inbox/automation-worker";
import { issueVisitorToken } from "../modules/widget/visitor-token";

const ORIGIN = "http://localhost:3000";
const SITE = "https://shop.alerts-example.com";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const NEEDS_PERSON = "A conversation needs a person";
const ASSIGNED = "A conversation was assigned to you";
const REPLIED = "A customer wrote in a conversation you handle";

interface Actor {
  id: string;
  cookie: string;
}

interface Alert {
  id: string;
  title: string;
  resourceRef: string | null;
}

const userIds: string[] = [];
const orgIds: string[] = [];
let owner: Actor;
let sara: Actor;
let omar: Actor;
let ownerB: Actor;
let orgA: string;
let orgB: string;
let agentA: string;
let teamA: string;

async function signIn(name: string): Promise<Actor> {
  const email = `alerts-${name}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name },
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

async function call<T = Record<string, unknown>>(
  actor: Actor,
  method: string,
  path: string,
  body?: unknown,
  status = 200,
): Promise<T> {
  const res = await appRouter.request(`${ORIGIN}${path}`, {
    method,
    headers: {
      cookie: actor.cookie,
      origin: ORIGIN,
      "content-type": "application/json",
    },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const text = await res.text();
  expect({ status: res.status, text }).toMatchObject({ status });
  return JSON.parse(text) as T;
}

async function createOrg(actor: Actor, slug: string) {
  const { id } = await call<{ id: string }>(
    actor,
    "POST",
    "/api/auth/organization/create",
    { name: slug, slug },
  );
  orgIds.push(id);
  return id;
}

const inbox = (orgId: string) => `/api/organizations/${orgId}/inbox`;
const one = (id: string) => `${inbox(orgA)}/conversations/${id}`;

/** The titles of the user's unread bell alerts about the conversation. */
async function bell(actor: Actor, conversationId: string, orgId = orgA) {
  const { notifications } = await call<{ notifications: Alert[] }>(
    actor,
    "GET",
    `${inbox(orgId)}/notifications?unread=true&limit=100`,
  );
  return notifications
    .filter((row) => row.resourceRef === conversationId)
    .map((row) => row.title);
}

const bells = async (conversationId: string) => ({
  owner: await bell(owner, conversationId),
  sara: await bell(sara, conversationId),
  omar: await bell(omar, conversationId),
});

/** What the open thread polls: the user's newest unread alert about it. */
const openAlert = async (actor: Actor, id: string) =>
  (
    await call<{ conversation: { unreadAlertId: string | null } }>(
      actor,
      "GET",
      one(id),
    )
  ).conversation.unreadAlertId;

async function seed(values: Partial<typeof conversation.$inferInsert> = {}) {
  const status = values.status ?? "active";
  const [row] = await db
    .insert(conversation)
    .values({
      workspaceId: orgA,
      agentId: agentA,
      visitorId: `vis-${crypto.randomUUID().slice(0, 8)}`,
      channel: "widget",
      handlingMode: status === "active" || status === "closed" ? "ai" : "human",
      ...values,
      status,
    })
    .returning({ id: conversation.id });
  return row!.id;
}

const write = (conversationId: string, content = "Hello?") =>
  recordVisitorMessage({ workspaceId: orgA, conversationId, content });

const escalate = (conversationId: string) =>
  transitionConversation({
    workspaceId: orgA,
    conversationId,
    event: "escalate",
    actor: { type: "system" },
    reason: "user_request",
  });

/** Runs worker passes until the workspace's queue is empty. */
async function drain() {
  for (let pass = 0; pass < 20; pass += 1) {
    const result = await processDueAutomationEvents({ workspaceId: orgA });
    if (result.claimed === 0) return;
  }
  throw new Error("Automation queue did not drain");
}

const createRule = (actions: Record<string, unknown>[]) =>
  call(
    owner,
    "POST",
    `/api/organizations/${orgA}/automation/rules`,
    {
      name: `Rule ${crypto.randomUUID().slice(0, 6)}`,
      event: "message_received",
      conditions: [],
      actions,
    },
    201,
  );

async function runMacro(
  actor: Actor,
  conversationId: string,
  actions: Record<string, unknown>[],
) {
  const { macro } = await call<{ macro: { id: string } }>(
    owner,
    "POST",
    `/api/organizations/${orgA}/automation/macros`,
    { name: `Macro ${crypto.randomUUID().slice(0, 6)}`, actions },
    201,
  );
  await call(
    actor,
    "POST",
    `/api/organizations/${orgA}/automation/macros/${macro.id}/run`,
    { conversationId },
  );
}

beforeAll(async () => {
  [owner, sara, omar, ownerB] = await Promise.all([
    signIn("owner"),
    signIn("sara"),
    signIn("omar"),
    signIn("owner-b"),
  ]);
  orgA = await createOrg(owner, `alerts-a-${RUN_ID}`);
  orgB = await createOrg(ownerB, `alerts-b-${RUN_ID}`);
  for (const { id } of [sara, omar]) {
    await auth.api.addMember({
      body: { userId: id, organizationId: orgA, role: "member" },
    });
  }
  const [row] = await db
    .insert(agent)
    .values({
      workspaceId: orgA,
      name: "A",
      slug: `alerts-${RUN_ID}`,
      status: "active",
    })
    .returning({ id: agent.id });
  agentA = row!.id;
  await db
    .insert(allowedDomain)
    .values({ agentId: agentA, domain: new URL(SITE).host });
  teamA = `alerts-team-${RUN_ID}`;
  await db.insert(team).values({
    id: teamA,
    name: "Support",
    organizationId: orgA,
    createdAt: new Date(),
  });
  await db
    .insert(teamMember)
    .values({ id: `${teamA}-sara`, teamId: teamA, userId: sara.id });
  await db
    .update(member)
    .set({ inboxOnline: true })
    .where(and(eq(member.organizationId, orgA), eq(member.userId, sara.id)));
}, 60_000);

beforeEach(async () => {
  await db.delete(conversation).where(eq(conversation.workspaceId, orgA));
  await db.delete(notification).where(eq(notification.workspaceId, orgA));
});

afterEach(async () => {
  await db.delete(automationRule).where(eq(automationRule.workspaceId, orgA));
  await db
    .update(agent)
    .set({ defaultTeamId: null })
    .where(eq(agent.id, agentA));
});

afterAll(async () => {
  if (orgIds.length) {
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
});

describe("Issue #1061: handoffs", () => {
  it("a rule that hands off alerts the workspace once", async () => {
    await createRule([{ type: "handoff" }]);
    const id = await seed();
    await write(id);
    await drain();
    expect(await bells(id)).toEqual({
      owner: [NEEDS_PERSON],
      sara: [NEEDS_PERSON],
      omar: [NEEDS_PERSON],
    });
  });

  it("a macro that hands off alerts the workspace once", async () => {
    const id = await seed();
    await runMacro(omar, id, [{ type: "handoff" }]);
    expect(await bell(sara, id)).toEqual([NEEDS_PERSON]);
  });

  it("a handoff routed to a teammate alerts only them, once", async () => {
    await db
      .update(agent)
      .set({ defaultTeamId: teamA })
      .where(eq(agent.id, agentA));
    const id = await seed();
    await escalate(id);
    expect(await bells(id)).toEqual({
      owner: [],
      sara: [NEEDS_PERSON],
      omar: [],
    });
  });

  it("a rule that hands off and assigns leaves one alert, in either order", async () => {
    const handoff = { type: "handoff" };
    const assign = { type: "assign_user", userId: sara.id };
    for (const [actions, title] of [
      [[handoff, assign], ASSIGNED],
      [[assign, handoff], NEEDS_PERSON],
    ] as const) {
      await createRule([...actions]);
      const id = await seed();
      await write(id);
      await drain();
      expect(await bells(id)).toEqual({ owner: [], sara: [title], omar: [] });
      await db
        .delete(automationRule)
        .where(eq(automationRule.workspaceId, orgA));
    }
  });

  it("a merged conversation that reopens alerts about the thread staff see", async () => {
    const target = await seed({ status: "human_handling" });
    const merged = await seed({ status: "closed", mergedIntoId: target });
    await write(merged);
    const again = await write(merged, "Still there?");
    expect(await bell(sara, target)).toEqual([NEEDS_PERSON]);
    expect(await bell(sara, merged)).toEqual([]);

    // Read on the thread staff open; the customer keeps writing on the old one.
    await call(sara, "POST", `${one(target)}/read`, {
      throughMessageId: again.messageId,
    });
    await write(merged, "Hello?");
    expect(await bell(sara, target)).toEqual([REPLIED]);
  });

  it.each(["active", "closed"] as const)(
    "a chat merged into one that is %s keeps alerting while it waits",
    async (status) => {
      const target = await seed({ status, assignedUserId: sara.id });
      const merged = await seed({ status: "closed", mergedIntoId: target });
      const first = await write(merged);
      expect(first).toMatchObject({ status: "waiting", aiAnswers: false });
      expect(await bell(sara, target)).toEqual([NEEDS_PERSON]);

      await call(sara, "POST", `${one(target)}/read`, {
        throughMessageId: first.messageId,
      });
      expect(await bell(sara, target)).toEqual([]);
      await write(merged, "Still there?");
      await write(merged, "Hello?");
      expect(await bells(target)).toEqual({
        owner: [],
        sara: [REPLIED],
        omar: [],
      });
      expect(await bell(sara, merged)).toEqual([]);
    },
  );

  it("two handoffs at once alert once", async () => {
    const id = await seed();
    const results = await Promise.allSettled([escalate(id), escalate(id)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await bell(sara, id)).toEqual([NEEDS_PERSON]);
  });
});

describe("Issue #1061: assignment", () => {
  const assign = (actor: Actor, id: string, userId: string | null) =>
    call(actor, "POST", `${one(id)}/assign`, { userId });

  it("alerts the assignee once, also when the request is repeated", async () => {
    const id = await seed({ status: "waiting" });
    await Promise.all([assign(owner, id, sara.id), assign(owner, id, sara.id)]);
    await assign(owner, id, sara.id);
    expect(await bells(id)).toEqual({ owner: [], sara: [ASSIGNED], omar: [] });
  });

  it("moves the alert with the conversation when it is reassigned", async () => {
    const id = await seed({ status: "waiting" });
    await assign(owner, id, sara.id);
    await assign(owner, id, omar.id);
    expect(await bells(id)).toEqual({ owner: [], sara: [], omar: [ASSIGNED] });
  });

  it("does not alert someone who takes the conversation themselves", async () => {
    const id = await seed();
    await escalate(id);
    await assign(sara, id, sara.id);
    expect(await bells(id)).toEqual({ owner: [], sara: [], omar: [] });
  });

  it("alerts everyone again when a waiting conversation loses its assignee", async () => {
    const id = await seed();
    await escalate(id);
    await assign(owner, id, sara.id);
    await assign(owner, id, null);
    const now = await bells(id);
    expect(now.owner).toEqual([NEEDS_PERSON]);
    expect(now.omar).toEqual([NEEDS_PERSON]);
  });

  it("alerts the workspace when the assignee left it", async () => {
    const id = await seed({ assignedUserId: ownerB.id });
    await escalate(id);
    expect(await bell(sara, id)).toEqual([NEEDS_PERSON]);
  });

  it("alerts the teammate a team, a rule or a macro picks", async () => {
    const byTeam = await seed({ status: "waiting" });
    await call(owner, "POST", `${one(byTeam)}/team`, { teamId: teamA });
    expect(await bells(byTeam)).toEqual({
      owner: [],
      sara: [ASSIGNED],
      omar: [],
    });

    const byMacro = await seed({ status: "waiting" });
    await runMacro(omar, byMacro, [{ type: "assign_team", teamId: teamA }]);
    expect(await bell(sara, byMacro)).toEqual([ASSIGNED]);

    await createRule([{ type: "assign_user", userId: sara.id }]);
    const byRule = await seed();
    await write(byRule);
    await write(byRule, "Again");
    await drain();
    expect(await bell(sara, byRule)).toEqual([ASSIGNED]);
  });

  it("alerts the assignee of a child ticket", async () => {
    const parent = await seed({ status: "human_handling" });
    const { conversation: child } = await call<{
      conversation: { id: string };
    }>(
      owner,
      "POST",
      `${one(parent)}/children`,
      { title: "Refund", assigneeId: sara.id },
      201,
    );
    expect(await bells(child.id)).toEqual({
      owner: [],
      sara: [ASSIGNED],
      omar: [],
    });
  });

  it("opening a ticket without messages clears its assignment alert", async () => {
    const parent = await seed({ status: "human_handling" });
    const { conversation: child } = await call<{
      conversation: { id: string };
    }>(
      owner,
      "POST",
      `${one(parent)}/children`,
      { title: "Refund", assigneeId: sara.id },
      201,
    );
    const openEmpty = (actor: Actor, status = 200) =>
      call(
        actor,
        "POST",
        `${one(child.id)}/read`,
        { throughMessageId: null },
        status,
      );
    // Another teammate opening it leaves the alert alone; outsiders cannot.
    await openEmpty(omar);
    await openEmpty(ownerB, 403);
    expect(await bell(sara, child.id)).toEqual([ASSIGNED]);
    await openEmpty(sara);
    expect(await bell(sara, child.id)).toEqual([]);
  });

  it("a thread seen empty keeps the alert for a message that came since", async () => {
    const id = await seed({ status: "human_handling" });
    await assign(owner, id, sara.id);
    await write(id);
    await call(sara, "POST", `${one(id)}/read`, { throughMessageId: null });
    expect(await bell(sara, id)).toEqual([ASSIGNED]);
    const [row] = await db
      .select({ unread: conversation.unreadCount })
      .from(conversation)
      .where(eq(conversation.id, id));
    expect(row?.unread).toBe(1);
  });

  it("a workspace cannot mark another one's empty ticket read", async () => {
    const id = await seed({ status: "human_handling" });
    await assign(owner, id, sara.id);
    await call(
      ownerB,
      "POST",
      `/api/organizations/${orgB}/inbox/conversations/${id}/read`,
      { throughMessageId: null },
      404,
    );
    expect(await bell(sara, id)).toEqual([ASSIGNED]);
  });
});

describe("Issue #1061: messages after a takeover", () => {
  const takeOver = (actor: Actor, id: string) =>
    call(actor, "POST", `${one(id)}/takeover`);
  const readThrough = (actor: Actor, id: string, messageId: string) =>
    call(actor, "POST", `${one(id)}/read`, { throughMessageId: messageId });

  it("alert the teammate who took over, once until they look", async () => {
    const id = await seed();
    await escalate(id);
    await takeOver(sara, id);
    // Taking it over answers the handoff alert.
    expect(await bells(id)).toEqual({ owner: [], sara: [], omar: [] });

    await Promise.all([write(id, "one"), write(id, "two")]);
    const last = await write(id, "three");
    expect(await bells(id)).toEqual({ owner: [], sara: [REPLIED], omar: [] });

    // Another teammate opening the thread leaves the alert alone.
    await readThrough(omar, id, last.messageId);
    expect(await bell(sara, id)).toEqual([REPLIED]);
    await readThrough(sara, id, last.messageId);
    expect(await bell(sara, id)).toEqual([]);

    await write(id, "Are you there?");
    expect(await bell(sara, id)).toEqual([REPLIED]);
  });

  it("reading through an older message keeps the alert for the newer one", async () => {
    const id = await seed();
    await takeOver(sara, id);
    const seen = await write(id, "one");
    const unseen = await write(id, "two");
    await readThrough(sara, id, seen.messageId);
    expect(await bell(sara, id)).toEqual([REPLIED]);
    await readThrough(sara, id, unseen.messageId);
    expect(await bell(sara, id)).toEqual([]);
  });

  it("opening a conversation with nothing unread clears its assignment alert", async () => {
    const id = await seed({ status: "human_handling" });
    const seen = await write(id);
    await readThrough(owner, id, seen.messageId);
    await call(owner, "POST", `${one(id)}/assign`, { userId: sara.id });
    expect(await bell(sara, id)).toEqual([ASSIGNED]);
    await readThrough(sara, id, seen.messageId);
    expect(await bell(sara, id)).toEqual([]);
    await write(id, "Are you there?");
    expect(await bell(sara, id)).toEqual([REPLIED]);
  });

  it("a staff reply clears the alert, so the next message alerts again", async () => {
    const id = await seed();
    await takeOver(sara, id);
    await write(id);
    await call(sara, "POST", `${one(id)}/messages`, { content: "Hi" }, 201);
    expect(await bell(sara, id)).toEqual([]);
    await write(id, "Thanks, one more thing");
    expect(await bell(sara, id)).toEqual([REPLIED]);
  });

  it("a message from the website chat alerts once, also when it is retried", async () => {
    const visitorId = `vis_${RUN_ID}`;
    const id = await seed({
      visitorId,
      status: "human_handling",
      assignedUserId: sara.id,
    });
    const token = issueVisitorToken(
      { workspaceId: orgA, agentId: agentA, conversationId: id },
      visitorId,
    );
    const post = (body: Record<string, unknown>) =>
      appRouter.request(`${ORIGIN}/api/widget/${agentA}/chat/stream`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: SITE,
          "x-visitor-token": token,
        },
        body: JSON.stringify({
          conversationId: id,
          messages: [{ role: "user", content: "Any news?" }],
          ...body,
        }),
      });
    expect((await post({})).status).toBe(200);
    expect(await bells(id)).toEqual({ owner: [], sara: [REPLIED], omar: [] });

    const [stored] = await db
      .select({ id: message.id })
      .from(message)
      .where(eq(message.conversationId, id));
    await readThrough(sara, id, stored!.id);
    expect((await post({ retryOfMessageId: stored!.id })).status).toBe(200);
    expect(await bell(sara, id)).toEqual([]);
  });

  it("a channel redelivery does not alert again", async () => {
    const id = await seed({
      status: "human_handling",
      assignedUserId: sara.id,
    });
    const input = {
      workspaceId: orgA,
      conversationId: id,
      content: "Hello",
      providerMessageId: `alerts-${RUN_ID}`,
    };
    const { messageId } = await recordVisitorMessage(input);
    await readThrough(sara, id, messageId);
    await expect(recordVisitorMessage(input)).rejects.toMatchObject({
      cause: { code: "23505" },
    });
    expect(await bell(sara, id)).toEqual([]);
  });

  it("an AI-answered message alerts nobody", async () => {
    const id = await seed({ assignedUserId: sara.id });
    await write(id);
    expect(await bells(id)).toEqual({ owner: [], sara: [], omar: [] });
  });
});

describe("Issue #1061: messages while a conversation waits", () => {
  const readThrough = (actor: Actor, id: string, messageId: string) =>
    call(actor, "POST", `${one(id)}/read`, { throughMessageId: messageId });

  it("alert whoever read the handoff again, and nobody twice", async () => {
    const id = await seed();
    const first = await write(id, "A person, please");
    await escalate(id);
    // The handoff alert stands for what is written until someone looks.
    await write(id, "Anyone?");
    const everyone = [NEEDS_PERSON];
    expect(await bells(id)).toEqual({
      owner: everyone,
      sara: everyone,
      omar: everyone,
    });
    await readThrough(sara, id, first.messageId);
    expect(await bell(sara, id)).toEqual([NEEDS_PERSON]);

    const last = await write(id, "Hello?");
    await readThrough(sara, id, last.messageId);
    expect(await bell(sara, id)).toEqual([]);
    await Promise.all([write(id, "one"), write(id, "two")]);
    const latest = await write(id, "three");
    expect(await bells(id)).toEqual({
      owner: everyone,
      sara: [REPLIED],
      omar: everyone,
    });

    // The others open it too: one look clears everything they had.
    await readThrough(omar, id, latest.messageId);
    expect(await bell(omar, id)).toEqual([]);
    await write(id, "four");
    expect(await bells(id)).toEqual({
      owner: everyone,
      sara: [REPLIED],
      omar: [REPLIED],
    });
  });

  it("alert only the teammate a handoff was routed to", async () => {
    await db
      .update(agent)
      .set({ defaultTeamId: teamA })
      .where(eq(agent.id, agentA));
    const id = await seed();
    await escalate(id);
    const seen = await write(id);
    expect(await bells(id)).toEqual({
      owner: [],
      sara: [NEEDS_PERSON],
      omar: [],
    });
    await readThrough(sara, id, seen.messageId);
    await write(id, "Still there?");
    await write(id, "Hello?");
    expect(await bells(id)).toEqual({ owner: [], sara: [REPLIED], omar: [] });
  });

  it("leave the others one alert each when the assignee is taken off", async () => {
    await db
      .update(agent)
      .set({ defaultTeamId: teamA })
      .where(eq(agent.id, agentA));
    const waiting = await seed();
    await escalate(waiting);
    // Nobody but the assignee ever had an alert about this one.
    const handled = await seed({
      status: "human_handling",
      assignedUserId: sara.id,
    });
    for (const id of [waiting, handled]) {
      for (const content of ["one", "two", "three"]) {
        const { messageId } = await write(id, content);
        await readThrough(sara, id, messageId);
      }
      await write(id, "four");
      expect(await bells(id)).toEqual({ owner: [], sara: [REPLIED], omar: [] });
      await call(owner, "POST", `${one(id)}/assign`, { userId: null });
    }
    expect(await bells(waiting)).toEqual({
      owner: [NEEDS_PERSON],
      sara: [REPLIED],
      omar: [NEEDS_PERSON],
    });
    expect(await bells(handled)).toEqual({
      owner: [REPLIED],
      sara: [REPLIED],
      omar: [REPLIED],
    });
  });
});

describe("Issue #1061: tenancy", () => {
  it("another workspace neither sees nor marks an alert", async () => {
    const id = await seed();
    await escalate(id);
    const [alert] = await db
      .select({ id: notification.id })
      .from(notification)
      .where(
        and(
          eq(notification.workspaceId, orgA),
          eq(notification.resourceRef, id),
        ),
      );
    expect(await bell(ownerB, id, orgB)).toEqual([]);
    await call(ownerB, "GET", `${inbox(orgA)}/notifications`, undefined, 403);
    await call(
      ownerB,
      "POST",
      `${inbox(orgB)}/notifications/${alert!.id}/read`,
      {},
      404,
    );
    expect(await bell(sara, id)).toEqual([NEEDS_PERSON]);
  });

  it("a teammate cannot mark an alert that is not theirs", async () => {
    const id = await seed({ assignedUserId: sara.id });
    await escalate(id);
    const [alert] = await db
      .select({ id: notification.id })
      .from(notification)
      .where(eq(notification.resourceRef, id));
    await call(
      omar,
      "POST",
      `${inbox(orgA)}/notifications/${alert!.id}/read`,
      {},
      404,
    );
    // "Mark all" only covers what the user sees.
    await call(omar, "POST", `${inbox(orgA)}/notifications/read`);
    await db
      .update(conversation)
      .set({ assignedUserId: null })
      .where(eq(conversation.id, id));
    expect(await bell(omar, id)).toEqual([NEEDS_PERSON]);
  });
});

describe("Issue #1061: alerts while the thread is open", () => {
  const readThrough = (
    actor: Actor,
    id: string,
    throughMessageId: string | null,
  ) => call(actor, "POST", `${one(id)}/read`, { throughMessageId });
  const newestMessage = async (id: string) => {
    const { messages } = await call<{ messages: { id: string }[] }>(
      owner,
      "GET",
      `${one(id)}/messages`,
    );
    return messages.at(-1)!.id;
  };

  it("an assignment shows to its assignee until seen, then a reply alerts again", async () => {
    const id = await seed({ status: "human_handling" });
    const seen = await write(id);
    for (const actor of [owner, sara]) {
      await readThrough(actor, id, seen.messageId);
      expect(await openAlert(actor, id)).toBeNull();
    }

    await call(owner, "POST", `${one(id)}/assign`, { userId: sara.id });
    expect(await openAlert(sara, id)).toEqual(expect.any(String));
    expect(await openAlert(owner, id)).toBeNull();
    expect(await openAlert(omar, id)).toBeNull();

    await readThrough(sara, id, seen.messageId);
    expect(await openAlert(sara, id)).toBeNull();
    await write(id, "Are you there?");
    expect(await bell(sara, id)).toEqual([REPLIED]);
  });

  it("a handoff counts as seen only once its place in the thread is", async () => {
    const id = await seed();
    const seen = await write(id, "A person, please");
    await readThrough(sara, id, seen.messageId);
    await escalate(id);
    const alertId = await openAlert(sara, id);
    expect(alertId).toEqual(expect.any(String));

    // The thread on screen still ends before the handoff.
    for (const before of [seen.messageId, null]) {
      await readThrough(sara, id, before);
      expect(await openAlert(sara, id)).toBe(alertId);
    }

    await readThrough(sara, id, await newestMessage(id));
    expect(await openAlert(sara, id)).toBeNull();
    expect(await openAlert(omar, id)).toBe(alertId);
    await write(id, "Hello?");
    expect(await bell(sara, id)).toEqual([REPLIED]);
  });

  it("another workspace gets no answer about the alert", async () => {
    const id = await seed();
    await escalate(id);
    await call(ownerB, "GET", one(id), undefined, 403);
    await call(
      ownerB,
      "GET",
      `${inbox(orgB)}/conversations/${id}`,
      undefined,
      404,
    );
    expect(await openAlert(owner, id)).toEqual(expect.any(String));
  });
});
