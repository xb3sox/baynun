// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MemberRole, roles } from "@workspace/auth";

import { ActionsView } from "./actions-view";

import type { AppRouter } from "@workspace/api";
import type { Root } from "react-dom/client";

// The real typed client (the app's one checks env on import) over the stubbed fetch.
vi.mock("~/lib/api/client", async () => {
  const { hc } = await import("hono/client");
  return { api: hc<AppRouter>("http://localhost").api };
});

const state = vi.hoisted(() => ({
  role: "member",
  isMemberLoading: false,
  toast: vi.fn<(toast: { title: string }) => void>(),
}));

vi.mock("@workspace/i18n", async (original) => ({
  ...(await original<object>()),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${Object.values(values).join()}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({ toast: { add: state.toast } }));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org_1", slug: "acme" },
    activeMember: state.isMemberLoading ? null : { role: state.role },
    isMemberLoading: state.isMemberLoading,
  }),
}));
// The real role table, without the auth client's runtime config.
vi.mock("~/lib/auth/client", () => ({
  authClient: {
    organization: {
      checkRolePermission: ({
        permissions,
        role,
      }: {
        permissions: Record<string, string[]>;
        role: keyof typeof roles;
      }) => roles[role].authorize(permissions).success,
    },
  },
}));
vi.mock("../../hooks/use-api-error-text", () => ({
  useApiErrorText: () => (error: unknown) =>
    error instanceof Error ? `error:${error.message}` : "error",
}));
vi.mock("../../components/agent-page-skeleton", () => ({
  AgentPageSkeleton: () => "loading",
}));
vi.mock("~/modules/common/forms/leave-guard", () => ({
  LeaveGuard: () => null,
}));
vi.mock("~/config/paths", () => ({
  pathsConfig: {
    dashboard: {
      organization: () => ({
        inbox: { conversation: (id: string) => `/inbox/${id}` },
      }),
    },
  },
}));

const ACTION = {
  id: "tool_1",
  name: "check_order",
  displayName: "Check order",
  description: "Looks up an order",
  kind: "http_action",
  riskLevel: "mutation",
  requiresApproval: true,
  enabled: true,
  inputSchema: { properties: {} },
  config: {
    kind: "http_action",
    method: "POST",
    urlTemplate: "https://api.example.com/orders",
    allowedHosts: ["api.example.com"],
    headers: { Authorization: "Bearer {{secret:CRM_KEY}}" },
    timeoutMs: 9000,
  },
  createdAt: "2026-01-01T00:00:00.000Z",
};

const CALL = {
  id: "inv_1",
  toolId: "tool_1",
  conversationId: null,
  status: "pending_approval",
  riskLevel: "mutation",
  inputArgs: { order: "77" },
  outputResult: null,
  errorMessage: null,
  durationMs: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};

const SECRET = {
  id: "s1",
  name: "CRM_KEY",
  allowedHosts: ["api.example.com"],
  createdAt: "2026-01-01T00:00:00.000Z",
};

const SEARCH = {
  enabled: true,
  domains: ["example.com"],
  available: true,
  quota: { used: 3, limit: 50 },
};

const failed = (status: number, message: string) => () =>
  Response.json({ status, message }, { status });

const fetchMock = vi.fn<typeof fetch>();
/** What the stubbed server answers, by the end of the path. */
let server: Record<string, () => Response> = {};
let answer: () => Response = () => Response.json({});

let host: HTMLDivElement;
let root: Root;

const flush = () =>
  act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

const render = async (role: string) => {
  state.role = role;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <ActionsView agentId="agent_1" />
      </QueryClientProvider>,
    ),
  );
  await vi.waitFor(async () => {
    await flush();
    expect(client.isFetching()).toBe(0);
  });
  await flush();
};

const text = () => document.body.textContent ?? "";
const nameOf = (item: Element) =>
  item.getAttribute("aria-label") ?? item.textContent?.trim() ?? "";
const controls = () =>
  [...document.querySelectorAll("button, [role=menuitem]")].map(nameOf);
const switches = () => host.querySelectorAll("[role=switch]").length;

const click = async (name: string) => {
  const found = [
    ...document.querySelectorAll<HTMLElement>("button, [role=menuitem]"),
  ].findLast((item) => nameOf(item) === name);
  if (!found) throw new Error(`No button ${name}`);
  await act(async () => found.click());
  await flush();
};

const type = (selector: string, value: string) =>
  act(async () => {
    const input = document.querySelector<HTMLInputElement>(selector);
    if (!input) throw new Error(`No field ${selector}`);
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(input),
      "value",
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

const requests = () =>
  fetchMock.mock.calls.map(([url, init]) => ({
    method: init?.method ?? "GET",
    path: new URL(url instanceof Request ? url.url : url.toString()).pathname,
    body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
  }));
const writes = () => requests().filter(({ method }) => method !== "GET");
const asked = (end: string) =>
  requests().filter(
    ({ path, method }) => method === "GET" && path.endsWith(end),
  ).length;

beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  state.isMemberLoading = false;
  state.toast.mockReset();
  server = {
    "/tools": () => Response.json({ tools: [ACTION] }),
    "/invocations": () => Response.json({ invocations: [CALL] }),
    "/web-search": () => Response.json(SEARCH),
    "/secrets": () => Response.json({ secrets: [] }),
  };
  answer = () => Response.json({});
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url, init) => {
    if (init?.method && init.method !== "GET") return answer();
    const { pathname } = new URL(
      url instanceof Request ? url.url : url.toString(),
    );
    const end = Object.keys(server).find((key) => pathname.endsWith(key));
    if (!end) throw new Error(`Unexpected request ${pathname}`);
    return server[end]?.() ?? Response.json({});
  });
  vi.stubGlobal("fetch", fetchMock);
  // jsdom has no media queries; the dialogs ask for one.
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const MENU = "ui.moreActions:Check order";
const KEYS = "agents.actions.secrets.title";

describe("ActionsView permissions", () => {
  it.each([MemberRole.MEMBER, MemberRole.ADMIN])(
    "shows a %s the actions read-only, without one control",
    async (role) => {
      await render(role);
      expect(text()).toContain("Check order");
      expect(text()).toContain("agents.actions.readOnly");
      expect(text()).toContain("agents.actions.state.on");
      expect(controls()).toEqual([]);
      expect(switches()).toBe(0);
      expect(host.querySelector("input")).toBeNull();
      // The pending call is still listed, with nothing to press.
      expect(text()).toContain("agents.actions.status.pending_approval");
      expect(text()).not.toContain("agents.actions.pending.title");
    },
  );

  it("never asks for the vault without agent:tools", async () => {
    await render(MemberRole.MEMBER);
    await flush();
    expect(asked("/tools")).toBe(1);
    expect(asked("/secrets")).toBe(0);
    // The one line at the top says who can see the keys.
    expect(text()).toContain("agents.actions.readOnly");
    expect(text()).not.toContain("agents.actions.secrets.empty");
  });

  it("shows no control before the role is known", async () => {
    state.isMemberLoading = true;
    await render(MemberRole.OWNER);
    expect(text()).toBe("loading");
    expect(asked("/secrets")).toBe(0);
  });

  it("shows an owner every control", async () => {
    await render(MemberRole.OWNER);
    expect(text()).not.toContain("agents.actions.readOnly");
    expect(switches()).toBe(2);
    for (const name of [
      "agents.actions.new",
      "agents.actions.calls.approve",
      "agents.actions.calls.reject",
      KEYS,
    ]) {
      expect(controls()).toContain(name);
    }
    await click(MENU);
    expect(controls()).toEqual(
      expect.arrayContaining([
        "common:edit",
        "agents.actions.test.open",
        "common:delete",
      ]),
    );
    await click(KEYS);
    expect(text()).toContain("agents.actions.secrets.empty");
    expect(controls()).toContain("agents.actions.secrets.add");
  });

  it("shows a permission message, not 'no keys', when the vault says 403", async () => {
    server["/secrets"] = failed(403, "Forbidden");
    await render(MemberRole.OWNER);
    await click(KEYS);
    expect(text()).toContain("agents.actions.secrets.forbidden");
    expect(text()).not.toContain("agents.actions.secrets.empty");
    expect(controls()).not.toContain("agents.actions.secrets.add");
  });

  it("says why the keys did not load and retries them (#128)", async () => {
    server["/secrets"] = failed(500, "boom");
    await render(MemberRole.OWNER);
    await click(KEYS);
    const alert = [...document.querySelectorAll('[role="alert"]')].find(
      (node) => node.textContent?.includes("agents.actions.secrets.loadError"),
    );
    expect(alert?.textContent).toContain("error:boom");
    expect(text()).not.toContain("agents.actions.secrets.empty");
    expect(text()).not.toContain("agents.actions.secrets.forbidden");
    expect(asked("/secrets")).toBe(1);
    await click("agents.retry");
    expect(asked("/secrets")).toBe(2);
  });

  it("says why the actions did not load and offers a retry (#128)", async () => {
    server["/tools"] = failed(500, "boom");
    await render(MemberRole.OWNER);
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("agents.actions.loadError");
    expect(alert?.textContent).toContain("error:boom");
    expect(controls()).toEqual(["agents.retry"]);
    expect(text()).not.toContain("Check order");
  });

  it("keeps the page when only the calls did not load", async () => {
    server["/invocations"] = failed(500, "boom");
    await render(MemberRole.OWNER);
    expect(text()).toContain("Check order");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "agents.actions.calls.loadError",
    );
    expect(text()).not.toContain("agents.actions.calls.empty");
  });
});

describe("ActionsView changes", () => {
  it("shows what a waiting call sends, and confirms that call", async () => {
    await render(MemberRole.OWNER);
    expect(text()).toContain("order: 77");
    await click("agents.actions.calls.approve");
    expect(writes()).toEqual([
      expect.objectContaining({
        method: "POST",
        path: expect.stringMatching(/invocations\/inv_1\/approve$/),
      }),
    ]);
  });

  it("names a waiting value by its description, not its key", async () => {
    server["/tools"] = () =>
      Response.json({
        tools: [
          {
            ...ACTION,
            inputSchema: {
              type: "object",
              properties: {
                order: { type: "string", description: "The order number" },
              },
            },
          },
        ],
      });
    await render(MemberRole.OWNER);
    expect(text()).toContain("The order number: 77");
    expect(text()).not.toContain("order: 77");
  });

  it.each([
    [{ name: "Sara", phone: "+966500000000", email: null }, "Sara"],
    [{ name: null, phone: "+966500000000", email: null }, "+966500000000"],
  ])("says which customer waits", async (contact, shown) => {
    server["/invocations"] = () =>
      Response.json({ invocations: [{ ...CALL, conversationId: "chat_1" }] });
    server["/conversations/chat_1"] = () =>
      Response.json({ conversation: { id: "chat_1", contact } });
    await render(MemberRole.OWNER);
    const names = [...host.querySelectorAll("li bdi")].map(
      (node) => node.textContent,
    );
    expect(names).toContain(shown);
  });

  it("keeps a waiting call that has no customer to name", async () => {
    server["/invocations"] = () =>
      Response.json({ invocations: [{ ...CALL, conversationId: "chat_1" }] });
    server["/conversations/chat_1"] = failed(404, "gone");
    await render(MemberRole.OWNER);
    expect(asked("/conversations/chat_1")).toBe(1);
    expect(state.toast).not.toHaveBeenCalled();
    expect(host.querySelector("[role=alert]")).toBeNull();
    expect(controls()).toContain("agents.actions.calls.approve");
  });

  it("cancels a test: the call is refused, and no result is shown", async () => {
    server["/invocations"] = () => Response.json({ invocations: [] });
    answer = () => Response.json({ invocation: CALL });
    await render(MemberRole.OWNER);
    await click(MENU);
    await click("agents.actions.test.open");
    await click("agents.actions.test.run");
    expect(controls()).not.toContain("agents.actions.calls.reject");
    answer = () =>
      Response.json({ invocation: { ...CALL, status: "rejected" } });
    await click("common:cancel");
    expect(writes().at(-1)?.path).toMatch(/invocations\/inv_1\/reject$/);
    expect(text()).not.toContain("agents.actions.status.rejected");
  });

  it("does not offer a test while the action is off", async () => {
    server["/tools"] = () =>
      Response.json({ tools: [{ ...ACTION, enabled: false }] });
    await render(MemberRole.OWNER);
    await click(MENU);
    expect(controls()).not.toContain("agents.actions.test.open");
    const item = [...document.querySelectorAll("[role=menuitem]")].find(
      (node) => nameOf(node) === "agents.actions.testNeedsOn",
    );
    expect(item?.getAttribute("aria-disabled")).toBe("true");
  });

  it("sends only what an edit changed", async () => {
    answer = () => Response.json({ tool: ACTION });
    await render(MemberRole.OWNER);
    await click("Check order");
    await type("#action-displayName", "Order status");
    await click("ui.saveChanges");
    expect(writes()).toEqual([
      {
        method: "PATCH",
        path: "/api/organizations/org_1/agents/agent_1/tools/tool_1",
        body: { displayName: "Order status" },
      },
    ]);
  });

  it("says why an edit was not saved, and keeps it", async () => {
    answer = failed(422, "refused");
    await render(MemberRole.OWNER);
    await click("Check order");
    await type("#action-displayName", "Order status");
    await click("ui.saveChanges");
    expect(text()).toContain("error:refused");
    expect(
      document.querySelector<HTMLInputElement>("#action-displayName")?.value,
    ).toBe("Order status");
  });

  it("says in the form that the keys did not load", async () => {
    server["/secrets"] = failed(500, "boom");
    await render(MemberRole.OWNER);
    await click("Check order");
    const alert = document.querySelector("form [role=alert]");
    expect(alert?.textContent).toContain("agents.actions.secrets.loadError");
    expect(alert?.textContent).toContain("error:boom");
    // The saved key stays chosen.
    expect(document.querySelector("#action-key")?.textContent).toContain(
      "CRM_KEY",
    );
    await click("agents.retry");
    expect(asked("/secrets")).toBe(2);
    expect(writes()).toEqual([]);
  });

  it("asks before it deletes an action", async () => {
    answer = () => Response.json({ deleted: true });
    await render(MemberRole.OWNER);
    await click(MENU);
    await click("common:delete");
    expect(text()).toContain("agents.actions.delete.description");
    expect(writes()).toEqual([]);
    await click("common:delete");
    expect(writes()).toEqual([
      expect.objectContaining({
        method: "DELETE",
        path: "/api/organizations/org_1/agents/agent_1/tools/tool_1",
      }),
    ]);
  });
});

describe("ActionsView keys", () => {
  const OWN = "ui.moreActions:CRM_KEY";

  beforeEach(() => {
    server["/secrets"] = () => Response.json({ secrets: [SECRET] });
  });

  it("replaces a key's value", async () => {
    await render(MemberRole.OWNER);
    await click(KEYS);
    await click(OWN);
    await click("agents.actions.secrets.replace");
    await type("#key-value", "short");
    await click("agents.actions.secrets.replace");
    expect(text()).toContain("agents.actions.secrets.valueError");
    expect(writes()).toEqual([]);
    await type("#key-value", "a-longer-value");
    await click("agents.actions.secrets.replace");
    expect(writes()).toEqual([
      {
        method: "PUT",
        path: "/api/organizations/org_1/secrets/s1",
        body: { value: "a-longer-value" },
      },
    ]);
  });

  it("names the actions that stop before it deletes a key", async () => {
    await render(MemberRole.OWNER);
    await click(KEYS);
    await click(OWN);
    await click("common:delete");
    expect(text()).toContain("agents.actions.secrets.deleteDescription");
    expect(text()).toMatch(/secrets\.usedHere:.*Check order/);
    expect(writes()).toEqual([]);
    await click("common:delete");
    expect(writes()).toEqual([
      expect.objectContaining({
        method: "DELETE",
        path: "/api/organizations/org_1/secrets/s1",
      }),
    ]);
  });

  it("leaves an integration's key alone", async () => {
    server["/secrets"] = () =>
      Response.json({ secrets: [{ ...SECRET, name: "integration:x:1" }] });
    await render(MemberRole.OWNER);
    await click(KEYS);
    expect(text()).toContain("agents.actions.secrets.managed");
    expect(controls()).not.toContain("ui.moreActions:integration:x:1");
    expect(document.querySelector("#key-hosts-s1-input")).toBeNull();
  });
});
