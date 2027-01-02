// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CreateOrganizationModal } from "./create-organization";

import type { WorkspaceRequests } from "../setup/create-workspace";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";

const { requests, accept, replace, accepted } = vi.hoisted(() => ({
  requests: {
    listWorkspaces: vi.fn<WorkspaceRequests["listWorkspaces"]>(),
    getSlug: vi.fn<WorkspaceRequests["getSlug"]>(),
    createWorkspace: vi.fn<WorkspaceRequests["createWorkspace"]>(),
    renameWorkspace: vi.fn<WorkspaceRequests["renameWorkspace"]>(),
  },
  accept: vi.fn<() => Promise<{ accepted: boolean }>>(),
  replace: vi.fn<(href: string) => void>(),
  accepted: { value: false },
}));

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));
vi.mock("~/lib/auth/client", () => ({
  authClient: {
    useSession: () => ({ data: { user: { id: "u1" } }, isPending: false }),
  },
}));
vi.mock("~/modules/common/hooks/use-locale-router", () => ({
  useLocaleRouter: () => ({ replace }),
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("~/modules/setup/use-create-everything", () => ({
  workspaceRequests: requests,
}));
vi.mock("~/modules/setup/setup-problem", () => ({
  SetupProblem: ({ error }: { error: unknown }) => (error ? "problem" : null),
}));
vi.mock("~/modules/user/lib/api", () => ({
  user: {
    queries: {
      agreement: () => ({
        queryKey: ["agreement"],
        queryFn: () => ({ accepted: accepted.value }),
      }),
    },
    mutations: { acceptAgreement: { mutationFn: accept } },
  },
}));

/** Lets the page work until this holds. */
const until = (check: () => void) =>
  act(async () => {
    await vi.waitFor(check, { timeout: 3000 });
  });
const box = () => document.querySelector<HTMLElement>('[role="checkbox"]');
const submit = () =>
  document.querySelector<HTMLButtonElement>('button[form][type="submit"]');
const press = () => submit()?.click();

describe("CreateOrganizationModal", () => {
  let host: HTMLDivElement;
  let root: Root;

  const open = async (text = "Acme") => {
    act(() =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <CreateOrganizationModal open />
        </QueryClientProvider>,
      ),
    );
    await until(() => expect(submit()?.disabled).toBe(false));
    const name = document.querySelector<HTMLInputElement>(
      "#create-organization-name",
    );
    if (!name) throw new Error("No name field");
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(name, text);
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    window.matchMedia = vi.fn<typeof window.matchMedia>((media) =>
      Object.assign(new EventTarget(), {
        media,
        matches: true,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
      }),
    );
    vi.clearAllMocks();
    accepted.value = false;
    accept.mockResolvedValue({ accepted: true });
    requests.listWorkspaces.mockResolvedValue([]);
    requests.getSlug.mockResolvedValue("acme");
    requests.createWorkspace.mockResolvedValue({
      id: "w1",
      slug: "acme",
      name: "Acme",
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("counts the letters near the limit, as the set-up does", async () => {
    await open("a".repeat(27));
    expect(document.body.textContent).not.toContain("/32");
    await open("a".repeat(32));
    const hint = [...document.querySelectorAll("p")].find((text) =>
      text.textContent?.includes("32/32"),
    );
    const name = document.querySelector("#create-organization-name");
    expect(hint?.id).toBeTruthy();
    expect(name?.getAttribute("aria-describedby")).toBe(hint?.id);
  });

  it("creates nothing before the agreement is ticked", async () => {
    await open();
    expect(box()?.getAttribute("aria-checked")).toBe("false");
    act(press);
    await until(() =>
      expect(document.body.textContent).toContain("agreement.required"),
    );
    expect(accept).not.toHaveBeenCalled();
    expect(requests.createWorkspace).not.toHaveBeenCalled();
  });

  it("creates one workspace for two quick presses", async () => {
    accepted.value = true;
    await open();
    expect(box()).toBeNull();
    act(() => {
      press();
      press();
    });
    await until(() => expect(replace).toHaveBeenCalledWith("/dashboard/acme"));
    expect(requests.createWorkspace).toHaveBeenCalledTimes(1);
  });

  it("tries again without a second workspace when the answer was lost", async () => {
    requests.createWorkspace.mockRejectedValue(new TypeError("no network"));
    requests.listWorkspaces.mockRejectedValueOnce(new TypeError("no network"));
    await open();
    act(() => box()?.click());
    act(press);
    await until(() => expect(document.body.textContent).toContain("problem"));
    expect(replace).not.toHaveBeenCalled();

    // It was made after all: the next press finds it.
    requests.listWorkspaces.mockResolvedValue([
      { id: "w1", slug: "acme", name: "Acme" },
    ]);
    await until(() => expect(submit()?.disabled).toBe(false));
    act(press);
    await until(() => expect(replace).toHaveBeenCalledWith("/dashboard/acme"));
    expect(requests.createWorkspace).toHaveBeenCalledTimes(1);
  });
});
