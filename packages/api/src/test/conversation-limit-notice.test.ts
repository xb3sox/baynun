/**
 * Issue #1028: the 80% and 100% emails follow whichever monthly limit is
 * closer (AI credits or conversations). Runs the real chat turn, count and
 * claim; only the mail provider is replaced.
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
import { BillingPlan, PLAN_ENTITLEMENTS } from "@workspace/billing";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  allowedDomain,
  conversation,
  customer,
  message,
  messageCredit,
  organization,
  quotaNotice,
  subscription,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { creditPeriodEnd } from "../modules/billing/credits";
import { checkWorkspaceChatQuota } from "../modules/billing/entitlements";
import { notifyQuotaThresholds } from "../modules/billing/quota-notice";
import { issueVisitorToken } from "../modules/widget/visitor-token";

const mail = vi.hoisted(() => ({
  sent: [] as {
    to: string;
    template: string;
    variables: Record<string, unknown>;
  }[],
  /** Holds every send back, like a slow mail provider. */
  gate: Promise.resolve(),
}));

vi.mock("@workspace/email/server", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isEmailConfigured: () => true,
  sendEmail: async (email: (typeof mail.sent)[number]) => {
    await mail.gate;
    mail.sent.push(email);
  },
}));

const ORIGIN = "http://localhost:3000";
const SITE = "https://shop.conversation-limit.example";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const OWNER_EMAIL = `limit-${RUN_ID}@example.com`;
const FREE = PLAN_ENTITLEMENTS[BillingPlan.FREE];
const STARTER = PLAN_ENTITLEMENTS[BillingPlan.STARTER];
const GROWTH = PLAN_ENTITLEMENTS[BillingPlan.GROWTH];
/** Months no other row is in, for the cases that need a fixed clock. */
const JUNE = new Date("2032-06-10T08:00:00.000Z");
const JULY = new Date("2032-07-01T00:00:00.000Z");

interface Workspace {
  id: string;
  agentId: string;
}

const orgIds: string[] = [];
let cookie = "";
let userId = "";

const call = (method: string, path: string, body?: unknown) =>
  appRouter.request(`${ORIGIN}${path}`, {
    method,
    headers: { cookie, origin: ORIGIN, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function createWorkspace(
  trialEndsAt: Date | null = null,
): Promise<Workspace> {
  const slug = `limit-${RUN_ID}-${orgIds.length}`;
  const res = await call("POST", "/api/auth/organization/create", {
    name: slug,
    slug,
  });
  expect(res.status).toBe(200);
  const { id } = (await res.json()) as { id: string };
  orgIds.push(id);
  await db
    .update(organization)
    .set({ trialEndsAt })
    .where(eq(organization.id, id));
  const [bot] = await db
    .insert(agent)
    .values({ workspaceId: id, name: "Bot", slug: `l-${id}`, status: "active" })
    .returning({ id: agent.id });
  await db
    .insert(allowedDomain)
    .values({ agentId: bot!.id, domain: new URL(SITE).host });
  return { id, agentId: bot!.id };
}

/** `count` conversations the AI answered, each worth `credits` AI credits. */
async function answered(
  ws: Workspace,
  count: number,
  { credits = 1, at = new Date() }: { credits?: number; at?: Date } = {},
) {
  const threads = await db
    .insert(conversation)
    .values(
      Array.from({ length: count }, () => ({
        workspaceId: ws.id,
        agentId: ws.agentId,
        visitorId: `v-${crypto.randomUUID()}`,
        channel: "widget" as const,
      })),
    )
    .returning({ id: conversation.id, visitorId: conversation.visitorId });
  await db.insert(message).values(
    threads.map((thread) => ({
      conversationId: thread.id,
      senderType: "agent" as const,
      content: "answer",
      metadata: { creditMultiplier: credits },
      createdAt: at,
    })),
  );
  return threads;
}

/** A new, still unanswered conversation. */
async function openThread(ws: Workspace) {
  const [thread] = await db
    .insert(conversation)
    .values({
      workspaceId: ws.id,
      agentId: ws.agentId,
      visitorId: `v-${crypto.randomUUID()}`,
      channel: "widget",
    })
    .returning({ id: conversation.id, visitorId: conversation.visitorId });
  return thread!;
}

async function sendTurn(
  ws: Workspace,
  thread: { id: string; visitorId: string },
  waitUntil?: (task: Promise<unknown>) => void,
  channel?: "hosted",
) {
  const res = await appRouter.request(
    `${ORIGIN}/api/widget/${ws.agentId}/chat/stream`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: SITE,
        "x-visitor-token": issueVisitorToken(
          {
            workspaceId: ws.id,
            agentId: ws.agentId,
            conversationId: thread.id,
          },
          thread.visitorId,
        ),
      },
      body: JSON.stringify({
        channel,
        conversationId: thread.id,
        messages: [{ role: "user", content: "What are your opening hours?" }],
      }),
    },
    undefined,
    waitUntil && { waitUntil, passThroughOnException: () => {}, props: {} },
  );
  expect(res.status).toBe(200);
  return {
    isBlocked: res.headers.get("X-Quota-Exceeded") === "true",
    text: await res.text(),
  };
}

/** Quota check and notice at one time, as a chat turn runs them. */
const checkAndNotify = async (ws: Workspace, at: Date) =>
  notifyQuotaThresholds({
    workspaceId: ws.id,
    quota: await checkWorkspaceChatQuota(ws.id, undefined, at),
  });

/** The mail is sent beside the turn: wait for one, then for any second. */
const mailSettled = async () => {
  await vi.waitFor(() => expect(mail.sent.length).toBeGreaterThan(0), 10_000);
  await new Promise((resolve) => setTimeout(resolve, 300));
};

const addPlan = async (workspaceId: string, variantId: string) => {
  const [payer] = await db
    .insert(customer)
    .values({
      referenceId: workspaceId,
      externalId: `cus-${workspaceId}`,
      provider: "stripe",
    })
    .returning({ id: customer.id });
  await db.insert(subscription).values({
    customerId: payer!.id,
    externalId: `sub-${workspaceId}`,
    variantId,
    status: "active",
    store: "stripe",
    periodStartsAt: new Date("2026-01-01T00:00:00Z"),
    periodEndsAt: new Date("2040-01-01T00:00:00Z"),
  });
};

beforeAll(async () => {
  process.env.URL ??= ORIGIN;
  const password = `Pw-${crypto.randomUUID()}`;
  const { user: created } = await auth.api.signUpEmail({
    body: { name: "Owner", email: OWNER_EMAIL, password },
  });
  userId = created.id;
  await db.update(user).set({ emailVerified: true }).where(eq(user.id, userId));
  const res = await call("POST", "/api/auth/sign-in/email", {
    email: OWNER_EMAIL,
    password,
  });
  if (!res.ok) throw new Error(`sign-in failed: ${res.status}`);
  cookie = res.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
}, 60_000);

beforeEach(() => {
  mail.sent.length = 0;
});

afterAll(async () => {
  await db.delete(quotaNotice).where(inArray(quotaNotice.workspaceId, orgIds));
  await db.delete(customer).where(inArray(customer.referenceId, orgIds));
  await db.delete(organization).where(inArray(organization.id, orgIds));
  await db.delete(user).where(eq(user.id, userId));
}, 60_000);

describe("Issue #1028: the warning follows the closer limit", () => {
  it("40 of 50 conversations with 10 of 100 replies sends one 80% email, even when turns race", async () => {
    const ws = await createWorkspace();
    const threads = await answered(ws, 40, { credits: 0.25 });

    const turns = await Promise.all(
      threads.slice(0, 5).map((thread) => sendTurn(ws, thread)),
    );
    await mailSettled();

    expect(turns.every((turn) => !turn.isBlocked)).toBe(true);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]).toMatchObject({
      to: OWNER_EMAIL,
      template: "quota-warning",
      variables: { kind: "conversations", used: "40", limit: "50" },
    });

    // The billing page reads the same number and limit for both meters.
    const res = await call(
      "GET",
      `/api/billing/entitlements?referenceId=${ws.id}`,
    );
    expect(res.status).toBe(200);
    const { usage, limits } = (await res.json()) as {
      usage: Record<string, unknown>;
      limits: Record<string, unknown>;
    };
    expect(usage).toMatchObject({
      monthlyConversationsUsed: 40,
      conversationLimit: FREE.maxMonthlyConversations,
      resetsAt: creditPeriodEnd(new Date()).toISOString(),
    });
    expect(limits.maxMonthlyMessages).toBe(FREE.maxMonthlyMessages);
  });

  it("at 50 of 50 only new conversations stop, their message is kept, and one 100% email says so", async () => {
    const ws = await createWorkspace();
    const [known] = await answered(ws, 50, { credits: 0.25 });
    const fresh = await openThread(ws);

    const [blocked, ongoing] = await Promise.all([
      sendTurn(ws, fresh),
      sendTurn(ws, known!),
    ]);
    await mailSettled();

    expect(blocked.isBlocked).toBe(true);
    expect(blocked.text).not.toMatch(/upgrade|plan|limit/i);
    expect(ongoing.isBlocked).toBe(false);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]).toMatchObject({
      template: "quota-reached",
      variables: { kind: "conversations", used: "50", limit: "50" },
    });

    // What the email promises: the team finds the message in the inbox.
    const stored = await db
      .select({ content: message.content })
      .from(message)
      .where(
        and(
          eq(message.conversationId, fresh.id),
          eq(message.senderType, "visitor"),
        ),
      );
    expect(stored).toHaveLength(1);
    const inbox = await call(
      "GET",
      `/api/organizations/${ws.id}/inbox/conversations?limit=100`,
    );
    expect(inbox.status).toBe(200);
    expect(JSON.stringify(await inbox.json())).toContain(fresh.id);
  });

  it("a hosted chat reload still shows each refused turn's notice (#1133)", async () => {
    const ws = await createWorkspace();
    await answered(ws, 50, { credits: 0.25 });
    const fresh = await openThread(ws);

    const first = await sendTurn(ws, fresh, undefined, "hosted");
    const second = await sendTurn(ws, fresh, undefined, "hosted");
    expect(first.isBlocked && second.isBlocked).toBe(true);

    // What the page reads after a reload.
    const res = await appRouter.request(
      `${ORIGIN}/api/widget/${ws.agentId}/conversations/${fresh.id}/messages`,
      {
        headers: {
          origin: SITE,
          "x-visitor-token": issueVisitorToken(
            {
              workspaceId: ws.id,
              agentId: ws.agentId,
              conversationId: fresh.id,
            },
            fresh.visitorId,
          ),
        },
      },
    );
    expect(res.status).toBe(200);
    const { messages } = (await res.json()) as {
      messages: { senderType: string; content: string }[];
    };
    expect(messages.map((row) => row.senderType)).toEqual([
      "visitor",
      "agent",
      "visitor",
      "agent",
    ]);
    expect(first.text).toContain(messages[1]!.content.split(" ")[0]);
    // The notice is not an answer: it uses neither limit.
    const quota = await checkWorkspaceChatQuota(ws.id);
    expect(quota).toMatchObject({ conversationsUsed: 50, used: 13 });
  });

  it.each([
    { turn: "answered", used: 40, template: "quota-warning" },
    { turn: "refused", used: 50, template: "quota-reached" },
  ])(
    "the runtime waits for the email of an $turn turn (#1138)",
    async ({ turn, used, template }) => {
      const ws = await createWorkspace();
      await answered(ws, used, { credits: 0.25 });
      const fresh = await openThread(ws);
      const tasks: Promise<unknown>[] = [];
      const held: (() => void)[] = [];
      mail.gate = new Promise((resolve) => {
        held.push(resolve);
      });

      try {
        // The answer does not wait for the mail provider.
        const { isBlocked } = await sendTurn(ws, fresh, (task) => {
          tasks.push(task);
        });
        expect(isBlocked).toBe(turn === "refused");
        expect(mail.sent).toHaveLength(0);
      } finally {
        held.forEach((release) => release());
      }

      // Vercel stops the function once these are done.
      await Promise.all(tasks);
      expect(mail.sent).toHaveLength(1);
      expect(mail.sent[0]).toMatchObject({ to: OWNER_EMAIL, template });
    },
  );

  it("names the AI credits when they are closer", async () => {
    const ws = await createWorkspace();
    await answered(ws, 30, { credits: 3, at: JUNE });
    expect(await checkAndNotify(ws, JUNE)).toBe(80);
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]!.variables).toMatchObject({
      kind: "credits",
      used: "90",
      limit: "100",
    });
  });

  it("sends one email per threshold, not one per limit", async () => {
    const ws = await createWorkspace();
    await answered(ws, 40, { credits: 0.25, at: JUNE });
    expect(await checkAndNotify(ws, JUNE)).toBe(80);
    // The credits pass 80% too: the owner was already warned.
    await answered(ws, 1, { credits: 75, at: JUNE });
    expect(await checkAndNotify(ws, JUNE)).toBeNull();
    expect(mail.sent).toHaveLength(1);
  });
});

describe("Issue #1028: new conversations stop first, then every reply", () => {
  const used = (credits: number) => ({
    used: credits,
    limit: 100,
    conversationsUsed: 50,
    conversationLimit: 50,
    hasHigherPlan: true,
    checkedAt: JUNE,
  });

  it("emails again when the credits run out too, once", async () => {
    const { id } = await createWorkspace();
    await notifyQuotaThresholds({ workspaceId: id, quota: used(85) });
    await Promise.all(
      Array.from({ length: 5 }, () =>
        notifyQuotaThresholds({ workspaceId: id, quota: used(100) }),
      ),
    );

    expect(
      mail.sent.map(({ template, variables }) => [template, variables.kind]),
    ).toEqual([
      ["quota-reached", "conversations"],
      ["quota-reached", "credits"],
    ]);
  });

  it("keeps the first email's claim when the second cannot be sent", async () => {
    const { id } = await createWorkspace();
    await notifyQuotaThresholds({ workspaceId: id, quota: used(85) });
    await expect(
      notifyQuotaThresholds(
        { workspaceId: id, quota: used(100) },
        { send: () => Promise.reject(new Error("mail is down")) },
      ),
    ).rejects.toThrow("claim released");
    await notifyQuotaThresholds({ workspaceId: id, quota: used(85) });
    await notifyQuotaThresholds({ workspaceId: id, quota: used(100) });

    expect(mail.sent.map(({ variables }) => variables.kind)).toEqual([
      "conversations",
      "credits",
    ]);
  });
});

describe("Issue #1028: limits that change or do not apply", () => {
  it("a trial warns at the trial's limit, then at the Free limit once it ended", async () => {
    const ws = await createWorkspace(new Date("2032-06-20T00:00:00Z"));
    await answered(ws, 45, { credits: 0.25, at: JUNE });
    expect(await checkAndNotify(ws, JUNE)).toBeNull();

    expect(await checkAndNotify(ws, new Date("2032-06-21T00:00:00Z"))).toBe(80);
    expect(mail.sent[0]!.variables).toMatchObject({
      kind: "conversations",
      used: "45",
      limit: "50",
      hasHigherPlan: true,
    });
  });

  it("an upgrade in the same month warns again before the new limit", async () => {
    const ws = await createWorkspace();
    await answered(ws, 50, { credits: 0.25, at: JUNE });
    expect(await checkAndNotify(ws, JUNE)).toBe(100);

    await addPlan(ws.id, "starter-month-sar");
    expect(await checkAndNotify(ws, JUNE)).toBeNull();
    await answered(ws, 350, { credits: 0.25, at: JUNE });

    const results = await Promise.all([
      checkAndNotify(ws, JUNE),
      checkAndNotify(ws, JUNE),
    ]);
    expect(results.filter((result) => result === 80)).toHaveLength(1);
    expect(mail.sent).toHaveLength(2);
    expect(mail.sent[1]!.variables).toMatchObject({
      kind: "conversations",
      used: "400",
      limit: String(STARTER.maxMonthlyConversations),
    });
  });

  it("offers no bigger plan on the highest limits", async () => {
    const ws = await createWorkspace(new Date("2032-06-20T00:00:00Z"));
    await answered(ws, GROWTH.maxMonthlyConversations * 0.8, {
      credits: 0.25,
      at: JUNE,
    });
    expect(await checkAndNotify(ws, JUNE)).toBe(80);
    expect(mail.sent[0]!.variables).toMatchObject({ hasHigherPlan: false });
  });

  it("purchased credits lift the conversation limit, for the check, the page and the email", async () => {
    const ws = await createWorkspace();
    const now = new Date();
    await answered(ws, 50, { credits: 0.25 });
    await db.insert(messageCredit).values({
      workspaceId: ws.id,
      credits: 500,
      source: "top_up",
      variantId: "topup-1000",
      provider: "moyasar",
      providerPaymentId: `pay-${ws.id}`,
      grantedAt: new Date(now.getTime() - 60_000),
      expiresAt: creditPeriodEnd(now),
    });
    const quota = await checkWorkspaceChatQuota(ws.id);
    expect(quota).toMatchObject({ allowed: true, conversationLimit: null });
    expect(
      await notifyQuotaThresholds({ workspaceId: ws.id, quota }),
    ).toBeNull();
    expect(mail.sent).toHaveLength(0);

    const res = await call(
      "GET",
      `/api/billing/entitlements?referenceId=${ws.id}`,
    );
    expect(await res.json()).toMatchObject({
      usage: { monthlyConversationsUsed: 50, conversationLimit: null },
    });
  });

  it("a check just before midnight UTC never uses up the next month's email", async () => {
    const ws = await createWorkspace();
    const lastMoment = new Date(JULY.getTime() - 1);
    await answered(ws, 40, { credits: 0.25, at: JUNE });
    const quota = await checkWorkspaceChatQuota(ws.id, undefined, lastMoment);
    expect(await notifyQuotaThresholds({ workspaceId: ws.id, quota })).toBe(80);

    // July starts at zero, then warns on its own.
    expect(await checkAndNotify(ws, JULY)).toBeNull();
    await answered(ws, 40, { credits: 0.25, at: JULY });
    expect(await checkAndNotify(ws, JULY)).toBe(80);
    expect(mail.sent.map((email) => email.variables.resetsOn)).toHaveLength(2);
    expect(mail.sent[0]!.variables.resetsOn).toContain("2032");
    expect(mail.sent[0]!.variables.resetsOn).not.toBe(
      mail.sent[1]!.variables.resetsOn,
    );
  });
});
