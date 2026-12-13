// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { toast } from "@workspace/ui-web/toast";

import { useRunMacro } from "./use-run-macro";

import type { Root } from "react-dom/client";

// The API client reads the app env for its base URL; CI runs without one.
vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      options?.count === undefined ? key : `${key}:${options.count}`,
    i18n: { language: "en" },
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: vi.fn<(toast: Record<string, unknown>) => void>() },
}));

const fetchMock = vi.fn<typeof fetch>();
const RUN = "run";

const hrefOf = (input: string | URL | Request | undefined) =>
  typeof input === "string"
    ? input
    : input instanceof URL
      ? input.href
      : (input?.url ?? "");

function Harness() {
  const run = useRunMacro("org-1");
  return (
    <button
      type="button"
      aria-label={RUN}
      onClick={() =>
        run.mutate({
          organizationId: "org-1",
          macroId: "macro-1",
          conversationId: "conv-1",
        })
      }
    />
  );
}

describe("useRunMacro (issue #479)", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    fetchMock.mockReset();
    vi.mocked(toast.add).mockReset();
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

  const run = async () => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Harness />
        </QueryClientProvider>,
      ),
    );
    await act(async () => host.querySelector("button")?.click());
    await vi.waitFor(() => expect(toast.add).toHaveBeenCalled());
  };

  it("runs the macro on the open conversation and confirms it", async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        status: "succeeded",
        results: [{ type: "resolve", outcome: "applied" }],
        conversation: {},
      }),
    );
    await run();

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(hrefOf(url)).toMatch(
      /\/api\/organizations\/org-1\/automation\/macros\/macro-1\/run$/,
    );
    expect(init?.method).toBe("POST");
    expect(
      typeof init?.body === "string" ? JSON.parse(init.body) : null,
    ).toEqual({
      conversationId: "conv-1",
    });
    expect(toast.add).toHaveBeenCalledWith({
      title: "automation.macros.ran",
      type: "success",
    });
  });

  it("names each step that did not apply, with its reason", async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        status: "partial",
        results: [
          { type: "add_label", outcome: "applied" },
          {
            type: "send_canned_reply",
            outcome: "skipped",
            code: "whatsapp.outside_service_window",
          },
        ],
        conversation: {},
      }),
    );
    await run();

    expect(toast.add).toHaveBeenCalledWith({
      title: "automation.macros.ranPartial:1",
      description:
        "automation.actions.send_canned_reply: automation.skip.windowClosed",
      type: "warning",
    });
  });

  it("shows the API error when the macro cannot run", async () => {
    fetchMock.mockResolvedValue(
      Response.json(
        { code: "error.not_found", message: "Macro not found" },
        { status: 404 },
      ),
    );
    await run();

    expect(toast.add).toHaveBeenCalledWith({
      title: "inbox.errorNotFound",
      type: "error",
    });
  });
});
