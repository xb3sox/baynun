import { beforeEach, describe, expect, it, vi } from "vitest";

import { afterCreateOrganization } from "../create";
import { organization } from "../index";

const { seed, logError, startTrial } = vi.hoisted(() => ({
  seed: vi.fn<(workspaceId: string) => Promise<unknown[]>>(),
  logError: vi.fn<(...args: unknown[]) => void>(),
  startTrial:
    vi.fn<
      (organizationId: string, createdAt: Date, userId: string) => Promise<void>
    >(),
}));

vi.mock("../../../lib/canned-defaults", () => ({
  seedDefaultCannedResponses: seed,
}));
vi.mock("../../../lib/invitation-email", () => ({
  consumeInvitationEmailLimit: vi.fn<() => Promise<void>>(),
  sendNewInvitationEmail: vi.fn<() => Promise<void>>(),
}));
vi.mock("../../../lib/signup-attribution", () => ({
  linkSignupAttribution: vi.fn<() => Promise<void>>(),
}));
vi.mock("../../../lib/server", () => ({
  startWorkspaceTrial: startTrial,
}));
vi.mock("@workspace/shared/logger", () => ({
  logger: { error: logError },
}));

const createdAt = new Date();
const data = {
  organization: {
    id: "org_1",
    name: "Workspace",
    slug: "workspace",
    createdAt,
  },
  member: {
    id: "member_1",
    organizationId: "org_1",
    userId: "user_1",
    role: "owner",
    createdAt,
  },
  user: {
    id: "user_1",
    email: "owner@example.com",
    emailVerified: true,
    name: "Owner",
    createdAt,
    updatedAt: createdAt,
  },
};

describe("afterCreateOrganization (issue #64)", () => {
  beforeEach(() => {
    seed.mockReset();
    logError.mockReset();
    startTrial.mockReset();
    startTrial.mockResolvedValue(undefined);
  });

  it("seeds the default canned responses into the new workspace", async () => {
    seed.mockResolvedValue([]);

    await afterCreateOrganization(data);

    expect(seed).toHaveBeenCalledWith("org_1");
    expect(logError).not.toHaveBeenCalled();
  });

  it("logs a failed seed instead of failing workspace creation", async () => {
    const error = new Error("db down");
    seed.mockRejectedValue(error);

    await expect(afterCreateOrganization(data)).resolves.toBeUndefined();
    expect(logError).toHaveBeenCalledWith(
      expect.stringContaining("org_1"),
      error,
    );
  });

  it("starts the owner's trial for the new workspace (issue #71)", async () => {
    seed.mockResolvedValue([]);

    await afterCreateOrganization(data);

    expect(startTrial).toHaveBeenCalledWith("org_1", createdAt, "user_1");
  });

  it("exports one create hook that seeds and starts the trial", async () => {
    seed.mockResolvedValue([]);

    await organization.afterCreateOrganization?.(data);

    expect(seed).toHaveBeenCalledWith("org_1");
    expect(startTrial).toHaveBeenCalledWith("org_1", createdAt, "user_1");
  });
});
