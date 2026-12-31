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

import { SIGNUP_CHECK_FAILED, SIGNUP_INVITE_REQUIRED } from "@workspace/auth";
import { auth, createInviteToken } from "@workspace/auth/server";
import { BillingPlan, PLAN_ENTITLEMENTS } from "@workspace/billing";
import { and, eq, inArray, like, or } from "@workspace/db";
import {
  account,
  invitation,
  member,
  organization,
  session,
  team,
  teamMember,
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
  vi.stubEnv("URL", "http://localhost:3000");
  vi.stubEnv("AUTH_ANONYMOUS", "true");
  vi.stubEnv("GOOGLE_CLIENT_ID", "invite-only-test-client");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "invite-only-test-secret");
  return {
    sent: [] as {
      to: string;
      variables: {
        url?: string;
        otp?: string;
        inviter?: string;
        inviterEmail?: string;
        organization?: string;
      };
    }[],
    /** The mail server never answers. */
    isStuck: false,
  };
});

vi.mock("@workspace/email/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/email/server")>()),
  sendEmail: (input: (typeof mail.sent)[number]) => {
    mail.sent.push(input);
    return mail.isStuck ? new Promise(() => undefined) : Promise.resolve();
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
      "accept-language": "en",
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

/** As the form sends it after the link in the invitation email. */
const signUpWithPassword = (
  email: string,
  body: Record<string, unknown> = {},
) =>
  post("/sign-up/email", {
    email,
    password: PASSWORD,
    name: "New",
    inviteToken: createInviteToken(email),
    ...body,
  });

const signInWithGoogleToken = (email: string, isVerified = true) =>
  post("/sign-in/social", {
    provider: "google",
    idToken: { token: googleIdToken(email, isVerified) },
  });

const signInWithOneTap = (email: string, isVerified = true) =>
  post("/one-tap/callback", { idToken: googleIdToken(email, isVerified) });

let adminCookie = "";
let organizationId = "";
const organizationIds: string[] = [];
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
  mail.isStuck = false;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await db
    .delete(organization)
    .where(
      or(
        inArray(organization.id, [organizationId, ...organizationIds]),
        like(organization.slug, `invonly-%-${RUN_ID}`),
      ),
    );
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
  it.each([
    ["a name", {}],
    ["a blank name", { name: "  " }],
    ["an image", { image: "https://example.com/a.png" }],
  ])(
    "answers an email sign-up with %s the same for everyone",
    async (label, body) => {
      const invited = emailFor(`same-${label.replaceAll(" ", "")}`);
      await joinList(invited, new Date());

      const answers = [];
      for (const email of [invited, invited, emailFor("same-stranger")]) {
        const res = await signUpWithPassword(email, body);
        const answer = (await res.json()) as { user: Record<string, unknown> };
        const { id, createdAt, updatedAt, ...user } = answer.user;
        expect([typeof id, typeof createdAt, typeof updatedAt]).toEqual(
          Array(3).fill("string"),
        );
        answers.push({
          ...answer,
          status: res.status,
          user: JSON.parse(
            JSON.stringify(user)
              .replaceAll(email, "EMAIL")
              .replaceAll(email.split("@")[0] ?? "", "LOCAL"),
          ),
          order: Object.keys(answer.user),
        });
      }

      expect(answers[1]).toEqual(answers[0]);
      expect(answers[2]).toEqual(answers[0]);
      expect(answers[0]?.status).toBe(200);
    },
  );

  it("does not wait for the email before it answers", async () => {
    const email = emailFor("slow-mail");
    await joinList(email, new Date());
    mail.isStuck = true;

    const res = await signUpWithPassword(email);

    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(mailTo(email)).toBeDefined());
  });

  it("hands the email to the runtime, which keeps it alive", async () => {
    const email = emailFor("wait-until");
    await joinList(email, new Date());
    const waitUntil = vi.fn<(task: Promise<unknown>) => void>();

    await appRouter.fetch(
      new Request(`${ORIGIN}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN },
        body: JSON.stringify({
          email,
          password: PASSWORD,
          name: "New",
          inviteToken: createInviteToken(email),
        }),
      }),
      undefined,
      { waitUntil, passThroughOnException: () => undefined, props: undefined },
    );

    expect(waitUntil).toHaveBeenCalledOnce();
    await waitUntil.mock.calls[0]?.[0];
    expect(mailTo(email)).toBeDefined();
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
    const res = await post("/sign-in/anonymous", {});

    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe(
      SIGNUP_INVITE_REQUIRED,
    );
    expect(res.headers.getSetCookie().join()).not.toContain("session_token=");
  });

  it("offers no passkey sign-up without a session", async () => {
    const res = await request("/passkey/generate-register-options");

    expect(res.status).toBe(401);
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

/** Only the waitlist read fails; the rest of the database answers. */
const failLookup = () => {
  const select = db.select.bind(db);
  return vi.spyOn(db, "select").mockImplementation(((
    ...args: Parameters<typeof select>
  ) => {
    const builder = select(...args);
    const from = builder.from.bind(builder);
    vi.spyOn(builder, "from").mockImplementation((table) => {
      if (table === waitlistEntry) throw new Error("lookup failed");
      return from(table);
    });
    return builder;
  }) as typeof db.select);
};

const openInvitations = (organizationId: string) =>
  db
    .select()
    .from(invitation)
    .where(
      and(
        eq(invitation.organizationId, organizationId),
        eq(invitation.status, "pending"),
      ),
    );

describe("password sign-up needs the link from the invitation email", () => {
  const OTHER_PASSWORD = "OtherPassword456!";

  it.each([
    ["no token", () => undefined],
    ["a made-up token", () => "9999999999.abc"],
    ["another email's token", () => createInviteToken("other@example.com")],
    [
      "an expired token",
      (email: string) =>
        createInviteToken(email, new Date(Date.now() - 31 * DAY_MS)),
    ],
  ])("refuses an invited email with %s", async (label, tokenFor) => {
    const email = emailFor(`token-${label.replace(/\W/g, "")}`);
    await joinList(email, new Date());
    await inviteToWorkspace(email);

    const res = await signUpWithPassword(email, {
      inviteToken: tokenFor(email),
    });

    expect(res.status).toBe(200);
    expect(await usersWith(email)).toHaveLength(0);
    expect(mailTo(email)).toBeUndefined();
  });

  it("does not take the workspace invitation's id", async () => {
    const email = emailFor("token-id");
    const id = crypto.randomUUID();
    await inviteToWorkspace(email, { id });

    await signUpWithPassword(email, { inviteToken: id, invitationId: id });

    expect(await usersWith(email)).toHaveLength(0);
  });

  /** An account whose email was never confirmed, with a session. */
  const startUnproven = async (label: string) => {
    const email = emailFor(label);
    await joinList(email, new Date());
    await signUpWithPassword(email, { password: OTHER_PASSWORD });
    const [row] = await usersWith(email);
    if (!row) throw new Error("no account");
    await db.insert(session).values({
      id: crypto.randomUUID(),
      token: crypto.randomUUID(),
      userId: row.id,
      expiresAt: new Date(Date.now() + DAY_MS),
      updatedAt: new Date(),
    });
    mail.sent.length = 0;
    return { email, userId: row.id };
  };

  const signIn = (email: string, password: string) =>
    post("/sign-in/email", { email, password });

  it("replaces an unconfirmed account's password and sessions", async () => {
    const { email, userId } = await startUnproven("unproven");

    await signUpWithPassword(email);
    await vi.waitFor(() => expect(mailTo(email)).toBeDefined());

    expect(
      await db.select().from(session).where(eq(session.userId, userId)),
    ).toHaveLength(0);
    const link = new URL(mailTo(email)?.variables.url ?? "");
    const confirmed = await request(`/verify-email${link.search}`);
    expect(confirmed.headers.getSetCookie().join()).toContain("session_token=");
    expect((await signIn(email, OTHER_PASSWORD)).status).toBe(401);
    expect((await signIn(email, PASSWORD)).status).toBe(200);
  });

  it("keeps one password when sign-ups arrive together", async () => {
    const { email, userId } = await startUnproven("unproven-together");

    await Promise.all(
      Array.from({ length: 6 }, () => signUpWithPassword(email)),
    );
    await vi.waitFor(() => expect(mail.sent).toHaveLength(6));

    expect(
      await db.select().from(account).where(eq(account.userId, userId)),
    ).toHaveLength(1);
  });

  it("changes nothing on a repeated sign-up without the token", async () => {
    const { email } = await startUnproven("unproven-stranger");

    await signUpWithPassword(email, { inviteToken: undefined });

    await db
      .update(user)
      .set({ emailVerified: true })
      .where(eq(user.email, email));
    expect(mailTo(email)).toBeUndefined();
    expect((await signIn(email, PASSWORD)).status).toBe(401);
  });

  it("never changes a confirmed account, even with a token", async () => {
    const { email } = await startUnproven("proven");
    await db
      .update(user)
      .set({ emailVerified: true })
      .where(eq(user.email, email));

    await signUpWithPassword(email);

    expect((await signIn(email, PASSWORD)).status).toBe(401);
    expect((await signIn(email, OTHER_PASSWORD)).status).toBe(200);
  });

  it("drops the unproven password when a magic link proves the email", async () => {
    const { email } = await startUnproven("unproven-magic");

    await signInWithMagicLink(email);

    expect((await signIn(email, OTHER_PASSWORD)).status).toBe(401);
  });

  it("sends the confirmation link again on a sign-in", async () => {
    const { email } = await startUnproven("resend");

    const wrong = await signIn(email, PASSWORD);
    expect(wrong.status).toBe(401);
    expect(mailTo(email)).toBeUndefined();

    const res = await signIn(email, OTHER_PASSWORD);
    expect(res.status).toBe(403);
    expect(((await res.json()) as { message: string }).message).toContain(
      "sends the link again",
    );
    await vi.waitFor(() =>
      expect(mailTo(email)?.variables.url).toContain("token="),
    );
  });
});

describe("when the invitation cannot be looked up", () => {
  it("returns a magic link to the error page", async () => {
    const email = emailFor("broken-magic");
    await joinList(email, new Date());
    await post("/sign-in/magic-link", {
      email,
      callbackURL: "/dashboard",
      errorCallbackURL: `${ERROR_PATH}?redirectTo=%2Fdemo%2Fabc`,
    });
    const link = new URL(mailTo(email)?.variables.url ?? "");
    const spy = failLookup();
    const res = await request(`/magic-link/verify${link.search}`);
    spy.mockRestore();

    const target = new URL(res.headers.get("location") ?? "", ORIGIN);
    expect(res.status).toBe(302);
    expect(target.pathname).toBe(ERROR_PATH);
    expect(target.searchParams.get("error")).toBe(SIGNUP_CHECK_FAILED);
    expect(target.searchParams.get("redirectTo")).toBe("/demo/abc");
    expect(await usersWith(email)).toHaveLength(0);
  });

  it("keeps an email sign-up closed with a clear message", async () => {
    const email = emailFor("broken-password");
    await joinList(email, new Date());
    const spy = failLookup();
    const res = await signUpWithPassword(email);
    spy.mockRestore();

    expect(res.status).toBe(503);
    expect(((await res.json()) as { message: string }).message).toContain(
      "check your invitation",
    );
    expect(await usersWith(email)).toHaveLength(0);
  });
});

describe("limits while sign-up is invite-only", () => {
  const FREE_MEMBERS = PLAN_ENTITLEMENTS[BillingPlan.FREE].maxMembers;

  const setUpWorkspace = async (label: string) => {
    const ownerId = await insertUser(`limit-${label}`);
    const cookie = cookiesOf(await signInWithOtp(emailFor(`limit-${label}`)));
    const id = `invonly-${label}-${RUN_ID}`;
    organizationIds.push(id);
    await db.insert(organization).values({
      id,
      name: label,
      slug: id,
      createdAt: new Date(),
    });
    await db.insert(member).values({
      id: crypto.randomUUID(),
      organizationId: id,
      userId: ownerId,
      role: "owner",
      createdAt: new Date(),
    });
    mail.sent.length = 0;
    return { id, cookie };
  };

  const invite = (
    { id, cookie }: { id: string; cookie: string },
    email: string,
    body: Record<string, unknown> = {},
  ) =>
    post(
      "/organization/invite-member",
      { organizationId: id, email, role: "member", ...body },
      cookie,
    );

  it("counts members and open invitations against the plan", async () => {
    const workspace = await setUpWorkspace("seats");
    for (let index = 1; index < FREE_MEMBERS; index += 1) {
      const ok = await invite(workspace, emailFor(`seat-${index}`));
      expect(ok.status).toBe(200);
    }

    const over = await invite(workspace, emailFor("seat-over"));
    const again = await invite(workspace, emailFor("seat-1"), { resend: true });

    expect(over.status).toBe(403);
    expect(((await over.json()) as { message: string }).message).toContain(
      "member limit",
    );
    expect(again.status).toBe(200);
    expect(await openInvitations(workspace.id)).toHaveLength(FREE_MEMBERS - 1);
  });

  it("holds when invitations are sent at once", async () => {
    const workspace = await setUpWorkspace("burst");

    await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        invite(workspace, emailFor(`burst-${index}`)),
      ),
    );

    expect((await openInvitations(workspace.id)).length).toBeLessThan(
      FREE_MEMBERS,
    );
  });

  it("fills the free places and emails only those invitations, once", async () => {
    const workspace = await setUpWorkspace("mail-burst");
    const emails = Array.from({ length: 8 }, (_, index) =>
      emailFor(`mail-burst-${index}`),
    );

    const answers = await Promise.all(
      emails.map(async (email) => ({
        email,
        status: (await invite(workspace, email)).status,
      })),
    );

    const accepted = answers
      .filter(({ status }) => status === 200)
      .map(({ email }) => email);
    const open = await openInvitations(workspace.id);
    expect(open).toHaveLength(FREE_MEMBERS - 1);
    expect(accepted.sort()).toEqual(open.map(({ email }) => email).sort());
    await vi.waitFor(() => expect(mail.sent).toHaveLength(accepted.length));
    expect(mail.sent.map(({ to }) => to).sort()).toEqual(accepted);
  });

  it("sends a resend once, up to a daily limit per address", async () => {
    const workspace = await setUpWorkspace("resend");
    const email = emailFor("resend-mate");
    expect((await invite(workspace, email)).status).toBe(200);
    await vi.waitFor(() => expect(mail.sent).toHaveLength(1));
    const again = await invite(workspace, email, { resend: true });
    expect(again.status).toBe(200);
    await vi.waitFor(() => expect(mail.sent).toHaveLength(2));
    const [first, second] = mail.sent.map(
      ({ variables }) => new URL(variables.url ?? "").searchParams,
    );
    expect(second?.get("invitationId")).toBe(first?.get("invitationId"));
    const names = mail.sent.map(({ variables }) => ({
      inviter: variables.inviter,
      inviterEmail: variables.inviterEmail,
      organization: variables.organization,
    }));
    expect(names[0]?.inviter).toBeTruthy();
    // Who asked, by the address of the signed-in account.
    expect(names[0]?.inviterEmail).toMatch(/@example\.com$/);
    expect(names[0]?.inviterEmail).not.toBe(email);
    expect(names[0]?.organization).toBe("resend");
    expect(names[1]).toEqual(names[0]);

    const answers = await Promise.all(
      Array.from({ length: 10 }, () =>
        invite(workspace, email, { resend: true }),
      ),
    );

    const refused = answers.filter(({ status }) => status === 429);
    expect(refused).toHaveLength(7);
    expect(Number(refused[0]?.headers.get("retry-after"))).toBeGreaterThan(0);
    const messages = await Promise.all(
      refused.map(
        async (res) => ((await res.json()) as { message: string }).message,
      ),
    );
    expect(messages[0]).toBe(
      "Too many invitation emails were sent today. Try again tomorrow, or ask the person to look for the last one.",
    );
    await vi.waitFor(() => expect(mail.sent).toHaveLength(5));
    expect(await openInvitations(workspace.id)).toHaveLength(1);
  });

  it("counts an address across cancelled invitations", async () => {
    const workspace = await setUpWorkspace("reinvite");
    const email = emailFor("reinvite-mate");
    const statuses: number[] = [];
    for (let index = 0; index < 6; index += 1) {
      statuses.push((await invite(workspace, email)).status);
      await db
        .update(invitation)
        .set({ status: "canceled" })
        .where(eq(invitation.organizationId, workspace.id));
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
  });

  it("keeps the member limit when invitations are accepted together", async () => {
    const { id } = await setUpWorkspace("accept");
    const teamId = crypto.randomUUID();
    await db.insert(team).values({
      id: teamId,
      name: "T",
      organizationId: id,
      createdAt: new Date(),
    });
    // Left over from a larger plan: more open invitations than places.
    const mates = await Promise.all(
      Array.from({ length: 4 }, async (_, index) => {
        const label = `accept-${index}`;
        const userId = await insertUser(label);
        const cookie = cookiesOf(await signInWithOtp(emailFor(label)));
        const invitationId = crypto.randomUUID();
        await inviteToWorkspace(emailFor(label), {
          id: invitationId,
          organizationId: id,
          teamId,
        });
        return { userId, cookie, invitationId };
      }),
    );

    const answers = await Promise.all(
      mates.map(({ cookie, invitationId }) =>
        post("/organization/accept-invitation", { invitationId }, cookie),
      ),
    );

    const members = await db
      .select()
      .from(member)
      .where(eq(member.organizationId, id));
    expect(members).toHaveLength(FREE_MEMBERS);
    expect(answers.filter(({ status }) => status === 200)).toHaveLength(
      FREE_MEMBERS - 1,
    );
    expect(await openInvitations(id)).toHaveLength(4 - (FREE_MEMBERS - 1));
    expect(
      await db.select().from(teamMember).where(eq(teamMember.teamId, teamId)),
    ).toHaveLength(FREE_MEMBERS - 1);
    expect(
      await db
        .select()
        .from(session)
        .where(eq(session.activeOrganizationId, id)),
    ).toHaveLength(FREE_MEMBERS - 1);
    const [row] = await db.select().from(team).where(eq(team.id, teamId));
    expect(row?.memberCount).toBe(FREE_MEMBERS - 1);
  });

  it("corrects a team's member count when an invitation is accepted", async () => {
    const { id } = await setUpWorkspace("recount");
    const teamId = crypto.randomUUID();
    // What people joining at the same moment can leave behind.
    await db.insert(team).values({
      id: teamId,
      name: "T",
      organizationId: id,
      memberCount: 3,
      createdAt: new Date(),
    });
    await insertUser("recount-mate");
    const cookie = cookiesOf(await signInWithOtp(emailFor("recount-mate")));
    const invitationId = crypto.randomUUID();
    await inviteToWorkspace(emailFor("recount-mate"), {
      id: invitationId,
      organizationId: id,
      teamId,
    });

    const res = await post(
      "/organization/accept-invitation",
      { invitationId },
      cookie,
    );

    expect(res.status).toBe(200);
    const [row] = await db.select().from(team).where(eq(team.id, teamId));
    expect(row?.memberCount).toBe(1);
  });

  it("leaves the teams of someone who was already a member", async () => {
    const { id } = await setUpWorkspace("twice");
    const teamId = crypto.randomUUID();
    await db.insert(team).values({
      id: teamId,
      name: "T",
      organizationId: id,
      memberCount: 1,
      createdAt: new Date(),
    });
    const userId = await insertUser("twice-mate");
    await db
      .insert(teamMember)
      .values({ id: crypto.randomUUID(), teamId, userId });
    // A member who changed their email and accepted a second invitation.
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()];
    await db.insert(member).values(
      [first, second].map((rowId) => ({
        id: rowId,
        organizationId: id,
        userId,
        role: "member" as const,
        createdAt: new Date(),
      })),
    );
    const invitationId = crypto.randomUUID();
    await inviteToWorkspace(emailFor("twice-mate"), {
      id: invitationId,
      organizationId: id,
    });

    // Straight to the hook: over the API this needs two accepts to race.
    const hooks = auth.options.plugins.find(
      (plugin) => plugin.id === "organization",
    )?.options.organizationHooks;
    type Accepted = Parameters<
      NonNullable<NonNullable<typeof hooks>["afterAcceptInvitation"]>
    >[0];
    const accepted = {
      invitation: { id: invitationId },
      member: { id: second, organizationId: id, userId },
      organization: { id },
    } as Accepted;
    await expect(hooks?.afterAcceptInvitation(accepted)).rejects.toMatchObject({
      body: { code: "ORGANIZATION_MEMBERSHIP_LIMIT_REACHED" },
    });
    expect((await openInvitations(id)).map((row) => row.id)).toEqual([
      invitationId,
    ]);

    const rows = await db
      .select()
      .from(member)
      .where(eq(member.userId, userId));
    expect(rows.map((row) => row.id)).toEqual([first]);
    expect(
      await db.select().from(teamMember).where(eq(teamMember.teamId, teamId)),
    ).toHaveLength(1);
  });

  it("puts the token in the invitation email, not in the answer", async () => {
    const workspace = await setUpWorkspace("mail");
    const email = emailFor("teammate");

    const res = await invite(workspace, email);
    await vi.waitFor(() => expect(mailTo(email)).toBeDefined());
    const token = new URL(mailTo(email)?.variables.url ?? "").searchParams.get(
      "inviteToken",
    );

    expect(token).toBeTruthy();
    expect(await res.text()).not.toContain(token);
    await signUpWithPassword(email, { inviteToken: token });
    expect(await usersWith(email)).toHaveLength(1);
  });

  it("sends the sign-in link it made, whatever the request asks", async () => {
    await insertUser("own-link");
    const email = emailFor("own-link");
    await request("/sign-in/magic-link", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-url": `${ORIGIN}/api/auth/magic-link/verify?token=other&callbackURL=/x`,
        origin: ORIGIN,
      },
      body: JSON.stringify({ email, callbackURL: "/dashboard" }),
    });
    await vi.waitFor(() => expect(mailTo(email)).toBeDefined());

    const link = new URL(mailTo(email)?.variables.url ?? "");
    expect(link.searchParams.get("token")).not.toBe("other");
    expect(link.searchParams.get("callbackURL")).toBe("/dashboard");
    const res = await request(`/magic-link/verify${link.search}`);
    expect(res.headers.get("location")).toContain("/dashboard");
  });

  it("links the invitation to the app, whatever the request asks", async () => {
    const { id, cookie } = await setUpWorkspace("link");
    const email = emailFor("link-mate");

    await appRouter.request(`${ORIGIN}/api/auth/organization/invite-member`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-url": `${ORIGIN}/elsewhere?next=1`,
        origin: ORIGIN,
        cookie,
      },
      body: JSON.stringify({ organizationId: id, email, role: "member" }),
    });
    await vi.waitFor(() => expect(mailTo(email)).toBeDefined());

    const link = new URL(mailTo(email)?.variables.url ?? "");
    expect(`${link.origin}${link.pathname}`).toBe(
      `${new URL(process.env.URL ?? "").origin}/auth/join`,
    );
    expect(link.searchParams.has("next")).toBe(false);
  });

  const createWorkspace = (cookie: string, label: string) =>
    post(
      "/organization/create",
      { name: label, slug: `invonly-${label}-${RUN_ID}` },
      cookie,
    );

  it("lets an account own three workspaces", async () => {
    await insertUser("limit-owner");
    const cookie = cookiesOf(await signInWithOtp(emailFor("limit-owner")));

    for (const label of ["w1", "w2", "w3"]) {
      expect((await createWorkspace(cookie, label)).status).toBe(200);
    }
    const res = await createWorkspace(cookie, "w4");

    expect(res.status).toBe(403);
    expect(((await res.json()) as { message: string }).message).toContain(
      "maximum number of workspaces",
    );
  });

  it("holds when workspaces are created at once", async () => {
    const ownerId = await insertUser("limit-racer");
    const cookie = cookiesOf(await signInWithOtp(emailFor("limit-racer")));

    await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        createWorkspace(cookie, `race-${index}`),
      ),
    );

    const owned = await db
      .select()
      .from(member)
      .where(eq(member.userId, ownerId));
    expect(owned.length).toBeLessThanOrEqual(3);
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
