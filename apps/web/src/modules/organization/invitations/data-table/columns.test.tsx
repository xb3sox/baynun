// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InvitationStatus, MemberRole } from "@workspace/auth";

import { Actions } from "./columns";

import type { MemberAccess } from "../../lib/use-member-access";
import type { Invitation } from "@workspace/auth";
import type { Root } from "react-dom/client";

const hook = vi.hoisted(() => ({ calls: 0 }));

vi.mock("../../hooks/use-active-organization", () => ({
  useActiveOrganization: () => {
    hook.calls += 1;
    return { activeMember: { role: "owner" }, isMemberLoading: false };
  },
}));
vi.mock("~/lib/auth/client", () => ({ authClient: {} }));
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
  useTranslation: () => ({ t: (key: string) => key, i18n: {} }),
}));

const invitation: Invitation = {
  id: "inv-1",
  organizationId: "org-1",
  email: "a@example.com",
  role: MemberRole.MEMBER,
  status: InvitationStatus.PENDING,
  inviterId: "user-1",
  expiresAt: new Date(Date.now() + 86_400_000),
  createdAt: new Date(),
};

const accessOf = (role: MemberRole): MemberAccess => ({
  organizationName: "Acme",
  role,
  isLoading: false,
  can: () => role !== MemberRole.MEMBER,
});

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

  const render = async (role: MemberRole, over: Partial<Invitation> = {}) => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Actions
            invitation={{ ...invitation, ...over }}
            access={accessOf(role)}
          />
        </QueryClientProvider>,
      ),
    );
    return host.querySelector("button");
  };

  it("is there at once, without a member read of its own in every row", async () => {
    const button = await render(MemberRole.OWNER);

    expect(hook.calls).toBe(0);
    expect(button?.disabled).toBe(false);
  });

  it("is not there for a member or for a role above one's own", async () => {
    expect(await render(MemberRole.MEMBER)).toBeNull();
    expect(
      await render(MemberRole.ADMIN, { role: MemberRole.OWNER }),
    ).toBeNull();
    expect(await render(MemberRole.ADMIN)).not.toBeNull();
  });

  it("offers to send an expired one again beside its menu", async () => {
    expect((await render(MemberRole.OWNER))?.textContent).not.toBe("resend");
    const over = { expiresAt: new Date(Date.now() - 1000) };
    const button = await render(MemberRole.OWNER, over);
    expect(button?.textContent).toBe("resend");
    expect(button?.getAttribute("aria-label")).toContain("a@example.com");
    // It is still pending on the server, so the menu can cancel it.
    expect(host.querySelectorAll("button")).toHaveLength(2);
    expect(await render(MemberRole.MEMBER, over)).toBeNull();
  });

  it("has nothing to offer once the invitation was accepted", async () => {
    expect(
      await render(MemberRole.OWNER, { status: InvitationStatus.ACCEPTED }),
    ).toBeNull();
    // A cancelled one can still be sent again.
    expect(
      await render(MemberRole.OWNER, { status: InvitationStatus.CANCELED }),
    ).not.toBeNull();
  });
});
