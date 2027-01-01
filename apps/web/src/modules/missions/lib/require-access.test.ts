import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireMissionsAccess } from "./require-access";

const state = vi.hoisted(() => ({
  organization: null as { id: string } | null,
  member: null as { role: string } | null,
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("not found");
  },
  redirect: (href: string) => {
    throw new Error(`redirect ${href}`);
  },
}));
vi.mock("~/lib/auth/server", () => ({
  getOrganization: async () => state.organization,
  getSession: async () => ({ user: { id: "user-1" } }),
  getMemberByUserId: async () => state.member,
}));
vi.mock("~/config/paths", () => ({
  pathsConfig: {
    dashboard: {
      organization: (slug: string) => ({ index: `/dashboard/${slug}` }),
    },
  },
}));

describe("requireMissionsAccess", () => {
  beforeEach(() => {
    state.organization = { id: "org-1" };
    state.member = null;
  });

  it("does not find an unknown workspace", async () => {
    state.organization = null;
    await expect(requireMissionsAccess("acme")).rejects.toThrow("not found");
  });

  it.each([null, { role: "member" }])("sends %o home", async (member) => {
    state.member = member;
    await expect(requireMissionsAccess("acme")).rejects.toThrow(
      "redirect /dashboard/acme",
    );
  });

  it.each(["admin", "owner"])("lets an %s in", async (role) => {
    state.member = { role };
    await expect(requireMissionsAccess("acme")).resolves.toBeUndefined();
  });
});
