import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { createInviteToken } from "@workspace/auth/server";
import { eq, inArray } from "@workspace/db";
import {
  agent,
  dataSource,
  demoBot,
  ingestionJob,
  organization,
  user,
  waitlistEntry,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import {
  memoryRateLimitStore,
  resetRateLimiterStore,
  setRateLimitStoreForTest,
  setTrustedProxyProviderForTest,
} from "../modules/abuse/rate-limiter";
import {
  claimDemoBotForUser,
  createPublicDemoBot,
} from "../modules/demo/service";

/**
 * The demo claim while sign-up is invite-only (#1030): an invited person signs
 * up with a password, confirms the email and claims a demo into a workspace.
 */
const mail = vi.hoisted(() => {
  vi.stubEnv("AUTH_INVITE_ONLY", "true");
  return { url: "" };
});

vi.mock("@workspace/email/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/email/server")>()),
  sendEmail: (input: { variables: { url?: string } }) => {
    mail.url = input.variables.url ?? "";
    return Promise.resolve();
  },
}));

const ORIGIN = "http://localhost:3000";
const RUN_ID = crypto.randomUUID().slice(0, 8);
const EMAIL = `demo-invited-${RUN_ID}@example.com`;
const tokens: string[] = [];
const organizationIds: string[] = [];

beforeAll(() => {
  resetRateLimiterStore();
  setRateLimitStoreForTest(memoryRateLimitStore);
  setTrustedProxyProviderForTest("forwarded");
});

afterAll(async () => {
  setRateLimitStoreForTest(null);
  setTrustedProxyProviderForTest(null);
  const demos = await db
    .select({ agentId: demoBot.agentId })
    .from(demoBot)
    .where(inArray(demoBot.token, tokens));
  const agentIds = demos.flatMap(({ agentId }) => (agentId ? [agentId] : []));
  await db.delete(agent).where(inArray(agent.id, agentIds));
  await db.delete(demoBot).where(inArray(demoBot.token, tokens));
  await db
    .delete(organization)
    .where(inArray(organization.id, organizationIds));
  await db.delete(user).where(eq(user.email, EMAIL));
  await db.delete(waitlistEntry).where(eq(waitlistEntry.email, EMAIL));
});

/** A new account from an invite link: its session cookie and id. */
const signUpInvited = async () => {
  await db.insert(waitlistEntry).values({
    email: EMAIL,
    storeUrl: "https://mystore.com",
    platform: "salla",
    locale: "ar",
    consentedAt: new Date(),
    invitedAt: new Date(),
  });
  await appRouter.request(`${ORIGIN}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({
      email: EMAIL,
      password: "TestPassword123!",
      name: "Invited",
      inviteToken: createInviteToken(EMAIL),
    }),
  });
  await vi.waitFor(() => expect(mail.url).toContain("token="));
  const confirmed = await appRouter.request(
    `${ORIGIN}/api/auth/verify-email${new URL(mail.url).search}`,
  );
  const cookie = confirmed.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .join("; ");
  const [row] = await db.select().from(user).where(eq(user.email, EMAIL));
  if (!row) throw new Error("no account");
  return { userId: row.id, headers: new Headers({ cookie, origin: ORIGIN }) };
};

/** A demo whose store has been read. */
const createReadyDemo = async (label: string) => {
  const created = await createPublicDemoBot(
    {
      storeUrl: `${label}-${RUN_ID}.test`,
      locale: "ar",
      headers: new Headers({
        "x-forwarded-for": `198.51.100.${tokens.length + 1}`,
      }),
    },
    {
      deps: {
        resolveDns: () =>
          Promise.resolve([{ address: "93.184.216.34", family: 4 }]),
      },
    },
  );
  tokens.push(created.token);
  const [demo] = await db
    .select({ agentId: demoBot.agentId })
    .from(demoBot)
    .where(eq(demoBot.token, created.token));
  const sources = await db
    .update(dataSource)
    .set({ status: "ready" })
    .where(eq(dataSource.agentId, demo?.agentId ?? ""))
    .returning({ id: dataSource.id });
  await db
    .update(ingestionJob)
    .set({ status: "completed" })
    .where(
      inArray(
        ingestionJob.sourceId,
        sources.map(({ id }) => id),
      ),
    );
  return created;
};

it("claims demos into new workspaces, up to three", async () => {
  const { userId, headers } = await signUpInvited();
  const claim = async (label: string) => {
    const { token, claimToken } = await createReadyDemo(label);
    return claimDemoBotForUser({
      token,
      claimToken,
      userId,
      workspaceId: null,
      headers,
    });
  };

  for (const label of ["one", "two", "three"]) {
    const { workspaceId } = await claim(label);
    organizationIds.push(workspaceId);
  }

  await expect(claim("four")).rejects.toMatchObject({
    code: "organization:error.maximumNumberOfOrganizations",
  });
  expect(new Set(organizationIds).size).toBe(3);
}, 30_000);
