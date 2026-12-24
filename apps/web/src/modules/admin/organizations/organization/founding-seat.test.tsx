// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FoundingSeat } from "./founding-seat";

interface Status {
  isGranted: boolean;
  isUsed: boolean;
  isReserved: boolean;
  isPaying: boolean;
  isOpen: boolean;
  planId: string | null;
  endsAt: string | null;
  taken: number;
  limit: number;
}

const { read, grant, withdraw, toast } = vi.hoisted(() => ({
  read: vi.fn<() => Promise<unknown>>(),
  grant: vi.fn<(id: string) => Promise<unknown>>(),
  withdraw: vi.fn<(id: string) => Promise<unknown>>(),
  toast: vi.fn<(toast: { title: string; type: string }) => void>(),
}));

vi.mock("~/modules/admin/lib/api", () => ({
  admin: {
    queries: {
      organizations: {
        getFoundingSeat: ({ id }: { id: string }) => ({
          queryKey: ["founding", id],
          queryFn: read,
          retry: false,
        }),
      },
    },
    mutations: {
      organizations: {
        founding: {
          grant: { mutationKey: ["grant"], mutationFn: grant },
          withdraw: { mutationKey: ["withdraw"], mutationFn: withdraw },
        },
      },
    },
  },
}));
vi.mock("@workspace/ui-web/toast", () => ({ toast: { add: toast } }));
vi.mock("@workspace/i18n", () => ({
  isKey: () => true,
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    i18n: { language: "en" },
  }),
}));

const none: Status = {
  isGranted: false,
  isUsed: false,
  isReserved: false,
  isPaying: false,
  isOpen: true,
  planId: null,
  endsAt: null,
  taken: 3,
  limit: 50,
};

const render = async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <FoundingSeat id="org-1" />
      </QueryClientProvider>,
    ),
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  return { host, root };
};

const button = (key: string, within: ParentNode = document) =>
  [...within.querySelectorAll("button")].filter((el) =>
    el.textContent?.endsWith(key),
  );

afterEach(() => {
  document.body.replaceChildren();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("FoundingSeat (#1033)", () => {
  it("grants a seat and shows the new state", async () => {
    read.mockResolvedValue(none);
    grant.mockResolvedValue({ ...none, isGranted: true, taken: 4 });
    const { host, root } = await render();
    expect(host.textContent).toContain('founding.taken {"taken":3,"limit":50}');
    expect(host.textContent).toContain("founding.state.none");
    await act(async () => button("founding.grant.action")[0]?.click());
    expect(grant.mock.calls[0]?.[0]).toEqual({ id: "org-1" });
    expect(host.textContent).toContain("founding.state.granted");
    expect(host.textContent).toContain('founding.taken {"taken":4,"limit":50}');
    expect(button("founding.grant.action")).toHaveLength(0);
    await act(async () => root.unmount());
  });

  it("takes a seat back only after a confirmation", async () => {
    read.mockResolvedValue({ ...none, isGranted: true, taken: 4 });
    withdraw.mockResolvedValue(none);
    const { host, root } = await render();
    await act(async () => button("founding.withdraw.action")[0]?.click());
    expect(withdraw).not.toHaveBeenCalled();
    const dialog = document.querySelector("[role='dialog']");
    expect(dialog?.textContent).toContain("founding.withdraw.description");
    await act(async () =>
      button("founding.withdraw.action", dialog ?? document)[0]?.click(),
    );
    expect(withdraw.mock.calls[0]?.[0]).toEqual({ id: "org-1" });
    expect(host.textContent).toContain("founding.state.none");
    await act(async () => root.unmount());
  });

  it.each([
    ["paying", { isPaying: true }],
    ["full", { taken: 50 }],
    ["closed", { isOpen: false }],
    ["used", { isUsed: true, planId: "starter", endsAt: "2028-12-24" }],
  ] as const)("offers no grant when %s, and says why", async (state, patch) => {
    read.mockResolvedValue({ ...none, ...patch });
    const { host, root } = await render();
    expect(host.textContent).toContain(`founding.state.${state}`);
    expect(host.querySelectorAll("button")).toHaveLength(0);
    await act(async () => root.unmount());
  });

  it("a grant not paid before the deadline reads expired, and can be taken back", async () => {
    read.mockResolvedValue({ ...none, isGranted: true, isOpen: false });
    const { host, root } = await render();
    expect(host.textContent).toContain("founding.state.expired");
    expect(host.textContent).not.toContain("founding.state.granted");
    expect(button("founding.withdraw.action")).toHaveLength(1);
    await act(async () => root.unmount());
  });

  it("explains a refusal and reads the seat again", async () => {
    read.mockResolvedValue(none);
    grant.mockRejectedValue(
      new Error("refused", {
        cause: {
          code: "billing:error.foundingFull",
          message: "refused",
          timestamp: "now",
          path: "/api",
        },
      }),
    );
    const { root } = await render();
    await act(async () => button("founding.grant.action")[0]?.click());
    expect(toast).toHaveBeenCalledWith({
      title: "billing:error.foundingFull",
      type: "error",
    });
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => root.unmount());
  });

  it("a failed load can be retried", async () => {
    read.mockRejectedValueOnce(new Error("down")).mockResolvedValue(none);
    const { host, root } = await render();
    expect(host.querySelector("[role='alert']")).not.toBeNull();
    await act(async () => host.querySelector("button")?.click());
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(host.textContent).toContain("founding.state.none");
    await act(async () => root.unmount());
  });
});
