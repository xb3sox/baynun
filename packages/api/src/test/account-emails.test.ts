/**
 * The emails about a person's own account: changing its address, deleting it,
 * and the notice after a new password. Real auth handler and database; the
 * mailer is captured.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { getDeleteLinkStatus } from "@workspace/auth/server";
import { eq, inArray } from "@workspace/db";
import { user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";

interface Mail {
  to: string;
  template: string;
  locale?: string;
  variables: { url: string };
}

const mail = vi.hoisted(() => ({ sent: [] as Mail[], failNotice: false }));

vi.mock("@workspace/email/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/email/server")>()),
  sendEmail: async (input: Mail) => {
    if (input.template === "password-changed" && mail.failNotice) {
      throw new Error("smtp down");
    }
    mail.sent.push(input);
  },
}));

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const NEW_PASSWORD = "AnotherPassword456!";
const RUN = crypto.randomUUID().slice(0, 8);
const ids: string[] = [];

const call = (path: string, body?: unknown, cookie = "") =>
  appRouter.request(`${ORIGIN}/api/auth${path}`, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");

const signIn = async (email: string, password = PASSWORD) =>
  call("/sign-in/email", { email, password });

/** A confirmed account, signed in, whose saved language is `locale`. */
const person = async (label: string, locale = "en") => {
  const email = `account-${label}-${RUN}@example.com`;
  const signUp = await call(
    "/sign-up/email",
    { email, password: PASSWORD, name: label },
    `locale=${locale}`,
  );
  expect(signUp.status).toBe(200);
  const [row] = await db
    .update(user)
    .set({ emailVerified: true })
    .where(eq(user.email, email))
    .returning({ id: user.id });
  ids.push(row!.id);
  return { id: row!.id, email, cookie: cookiesOf(await signIn(email)) };
};

const mailsTo = (email: string, template: string) =>
  mail.sent.filter((m) => m.to === email && m.template === template);

const mailTo = (email: string, template: string) =>
  vi.waitFor(() => {
    const found = mailsTo(email, template).at(-1);
    if (!found) throw new Error(`No ${template} email`);
    return found;
  });

/** Opens an emailed link of the auth API; returns where it leads. */
const follow = async (url: string, cookie = "") => {
  const { pathname, search } = new URL(url);
  const response = await call(
    `${pathname.replace("/api/auth", "")}${search}`,
    undefined,
    cookie,
  );
  expect(response.status).toBe(302);
  return new URL(response.headers.get("location") ?? "", ORIGIN);
};

const emailOf = async (id: string) =>
  (await db.select({ email: user.email }).from(user).where(eq(user.id, id)))[0]
    ?.email;

beforeEach(() => {
  mail.failNotice = false;
});

afterAll(async () => {
  await db.delete(user).where(inArray(user.id, ids));
});

describe("changing the account's email", () => {
  it("says after each link what comes next, and that an old one is over", async () => {
    const who = await person("move");
    const newEmail = `account-moved-${RUN}@example.com`;
    const asked = await call(
      "/change-email",
      { newEmail, callbackURL: "/en/auth/email-change" },
      who.cookie,
    );
    expect(asked.status).toBe(200);

    const first = await mailTo(who.email, "change-email");
    const afterFirst = await follow(first.variables.url);
    expect(afterFirst.pathname).toBe("/en/auth/email-change");
    expect(afterFirst.search).toBe("");
    expect(await emailOf(who.id)).toBe(who.email);

    const second = await mailTo(newEmail, "confirm-email");
    const afterSecond = await follow(second.variables.url);
    expect(afterSecond.pathname).toBe("/en/auth/email-change");
    expect(afterSecond.searchParams.get("step")).toBe("changed");
    expect(await emailOf(who.id)).toBe(newEmail);

    for (const old of [first, second]) {
      const again = await follow(old.variables.url);
      expect(again.pathname).toBe("/en/auth/email-change");
      expect(again.searchParams.get("error")).toBe("INVALID_TOKEN");
    }
  });

  it("leaves the link that confirms a new account as it was", async () => {
    const email = `account-new-${RUN}@example.com`;
    await call("/sign-up/email", {
      email,
      password: PASSWORD,
      name: "new",
      callbackURL: "/setup",
    });
    const [row] = await db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.email, email));
    ids.push(row!.id);
    const link = await mailTo(email, "confirm-email");
    const landed = await follow(link.variables.url);
    expect(`${landed.pathname}${landed.search}`).toBe("/setup");
  });
});

describe("deleting the account", () => {
  const askLink = async (
    who: { email: string; cookie: string },
    locale = "en",
  ) => {
    const asked = await call(
      "/delete-user",
      {},
      `${who.cookie}; locale=${locale}`,
    );
    expect(asked.status).toBe(200);
    const { url } = (await mailTo(who.email, "delete-account")).variables;
    return { url, token: new URL(url).searchParams.get("token") ?? "" };
  };

  it.each(["en", "ar"])("emails a page of the app (%s)", async (locale) => {
    const who = await person(`link-${locale}`, locale);
    const { url, token } = await askLink(who, locale);
    expect(new URL(url).origin).toBe(ORIGIN);
    expect(new URL(url).pathname).toBe(`/${locale}/auth/delete-account`);
    expect(token).toMatch(/^[a-z0-9]{32}$/i);
  });

  it("happens once, and only for the signed-in owner of the link", async () => {
    const who = await person("owner");
    const other = await person("other");
    const { token } = await askLink(who);

    expect(await getDeleteLinkStatus({ token })).toBe("signedOut");
    expect(await getDeleteLinkStatus({ token, userId: other.id })).toBe(
      "otherAccount",
    );
    expect(await getDeleteLinkStatus({ token, userId: who.id })).toBe("ready");

    expect((await call("/delete-user", { token })).status).toBe(401);
    expect(await emailOf(who.id)).toBe(who.email);

    const deleted = await call("/delete-user", { token }, who.cookie);
    expect(deleted.status).toBe(200);
    expect(await emailOf(who.id)).toBeUndefined();
    // The browser is signed out too, its short-lived copy included.
    const cleared = deleted.headers
      .getSetCookie()
      .filter((value) => /max-age=0/i.test(value))
      .map((value) => value.split("=")[0]);
    expect(cleared).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/session_token$/),
        expect.stringMatching(/session_data$/),
      ]),
    );

    expect(await getDeleteLinkStatus({ token })).toBe("ended");
  });

  it("knows a link that never was, and another account's press", async () => {
    const who = await person("asked");
    const other = await person("stranger");
    const { token } = await askLink(who);
    expect(await getDeleteLinkStatus({ userId: who.id })).toBe("ended");
    expect(await getDeleteLinkStatus({ token: "x", userId: who.id })).toBe(
      "ended",
    );

    const refused = await call("/delete-user", { token }, other.cookie);
    expect(refused.status).toBe(404);
    expect(await refused.json()).toMatchObject({ code: "INVALID_TOKEN" });
    expect(await emailOf(who.id)).toBe(who.email);
    expect(await emailOf(other.id)).toBe(other.email);
  });
});

describe("a new password", () => {
  const change = (cookie: string, currentPassword = PASSWORD) =>
    call(
      "/change-password",
      { currentPassword, newPassword: NEW_PASSWORD, revokeOtherSessions: true },
      // The page is in the other language: the saved one counts.
      `${cookie}; locale=en`,
    );

  it("is told by email after a change, in the saved language", async () => {
    const who = await person("change", "ar");
    expect((await change(who.cookie, "WrongPassword1!")).status).toBe(400);
    expect((await change(who.cookie)).status).toBe(200);

    const notice = await mailTo(who.email, "password-changed");
    expect(notice.locale).toBe("ar");
    expect(notice.variables.url).toBe(`${ORIGIN}/ar/auth/password/forgot`);
    // The refused try told nobody.
    expect(mailsTo(who.email, "password-changed")).toHaveLength(1);
  });

  it("is told by email after a reset", async () => {
    const who = await person("reset", "ar");
    await call("/request-password-reset", {
      email: who.email,
      redirectTo: "/auth/password/update",
    });
    const { url } = (await mailTo(who.email, "reset-password")).variables;
    const token = new URL(url).pathname.split("/").at(-1);
    const reset = await call("/reset-password", {
      token,
      newPassword: NEW_PASSWORD,
    });
    expect(reset.status).toBe(200);

    expect((await mailTo(who.email, "password-changed")).locale).toBe("ar");
    expect(mailsTo(who.email, "password-changed")).toHaveLength(1);
  });

  it("stands when the email fails", async () => {
    const who = await person("mail-down");
    mail.failNotice = true;
    expect((await change(who.cookie)).status).toBe(200);
    expect((await signIn(who.email, NEW_PASSWORD)).status).toBe(200);
    expect(mailsTo(who.email, "password-changed")).toHaveLength(0);
  });
});
