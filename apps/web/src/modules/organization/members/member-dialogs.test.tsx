// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MemberRole } from "@workspace/auth";

import { MemberDialogs } from "./member-dialogs";

import type { Member } from "@workspace/auth";
import type { Root } from "react-dom/client";

const updateRole = vi.hoisted(() =>
  vi.fn<(input: unknown) => Promise<unknown>>(async () => ({})),
);

vi.mock("~/lib/auth/client", () => ({
  authClient: {
    useListOrganizations: () => ({ refetch: async () => undefined }),
  },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
}));
vi.mock("~/modules/common/hooks/use-locale-router", () => ({
  useLocaleRouter: () => ({}),
}));
vi.mock("~/modules/inbox/lib/api", () => ({
  inbox: { queries: { teams: () => ({ queryKey: ["teams"] }) } },
}));
vi.mock("~/modules/organization/lib/api", () => ({
  organization: {
    queries: {
      canLeave: () => ({ queryKey: ["leave"], queryFn: async () => ({}) }),
      members: { getAll: () => ({ queryKey: ["members"] }) },
    },
    mutations: {
      members: {
        updateRole: { mutationFn: updateRole },
        remove: { mutationFn: async () => ({}) },
        leave: { mutationFn: async () => ({}) },
      },
      leave: { mutationFn: async () => ({}) },
    },
  },
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: {} }),
}));

const member: Member = {
  id: "member-1",
  organizationId: "org-1",
  userId: "user-1",
  role: MemberRole.MEMBER,
  createdAt: new Date(),
  user: { id: "user-1", name: "Sara", email: "sara@example.com" },
};

/** Every media query matches: windows open as desktop dialogs. */
const desktopMedia = (query: string): MediaQueryList => ({
  matches: true,
  media: query,
  onchange: null,
  addListener: () => undefined,
  removeListener: () => undefined,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  dispatchEvent: () => true,
});

const pick = (label: string) =>
  act(async () =>
    [...document.querySelectorAll<HTMLElement>("[role=radio]")]
      .find((item) => item.closest("label, div")?.textContent?.includes(label))
      ?.click(),
  );

describe("changing a member's role", () => {
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", desktopMedia);
    updateRole.mockClear();
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("can be saved only once another role is chosen", async () => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <MemberDialogs
            member={member}
            isMe={false}
            access={{
              organizationName: "Acme",
              role: MemberRole.OWNER,
              isLoading: false,
              can: () => true,
            }}
            open="role"
            onClose={() => undefined}
          />
        </QueryClientProvider>,
      ),
    );
    const save = document.querySelector<HTMLButtonElement>(
      "button[type=submit]",
    );
    expect(save?.disabled).toBe(true);
    await pick("roleSummary.admin");
    expect(save?.disabled).toBe(false);
    await pick("roleSummary.member");
    expect(save?.disabled).toBe(true);
    await pick("roleSummary.admin");
    await act(async () => save?.click());
    expect(updateRole.mock.calls[0]?.[0]).toMatchObject({
      memberId: "member-1",
      role: "admin",
    });
  });
});
