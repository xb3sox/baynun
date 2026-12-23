// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

import { DeleteAccount } from "./delete-account";

const purchases = vi.hoisted(() => ({
  subscriptions: [] as { status: string; store: string }[],
}));

// The API client reads the app env at import; in jsdom it uses the page origin.
vi.mock("../../../../../env.client", () => ({ default: {} }));
vi.mock("~/modules/billing/lib/api", () => ({
  billing: {
    queries: {
      summary: {
        get: (id: string) => ({
          queryKey: ["billing", id],
          queryFn: async () => [purchases],
        }),
      },
    },
  },
}));
vi.mock("~/modules/organization/lib/api", () => ({
  organization: {
    queries: {
      getBlockingAccountDeletion: () => ({
        queryKey: ["blocking"],
        queryFn: async () => [],
      }),
    },
  },
}));
vi.mock("../../lib/api", () => ({
  user: {
    mutations: {
      delete: {
        user: { mutationFn: async () => null },
        anonymous: { mutationFn: async () => null },
      },
    },
  },
}));
vi.mock("~/lib/auth/client", () => ({
  authClient: { useSession: () => ({ refetch: async () => {} }) },
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ href, children }: { href: string; children: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("~/modules/common/hooks/use-locale-router", () => ({
  useLocaleRouter: () => ({ replace: () => {} }),
}));

window.matchMedia = () =>
  Object.assign(new EventTarget(), {
    matches: true,
    media: "",
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
  });

const user = {
  id: "user-1",
  name: "Owner",
  email: "owner@example.com",
  emailVerified: true,
  createdAt: new Date(),
  updatedAt: new Date(),
  banned: false,
  isAnonymous: false,
  twoFactorEnabled: false,
};

const render = async (status: string) => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  purchases.subscriptions = [{ status, store: "stripe" }];
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <DeleteAccount user={user} />
      </QueryClientProvider>,
    ),
  );
  // Each query starts after the one before it has answered.
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  const text = host.textContent;
  await act(async () => root.unmount());
  return text;
};

describe("DeleteAccount", () => {
  it("is blocked while a refunded subscription still renews (#980)", async () => {
    const blocked = await render("unpaid");
    expect(blocked).toContain("blocker.subscriptions.description");
    expect(blocked).not.toContain("delete.cta");

    const open = await render("canceled");
    expect(open).not.toContain("blocker.subscriptions");
    expect(open).toContain("delete.cta");
  });
});
