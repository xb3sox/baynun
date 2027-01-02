/**
 * Issue #1050: the team gets one email when a customer asked for a person and
 * nobody replied for a few minutes. Real database and the real handoff
 * transitions; the mail provider is a recording fake.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { and, eq, inArray, isNotNull, sql } from "@workspace/db";
import {
  agent,
  conversation,
  member,
  message,
  organization,
  team,
  teamMember,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { config as i18nConfig } from "@workspace/i18n";

import {
  DEMO_WORKSPACE_ID,
  DEMO_WORKSPACE_NAME,
  DEMO_WORKSPACE_SLUG,
} from "../modules/demo/config";
import { transitionConversation } from "../modules/escalation/handoff";
import {
  HANDOFF_EMAIL_MAX_ATTEMPTS,
  sweepHandoffEmails,
} from "../modules/escalation/waiting-email";

import type { HandoffEvent } from "../modules/escalation/handoff";
import type { HandoffEmail } from "../modules/escalation/waiting-email";

const RUN_ID = crypto.randomUUID().slice(0, 8);
const APP = "https://app.baynun.example";
const orgIds: string[] = [];
const userIds: string[] = [];

const emailOf = (userId: string) => `${userId}@example.com`;

async function createUser(
  label: string,
  values: Partial<typeof user.$inferInsert> = {},
) {
  const id = `hw-${label}-${RUN_ID}`;
  await db.insert(user).values({
    id,
    name: label,
    email: emailOf(id),
    emailVerified: true,
    ...values,
  });
  userIds.push(id);
  return id;
}

async function createWorkspace(label: string) {
  const id = `hw-org-${label}-${RUN_ID}`;
  await db.insert(organization).values({
    id,
    name: `Workspace ${label}`,
    slug: id,
    createdAt: new Date(),
  });
  orgIds.push(id);
  const [row] = await db
    .insert(agent)
    .values({ workspaceId: id, name: `Agent ${label}`, slug: id })
    .returning({ id: agent.id });
  return { id, agentId: row!.id };
}

const addMember = (
  workspaceId: string,
  userId: string,
  role: string,
  values: Partial<typeof member.$inferInsert> = {},
) =>
  db.insert(member).values({
    id: `${workspaceId}-${userId}`,
    organizationId: workspaceId,
    userId,
    role,
    createdAt: new Date(),
    ...values,
  });

async function createTeam(workspaceId: string, name: string, users: string[]) {
  const id = `hw-team-${name}-${RUN_ID}`;
  await db.insert(team).values({
    id,
    name,
    organizationId: workspaceId,
    createdAt: new Date(),
  });
  if (users.length > 0) {
    await db
      .insert(teamMember)
      .values(
        users.map((userId) => ({ id: `${id}-${userId}`, teamId: id, userId })),
      );
  }
  return id;
}

let a: { id: string; agentId: string };
let b: { id: string; agentId: string };
let owner: string;
let admin: string;
let staff1: string;
let staff2: string;
let ownerB: string;

async function createConversation(
  values: Partial<typeof conversation.$inferInsert> = {},
) {
  const [row] = await db
    .insert(conversation)
    .values({
      workspaceId: a.id,
      agentId: a.agentId,
      visitorId: `v-${crypto.randomUUID()}`,
      channel: "widget",
      ...values,
    })
    .returning({ id: conversation.id });
  return row!.id;
}

const move = (
  conversationId: string,
  event: HandoffEvent,
  workspaceId = a.id,
  userId?: string,
) =>
  transitionConversation({
    workspaceId,
    conversationId,
    event,
    actor: userId ? { type: "user", id: userId } : { type: "system" },
  });

/** Moves a conversation's history `minutes` into the past. */
async function pass(conversationId: string, minutes: number) {
  const back = sql`make_interval(mins => ${minutes})`;
  await db
    .update(message)
    .set({
      createdAt: sql`${message.createdAt} - ${back}`,
      nextAttemptAt: sql`${message.nextAttemptAt} - ${back}`,
    })
    .where(eq(message.conversationId, conversationId));
  await db
    .update(conversation)
    .set({ lastMessageAt: sql`${conversation.lastMessageAt} - ${back}` })
    .where(eq(conversation.id, conversationId));
}

async function handOff(
  values: Partial<typeof conversation.$inferInsert> = {},
  minutes = 6,
) {
  const id = await createConversation(values);
  await move(id, "escalate", values.workspaceId);
  await pass(id, minutes);
  return id;
}

const reply = (
  conversationId: string,
  values: Partial<typeof message.$inferInsert> = {},
) =>
  db.insert(message).values({
    conversationId,
    senderType: "human",
    senderRef: staff1,
    content: "Hello, I am looking into it",
    createdAt: sql`clock_timestamp()`,
    ...values,
  });

function recorder(fail?: (email: HandoffEmail) => Error | null) {
  const sent: HandoffEmail[] = [];
  const deps = {
    appUrl: APP,
    isConfigured: () => true,
    send: async (email: HandoffEmail) => {
      const error = fail?.(email);
      if (error) throw error;
      sent.push(email);
    },
  };
  return {
    sent,
    to: () => sent.map((email) => email.to).sort(),
    sweep: (workspaceId = a.id) => sweepHandoffEmails({ workspaceId }, deps),
  };
}

/** Ends the pause before the next try. */
const endPause = (conversationId: string) =>
  db
    .update(message)
    .set({ nextAttemptAt: sql`${message.nextAttemptAt} - interval '1 day'` })
    .where(eq(message.conversationId, conversationId));

const refused = () =>
  Object.assign(new Error("mailbox busy"), { responseCode: 451 });

/** A nodemailer timeout: they all share this code and command. */
const timeout = (timeoutType: string) =>
  Object.assign(new Error("Timeout"), {
    code: "ETIMEDOUT",
    command: "CONN",
    timeoutType,
  });

beforeAll(async () => {
  [a, b] = await Promise.all([createWorkspace("a"), createWorkspace("b")]);
  [owner, admin, staff1, staff2, ownerB] = await Promise.all([
    createUser("owner"),
    createUser("admin"),
    createUser("staff1"),
    createUser("staff2"),
    createUser("owner-b"),
  ]);
  await addMember(a.id, owner, "owner");
  await addMember(a.id, admin, "admin", { inboxLanguage: "en" });
  await addMember(a.id, staff1, "member", { inboxLanguage: "ar" });
  await addMember(a.id, staff2, "member", { weeklyReportLocale: "en" });
  await addMember(b.id, ownerB, "owner");
});

beforeEach(async () => {
  await db
    .delete(conversation)
    .where(inArray(conversation.workspaceId, orgIds));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await db.delete(organization).where(inArray(organization.id, orgIds));
  await db.delete(user).where(inArray(user.id, userIds));
});

describe("Issue #1050: a customer is waiting", () => {
  it("emails once per handoff, however many passes run", async () => {
    const id = await handOff({ assignedUserId: staff1 });
    const mail = recorder();
    expect(await mail.sweep()).toEqual({ sent: 1, failed: 0, skipped: 0 });
    await mail.sweep();
    expect(mail.sent).toEqual([
      {
        to: emailOf(staff1),
        locale: "ar",
        variables: {
          url: `${APP}/dashboard/${a.id}/inbox/${id}`,
          agent: "Agent a",
          workspace: "Workspace a",
        },
      },
    ]);
  });

  it("emails once when workers sweep at the same time", async () => {
    await handOff({ assignedUserId: staff1 });
    await handOff({ assignedUserId: staff2 });
    const mail = recorder();
    await Promise.all([mail.sweep(), mail.sweep(), mail.sweep()]);
    expect(mail.to()).toEqual([emailOf(staff1), emailOf(staff2)].sort());
  });

  it("never sends again after a crash in the middle of a send", async () => {
    await handOff({ assignedUserId: staff1 });
    // The process dies while the mail server has the email: nothing after
    // the send runs.
    await new Promise<void>((isSending) => {
      void sweepHandoffEmails(
        { workspaceId: a.id },
        {
          appUrl: APP,
          isConfigured: () => true,
          send: () => {
            isSending();
            return new Promise<void>(() => {});
          },
        },
      );
    });
    const restarted = recorder();
    await restarted.sweep();
    expect(restarted.sent).toEqual([]);
  });

  it("waits a few minutes first", async () => {
    const id = await handOff({ assignedUserId: staff1 }, 4);
    const mail = recorder();
    await mail.sweep();
    expect(mail.sent).toEqual([]);
    await pass(id, 2);
    await mail.sweep();
    expect(mail.to()).toEqual([emailOf(staff1)]);
  });

  it("sends nothing once resolved, given back to the AI or answered", async () => {
    const [closed, resumed, answered] = await Promise.all([
      handOff({ assignedUserId: staff1 }),
      handOff({ assignedUserId: staff1 }),
      handOff({ assignedUserId: staff1 }),
    ]);
    await move(closed, "close");
    await move(resumed, "resume_ai");
    await move(answered, "takeover", a.id, staff1);
    await reply(answered);
    const mail = recorder();
    await mail.sweep();
    expect(mail.sent).toEqual([]);
  });

  it("does not count a campaign message as a reply", async () => {
    const id = await handOff({ assignedUserId: staff1 });
    await reply(id, { metadata: { campaignId: "campaign" } });
    const mail = recorder();
    await mail.sweep();
    expect(mail.to()).toEqual([emailOf(staff1)]);
  });

  it("counts an appointment notice: staff acted on the request", async () => {
    const id = await handOff({ assignedUserId: staff1 });
    await reply(id, { metadata: { appointmentNotice: { key: "k" } } });
    const mail = recorder();
    await mail.sweep();
    expect(mail.sent).toEqual([]);
  });

  it("does not count a reply that never reached the customer", async () => {
    const id = await handOff({ assignedUserId: staff1 });
    await reply(id, { deliveryStatus: "failed" });
    const mail = recorder();
    await mail.sweep();
    expect(mail.to()).toEqual([emailOf(staff1)]);
  });

  it("still emails whoever took the conversation over and never replied", async () => {
    const id = await handOff();
    await move(id, "takeover", a.id, staff2);
    const mail = recorder();
    await mail.sweep();
    expect(mail.to()).toEqual([emailOf(staff2)]);
  });

  it("emails again for a later handoff in the same conversation", async () => {
    const id = await handOff({ assignedUserId: staff1 });
    const mail = recorder();
    await mail.sweep();
    await move(id, "resume_ai");
    await move(id, "escalate");
    await mail.sweep();
    expect(mail.sent).toHaveLength(1);
    await pass(id, 6);
    await mail.sweep();
    await mail.sweep();
    expect(mail.sent).toHaveLength(2);
  });

  it("counts only the latest handoff when the first was given back in time", async () => {
    const id = await handOff({ assignedUserId: staff1 });
    await move(id, "resume_ai");
    await move(id, "escalate");
    await pass(id, 6);
    const mail = recorder();
    await mail.sweep();
    await mail.sweep();
    expect(mail.sent).toHaveLength(1);
  });

  it("leaves conversations alone that were waiting before this shipped", async () => {
    const id = await handOff({ assignedUserId: staff1 });
    // Handoffs stored by the previous release carry no due time.
    await db
      .update(message)
      .set({ nextAttemptAt: null })
      .where(eq(message.conversationId, id));
    const mail = recorder();
    await mail.sweep();
    expect(mail.sent).toEqual([]);
  });

  it("drops a handoff the worker missed for more than a day", async () => {
    await handOff({ assignedUserId: staff1 }, 25 * 60);
    const mail = recorder();
    await mail.sweep();
    expect(mail.sent).toEqual([]);
  });

  it("keeps the email until sending is configured", async () => {
    await handOff({ assignedUserId: staff1 });
    const mail = recorder();
    await sweepHandoffEmails(
      { workspaceId: a.id },
      { appUrl: APP, isConfigured: () => false },
    );
    await sweepHandoffEmails(
      { workspaceId: a.id },
      { appUrl: null, isConfigured: () => true },
    );
    await mail.sweep();
    expect(mail.sent).toHaveLength(1);
  });
});

describe("Issue #1050: who is emailed", () => {
  it("goes to the team when nobody is assigned", async () => {
    const teamId = await createTeam(a.id, "support", [staff1, staff2, ownerB]);
    await handOff({ teamId });
    const mail = recorder();
    await mail.sweep();
    // ownerB sits in the team but is no member of this workspace.
    expect(mail.to()).toEqual([emailOf(staff1), emailOf(staff2)].sort());
    expect(mail.sent.map((email) => email.locale).sort()).toEqual(["ar", "en"]);
  });

  it("goes to owners and admins without an assignee or team", async () => {
    await handOff();
    const mail = recorder();
    await mail.sweep();
    expect(mail.sent.map(({ to, locale }) => ({ to, locale }))).toEqual(
      expect.arrayContaining([
        { to: emailOf(owner), locale: i18nConfig.defaultLocale },
        { to: emailOf(admin), locale: "en" },
      ]),
    );
    expect(mail.sent).toHaveLength(2);
  });

  it("writes to each owner in the language of their account (#1128)", async () => {
    await db.update(user).set({ locale: "en" }).where(eq(user.id, owner));
    // Their account's language comes before the inbox's.
    await db.update(user).set({ locale: "ar" }).where(eq(user.id, admin));
    await handOff();
    const mail = recorder();
    await mail.sweep();
    await db
      .update(user)
      .set({ locale: null })
      .where(inArray(user.id, [owner, admin]));
    expect(
      Object.fromEntries(mail.sent.map(({ to, locale }) => [to, locale])),
    ).toEqual({ [emailOf(owner)]: "en", [emailOf(admin)]: "ar" });
  });

  it("names the workspace", async () => {
    await handOff({ assignedUserId: staff1 });
    const mail = recorder();
    await mail.sweep();
    expect(mail.sent[0]?.variables).toMatchObject({
      agent: "Agent a",
      workspace: "Workspace a",
    });
  });

  it("skips people who may not open the conversation any more", async () => {
    const [left, banned, unverified] = await Promise.all([
      createUser("left"),
      createUser("banned", { banned: true }),
      createUser("unverified", { emailVerified: false }),
    ]);
    await addMember(a.id, banned, "member");
    await addMember(a.id, unverified, "admin");
    const emptyTeam = await createTeam(a.id, "gone", [banned, unverified]);
    await handOff({ assignedUserId: left, teamId: emptyTeam });
    const mail = recorder();
    await mail.sweep();
    expect(mail.to()).toEqual([emailOf(admin), emailOf(owner)].sort());
  });

  it("never crosses into another workspace", async () => {
    const id = await handOff({ workspaceId: b.id, agentId: b.agentId });
    const mail = recorder();
    await mail.sweep(a.id);
    expect(mail.sent).toEqual([]);
    // An assignee from another workspace is not a member here either.
    await db
      .update(conversation)
      .set({ assignedUserId: staff1 })
      .where(eq(conversation.id, id));
    await mail.sweep(b.id);
    expect(mail.to()).toEqual([emailOf(ownerB)]);
  });

  it("sends nothing for test chats, demo bots and child tickets", async () => {
    await handOff({ channel: "playground" });
    await handOff({ parentConversationId: await createConversation() });

    await db
      .insert(organization)
      .values({
        id: DEMO_WORKSPACE_ID,
        name: DEMO_WORKSPACE_NAME,
        slug: DEMO_WORKSPACE_SLUG,
        createdAt: new Date(),
      })
      .onConflictDoNothing();
    const [demoAgent] = await db
      .insert(agent)
      .values({
        workspaceId: DEMO_WORKSPACE_ID,
        name: "Demo",
        slug: `demo-${RUN_ID}`,
      })
      .returning({ id: agent.id });
    const demo = await handOff({
      workspaceId: DEMO_WORKSPACE_ID,
      agentId: demoAgent!.id,
      assignedUserId: owner,
    });
    const due = await db
      .select({ id: message.id })
      .from(message)
      .where(
        and(eq(message.conversationId, demo), isNotNull(message.nextAttemptAt)),
      );
    await db.delete(agent).where(eq(agent.id, demoAgent!.id));
    expect(due).toEqual([]);

    const mail = recorder();
    await mail.sweep();
    expect(mail.sent).toEqual([]);
  });

  it("counts a reply in the thread a conversation was merged into", async () => {
    const target = await createConversation({
      status: "human_handling",
      handlingMode: "human",
      assignedUserId: staff2,
    });
    const mergedHandoff = async () => {
      const id = await createConversation({
        status: "closed",
        mergedIntoId: target,
        mergedAt: new Date(),
      });
      await move(id, "reopen_merged");
      await pass(id, 6);
      return id;
    };
    const mail = recorder();
    await mergedHandoff();
    await mail.sweep();
    expect(mail.sent).toMatchObject([
      {
        to: emailOf(staff2),
        variables: { url: `${APP}/dashboard/${a.id}/inbox/${target}` },
      },
    ]);
    await mergedHandoff();
    await reply(target);
    await mail.sweep();
    expect(mail.sent).toHaveLength(1);
  });
});

describe("Issue #1050: a send that fails", () => {
  it("tries again later when the mail server refused it, up to a limit", async () => {
    const id = await handOff({ assignedUserId: staff1 });
    const down = recorder(refused);
    expect(await down.sweep()).toEqual({ sent: 0, failed: 1, skipped: 0 });
    // Not before the pause is over.
    expect(await down.sweep()).toEqual({ sent: 0, failed: 0, skipped: 0 });
    await endPause(id);
    const up = recorder();
    await up.sweep();
    await up.sweep();
    expect(up.sent).toHaveLength(1);

    const never = await handOff({ assignedUserId: staff1 });
    let failed = 0;
    for (let i = 0; i < HANDOFF_EMAIL_MAX_ATTEMPTS + 2; i += 1) {
      failed += (await down.sweep()).failed;
      await endPause(never);
    }
    expect(failed).toBe(HANDOFF_EMAIL_MAX_ATTEMPTS);
  });

  it.each(["CONNECT_TIMEOUT", "GREETING_TIMEOUT"])(
    "tries again when the mail server stalled before taking the email (%s)",
    async (timeoutType) => {
      const id = await handOff({ assignedUserId: staff1 });
      await recorder(() => timeout(timeoutType)).sweep();
      await endPause(id);
      const mail = recorder();
      await mail.sweep();
      expect(mail.to()).toEqual([emailOf(staff1)]);
    },
  );

  it("does not try again when the connection stalled in the middle", async () => {
    const id = await handOff({ assignedUserId: staff1 });
    await recorder(() => timeout("SOCKET_TIMEOUT")).sweep();
    await endPause(id);
    const mail = recorder();
    await mail.sweep();
    expect(mail.sent).toEqual([]);
  });

  it("keeps a handoff it could not prepare, up to a limit, and sends the rest", async () => {
    const bad = await handOff({ assignedUserId: staff1 }, 7);
    await handOff({ assignedUserId: staff2 });
    const RealUrl = URL;
    const breakUrl = () =>
      vi.stubGlobal(
        "URL",
        new Proxy(RealUrl, {
          construct: (target, [path, base]: [string, string?]) => {
            if (path.includes(bad)) throw new TypeError("Invalid URL");
            return new target(path, base);
          },
        }),
      );
    breakUrl();
    const mail = recorder();
    expect(await mail.sweep()).toEqual({ sent: 1, failed: 1, skipped: 0 });
    expect(mail.to()).toEqual([emailOf(staff2)]);

    vi.unstubAllGlobals();
    await endPause(bad);
    await mail.sweep();
    expect(mail.sent).toHaveLength(2);

    await db
      .update(message)
      .set({
        nextAttemptAt: sql`now() at time zone 'utc'`,
        deliveryAttempts: 0,
      })
      .where(eq(message.conversationId, bad));
    breakUrl();
    let failed = 0;
    for (let i = 0; i < HANDOFF_EMAIL_MAX_ATTEMPTS + 2; i += 1) {
      failed += (await mail.sweep()).failed;
      await endPause(bad);
    }
    expect(failed).toBe(HANDOFF_EMAIL_MAX_ATTEMPTS);
  });

  it("does not try again when the email may have gone out", async () => {
    const id = await handOff({ assignedUserId: staff1 });
    await recorder(() => new Error("Timeout")).sweep();
    await endPause(id);
    const mail = recorder();
    await mail.sweep();
    expect(mail.sent).toEqual([]);
  });

  it("does not email the rest of the team twice for one bad address", async () => {
    const teamId = await createTeam(a.id, "mixed", [staff1, staff2]);
    const id = await handOff({ teamId });
    const mail = recorder((email) =>
      email.to === emailOf(staff1) ? refused() : null,
    );
    expect(await mail.sweep()).toEqual({ sent: 1, failed: 0, skipped: 0 });
    await endPause(id);
    await mail.sweep();
    expect(mail.to()).toEqual([emailOf(staff2)]);
  });
});
