/**
 * The trial-ending email (#1065) on a real database; only the mail provider
 * is replaced.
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

import { config } from "@workspace/billing";
import { eq, inArray } from "@workspace/db";
import {
  customer,
  member,
  order,
  organization,
  quotaNotice,
  subscription,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { EmailTemplate } from "@workspace/email";

import { runTrialEndingPass } from "../modules/billing/trial-ending";

import type { TrialEndingEmail } from "../modules/billing/trial-ending";

const RUN = crypto.randomUUID().slice(0, 8);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = new Date("2027-03-10T09:00:00.000Z");
/** 23:00 on 12 March in UTC: already the 13th in Riyadh. */
const ENDS = new Date("2027-03-12T23:00:00.000Z");

const workspaceIds: string[] = [];
const userIds: string[] = [];
let sent: TrialEndingEmail[] = [];

const pass = ({
  now = NOW,
  ...options
}: Parameters<typeof runTrialEndingPass>[0] & { now?: Date } = {}) =>
  runTrialEndingPass({
    clock: () => now,
    workspaceIds,
    isConfigured: () => true,
    send: async (email) => {
      sent.push(email);
    },
    ...options,
  });

interface MemberInput {
  role?: string;
  inboxLanguage?: string;
  weeklyReportLocale?: string;
  emailVerified?: boolean;
  banned?: boolean;
}

async function addMember(
  organizationId: string,
  {
    role = "owner",
    emailVerified = true,
    banned = false,
    ...rest
  }: MemberInput = {},
) {
  const id = `trial-user-${RUN}-${userIds.length}`;
  const email = `${id}@example.com`;
  userIds.push(id);
  await db.insert(user).values({ id, name: id, email, emailVerified, banned });
  await db.insert(member).values({
    id,
    organizationId,
    userId: id,
    role,
    createdAt: NOW,
    ...rest,
  });
  return email;
}

async function workspace(
  trialEndsAt: Date | null = ENDS,
  owner: MemberInput | null = {},
) {
  const id = `trial-ws-${RUN}-${workspaceIds.length}`;
  workspaceIds.push(id);
  await db
    .insert(organization)
    .values({ id, name: id, slug: id, createdAt: NOW, trialEndsAt });
  const email = owner ? await addMember(id, owner) : "";
  return { id, email };
}

async function addCustomer(referenceId: string) {
  const [row] = await db
    .insert(customer)
    .values({ referenceId, externalId: referenceId, provider: "moyasar" })
    .returning({ id: customer.id });
  return row!.id;
}

const subscribe = async (
  workspaceId: string,
  status: (typeof subscription.$inferInsert)["status"],
) =>
  db.insert(subscription).values({
    customerId: await addCustomer(workspaceId),
    externalId: `sub-${workspaceId}`,
    variantId: "starter-monthly",
    status,
    store: "test",
    periodStartsAt: NOW,
    periodEndsAt: new Date(NOW.getTime() + 30 * DAY),
  });

const buy = async (
  workspaceId: string,
  status: (typeof order.$inferInsert)["status"],
  variantId = "starter-monthly",
) =>
  db.insert(order).values({
    customerId: await addCustomer(workspaceId),
    externalId: `order-${workspaceId}`,
    variantId,
    status,
    store: "test",
  });

const moveEnd = (workspaceId: string, trialEndsAt: Date) =>
  db
    .update(organization)
    .set({ trialEndsAt })
    .where(eq(organization.id, workspaceId));

/** What nodemailer throws when the server answers with an error. */
const refused = () =>
  Object.assign(new Error("550 no such user"), { responseCode: 550 });

const failWith = (error: Error) => async () => {
  throw error;
};

beforeAll(() => {
  vi.stubEnv("URL", "https://app.example.com");
});

beforeEach(() => {
  sent = [];
});

afterEach(async () => {
  if (workspaceIds.length) {
    await db
      .delete(quotaNotice)
      .where(inArray(quotaNotice.workspaceId, workspaceIds));
    await db
      .delete(customer)
      .where(inArray(customer.referenceId, workspaceIds));
    await db.delete(organization).where(inArray(organization.id, workspaceIds));
  }
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  workspaceIds.length = 0;
});

afterAll(() => {
  vi.unstubAllEnvs();
});

describe("trial-ending email (#1065)", () => {
  it("sends one email over two passes, with the date and the billing page", async () => {
    const { id, email } = await workspace();

    expect(await pass()).toEqual({ sent: 1, skipped: 0, failed: 0 });
    expect(await pass({ now: new Date(NOW.getTime() + HOUR) })).toEqual({
      sent: 0,
      skipped: 0,
      failed: 0,
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: email,
      template: EmailTemplate.TRIAL_ENDING,
      variables: {
        url: `https://app.example.com/dashboard/${id}/settings/billing`,
      },
    });
    // The day it is in the workspace's time zone.
    expect(sent[0]!.variables.endsOn).toContain("13");
  });

  it("sends one email when two workers run at the same moment", async () => {
    await workspace();
    await Promise.all([pass(), pass(), pass()]);
    expect(sent).toHaveLength(1);
  });

  it("sends none to a workspace that pays, canceled or was refunded", async () => {
    for (const status of [
      "active",
      "trialing",
      "canceled",
      "past_due",
      "paused",
      "unpaid",
    ] as const) {
      await subscribe((await workspace()).id, status);
    }
    await buy((await workspace()).id, "succeeded");
    await buy((await workspace()).id, "refunded");

    expect(await pass()).toEqual({ sent: 0, skipped: 0, failed: 0 });
    expect(sent).toEqual([]);
  });

  it("still reminds an owner whose checkout was never paid", async () => {
    await subscribe((await workspace()).id, "incomplete");
    await buy((await workspace()).id, "failed");
    expect((await pass()).sent).toBe(2);
  });

  it("waits until 3 days are left, and is silent once the trial ended", async () => {
    await workspace(new Date(NOW.getTime() + 3 * DAY + HOUR));
    await workspace(NOW);
    await workspace(new Date(NOW.getTime() - DAY));
    await workspace(null);
    expect((await pass()).sent).toBe(0);
    expect((await pass({ now: new Date(NOW.getTime() + HOUR) })).sent).toBe(1);
  });

  it("does not send when the trial ends while the pass runs", async () => {
    const first = await workspace(new Date(NOW.getTime() + HOUR));
    await workspace(new Date(NOW.getTime() + 2 * HOUR));
    const third = await workspace(new Date(NOW.getTime() + 4 * HOUR));
    let time = NOW;
    const result = await pass({
      clock: () => time,
      send: async (email) => {
        sent.push(email);
        // A slow mail server.
        time = new Date(NOW.getTime() + 3 * HOUR);
      },
    });
    expect(result).toEqual({ sent: 2, skipped: 1, failed: 0 });
    expect(sent.map(({ to }) => to)).toEqual([first.email, third.email]);
  });

  it("does not send when the owner pays while the pass runs", async () => {
    await workspace(new Date(ENDS.getTime() - HOUR));
    const { id } = await workspace();
    await pass({
      send: async (email) => {
        if (!sent.length) await subscribe(id, "active");
        sent.push(email);
      },
    });
    expect(sent).toHaveLength(1);
  });

  it("writes to owners and admins, each in their own language", async () => {
    const { id, email } = await workspace(ENDS, { inboxLanguage: "en" });
    const admin = await addMember(id, {
      role: "admin",
      weeklyReportLocale: "ar",
    });
    await addMember(id, { role: "member" });
    await addMember(id, { role: "admin", emailVerified: false });
    await addMember(id, { role: "admin", banned: true });

    await pass();
    expect(
      Object.fromEntries(sent.map(({ to, locale }) => [to, locale])),
    ).toEqual({ [email]: "en", [admin]: "ar" });
    expect(sent).toHaveLength(2);

    const dates = Object.fromEntries(
      sent.map(({ locale, variables }) => [locale, variables.endsOn]),
    );
    expect(dates.en).toBe("13 Mar 2027");
    expect(dates.ar).toContain("مارس");
  });

  it("tries again after a refused send, and only then", async () => {
    const { id } = await workspace();

    expect(await pass({ send: failWith(refused()) })).toMatchObject({
      sent: 0,
      failed: 1,
    });
    expect((await pass()).sent).toBe(1);

    // It may have gone out: a second email would be worse than none.
    await db.delete(quotaNotice).where(eq(quotaNotice.workspaceId, id));
    sent = [];
    expect(
      (await pass({ send: failWith(new Error("socket timeout")) })).failed,
    ).toBe(1);
    expect(await pass()).toEqual({ sent: 0, skipped: 0, failed: 0 });
  });

  it("still reminds an owner who bought only extra AI credits", async () => {
    for (const { id: pack } of config.topUpPacks) {
      await buy((await workspace()).id, "succeeded", pack);
      await buy((await workspace()).id, "refunded", pack);
    }
    expect((await pass()).sent).toBe(config.topUpPacks.length * 2);
  });

  it("sends no second email when the end moves inside the last days", async () => {
    const { id } = await workspace();
    await pass();
    for (const shift of [HOUR, -HOUR, 9 * HOUR]) {
      await moveEnd(id, new Date(ENDS.getTime() + shift));
      await pass({ now: new Date(NOW.getTime() + HOUR) });
    }
    expect(sent).toHaveLength(1);
  });

  it("sends no second email when the end moves by hours, just past the 3 days", async () => {
    const { id } = await workspace(new Date(NOW.getTime() + 71.5 * HOUR));
    await pass();
    await moveEnd(id, new Date(NOW.getTime() + 72.5 * HOUR));
    for (const hours of [0, 1, 2]) {
      await pass({ now: new Date(NOW.getTime() + hours * HOUR) });
    }
    // Two days later, still inside the last days.
    await moveEnd(id, new Date(NOW.getTime() + 102 * HOUR));
    for (const hours of [48, 49]) {
      await pass({ now: new Date(NOW.getTime() + hours * HOUR) });
    }
    expect(sent).toHaveLength(1);
  });

  it("reminds again when the trial was extended and nears its new end", async () => {
    const { id } = await workspace();
    await pass();
    const end = new Date(NOW.getTime() + 10 * DAY);
    await moveEnd(id, end);
    await pass({ now: new Date(NOW.getTime() + DAY) });
    expect(sent).toHaveLength(1);

    const near = new Date(end.getTime() - 2 * DAY);
    await Promise.all([pass({ now: near }), pass({ now: near })]);
    await pass({ now: new Date(near.getTime() + HOUR) });
    expect(sent).toHaveLength(2);
  });

  it("tries only the refused address again, not the other owner's", async () => {
    const { id, email } = await workspace();
    const second = await addMember(id);
    const refuseSecond = async (mail: TrialEndingEmail) => {
      if (mail.to === second) throw refused();
      sent.push(mail);
    };
    expect(await pass({ send: refuseSecond })).toMatchObject({
      sent: 1,
      failed: 1,
    });
    await pass({ send: refuseSecond });
    expect(sent.map(({ to }) => to)).toEqual([email]);

    await Promise.all([pass(), pass()]);
    await pass();
    expect(sent.map(({ to }) => to)).toEqual([email, second]);
  });

  it("reaches new owners while a full pass of addresses is refused", async () => {
    const { id } = await workspace(new Date(ENDS.getTime() - HOUR));
    for (let i = 1; i < 50; i += 1) await addMember(id);
    const { email } = await workspace();
    const refuseOthers = async (mail: TrialEndingEmail) => {
      if (mail.to !== email) throw refused();
      sent.push(mail);
    };
    expect(await pass({ send: refuseOthers })).toMatchObject({ failed: 50 });
    const later = (hours: number) => new Date(NOW.getTime() + hours * HOUR);
    await pass({ now: later(1), send: refuseOthers });
    expect(sent.map(({ to }) => to)).toEqual([email]);

    // The refused ones still get theirs once the server takes them.
    await pass({ now: later(2) });
    await pass({ now: later(3) });
    expect(sent).toHaveLength(51);
  });

  it("claims nothing while email is not set up", async () => {
    await workspace();
    expect((await pass({ isConfigured: () => false })).sent).toBe(0);
    expect((await pass()).sent).toBe(1);
  });
});
