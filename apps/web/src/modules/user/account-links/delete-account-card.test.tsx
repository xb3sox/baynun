// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DeleteAccountCard } from "./delete-account-card";

import type { Root } from "react-dom/client";

const remove = vi.hoisted(() => vi.fn<(token: string) => Promise<unknown>>());

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../lib/api", () => ({
  user: { mutations: { delete: { confirm: { mutationFn: remove } } } },
}));
vi.mock("~/modules/auth/lib/api", () => ({
  auth: { mutations: { signOut: { mutationFn: async () => null } } },
}));
vi.mock("~/modules/common/turbo-link", () => ({ TurboLink: "a" }));

const until = (check: () => void) =>
  act(async () => {
    await vi.waitFor(check);
  });

describe("DeleteAccountCard", () => {
  let host: HTMLDivElement;
  let root: Root;

  const open = (props: Parameters<typeof DeleteAccountCard>[0]) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <DeleteAccountCard {...props} />
        </QueryClientProvider>,
      ),
    );
  const ready = { status: "ready", token: "t1", email: "a@b.co" } as const;
  const title = () => host.querySelector("h1")?.textContent;
  const links = () =>
    [...host.querySelectorAll("a")].map((link) => link.getAttribute("href"));
  const press = () =>
    act(async () => host.querySelector<HTMLButtonElement>("button")?.click());

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    remove.mockReset().mockResolvedValue({ data: {} });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("deletes on the button, never on opening the link", async () => {
    await open(ready);
    expect(title()).toBe("account.delete.page.title");
    expect(host.textContent).toContain("a@b.co");
    expect(remove).not.toHaveBeenCalled();

    await press();
    await until(() => expect(title()).toBe("account.delete.page.done.title"));
    expect(remove.mock.calls[0]?.[0]).toBe("t1");
    expect(links()).toEqual(["/"]);
    expect(document.activeElement?.contains(host.querySelector("h1"))).toBe(
      true,
    );
  });

  it("signs in first and comes back to the same link", async () => {
    await open({ status: "signedOut", token: "t1" });
    const [href] = links();
    expect(
      new URL(href ?? "", "http://localhost").searchParams.get("redirectTo"),
    ).toBe("/auth/delete-account?token=t1");
    expect(host.querySelector("button")).toBeNull();
  });

  it("explains a used or old link, signed in or not", async () => {
    await open({ status: "ended", email: "a@b.co" });
    expect(title()).toBe("account.link.ended");
    expect(links()).toEqual(["/dashboard/settings"]);

    await open({ status: "ended" });
    expect(title()).toBe("account.link.ended");
    expect(links()).toEqual(["/auth/login"]);
  });

  it("offers no deletion to another account", async () => {
    await open({ ...ready, status: "otherAccount" });
    expect(title()).toBe("account.link.otherAccount.title");
    expect(host.querySelector("button")?.textContent).toBe("logout.cta");
  });

  it("says the link is over when the server does", async () => {
    remove.mockRejectedValue({ error: { code: "INVALID_TOKEN" } });
    await open(ready);
    await press();
    await until(() => expect(title()).toBe("account.link.ended"));
  });

  it("points to the settings when the server refuses", async () => {
    remove.mockRejectedValue(new Error("refused"));
    await open(ready);
    await press();
    await until(() =>
      expect(host.querySelector('[role="alert"]')?.textContent).toBe(
        "account.delete.page.failed",
      ),
    );
    expect(title()).toBe("account.delete.page.title");
    expect(links()).toEqual(["/dashboard/settings"]);
  });
});
