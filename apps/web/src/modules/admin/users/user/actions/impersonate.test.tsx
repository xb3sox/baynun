// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

import { Impersonate } from "./impersonate";

vi.mock("~/modules/admin/lib/api", () => ({
  admin: {
    mutations: {
      users: {
        impersonate: {
          mutationKey: ["admin", "users", "impersonate"],
          mutationFn: () => Promise.resolve({}),
        },
      },
    },
  },
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe("Impersonate", () => {
  it("asks first, then opens the dashboard, where the impersonation banner (End) is mounted", async () => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const host = document.createElement("div");
    const root = createRoot(host);

    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Impersonate id="user-1" />
        </QueryClientProvider>,
      ),
    );
    await act(async () => host.querySelector("button")?.click());
    expect(open).not.toHaveBeenCalled();

    const confirm = Array.from(document.body.querySelectorAll("button")).find(
      (button) => button.textContent === "admin:users.user.impersonate.action",
    );
    await act(async () => confirm?.click());

    expect(open).toHaveBeenCalledWith("/dashboard", "_blank");
    await act(async () => root.unmount());
  });
});
