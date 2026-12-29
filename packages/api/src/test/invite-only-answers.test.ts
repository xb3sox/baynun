import { afterAll, describe, expect, it, vi } from "vitest";

import { createInviteToken } from "@workspace/auth/server";
import { like } from "@workspace/db";
import { user, waitlistEntry } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";

/**
 * Issue #1030: with the plugins production runs (no anonymous accounts), an
 * email sign-up answers the same values whether or not it made an account.
 */
vi.hoisted(() => {
  vi.stubEnv("AUTH_INVITE_ONLY", "true");
  vi.stubEnv("AUTH_ANONYMOUS", "");
});

vi.mock("@workspace/email/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/email/server")>()),
  sendEmail: () => Promise.resolve(),
}));

const ORIGIN = "http://localhost:3000";
const RUN_ID = crypto.randomUUID().slice(0, 8);

const signUp = async (local: string, body: Record<string, unknown>) => {
  const email = `${local}-${RUN_ID}@example.com`;
  const res = await appRouter.request(`${ORIGIN}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({
      email,
      password: "TestPassword123!",
      name: "New",
      ...body,
    }),
  });
  const text = (await res.text())
    .replaceAll(`${local}-${RUN_ID}`, "LOCAL")
    .replace(/"id":"[^"]+"/, '"id":"ID"')
    .replace(/"(createdAt|updatedAt)":"[^"]+"/g, '"$1":"TIME"');
  return { status: res.status, text };
};

afterAll(async () => {
  const pattern = `%-${RUN_ID}@example.com`;
  await db.delete(user).where(like(user.email, pattern));
  await db.delete(waitlistEntry).where(like(waitlistEntry.email, pattern));
});

describe("email sign-up answers", () => {
  it.each([
    ["name", {}],
    ["blank", { name: "  " }],
    ["image", { image: "https://example.com/a.png" }],
  ])("are byte for byte the same (%s)", async (label, body) => {
    const invited = `answers-${label}`;
    const email = `${invited}-${RUN_ID}@example.com`;
    await db.insert(waitlistEntry).values({
      email,
      storeUrl: "https://mystore.com",
      platform: "salla",
      locale: "ar",
      consentedAt: new Date(),
      invitedAt: new Date(),
    });

    const inviteToken = createInviteToken(email);
    const created = await signUp(invited, { ...body, inviteToken });
    const existing = await signUp(invited, { ...body, inviteToken });
    const withoutToken = await signUp(invited, body);
    const stranger = await signUp(`stranger-${label}`, body);

    expect(await db.$count(user, like(user.email, email))).toBe(1);
    expect(existing).toEqual(created);
    expect(withoutToken).toEqual(created);
    expect(stranger).toEqual(created);
  });
});
