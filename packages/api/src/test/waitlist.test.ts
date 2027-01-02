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
import { eq, inArray, like } from "@workspace/db";
import { user, waitlistEntry } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  consumeWaitlistUnsubscribeLimit,
  WAITLIST_UNSUBSCRIBE_GLOBAL_LIMIT_PER_HOUR,
} from "../lib/contact-rate-limit";
import {
  memoryRateLimitStore,
  resetRateLimiterStore,
  setRateLimitStoreForTest,
} from "../modules/abuse/rate-limiter";
import { deleteStaleWaitlistEntries } from "../modules/waitlist/retention";
import {
  confirmWaitlist,
  getOwnWaitlistStoreUrl,
  joinWaitlist,
  unsubscribeWaitlist,
  waitlistInviteUrl,
  waitlistToken,
} from "../modules/waitlist/service";

/**
 * Issue #582: waitlist with double opt-in, unsubscribe, admin invites and
 * the launch email. Emails are captured, never sent.
 */
const mail = vi.hoisted(() => ({
  fail: false,
  sent: [] as {
    to: string;
    template: string;
    locale?: string;
    url: string;
    unsubscribeUrl: string;
    headers?: Record<string, string>;
  }[],
}));

vi.mock("@workspace/email/server", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@workspace/email/server")>();
  return {
    ...actual,
    sendEmail: async (input: {
      to: string;
      template: string;
      locale?: string;
      variables: { url: string; unsubscribeUrl: string };
      headers?: Record<string, string>;
    }) => {
      if (mail.fail) throw new Error("smtp down");
      mail.sent.push({
        to: input.to,
        template: input.template,
        locale: input.locale,
        headers: input.headers,
        ...input.variables,
      });
    },
  };
});

/** The setting is read once at start, so the tests switch its reader. */
const signup = vi.hoisted(() => ({ isInviteOnly: false }));

vi.mock("@workspace/auth/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/auth/server")>()),
  isInviteOnlySignup: () => signup.isInviteOnly,
}));

const ORIGIN = "http://localhost:3000";
const BASE = "https://app.baynun.example";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const userIds: string[] = [];

const emailFor = (label: string) => `waitlist-${label}-${RUN_ID}@example.com`;

const join = (label: string, overrides: Record<string, unknown> = {}) =>
  joinWaitlist(
    {
      email: emailFor(label),
      storeUrl: "mystore.com",
      platform: "salla",
      heardFrom: "instagram",
      consent: true,
      locale: "ar",
      firstTouch: { utmSource: "x", utmCampaign: "launch" },
      ...overrides,
    },
    { baseUrl: BASE },
  );

const findEntry = async (label: string) => {
  const [row] = await db
    .select()
    .from(waitlistEntry)
    .where(eq(waitlistEntry.email, emailFor(label)));
  return row;
};

const mailsTo = (label: string) =>
  mail.sent.filter((entry) => entry.to === emailFor(label));

const params = (url: string) => new URL(url).searchParams;

interface Actor {
  cookie: string;
}

async function signIn(label: string, role?: "admin"): Promise<Actor> {
  const email = `waitlist-actor-${label}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: label },
  });
  userIds.push(signUp.user.id);
  await db
    .update(user)
    .set({ emailVerified: true, ...(role ? { role } : {}) })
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
  return { cookie };
}

const call = (actor: Actor | null, path: string, method = "GET") =>
  appRouter.request(`${ORIGIN}${path}`, {
    method,
    headers: {
      ...(actor ? { cookie: actor.cookie } : {}),
      origin: ORIGIN,
      "content-type": "application/json",
    },
  });

let previousUrl: string | undefined;

beforeAll(() => {
  previousUrl = process.env.URL;
  process.env.URL = BASE;
});

beforeEach(() => {
  mail.sent.length = 0;
  mail.fail = false;
});

afterAll(async () => {
  process.env.URL = previousUrl;
  await db
    .delete(waitlistEntry)
    .where(like(waitlistEntry.email, `waitlist-%-${RUN_ID}@example.com`));
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
});

describe("double opt-in", () => {
  it("stores a pending entry and emails a confirm link", async () => {
    await join("optin", { email: `  WAITLIST-optin-${RUN_ID}@Example.com ` });

    const row = await findEntry("optin");
    expect(row).toMatchObject({
      storeUrl: "https://mystore.com",
      platform: "salla",
      heardFrom: "instagram",
      utmSource: "x",
      utmCampaign: "launch",
      locale: "ar",
      confirmedAt: null,
    });
    expect(row?.consentedAt).toBeInstanceOf(Date);

    const [sent] = mailsTo("optin");
    expect(sent?.template).toBe("waitlist-confirm");
    expect(sent?.locale).toBe("ar");
    expect(sent?.url.startsWith(`${BASE}/ar/waitlist/confirm?`)).toBe(true);
    expect(params(sent!.url).get("id")).toBe(row!.id);
    expect(
      sent?.unsubscribeUrl.startsWith(`${BASE}/ar/waitlist/unsubscribe?`),
    ).toBe(true);
  });

  it("confirms only with the confirm token", async () => {
    await join("confirm");
    const row = await findEntry("confirm");
    const [sent] = mailsTo("confirm");

    expect(await confirmWaitlist(row!.id, "nope")).toBe(false);
    expect(
      await confirmWaitlist(row!.id, waitlistToken("unsubscribe", row!.id)),
    ).toBe(false);
    expect((await findEntry("confirm"))?.confirmedAt).toBeNull();

    const token = params(sent!.url).get("token")!;
    expect(await confirmWaitlist(row!.id, token)).toBe(true);
    expect((await findEntry("confirm"))?.confirmedAt).toBeInstanceOf(Date);
    // A second click is fine.
    expect(await confirmWaitlist(row!.id, token)).toBe(true);
  });

  it("refuses a join without consent", async () => {
    await expect(join("noconsent", { consent: false })).rejects.toThrow(
      "consent",
    );
    expect(await findEntry("noconsent")).toBeUndefined();
  });
});

describe("the shop link for a person's own set-up", () => {
  it("needs both the account's email and the entry's confirmed", async () => {
    await join("prefill");
    const person = {
      email: emailFor("prefill").toUpperCase(),
      emailVerified: true,
    };
    expect(await getOwnWaitlistStoreUrl(person)).toBeNull();

    const row = await findEntry("prefill");
    await confirmWaitlist(row!.id, waitlistToken("confirm", row!.id));
    expect(await getOwnWaitlistStoreUrl(person)).toBe("https://mystore.com");
    expect(
      await getOwnWaitlistStoreUrl({ ...person, emailVerified: false }),
    ).toBeNull();
    expect(
      await getOwnWaitlistStoreUrl({
        email: emailFor("prefill-other"),
        emailVerified: true,
      }),
    ).toBeNull();
  });
});

describe("duplicate emails", () => {
  it("keeps one row and does not resend inside the cooldown", async () => {
    await join("dup");
    await join("dup", {
      email: emailFor("dup").toUpperCase(),
      storeUrl: "other.com",
    });

    const rows = await db
      .select()
      .from(waitlistEntry)
      .where(eq(waitlistEntry.email, emailFor("dup")));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.storeUrl).toBe("https://mystore.com");
    expect(mailsTo("dup")).toHaveLength(1);
  });

  it("resends the confirm email after the cooldown", async () => {
    await join("resend");
    await db
      .update(waitlistEntry)
      .set({ confirmSentAt: new Date(Date.now() - 2 * 60 * 60 * 1000) })
      .where(eq(waitlistEntry.email, emailFor("resend")));
    await join("resend");
    expect(mailsTo("resend")).toHaveLength(2);
  });

  it("sends nothing to an already confirmed email", async () => {
    await join("confirmed");
    const row = await findEntry("confirmed");
    await confirmWaitlist(row!.id, waitlistToken("confirm", row!.id));
    await db
      .update(waitlistEntry)
      .set({ confirmSentAt: new Date(0) })
      .where(eq(waitlistEntry.id, row!.id));
    mail.sent.length = 0;

    await join("confirmed");
    expect(mailsTo("confirmed")).toHaveLength(0);
  });
});

describe("uniform signup result", () => {
  it("resolves the same when the confirmation send fails, and retries later", async () => {
    mail.fail = true;
    await expect(join("sendfail")).resolves.toBeUndefined();
    expect((await findEntry("sendfail"))?.confirmSentAt).toBeNull();

    mail.fail = false;
    await join("sendfail");
    expect(mailsTo("sendfail")).toHaveLength(1);
  });
});

describe("retention", () => {
  it("deletes unconfirmed entries older than 30 days only", async () => {
    await join("stale");
    await join("fresh");
    await join("old-confirmed");
    const old = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    await db
      .update(waitlistEntry)
      .set({ createdAt: old })
      .where(
        inArray(waitlistEntry.email, [
          emailFor("stale"),
          emailFor("old-confirmed"),
        ]),
      );
    await db
      .update(waitlistEntry)
      .set({ confirmedAt: old })
      .where(eq(waitlistEntry.email, emailFor("old-confirmed")));

    expect(await deleteStaleWaitlistEntries()).toBeGreaterThanOrEqual(1);
    expect(await findEntry("stale")).toBeUndefined();
    expect(await findEntry("fresh")).toBeDefined();
    expect(await findEntry("old-confirmed")).toBeDefined();
  });
});

describe("unsubscribe", () => {
  it("deletes the entry with the unsubscribe token only", async () => {
    await join("unsub");
    const row = await findEntry("unsub");
    const [sent] = mailsTo("unsub");

    expect(
      await unsubscribeWaitlist(row!.id, waitlistToken("confirm", row!.id)),
    ).toBe(false);
    expect(await findEntry("unsub")).toBeDefined();

    expect(
      await unsubscribeWaitlist(
        row!.id,
        params(sent!.unsubscribeUrl).get("token")!,
      ),
    ).toBe(true);
    expect(await findEntry("unsub")).toBeUndefined();
  });
});

/** The one-click URL the List-Unsubscribe header names (issue #640). */
const oneClickUrl = (sent: { headers?: Record<string, string> }) =>
  /^<([^>]+)>/.exec(sent.headers?.["List-Unsubscribe"] ?? "")?.[1] ?? "";

const oneClick = (url: string, init: RequestInit = {}) => {
  const target = new URL(url);
  return appRouter.request(`${ORIGIN}${target.pathname}${target.search}`, {
    method: "POST",
    // What a mail client sends (RFC 8058): no cookie, no Origin.
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "List-Unsubscribe=One-Click",
    ...init,
  });
};

describe("List-Unsubscribe headers (#640)", () => {
  it("names the one-click endpoint on the confirm email", async () => {
    await join("header");
    const row = await findEntry("header");
    const [sent] = mailsTo("header");

    expect(sent?.headers?.["List-Unsubscribe-Post"]).toBe(
      "List-Unsubscribe=One-Click",
    );
    const url = new URL(oneClickUrl(sent!));
    expect(url.origin + url.pathname).toBe(`${BASE}/api/waitlist/unsubscribe`);
    expect(url.searchParams.get("id")).toBe(row!.id);
    expect(url.searchParams.get("token")).toBe(
      waitlistToken("unsubscribe", row!.id),
    );
    expect(url.searchParams.get("locale")).toBe("ar");
  });

  it("is on the invite and launch emails too", async () => {
    const admin = await signIn("header-admin", "admin");
    await join("header-invite", { locale: "en" });
    const row = await findEntry("header-invite");
    await confirmWaitlist(row!.id, waitlistToken("confirm", row!.id));
    mail.sent.length = 0;

    await call(admin, `/api/admin/waitlist/${row!.id}/invite`, "POST");
    await call(admin, "/api/admin/waitlist/launch", "POST");

    const templates = mailsTo("header-invite").map((sent) => sent.template);
    expect(templates).toEqual(["waitlist-invite", "waitlist-launch"]);
    for (const sent of mailsTo("header-invite")) {
      expect(sent.headers?.["List-Unsubscribe-Post"]).toBe(
        "List-Unsubscribe=One-Click",
      );
      expect(oneClickUrl(sent)).toContain(`id=${row!.id}`);
    }
  });
});

describe("one-click unsubscribe endpoint (#640)", () => {
  it("deletes the entry on a POST without cookies or Origin", async () => {
    await join("oneclick");
    const [sent] = mailsTo("oneclick");

    const res = await oneClick(oneClickUrl(sent!));
    expect(res.status).toBe(200);
    expect(await findEntry("oneclick")).toBeUndefined();
  });

  it("answers the same for a bad token, an unknown id and a repeat", async () => {
    await join("oneclick-bad");
    const row = await findEntry("oneclick-bad");
    const good = new URL(oneClickUrl(mailsTo("oneclick-bad")[0]!));

    const bad = new URL(good);
    bad.searchParams.set("token", waitlistToken("confirm", row!.id));
    const unknown = new URL(good);
    unknown.searchParams.set("id", "no-such-entry");
    const empty = new URL(good.origin + good.pathname);

    const answers = [];
    for (const url of [bad, unknown, empty, good, good]) {
      const res = await oneClick(url.href);
      answers.push({ status: res.status, body: await res.text() });
    }
    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(
      1,
    );
    expect(answers[0]?.status).toBe(200);
    expect(await findEntry("oneclick-bad")).toBeUndefined();
  });

  it("keeps the entry when only the wrong token is sent", async () => {
    await join("oneclick-keep");
    const row = await findEntry("oneclick-keep");
    const url = new URL(oneClickUrl(mailsTo("oneclick-keep")[0]!));
    url.searchParams.set("token", "0".repeat(64));

    expect((await oneClick(url.href)).status).toBe(200);
    expect(await findEntry("oneclick-keep")).toMatchObject({ id: row!.id });
  });

  it("is not blocked by a cross-site Origin (no CSRF check)", async () => {
    await join("oneclick-origin");
    const url = oneClickUrl(mailsTo("oneclick-origin")[0]!);
    const res = await oneClick(url, {
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://mail.example.net",
      },
    });
    expect(res.status).toBe(200);
    expect(await findEntry("oneclick-origin")).toBeUndefined();
  });

  it("unsubscribes a valid token even when junk tokens drained the limit", async () => {
    await join("oneclick-flood");
    const good = new URL(oneClickUrl(mailsTo("oneclick-flood")[0]!));
    const junk = new URL(good);
    junk.searchParams.set("token", "f".repeat(64));

    resetRateLimiterStore();
    setRateLimitStoreForTest(memoryRateLimitStore);
    try {
      for (let i = 0; i < WAITLIST_UNSUBSCRIBE_GLOBAL_LIMIT_PER_HOUR; i++) {
        await consumeWaitlistUnsubscribeLimit(new Headers());
      }
      // Bad tokens are now refused...
      expect((await oneClick(junk.href)).status).toBe(429);
      // ...but a real unsubscribe still goes through.
      const res = await oneClick(good.href);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      expect(await findEntry("oneclick-flood")).toBeUndefined();
    } finally {
      setRateLimitStoreForTest(null);
      resetRateLimiterStore();
    }
  });

  it("sends a GET to the confirm page instead of unsubscribing", async () => {
    await join("oneclick-get");
    const row = await findEntry("oneclick-get");
    const url = new URL(oneClickUrl(mailsTo("oneclick-get")[0]!));

    const res = await appRouter.request(
      `${ORIGIN}${url.pathname}${url.search}`,
    );
    expect(res.status).toBe(303);
    const location = new URL(res.headers.get("location")!, BASE);
    expect(location.pathname).toBe("/ar/waitlist/unsubscribe");
    expect(location.searchParams.get("id")).toBe(row!.id);
    expect(location.searchParams.get("token")).toBe(
      waitlistToken("unsubscribe", row!.id),
    );
    expect(await findEntry("oneclick-get")).toBeDefined();
  });
});

describe("invite links", () => {
  it("opens signup with the email prefilled and the waitlist source", () => {
    const url = new URL(
      waitlistInviteUrl(BASE, { email: "a+b@example.com", locale: "en" }),
    );
    expect(url.origin + url.pathname).toBe(`${BASE}/en/auth/register`);
    expect(url.searchParams.get("email")).toBe("a+b@example.com");
    expect(url.searchParams.get("utm_source")).toBe("waitlist");
    expect(url.searchParams.get("utm_campaign")).toBe("beta_invite");
    expect(url.searchParams.get("inviteToken")).toBeTruthy();
  });
});

describe("admin", () => {
  let admin: Actor;
  let member: Actor;

  beforeAll(async () => {
    [admin, member] = await Promise.all([
      signIn("admin", "admin"),
      signIn("member"),
    ]);
  });

  it("is refused to non-admins", async () => {
    expect((await call(null, "/api/admin/waitlist")).status).toBe(401);
    expect((await call(member, "/api/admin/waitlist")).status).toBe(403);
    expect(
      (await call(member, "/api/admin/waitlist/launch", "POST")).status,
    ).toBe(403);
  });

  it("lists entries", async () => {
    await join("listed");
    const res = await call(admin, "/api/admin/waitlist");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { entries: { email: string }[] };
    expect(body.entries.map((entry) => entry.email)).toContain(
      emailFor("listed"),
    );
  });

  it("invites a confirmed entry with a signup link", async () => {
    await join("invitee", { locale: "en" });
    const row = await findEntry("invitee");

    const early = await call(
      admin,
      `/api/admin/waitlist/${row!.id}/invite`,
      "POST",
    );
    expect(early.status).toBe(409);

    await confirmWaitlist(row!.id, waitlistToken("confirm", row!.id));
    mail.sent.length = 0;
    const res = await call(
      admin,
      `/api/admin/waitlist/${row!.id}/invite`,
      "POST",
    );
    expect(res.status).toBe(200);

    const [sent] = mailsTo("invitee");
    expect(sent?.template).toBe("waitlist-invite");
    const invitedAt = (await findEntry("invitee"))?.invitedAt;
    expect(invitedAt).toBeInstanceOf(Date);
    expect(sent?.url).toBe(
      waitlistInviteUrl(
        BASE,
        { email: emailFor("invitee"), locale: "en" },
        invitedAt!,
      ),
    );

    // A second click within a minute sends nothing more.
    const again = await call(
      admin,
      `/api/admin/waitlist/${row!.id}/invite`,
      "POST",
    );
    expect(again.status).toBe(200);
    expect(mailsTo("invitee")).toHaveLength(1);

    expect(
      (await call(admin, "/api/admin/waitlist/unknown-id/invite", "POST"))
        .status,
    ).toBe(404);
  });

  it("keeps a failed launch send pending for the next click", async () => {
    await join("launch-fail");
    const row = await findEntry("launch-fail");
    await confirmWaitlist(row!.id, waitlistToken("confirm", row!.id));

    mail.fail = true;
    let remaining = 1;
    let failed = 0;
    while (remaining > 0) {
      const res = await call(admin, "/api/admin/waitlist/launch", "POST");
      ({ remaining, failed } = (await res.json()) as {
        remaining: number;
        failed: number;
      });
      if (failed > 0) break;
    }
    expect((await findEntry("launch-fail"))?.launchEmailedAt).toBeNull();
  });

  it("erases the entry when the account with that email is deleted", async () => {
    const email = `waitlist-gone-${RUN_ID}@example.com`;
    const signUp = await auth.api.signUpEmail({
      body: { email, password: PASSWORD, name: "gone" },
    });
    await join("gone", { email: email.toUpperCase() });
    expect(await findEntry("gone")).toBeDefined();

    const res = await appRouter.request(
      `${ORIGIN}/api/auth/admin/remove-user`,
      {
        method: "POST",
        headers: {
          cookie: admin.cookie,
          origin: ORIGIN,
          "content-type": "application/json",
        },
        body: JSON.stringify({ userId: signUp.user.id }),
      },
    );
    expect(res.status).toBe(200);
    expect(await findEntry("gone")).toBeUndefined();
  });

  it("sends the launch email once to each confirmed entry", async () => {
    await join("launch-yes");
    await join("launch-no");
    const yes = await findEntry("launch-yes");
    await confirmWaitlist(yes!.id, waitlistToken("confirm", yes!.id));
    mail.sent.length = 0;

    let remaining = 1;
    while (remaining > 0) {
      const res = await call(admin, "/api/admin/waitlist/launch", "POST");
      expect(res.status).toBe(200);
      ({ remaining } = (await res.json()) as { remaining: number });
    }

    expect(mailsTo("launch-yes").map((entry) => entry.template)).toEqual([
      "waitlist-launch",
    ]);
    expect(mailsTo("launch-no")).toHaveLength(0);

    await call(admin, "/api/admin/waitlist/launch", "POST");
    expect(mailsTo("launch-yes")).toHaveLength(1);
  });

  it("sends no launch email while sign-up is by invitation only (#1141)", async () => {
    await join("launch-closed");
    const row = await findEntry("launch-closed");
    await confirmWaitlist(row!.id, waitlistToken("confirm", row!.id));
    mail.sent.length = 0;
    const isInviteOnly = async () => {
      const res = await call(admin, "/api/admin/waitlist", "GET");
      return ((await res.json()) as { isInviteOnly: boolean }).isInviteOnly;
    };

    signup.isInviteOnly = true;
    try {
      expect(await isInviteOnly()).toBe(true);
      const res = await call(admin, "/api/admin/waitlist/launch", "POST");
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        code: "waitlist.signup_invite_only",
      });
      expect(mail.sent).toHaveLength(0);
      expect((await findEntry("launch-closed"))?.launchEmailedAt).toBeNull();
    } finally {
      signup.isInviteOnly = false;
    }

    // Open again: the same entry was not used up and gets its email.
    expect(await isInviteOnly()).toBe(false);
    const res = await call(admin, "/api/admin/waitlist/launch", "POST");
    expect(res.status).toBe(200);
    expect(mailsTo("launch-closed").map((entry) => entry.template)).toEqual([
      "waitlist-launch",
    ]);
  });
});
