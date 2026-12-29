import { beforeEach, describe, expect, it, vi } from "vitest";

import { consumeInvitationEmailLimit } from "../invitation-email";

import type { consumeInvitationEmailBuckets } from "../rate-limit";

const { consume } = vi.hoisted(() => ({
  consume: vi.fn<typeof consumeInvitationEmailBuckets>(),
}));

vi.mock("../rate-limit", () => ({ consumeInvitationEmailBuckets: consume }));
vi.mock("@workspace/email", () => ({ EmailTemplate: {} }));
vi.mock("@workspace/email/server", () => ({ sendEmail: vi.fn<() => void>() }));

const invitation = { organizationId: "org_1", email: "mate@example.com" };

describe("invitation email limit", () => {
  beforeEach(() => consume.mockReset());

  it("says the day's share is used only when it is", async () => {
    consume.mockResolvedValue({ allowed: false, retryAfter: 40_000 });
    await expect(consumeInvitationEmailLimit(invitation)).rejects.toMatchObject(
      { statusCode: 429, body: { code: "INVITATION_EMAIL_LIMIT_REACHED" } },
    );
  });

  it("does not say so when the limit could not be checked", async () => {
    consume.mockResolvedValue({ allowed: false, retryAfter: 5 });
    const error: unknown = await consumeInvitationEmailLimit(invitation).catch(
      (reason: unknown) => reason,
    );
    expect(error).toMatchObject({ statusCode: 429 });
    expect(error).not.toMatchObject({
      body: { code: "INVITATION_EMAIL_LIMIT_REACHED" },
    });
  });
});
