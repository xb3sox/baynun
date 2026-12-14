/**
 * Issue #523: connect a Gmail or Outlook mailbox with OAuth. Real HTTP
 * through Hono with Better Auth sessions against Postgres; the providers are
 * a fake `fetch` serving fixtures (no Google or Microsoft calls).
 */
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { auth } from "@workspace/auth/server";
import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  auditEvent,
  emailChannel,
  emailMailbox,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  MAILBOX_OAUTH_NONCE_COOKIE,
  setMailboxOAuthConfigForTest,
  setMailboxOAuthEnabledForTest,
} from "../modules/channels/email/mailbox/config";
import { createMailboxAdapter } from "../modules/channels/email/mailbox/providers";
import {
  createMailboxChannelRouter,
  createMailboxOAuthRouter,
} from "../modules/channels/email/mailbox/router";
import { decryptMailboxTokens } from "../modules/channels/email/mailbox/tokens";
import { onError } from "../utils/on-error";

import type { MailboxOAuthClient } from "../modules/channels/email/mailbox/config";
import type { MailboxFetch } from "../modules/channels/email/mailbox/providers";

const ORIGIN = "http://localhost:3000";
const PASSWORD = "TestPassword123!";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const STATE_SECRET = `mailbox-state-${RUN_ID}-0123456789abcdef`;
const GMAIL_ADDRESS = `support-${RUN_ID}@shop.example`;
const OUTLOOK_ADDRESS = `help-${RUN_ID}@contoso.example`;
const userIds: string[] = [];
const orgIds: string[] = [];

const CLIENTS: Record<string, MailboxOAuthClient> = {
  gmail: { provider: "gmail", clientId: "g-id", clientSecret: "g-secret" },
  outlook: {
    provider: "outlook",
    clientId: "o-id",
    clientSecret: "o-secret",
    tenant: "common",
  },
};

/** Fixtures for both providers; `requests` records every URL asked for. */
const fixtures = {
  requests: [] as string[],
  gmailEmail: GMAIL_ADDRESS,
  failToken: false,
  outlookId: `00000000-0000-0000-0000-${RUN_ID.padStart(12, "0")}`,
};

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const fakeFetch: MailboxFetch = async (url) => {
  fixtures.requests.push(url);
  if (url === "https://oauth2.googleapis.com/token") {
    if (fixtures.failToken) return reply({ error: "invalid_grant" }, 400);
    return reply({
      access_token: `g-access-${RUN_ID}`,
      refresh_token: `g-refresh-${RUN_ID}`,
      expires_in: 3600,
      scope: "https://www.googleapis.com/auth/gmail.modify",
    });
  }
  if (
    url.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/profile")
  ) {
    return reply({ emailAddress: fixtures.gmailEmail });
  }
  if (url === "https://login.microsoftonline.com/common/oauth2/v2.0/token") {
    return reply({
      access_token: `o-access-${RUN_ID}`,
      refresh_token: `o-refresh-${RUN_ID}`,
      expires_in: 3600,
      scope: "Mail.ReadWrite Mail.Send User.Read offline_access",
    });
  }
  if (url.startsWith("https://graph.microsoft.com/v1.0/me")) {
    return reply({
      id: fixtures.outlookId,
      mail: OUTLOOK_ADDRESS.toUpperCase(),
    });
  }
  throw new Error(`unexpected request to ${url}`);
};

const adapterFor = (client: MailboxOAuthClient) =>
  createMailboxAdapter(client, fakeFetch);

const testApp = new Hono<{ Variables: { locale: string } }>()
  .basePath("/api")
  .route("/channels/email/mailbox", createMailboxOAuthRouter({ adapterFor }))
  .route(
    "/organizations/:id/channels/email/mailboxes",
    createMailboxChannelRouter({ adapterFor }),
  )
  .onError(onError);

interface Actor {
  id: string;
  cookie: string;
}

async function signIn(label: string): Promise<Actor> {
  const email = `mbx-${label}-${RUN_ID}@example.com`;
  const signUp = await auth.api.signUpEmail({
    body: { email, password: PASSWORD, name: label },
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

function call(
  actor: Actor,
  method: string,
  path: string,
  body?: unknown,
  extraCookie = "",
) {
  return Promise.resolve(
    testApp.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        cookie: [actor.cookie, extraCookie].filter(Boolean).join("; "),
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    }),
  );
}

async function json<T = Record<string, unknown>>(
  res: Response | Promise<Response>,
  status: number,
): Promise<T> {
  const r = await res;
  const text = await r.text();
  expect({ status: r.status, text }).toMatchObject({ status });
  return JSON.parse(text) as T;
}

async function createOrg(owner: Actor, slug: string): Promise<string> {
  const res = await appRouter.request(
    `${ORIGIN}/api/auth/organization/create`,
    {
      method: "POST",
      headers: {
        cookie: owner.cookie,
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: slug, slug }),
    },
  );
  const { id } = await json<{ id: string }>(res, 200);
  orgIds.push(id);
  return id;
}

const mailboxesPath = (orgId: string) =>
  `/api/organizations/${orgId}/channels/email/mailboxes`;

/** Starts a sign-in; returns the consent URL's state and the nonce cookie. */
async function start(actor: Actor, orgId: string, body: unknown) {
  const res = await call(
    actor,
    "POST",
    `${mailboxesPath(orgId)}/oauth/start`,
    body,
  );
  const setCookie = res.headers
    .getSetCookie()
    .find((c) => c.startsWith(`${MAILBOX_OAUTH_NONCE_COOKIE}=`));
  const { url } = await json<{ url: string }>(res, 200);
  return {
    url: new URL(url),
    state: new URL(url).searchParams.get("state") ?? "",
    nonceCookie: setCookie?.split(";")[0] ?? "",
  };
}

function callback(actor: Actor, query: Record<string, string>, cookie: string) {
  return call(
    actor,
    "GET",
    `/api/channels/email/mailbox/oauth/callback?${new URLSearchParams(query)}`,
    undefined,
    cookie,
  );
}

let owner: Actor;
let member: Actor;
let outsider: Actor;
let orgA: string;
let orgB: string;
let agentA: string;
let agentB: string;

describe("Issue #523: Gmail and Outlook mailboxes over OAuth", () => {
  beforeAll(async () => {
    [owner, member, outsider] = await Promise.all([
      signIn("owner"),
      signIn("member"),
      signIn("outsider"),
    ]);
    orgA = await createOrg(owner, `mbx-a-${RUN_ID}`);
    orgB = await createOrg(outsider, `mbx-b-${RUN_ID}`);
    await auth.api.addMember({
      body: { userId: member.id, organizationId: orgA, role: "member" },
    });
    const [a] = await db
      .insert(agent)
      .values({ workspaceId: orgA, name: "A", slug: "mbx-a", status: "active" })
      .returning();
    const [b] = await db
      .insert(agent)
      .values({ workspaceId: orgB, name: "B", slug: "mbx-b", status: "active" })
      .returning();
    agentA = a!.id;
    agentB = b!.id;
    setMailboxOAuthEnabledForTest(true);
    setMailboxOAuthConfigForTest({
      baseUrl: ORIGIN,
      stateSecret: STATE_SECRET,
      clients: CLIENTS,
    });
  }, 60_000);

  afterEach(() => {
    setMailboxOAuthEnabledForTest(true);
    fixtures.requests.length = 0;
    fixtures.gmailEmail = GMAIL_ADDRESS;
    fixtures.failToken = false;
    fixtures.outlookId = `00000000-0000-0000-0000-${RUN_ID.padStart(12, "0")}`;
  });

  afterAll(async () => {
    setMailboxOAuthEnabledForTest(null);
    setMailboxOAuthConfigForTest(undefined);
    if (orgIds.length) {
      await db.delete(organization).where(inArray(organization.id, orgIds));
    }
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
  });

  it("answers 404 everywhere while the flag is off", async () => {
    setMailboxOAuthEnabledForTest(false);
    expect((await call(owner, "GET", mailboxesPath(orgA))).status).toBe(404);
    expect(
      (
        await call(owner, "POST", `${mailboxesPath(orgA)}/oauth/start`, {
          provider: "gmail",
          agentId: agentA,
        })
      ).status,
    ).toBe(404);
    expect((await callback(owner, { state: "x", code: "y" }, "")).status).toBe(
      404,
    );
    expect(fixtures.requests).toEqual([]);
  });

  it("lets only admins start, and only for their own agents", async () => {
    expect(
      (
        await call(member, "POST", `${mailboxesPath(orgA)}/oauth/start`, {
          provider: "gmail",
          agentId: agentA,
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(owner, "POST", `${mailboxesPath(orgA)}/oauth/start`, {
          provider: "gmail",
          agentId: agentB,
        })
      ).status,
    ).toBe(404);
  });

  it("connects Gmail: tokens stored only encrypted, inbox created", async () => {
    const { url, state, nonceCookie } = await start(owner, orgA, {
      provider: "gmail",
      agentId: agentA,
    });
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(nonceCookie).not.toBe("");

    const res = await callback(
      owner,
      { state, code: "auth-code" },
      nonceCookie,
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("mailbox=connected");

    const [row] = await db
      .select()
      .from(emailMailbox)
      .where(eq(emailMailbox.accountEmail, GMAIL_ADDRESS));
    expect(row).toMatchObject({
      workspaceId: orgA,
      provider: "gmail",
      status: "connected",
    });
    expect(row?.tokensEncrypted).not.toContain(RUN_ID);
    expect(decryptMailboxTokens(row!)).toEqual({
      accessToken: `g-access-${RUN_ID}`,
      refreshToken: `g-refresh-${RUN_ID}`,
    });
    const [inbox] = await db
      .select()
      .from(emailChannel)
      .where(eq(emailChannel.id, row!.emailChannelId));
    expect(inbox).toMatchObject({
      workspaceId: orgA,
      agentId: agentA,
      address: GMAIL_ADDRESS,
      replyMode: "draft",
    });

    const audit = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, orgA),
          eq(auditEvent.action, "email.mailbox_connected"),
        ),
      );
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(`g-access-${RUN_ID}`);

    const { mailboxes } = await json<{
      mailboxes: Array<Record<string, unknown>>;
    }>(call(owner, "GET", mailboxesPath(orgA)), 200);
    expect(mailboxes).toEqual([
      expect.objectContaining({
        provider: "gmail",
        accountEmail: GMAIL_ADDRESS,
        inboxId: inbox!.id,
      }),
    ]);
    expect(JSON.stringify(mailboxes)).not.toContain("access");
  });

  it("connects Outlook through Microsoft's endpoints", async () => {
    const { url, state, nonceCookie } = await start(owner, orgA, {
      provider: "outlook",
      agentId: agentA,
    });
    expect(url.pathname).toBe("/common/oauth2/v2.0/authorize");
    const res = await callback(owner, { state, code: "ms-code" }, nonceCookie);
    expect(res.headers.get("location")).toContain("mailbox=connected");
    const [row] = await db
      .select()
      .from(emailMailbox)
      .where(eq(emailMailbox.accountEmail, OUTLOOK_ADDRESS));
    expect(row?.provider).toBe("outlook");
  });

  it("refuses a callback without the nonce cookie, or from another user", async () => {
    const { state, nonceCookie } = await start(owner, orgA, {
      provider: "gmail",
      agentId: agentA,
    });
    expect((await callback(owner, { state, code: "c" }, "")).status).toBe(400);
    expect(
      (await callback(member, { state, code: "c" }, nonceCookie)).status,
    ).toBe(403);
    expect(
      (await callback(owner, { state: `${state}x`, code: "c" }, nonceCookie))
        .status,
    ).toBe(400);
    expect(fixtures.requests).toEqual([]);
  });

  it("will not let another workspace take a connected mailbox", async () => {
    const { state, nonceCookie } = await start(outsider, orgB, {
      provider: "gmail",
      agentId: agentB,
    });
    const res = await callback(outsider, { state, code: "c" }, nonceCookie);
    expect(res.headers.get("location")).toContain("mailbox=taken");
    const rows = await db
      .select()
      .from(emailMailbox)
      .where(eq(emailMailbox.accountEmail, GMAIL_ADDRESS));
    expect(rows.map((r) => r.workspaceId)).toEqual([orgA]);
  });

  it("keys Outlook by its Graph id, so a tenant cannot squat an address", async () => {
    // Another tenant's user whose admin set `mail` to the same address.
    fixtures.outlookId = `ffffffff-0000-0000-0000-${RUN_ID.padStart(12, "0")}`;
    const { state, nonceCookie } = await start(outsider, orgB, {
      provider: "outlook",
      agentId: agentB,
    });
    const res = await callback(outsider, { state, code: "c" }, nonceCookie);
    expect(res.headers.get("location")).toContain("mailbox=connected");
    const rows = await db
      .select()
      .from(emailMailbox)
      .where(eq(emailMailbox.accountEmail, OUTLOOK_ADDRESS));
    // orgA's mailbox untouched; orgB holds a separate one.
    expect(rows.map((r) => r.workspaceId).sort()).toEqual([orgA, orgB].sort());
    expect(new Set(rows.map((r) => r.accountId)).size).toBe(2);
  });

  it("goes back with failed when the code exchange fails", async () => {
    fixtures.failToken = true;
    fixtures.gmailEmail = `other-${RUN_ID}@shop.example`;
    const { state, nonceCookie } = await start(owner, orgA, {
      provider: "gmail",
      agentId: agentA,
    });
    const res = await callback(owner, { state, code: "c" }, nonceCookie);
    expect(res.headers.get("location")).toContain("mailbox=failed");
  });

  it("goes back with denied when the owner cancels consent", async () => {
    const { state, nonceCookie } = await start(owner, orgA, {
      provider: "gmail",
      agentId: agentA,
    });
    const res = await callback(
      owner,
      { state, error: "access_denied" },
      nonceCookie,
    );
    expect(res.headers.get("location")).toContain("mailbox=denied");
    expect(fixtures.requests).toEqual([]);
  });

  it("disconnects: tokens gone, inbox kept, other workspaces refused", async () => {
    const [row] = await db
      .select()
      .from(emailMailbox)
      .where(eq(emailMailbox.accountEmail, GMAIL_ADDRESS));
    expect(
      (await call(outsider, "DELETE", `${mailboxesPath(orgB)}/${row!.id}`))
        .status,
    ).toBe(404);
    expect(
      (await call(member, "DELETE", `${mailboxesPath(orgA)}/${row!.id}`))
        .status,
    ).toBe(403);
    expect(
      (await call(owner, "DELETE", `${mailboxesPath(orgA)}/${row!.id}`)).status,
    ).toBe(204);
    expect(
      await db.select().from(emailMailbox).where(eq(emailMailbox.id, row!.id)),
    ).toEqual([]);
    expect(
      await db
        .select({ id: emailChannel.id })
        .from(emailChannel)
        .where(eq(emailChannel.id, row!.emailChannelId)),
    ).toHaveLength(1);
  });

  it("reconnecting the same mailbox turns its paused inbox back on", async () => {
    const [inbox] = await db
      .select()
      .from(emailChannel)
      .where(
        and(
          eq(emailChannel.workspaceId, orgA),
          eq(emailChannel.address, GMAIL_ADDRESS),
        ),
      );
    // Disconnecting paused it.
    expect(inbox?.status).toBe("disabled");
    const { state, nonceCookie } = await start(owner, orgA, {
      provider: "gmail",
      agentId: agentA,
    });
    const res = await callback(owner, { state, code: "again" }, nonceCookie);
    expect(res.headers.get("location")).toContain("mailbox=connected");
    const [after] = await db
      .select()
      .from(emailChannel)
      .where(eq(emailChannel.id, inbox!.id));
    expect(after?.status).toBe("connected");
  });
});
