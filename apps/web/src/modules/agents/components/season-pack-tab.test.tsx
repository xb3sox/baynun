// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RAMADAN_EID_PACK } from "../lib/season-pack";
import { SeasonPackTab } from "./season-pack-tab";

import type { AppRouter } from "@workspace/api";
import type { Root } from "react-dom/client";

// The real typed client (the app's one checks env on import) over the stubbed fetch.
vi.mock("~/lib/api/client", async () => {
  const { hc } = await import("hono/client");
  return { api: hc<AppRouter>("http://localhost").api };
});
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("../hooks/use-api-error-text", () => ({
  useApiErrorText: () => () => "generic error",
}));
vi.mock("../hooks/use-reason-text", () => ({
  useReasonText: () => (reason: string) => reason,
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: vi.fn<() => void>() },
}));

const fetchMock = vi.fn<typeof fetch>();

const type = (input: HTMLInputElement | null, value: string) => {
  if (!input) throw new Error("No input");
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

describe("SeasonPackTab", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    fetchMock.mockReset();
    fetchMock.mockImplementation((input) => {
      if (typeof input === "string" && input.endsWith("/inline")) {
        return Promise.resolve(
          Response.json({ sourceId: "src_1", jobId: "job_1" }),
        );
      }
      return Promise.resolve(
        Response.json({
          source: {
            id: "src_1",
            name: "pack",
            type: "qa",
            status: "ready",
            totalChunks: 6,
            totalTokens: 100,
            createdAt: "2026-12-09T00:00:00Z",
            updatedAt: "2026-12-09T00:00:00Z",
            metadata: null,
          },
          job: { id: "job_1", status: "completed", error: null },
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const render = async (sources: { name: string; type: string }[] = []) => {
    const client = new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    });
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <SeasonPackTab
            orgId="org_1"
            agentId="agent_1"
            language="ar"
            uiLanguage="en"
            sources={sources}
          />
        </QueryClientProvider>,
      ),
    );
  };

  const submit = async () => {
    const form = host.querySelector("form");
    await act(async () => {
      form?.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
  };

  it("is not offered again once the agent has the pack", async () => {
    await render([{ name: RAMADAN_EID_PACK.name.ar, type: "qa" }]);
    expect(host.querySelector('button[type="submit"]')).toBeNull();
    expect(host.textContent).toContain("agents.create.pack.addedBody");
    await submit();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not add the pack while a placeholder is blank", async () => {
    await render();
    await submit();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(host.textContent).toContain("agents.create.pack.missing");
    expect(host.querySelectorAll('[aria-invalid="true"]')).toHaveLength(6);
    expect(document.activeElement?.id).toBe("season-pack-ramadanHours");
  });

  it("adds one Q&A source named after the pack in the agent's language", async () => {
    await render();
    await act(async () => {
      for (const placeholder of RAMADAN_EID_PACK.placeholders) {
        type(
          host.querySelector<HTMLInputElement>(
            `#season-pack-${placeholder.key}`,
          ),
          `قيمة ${placeholder.key}`,
        );
      }
    });
    await submit();
    await act(async () => {
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    });

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(
      "http://localhost/api/organizations/org_1/agents/agent_1/sources/inline",
    );
    const raw = typeof init?.body === "string" ? init.body : "{}";
    const body = JSON.parse(raw) as {
      name: string;
      type: string;
      content: string;
    };
    expect(body.name).toBe(RAMADAN_EID_PACK.name.ar);
    expect(body.type).toBe("qa");
    const pairs = JSON.parse(body.content) as { answer: string }[];
    expect(pairs).toHaveLength(6);
    expect(body.content).toContain("قيمة ramadanHours");
    expect(body.content).not.toMatch(/\{\w+\}/);
  });
});
