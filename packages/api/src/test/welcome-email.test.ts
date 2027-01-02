/**
 * Issue #1059: the welcome email goes out once per person, when their email
 * is first confirmed. Real auth handler and database; the mailer is captured.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { auth } from "@workspace/auth/server";
import { eq, inArray } from "@workspace/db";
import {
  invitation,
  organization,
  user,
  verification,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";

interface Mail {
  to: string;
  template: string;
  locale?: string;
  variables: { url: string; otp?: string };
}

const mail = vi.hoisted(() => ({ sent: [] as Mail[], failWelcome: false }));

vi.mock("@workspace/email/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/email/server")>()),
  sendEmail: async (input: Mail) => {
    if (input.template === "welcome" && mail.failWelcome) {
      throw new Error("smtp down");
    }
    mail.sent.push(input);
  },
}));

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const ORG = `i1059-${RUN_ID}`;
const emails: string[] = [];

const emailFor = (label: string) => {
  const email = `i1059-${label}-${RUN_ID}@example.com`;
  emails.push(email);
  return email;
};

const call = (path: string, body?: unknown, headers = {}) =>
  appRouter.request(`${ORIGIN}/api/auth${path}`, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

const signUp = async (label: string, locale = "en") => {
  const email = emailFor(label);
  const response = await call(
    "/sign-up/email",
    { email, password: PASSWORD, name: label },
    { cookie: `locale=${locale}` },
  );
  expect(response.status).toBe(200);
  return email;
};

const mails = (email: string, template: string) =>
  mail.sent.filter((m) => m.to === email && m.template === template);
const welcomes = (email: string) => mails(email, "welcome");

/** Opens the link of the last such email, as the person would. */
const openLink = async (email: string, template: string, locale = "en") => {
  const link = mails(email, template).at(-1);
  if (!link) throw new Error(`No ${template} email`);
  const token = new URL(link.variables.url).searchParams.get("token");
  const path =
    template === "confirm-email" ? "/verify-email" : "/magic-link/verify";
  return call(`${path}?token=${token}`, undefined, {
    cookie: `locale=${locale}`,
  });
};

const findUser = async (email: string) => {
  const [row] = await db.select().from(user).where(eq(user.email, email));
  if (!row) throw new Error("No user");
  return row;
};

const createAdmin = async (label: string) => {
  const email = await signUp(label);
  await openLink(email, "confirm-email");
  await db.update(user).set({ role: "admin" }).where(eq(user.email, email));
  return email;
};

/** The session cookie of a password sign-in. */
const signInAs = async (email: string) => {
  const response = await call("/sign-in/email", { email, password: PASSWORD });
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
};

beforeEach(() => {
  mail.failWelcome = false;
});

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, ORG));
  if (emails.length > 0) {
    await db.delete(user).where(inArray(user.email, emails));
  }
}, 30_000);

describe("welcome email", () => {
  it.each(["en", "ar"])(
    "goes out once the email is confirmed (%s)",
    async (locale) => {
      const email = await signUp(`confirm-${locale}`, locale);
      expect(welcomes(email)).toHaveLength(0);

      await openLink(email, "confirm-email", locale);

      expect((await findUser(email)).emailVerified).toBe(true);
      expect(welcomes(email)).toHaveLength(1);
      expect(welcomes(email)[0]?.locale).toBe(locale);
      expect(new URL(welcomes(email)[0]!.variables.url).pathname).toBe(
        `/${locale}/dashboard`,
      );

      // The same link again, and a later change to the account, send nothing.
      await openLink(email, "confirm-email", locale);
      const { id } = await findUser(email);
      const ctx = await auth.$context;
      await ctx.internalAdapter.updateUser(id, { name: "Renamed" });
      expect(welcomes(email)).toHaveLength(1);
    },
  );

  it("goes out once when confirmations arrive together", async () => {
    const email = await signUp("together");
    await Promise.all(
      Array.from({ length: 5 }, () => openLink(email, "confirm-email")),
    );
    expect(welcomes(email)).toHaveLength(1);
  });

  it("goes out for a sign-up whose email is confirmed from the start", async () => {
    const email = emailFor("magic");
    await call("/sign-in/magic-link", { email });
    await openLink(email, "magic-link");
    expect(welcomes(email)).toHaveLength(1);
  });

  it("goes out for a Google sign-up, once", async () => {
    const email = emailFor("google");
    const ctx = await auth.$context;
    // What the OAuth callback stores for a verified Google profile.
    const { user: created } = await ctx.internalAdapter.createOAuthUser(
      { email, name: "Google", emailVerified: true },
      { providerId: "google", accountId: `g-${RUN_ID}` },
    );
    await ctx.internalAdapter.updateUser(created.id, { emailVerified: true });
    expect(welcomes(email)).toHaveLength(1);
  });

  it("goes out when a magic link confirms a password sign-up", async () => {
    const email = await signUp("late-magic");
    await call("/sign-in/magic-link", { email });
    await openLink(email, "magic-link");
    expect(welcomes(email)).toHaveLength(1);
  });

  it("never goes to an account from before", async () => {
    const email = emailFor("before");
    const id = `before-${RUN_ID}`;
    await db.insert(user).values({ id, email, name: "Before" });
    const ctx = await auth.$context;
    await ctx.internalAdapter.updateUser(id, { emailVerified: true });
    expect((await findUser(email)).emailVerified).toBe(true);
    expect(welcomes(email)).toHaveLength(0);
  });

  it("never goes to a guest account", async () => {
    const email = emailFor("guest");
    const ctx = await auth.$context;
    const guest = await ctx.internalAdapter.createUser(
      { email, name: "Guest", isAnonymous: true, emailVerified: true },
      { method: "anonymous" },
    );
    await ctx.internalAdapter.updateUser(guest.id, { emailVerified: true });
    expect(welcomes(email)).toHaveLength(0);
  });

  it("never goes to an account an admin confirmed", async () => {
    const adminEmail = await createAdmin("admin");
    const cookie = await signInAs(adminEmail);

    const email = await signUp("admin-confirmed");
    const { id } = await findUser(email);
    const response = await call(
      "/admin/update-user",
      { userId: id, data: { emailVerified: true } },
      { cookie },
    );
    expect(response.status).toBe(200);
    expect((await findUser(email)).emailVerified).toBe(true);

    // Nor at the person's own next change.
    const ctx = await auth.$context;
    await ctx.internalAdapter.updateUser(id, { name: "Renamed" });
    expect(welcomes(email)).toHaveLength(0);
  });

  it("never goes to an account an admin created", async () => {
    const cookie = await signInAs(await createAdmin("creator"));
    const email = emailFor("admin-created");
    const response = await call(
      "/admin/create-user",
      { email, password: PASSWORD, name: "Created", role: "user" },
      { cookie },
    );
    expect(response.status).toBe(200);

    const { id } = await findUser(email);
    const ctx = await auth.$context;
    await ctx.internalAdapter.updateUser(id, { emailVerified: true });
    expect(welcomes(email)).toHaveLength(0);
  });

  it("does not break sign-up when the database refuses its row", async () => {
    const insert = db.insert.bind(db);
    const spy = vi.spyOn(db, "insert").mockImplementation((table) => {
      if ((table as unknown) === verification) throw new Error("db down");
      return insert(table);
    });
    const email = await signUp("db-down").finally(() => spy.mockRestore());
    const confirmed = await openLink(email, "confirm-email");
    expect(confirmed.status).toBeLessThan(400);
    expect((await findUser(email)).emailVerified).toBe(true);
    expect(welcomes(email)).toHaveLength(0);
  });

  it("is not for someone invited to a team, who has no agent to set up", async () => {
    const owner = await createAdmin("inviter");
    const { id: inviterId } = await findUser(owner);
    const invite = async (label: string, expiresAt: Date) => {
      const email = emailFor(label);
      await db.insert(invitation).values({
        id: `${ORG}-${label}`,
        organizationId: ORG,
        email: email.toLowerCase(),
        role: "member",
        status: "pending",
        expiresAt,
        inviterId,
      });
    };
    await db
      .insert(organization)
      .values({ id: ORG, name: "Team", slug: ORG, createdAt: new Date() });
    await invite("invited", new Date(Date.now() + 60_000));
    await invite("invited-before", new Date(Date.now() - 60_000));

    for (const label of ["invited", "invited-before"]) {
      const email = await signUp(label);
      await openLink(email, "confirm-email");
      expect((await findUser(email)).emailVerified).toBe(true);
      // An invitation that ended invites nobody.
      expect(welcomes(email)).toHaveLength(label === "invited" ? 0 : 1);
    }
  });

  it("does not follow a changed email", async () => {
    const email = await signUp("change");
    await openLink(email, "confirm-email");
    const { id } = await findUser(email);
    const next = emailFor("changed");
    const ctx = await auth.$context;
    await ctx.internalAdapter.updateUser(id, {
      email: next,
      emailVerified: false,
    });
    await ctx.internalAdapter.updateUser(id, { emailVerified: true });
    expect(welcomes(next)).toHaveLength(0);
    expect(welcomes(email)).toHaveLength(1);
  });

  it("does not break sign-up when it cannot be sent", async () => {
    mail.failWelcome = true;
    const email = await signUp("smtp-down");
    const confirmed = await openLink(email, "confirm-email");
    expect(confirmed.status).toBeLessThan(400);
    expect(confirmed.headers.get("set-cookie")).toContain("session_token");
    expect((await findUser(email)).emailVerified).toBe(true);

    const magic = emailFor("smtp-down-magic");
    await call("/sign-in/magic-link", { email: magic });
    expect((await openLink(magic, "magic-link")).status).toBeLessThan(400);
  });

  it("leaves nothing behind", async () => {
    const email = await signUp("clean");
    const { id } = await findUser(email);
    const left = () =>
      db.select().from(verification).where(eq(verification.value, id));
    expect(await left()).toHaveLength(1);
    await openLink(email, "confirm-email");
    expect(await left()).toHaveLength(0);
  });
});
