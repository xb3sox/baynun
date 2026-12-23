// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

import { DeleteOrganization } from "./delete-organization";

const purchases = vi.hoisted(() => ({
  subscriptions: [] as { status: string; store: string }[],
}));

// The API client reads the app env at import; in jsdom it uses the page origin.
vi.mock("../../../../env.client", () => ({ default: {} }));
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
      get: () => ({
        queryKey: ["organization"],
        queryFn: async () => ({ id: "org-1", name: "Store", slug: "store" }),
      }),
    },
    mutations: { delete: { mutationFn: async () => null } },
  },
}));
vi.mock("~/modules/common/typed-confirm/typed-confirm-dialog", () => ({
  TypedConfirmDialog: ({ trigger }: { trigger: React.ReactElement }) => trigger,
}));
vi.mock("../hooks/use-permission", () => ({
  usePermission: () => ({ allowed: true, isLoading: false }),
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

const render = async (status: string) => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  purchases.subscriptions = [{ status, store: "stripe" }];
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <DeleteOrganization organizationId="org-1" />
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

describe("DeleteOrganization", () => {
  it("is blocked while a refunded subscription still renews (#980)", async () => {
    const blocked = await render("unpaid");
    expect(blocked).toContain("blocker.subscriptions.description");
    expect(blocked).not.toContain("delete.cta");

    const open = await render("canceled");
    expect(open).not.toContain("blocker.subscriptions");
    expect(open).toContain("delete.cta");
  });
});
