import { createSign, generateKeyPairSync } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { SIGNUP_INVITE_REQUIRED } from "@workspace/auth";
import { auth } from "@workspace/auth/server";
import { eq, inArray, like } from "@workspace/db";
import {
  invitation,
  organization,
  user,
  waitlistEntry,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";

/**
 * Issue #1030: with invite-only sign-up on, every way to create an account
 * needs an invited waitlist entry or a pending workspace invitation. The
 * requests go through the real auth routes; emails are captured and Google is
 * a stubbed `fetch` with a key made here.
 */
const mail = vi.hoisted(() => {
  // Read once when the auth server loads, so set before any import.
  vi.stubEnv("AUTH_INVITE_ONLY", "true");
  vi.stubEnv("AUTH_ANONYMOUS", "true");
  vi.stubEnv("GOOGLE_CLIENT_ID", "invite-only-test-client");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "invite-only-test-secret");
  return {
    sent: [] as { to: string; variables: { url?: string; otp?: string } }[],
  };
});

vi.mock("@workspace/email/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/email/server")>()),
  sendEmail: (input: (typeof mail.sent)[number]) => {
    mail.sent.push(input);
    return Promise.resolve();
  },
}));

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const DAY_MS = 24 * 60 * 60 * 1000;
const ERROR_PATH = "/auth/error";

const emailFor = (label: string) => `invonly-${label}-${RUN_ID}@example.com`;

const request = async (path: string, init: RequestInit = {}) =>
  appRouter.request(`${ORIGIN}/api/auth${path}`, init);

const post = (path: string, body: unknown, cookie?: string) =>
  request(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: ORIGIN,
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  });

const cookiesOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .join("; ");

const usersWith = (email: string) =>
  db.select().from(user).where(eq(user.email, email.toLowerCase()));

const mailTo = (email: string) =>
  mail.sent.find((entry) => entry.to === email.toLowerCase());

const joinList = (email: string, invitedAt: Date | null) =>
  db.insert(waitlistEntry).values({
    email,
    storeUrl: "https://mystore.com",
    platform: "salla",
    locale: "ar",
    consentedAt: new Date(),
    confirmedAt: new Date(),
    invitedAt,
  });

/** Accounts made without the gate, as the seed scripts do. */
const insertUser = async (label: string, role = "user") => {
  const id = `invonly-${label}-${RUN_ID}`;
  await db.insert(user).values({
    id,
    name: label,
    email: emailFor(label),
    emailVerified: true,
    role,
  });
  return id;
};

const signInWithOtp = async (email: string) => {
  await post("/email-otp/send-verification-otp", { email, type: "sign-in" });
  return post("/sign-in/email-otp", {
    email,
    otp: mailTo(email)?.variables.otp,
  });
};

const signInWithMagicLink = async (email: string) => {
  await post("/sign-in/magic-link", {
    email,
    callbackURL: "/dashboard",
    errorCallbackURL: ERROR_PATH,
  });
  const link = new URL(mailTo(email)?.variables.url ?? "");
  return request(`/magic-link/verify${link.search}`);
};

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const KEY_ID = "invite-only-test-key";
const base64 = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

const googleIdToken = (email: string, isVerified: boolean, nonce?: string) => {
  const now = Math.floor(Date.now() / 1000);
  const content = `${base64({ alg: "RS256", kid: KEY_ID, typ: "JWT" })}.${base64(
    {
      iss: "https://accounts.google.com",
      aud: "invite-only-test-client",
      sub: `google-${email}`,
      iat: now,
      exp: now + 600,
      email,
      email_verified: isVerified,
      name: "Google User",
      ...(nonce ? { nonce } : {}),
    },
  )}`;
  const signature = createSign("RSA-SHA256").update(content).sign(privateKey);
  return `${content}.${signature.toString("base64url")}`;
};

const google = { idToken: "" };

const stubGoogle = () =>
  vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/certs")) {
      const key = publicKey.export({ format: "jwk" });
      return Promise.resolve(
        Response.json({
          keys: [{ ...key, kid: KEY_ID, alg: "RS256", use: "sig" }],
        }),
      );
    }
    if (url.includes("oauth2.googleapis.com/token")) {
      return Promise.resolve(
        Response.json({
          access_token: "test",
          token_type: "Bearer",
          expires_in: 600,
          id_token: google.idToken,
        }),
      );
    }
    return Promise.reject(new Error(`Unexpected request to ${url}`));
  });

const signInWithGoogle = async (email: string, isVerified = true) => {
  const start = await post("/sign-in/social", {
    provider: "google",
    callbackURL: "/dashboard",
    errorCallbackURL: ERROR_PATH,
  });
  const { url } = (await start.json()) as { url: string };
  const params = new URL(url).searchParams;
  google.idToken = googleIdToken(
    email,
    isVerified,
    params.get("nonce") ?? undefined,
  );
  return request(
    `/callback/google?code=test&state=${encodeURIComponent(params.get("state") ?? "")}`,
    { headers: { cookie: cookiesOf(start) } },
  );
};

const signUpWithPassword = (email: string) =>
  post("/sign-up/email", { email, password: PASSWORD, name: "New" });

const signInWithGoogleToken = (email: string, isVerified = true) =>
  post("/sign-in/social", {
    provider: "google",
    idToken: { token: googleIdToken(email, isVerified) },
  });

const signInWithOneTap = (email: string, isVerified = true) =>
  post("/one-tap/callback", { idToken: googleIdToken(email, isVerified) });

let adminCookie = "";
let organizationId = "";
let inviterId = "";

const createAsAdmin = (email: string) =>
  post(
    "/admin/create-user",
    { email, password: PASSWORD, name: "New", role: "user" },
    adminCookie,
  );

const inviteToWorkspace = (
  email: string,
  overrides: Partial<typeof invitation.$inferInsert> = {},
) =>
  db.insert(invitation).values({
    id: crypto.randomUUID(),
    organizationId,
    email,
    role: "member",
    status: "pending",
    expiresAt: new Date(Date.now() + DAY_MS),
    inviterId,
    ...overrides,
  });

const METHODS = {
  password: signUpWithPassword,
  "magic-link": signInWithMagicLink,
  otp: signInWithOtp,
  "google-redirect": signInWithGoogle,
  "google-token": signInWithGoogleToken,
  "one-tap": signInWithOneTap,
  admin: createAsAdmin,
} as const satisfies Record<string, (email: string) => Promise<Response>>;

beforeAll(async () => {
  stubGoogle();
  await insertUser("admin", "admin");
  inviterId = await insertUser("owner");
  adminCookie = cookiesOf(await signInWithOtp(emailFor("admin")));
  organizationId = `invonly-org-${RUN_ID}`;
  await db.insert(organization).values({
    id: organizationId,
    name: "Invite only",
    slug: organizationId,
    createdAt: new Date(),
  });
});

beforeEach(() => {
  mail.sent.length = 0;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await db.delete(organization).where(eq(organization.id, organizationId));
  const created = await db
    .select({ id: user.id })
    .from(user)
    .where(like(user.email, `%${RUN_ID}@example.com`));
  await db.delete(user).where(
    inArray(
      user.id,
      created.map(({ id }) => id),
    ),
  );
  await db
    .delete(waitlistEntry)
    .where(like(waitlistEntry.email, `%${RUN_ID}@example.com`));
});

describe.each(Object.entries(METHODS))("sign-up with %s", (name, signUp) => {
  it("is refused without an invitation", async () => {
    const email = emailFor(`${name}-none`);

    await signUp(email);

    expect(await usersWith(email)).toHaveLength(0);
  });

  it("is refused for a waitlist entry that is not invited yet", async () => {
    const email = emailFor(`${name}-waiting`);
    await joinList(email, null);

    await signUp(email);

    expect(await usersWith(email)).toHaveLength(0);
  });

  it("works for an invited waitlist entry", async () => {
    const email = emailFor(`${name}-invited`);
    await joinList(email, new Date());

    await signUp(email);

    expect(await usersWith(email)).toHaveLength(1);
  });

  it("works for a pending workspace invitation", async () => {
    const email = emailFor(`${name}-member`);
    await inviteToWorkspace(email);

    await signUp(email);

    expect(await usersWith(email)).toHaveLength(1);
  });
});

describe("sign-up refusal", () => {
  it("answers an email sign-up the same with, without and after an account", async () => {
    const invited = emailFor("same-invited");
    await joinList(invited, new Date());

    const answers = [];
    for (const email of [invited, invited, emailFor("same-stranger")]) {
      const res = await signUpWithPassword(email);
      const body = (await res.json()) as { user: Record<string, unknown> };
      answers.push({
        status: res.status,
        keys: Object.keys(body.user).sort(),
        token: (body as { token?: unknown }).token,
      });
    }

    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    expect(answers[0]?.status).toBe(200);
  });

  it("sends no email for a refused email sign-up", async () => {
    await signUpWithPassword(emailFor("no-mail"));

    expect(mail.sent).toHaveLength(0);
  });

  it.each([
    ["magic link", signInWithMagicLink],
    ["Google", signInWithGoogle],
  ])("returns %s to the error page with the code", async (label, signUp) => {
    const res = await signUp(emailFor(`redirect-${label.replace(" ", "")}`));

    const target = new URL(res.headers.get("location") ?? "", ORIGIN);
    expect(res.status).toBe(302);
    expect(target.pathname).toBe(ERROR_PATH);
    expect(target.searchParams.get("error")).toBe(SIGNUP_INVITE_REQUIRED);
  });

  it.each([
    ["one-time code", signInWithOtp],
    ["one tap", signInWithOneTap],
    ["Google token", signInWithGoogleToken],
    ["admin", createAsAdmin],
  ])("answers %s with a 403 and the code", async (label, signUp) => {
    const res = await signUp(emailFor(`json-${label.replaceAll(" ", "")}`));

    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe(
      SIGNUP_INVITE_REQUIRED,
    );
  });

  it("refuses anonymous accounts, which have no email to invite", async () => {
    const before = await db.$count(user, eq(user.isAnonymous, true));

    const res = await post("/sign-in/anonymous", {});

    expect(res.status).toBe(403);
    expect(await db.$count(user, eq(user.isAnonymous, true))).toBe(before);
  });

  it("creates no account from a passkey without a session", async () => {
    const before = await db.$count(user);

    const res = await request("/passkey/generate-register-options");

    expect(res.ok).toBe(false);
    expect(await db.$count(user)).toBe(before);
  });
});

describe("what counts as an invitation", () => {
  it.each([
    ["google-redirect", signInWithGoogle],
    ["google-token", signInWithGoogleToken],
    ["one-tap", signInWithOneTap],
  ])("%s needs the provider to verify the email", async (name, signUp) => {
    const email = emailFor(`unverified-${name}`);
    await joinList(email, new Date());

    await signUp(email, false);

    expect(await usersWith(email)).toHaveLength(0);
  });

  it("ignores email case", async () => {
    const email = emailFor("case");
    await joinList(email, new Date());
    const member = emailFor("case-member");
    await inviteToWorkspace(member.toUpperCase());

    await signUpWithPassword(email.toUpperCase());
    await signUpWithPassword(member);

    expect(await usersWith(email)).toHaveLength(1);
    expect(await usersWith(member)).toHaveLength(1);
  });

  it.each([
    ["expired", { expiresAt: new Date(Date.now() - 1000) }],
    ["canceled", { status: "canceled" }],
    ["rejected", { status: "rejected" }],
    ["accepted", { status: "accepted" }],
  ])("refuses a workspace invitation that is %s", async (label, overrides) => {
    const email = emailFor(`ws-${label}`);
    await inviteToWorkspace(email, overrides);

    await signUpWithPassword(email);

    expect(await usersWith(email)).toHaveLength(0);
  });

  it("makes one account when an invitation is used twice at once", async () => {
    const email = emailFor("race");
    await joinList(email, new Date());

    await Promise.all([signUpWithPassword(email), signInWithOneTap(email)]);

    expect(await usersWith(email)).toHaveLength(1);
  });
});

describe("existing users", () => {
  it.each(
    Object.entries(METHODS).filter(
      ([name]) => name !== "password" && name !== "admin",
    ),
  )("still sign in with %s, uninvited", async (name, signIn) => {
    await insertUser(`existing-${name}`);

    const res = await signIn(emailFor(`existing-${name}`));

    expect(res.headers.getSetCookie().join()).toContain("session_token=");
    if (res.status === 302) {
      expect(res.headers.get("location")).not.toContain("error");
    }
  });

  it("still sign in with a password", async () => {
    const email = emailFor("existing-password");
    await joinList(email, new Date());
    await signUpWithPassword(email);
    await db
      .update(user)
      .set({ emailVerified: true })
      .where(eq(user.email, email));
    await db.delete(waitlistEntry).where(eq(waitlistEntry.email, email));

    const res = await post("/sign-in/email", { email, password: PASSWORD });

    expect(res.status).toBe(200);
  });
});

describe("auth configuration", () => {
  it("registers no other plugin that creates accounts", async () => {
    const { options } = await auth.$context;

    expect(options.plugins.map(({ id }) => id).sort()).toEqual([
      "admin",
      "anonymous",
      "breached-password",
      "email-otp",
      "i18n",
      "last-login-method",
      "magic-link",
      "next-cookies",
      "one-tap",
      "organization",
      "passkey",
      "two-factor",
    ]);
  });
});
