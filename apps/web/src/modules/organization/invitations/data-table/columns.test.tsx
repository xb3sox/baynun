// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InvitationStatus, MemberRole } from "@workspace/auth";

import { Actions } from "./columns";

import type { Invitation } from "@workspace/auth";
import type { Root } from "react-dom/client";

const hook = vi.hoisted(() => ({ calls: 0 }));

vi.mock("../../hooks/use-active-organization", () => ({
  useActiveOrganization: () => {
    hook.calls += 1;
    return { activeMember: { role: "owner" }, isMemberLoading: false };
  },
}));
vi.mock("~/lib/auth/client", () => ({
  authClient: {
    organization: { checkRolePermission: () => true },
  },
}));
vi.mock("~/modules/organization/lib/api", () => ({
  organization: {
    queries: { invitations: { getAll: () => ({ queryKey: ["inv"] }) } },
    mutations: {
      invitations: {
        resend: { mutationFn: () => Promise.resolve({}) },
        cancel: { mutationFn: () => Promise.resolve({}) },
      },
    },
  },
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const invitation: Invitation = {
  id: "inv-1",
  organizationId: "org-1",
  email: "a@example.com",
  role: MemberRole.MEMBER,
  status: InvitationStatus.PENDING,
  inviterId: "user-1",
  expiresAt: new Date(),
  createdAt: new Date(),
};

describe("invitation row actions", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    root = createRoot(host);
    hook.calls = 0;
  });

  afterEach(async () => {
    await act(async () => root.unmount());
  });

  it("reads the active member once per row", async () => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Actions invitation={invitation} />
        </QueryClientProvider>,
      ),
    );

    expect(hook.calls).toBe(1);
    expect(host.querySelector("button")?.disabled).toBe(false);
  });
});
