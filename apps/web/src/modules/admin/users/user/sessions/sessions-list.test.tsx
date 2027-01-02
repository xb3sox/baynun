// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

import { SessionsList } from "./sessions-list";

const revoke = vi.hoisted(() =>
  vi.fn<() => Promise<object>>(() => Promise.resolve({})),
);

vi.mock("~/modules/admin/lib/api", () => ({
  admin: {
    queries: {
      users: {
        get: () => ({
          queryKey: ["user"],
          queryFn: () => Promise.resolve({ name: "Sara" }),
        }),
        getSessions: () => ({
          queryKey: ["sessions"],
          queryFn: () =>
            Promise.resolve({
              sessions: [
                { id: "s1", token: "t1", userAgent: "", updatedAt: new Date() },
              ],
            }),
        }),
      },
    },
    mutations: {
      users: {
        sessions: {
          revoke: { mutationFn: revoke },
          revokeAll: { mutationFn: revoke },
        },
      },
    },
  },
}));
vi.mock("~/lib/auth/client", () => ({
  authClient: { useSession: () => ({ data: null }) },
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

const click = async (label: string) => {
  const button = Array.from(document.body.querySelectorAll("button")).find(
    (element) => element.textContent === label,
  );
  await act(async () => button?.click());
};

describe("SessionsList", () => {
  it("ends a session only after it is confirmed", async () => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);

    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <SessionsList id="user-1" />
        </QueryClientProvider>,
      ),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));

    await click("admin:users.user.sessions.end");
    expect(revoke).not.toHaveBeenCalled();
    await click("admin:users.user.sessions.endOne.action");
    expect(revoke).toHaveBeenCalled();

    await act(async () => root.unmount());
  });
});
