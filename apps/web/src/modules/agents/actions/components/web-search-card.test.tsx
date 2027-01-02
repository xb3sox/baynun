// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../../lib/api-error";
import { WebSearchCard } from "./web-search-card";

import type { WebSearchSettings } from "../lib/actions-api";
import type { AppRouter } from "@workspace/api";

// The real typed client (the app's one checks env on import) over the stubbed fetch.
vi.mock("~/lib/api/client", async () => {
  const { hc } = await import("hono/client");
  return { api: hc<AppRouter>("http://localhost").api };
});

const state = vi.hoisted(() => ({
  settings: null as unknown,
  mutate: vi.fn<(next: { enabled: boolean; domains: string[] }) => void>(),
  saveError: null as Error | null,
}));

vi.mock("@workspace/i18n", async (original) => ({
  ...(await original<object>()),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key}:${JSON.stringify(values)}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("../../hooks/use-api-error-text", () => ({
  useApiErrorText: () => (error: unknown) =>
    error instanceof Error ? `error:${error.message}` : "error",
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ setQueryData: () => undefined }),
  useMutation: () => ({
    mutate: state.mutate,
    isPending: false,
    isError: state.saveError !== null,
    error: state.saveError,
  }),
  useQuery: () => ({
    isPending: false,
    isError: false,
    error: null,
    data: state.settings,
  }),
}));

const SETTINGS: WebSearchSettings = {
  enabled: true,
  domains: ["example.com", "xn--mgbh0fb.xn--mgberp4a5d4ar"],
  available: true,
  quota: { used: 3, limit: 50 },
};

function renderStatic(canManage: boolean) {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    <WebSearchCard orgId="org_1" agentId="agent_1" canManage={canManage} />,
  );
  const controls = [...host.querySelectorAll("button")].map(
    (button) =>
      button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "",
  );
  return { host, text: host.textContent ?? "", controls };
}

beforeEach(() => {
  state.settings = SETTINGS;
  state.mutate.mockReset();
  state.saveError = null;
});

describe("WebSearchCard (issue #509)", () => {
  it("lets a manager toggle web search, edit the allowed sites and see the month's usage", () => {
    const { host, text, controls } = renderStatic(true);
    expect(host.querySelector('[role="switch"]')).not.toBeNull();
    expect(text).toContain("example.com");
    expect(host.querySelector("#web-search-sites")).not.toBeNull();
    expect(
      controls.filter((c) =>
        c.startsWith("agents.actions.webSearch.removeDomain"),
      ),
    ).toHaveLength(2);
    expect(text).toContain(
      'agents.actions.webSearch.usage:{"used":3,"limit":50}',
    );
  });

  it("shows other members the settings read-only", () => {
    const { host, text, controls } = renderStatic(false);
    expect(host.querySelector('[role="switch"]')).toBeNull();
    expect(host.querySelector("input")).toBeNull();
    expect(text).toContain("example.com");
    expect(text).toContain("agents.actions.state.on");
    expect(controls).toEqual([]);
  });

  it("says when the server has no search backend, and offers no edits", () => {
    state.settings = { ...SETTINGS, available: false, enabled: false };
    const { host, text, controls } = renderStatic(true);
    expect(text).toContain("agents.actions.webSearch.unavailable");
    expect(
      host.querySelector('[role="switch"]')?.hasAttribute("disabled") ||
        host.querySelector('[role="switch"]')?.getAttribute("aria-disabled") ===
          "true" ||
        host.querySelector('[role="switch"]')?.hasAttribute("data-disabled"),
    ).toBe(true);
    expect(controls).toEqual([]);
  });

  it("says an empty list allows any public site", () => {
    state.settings = { ...SETTINGS, domains: [] };
    // The field's hint says so to who edits it, the value to who reads it.
    expect(renderStatic(true).text).toContain(
      "agents.actions.webSearch.domainsHint",
    );
    expect(renderStatic(false).text).toContain(
      "agents.actions.webSearch.anyDomain",
    );
  });

  it("adds a site to the saved list", () => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() =>
      root.render(
        <WebSearchCard orgId="org_1" agentId="agent_1" canManage={true} />,
      ),
    );
    const input = host.querySelector<HTMLInputElement>("#web-search-sites");
    if (!input) throw new Error("no input");
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, " docs.example.org ");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // Backspace in the empty field must not delete a saved site.
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }),
      );
    });
    expect(state.mutate).toHaveBeenCalledOnce();
    expect(state.mutate).toHaveBeenCalledWith({
      enabled: true,
      domains: [...SETTINGS.domains, "docs.example.org"],
    });
    act(() => root.unmount());
    host.remove();
  });

  it("shows the API's invalid-site refusal as the translated hint", () => {
    state.saveError = new ApiError(422, "web.invalid_domain", "Not public");
    const { host, text } = renderStatic(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "agents.actions.webSearch.invalidDomain",
    );
    expect(text).not.toContain("error:Not public");
  });

  it("shows any other save failure as an error", () => {
    state.saveError = new ApiError(500, undefined, "boom");
    expect(renderStatic(true).text).toContain("error:boom");
  });
});
