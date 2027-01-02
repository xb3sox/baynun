// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KnowledgeTextTab } from "./knowledge-text-tab";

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
const { addToast } = vi.hoisted(() => ({ addToast: vi.fn<() => void>() }));
vi.mock("@workspace/ui-web/toast", () => ({ toast: { add: addToast } }));

const FIRST_RUN = {
  name: "About us 2",
  label: "Your basics",
  placeholder: "Hours, prices, delivery",
  submit: "Save and try",
  otherwise: <button type="button">Skip this step</button>,
};
const TEXT = "Open daily from 9 am to 10 pm.";

const isNewText = (input: Parameters<typeof fetch>[0]) =>
  typeof input === "string" && input.endsWith("/inline");
const until = (check: () => void) =>
  act(async () => {
    await vi.waitFor(check);
  });

describe("KnowledgeTextTab", () => {
  const fetchMock = vi.fn<typeof fetch>();
  const onAdded = vi.fn<() => void>();
  let host: HTMLDivElement;
  let root: Root;
  /** What the server says to a new text. */
  let answer: () => Response | Promise<Response>;

  const sent = () =>
    fetchMock.mock.calls
      .filter(([input]) => isNewText(input))
      .map(([, init]): unknown =>
        JSON.parse(typeof init?.body === "string" ? init.body : "{}"),
      );

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    onAdded.mockReset();
    addToast.mockReset();
    answer = () => Response.json({ sourceId: "src_1", jobId: "job_1" });
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (input) =>
      isNewText(input)
        ? answer()
        : Response.json({
            source: {
              id: "src_1",
              name: "text",
              type: "text",
              status: "ready",
              totalChunks: 1,
              totalTokens: 10,
              createdAt: "2026-12-09T00:00:00Z",
              updatedAt: "2026-12-09T00:00:00Z",
              metadata: null,
            },
            job: { id: "job_1", status: "completed", error: null },
          }),
    );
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

  const render = (firstRun?: typeof FIRST_RUN) =>
    act(async () =>
      root.render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { mutations: { retry: false } } })
          }
        >
          <KnowledgeTextTab
            orgId="org_1"
            agentId="agent_1"
            firstRun={firstRun}
            onAdded={onAdded}
          />
        </QueryClientProvider>,
      ),
    );

  const box = () => {
    const field = host.querySelector("textarea");
    if (!field) throw new Error("No text field");
    return field;
  };
  const write = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set?.call(box(), value);
      box().dispatchEvent(new Event("input", { bubbles: true }));
    });
  const send = () => host.querySelector("form")?.requestSubmit();

  it("saves somebody's first text under the name it was given", async () => {
    await render(FIRST_RUN);
    expect(host.querySelector('input[name="title"]')).toBeNull();
    expect(host.querySelector("label")?.textContent).toBe("Your basics");
    expect(host.textContent).toContain("Skip this step");

    await write(TEXT);
    await act(async () => send());
    await until(() => expect(onAdded).toHaveBeenCalledOnce());
    expect(sent()).toEqual([
      {
        name: "About us 2",
        type: "text",
        contentType: "text/plain",
        content: TEXT,
      },
    ]);
  });

  it("asks for some words before it sends anything", async () => {
    await render(FIRST_RUN);
    await write("   ");
    await act(async () => send());
    expect(sent()).toEqual([]);
    expect(box().getAttribute("aria-invalid")).toBe("true");
    expect(host.textContent).toContain("agents.sources.text.contentError");
  });

  it("sends one text when the button is pressed twice", async () => {
    const waiting: ((response: Response) => void)[] = [];
    answer = () => new Promise((resolve) => waiting.push(resolve));
    await render(FIRST_RUN);
    await write(TEXT);
    await act(async () => send());
    await act(async () => send());
    await until(() => expect(sent()).toHaveLength(1));
    await act(async () =>
      waiting[0]?.(Response.json({ sourceId: "src_1", jobId: "job_1" })),
    );
    await until(() => expect(onAdded).toHaveBeenCalledOnce());
    expect(sent()).toHaveLength(1);
  });

  it("keeps the words when saving fails, so they can be sent again", async () => {
    answer = () => Response.json({ message: "no" }, { status: 500 });
    await render(FIRST_RUN);
    await write(TEXT);
    await act(async () => send());
    await until(() =>
      expect(host.textContent).toContain("agents.sources.text.failed"),
    );
    expect(box().value).toBe(TEXT);
    expect(onAdded).not.toHaveBeenCalled();

    answer = () => Response.json({ sourceId: "src_1", jobId: "job_1" });
    await act(async () => send());
    await until(() => expect(onAdded).toHaveBeenCalledOnce());
    expect(sent()).toHaveLength(2);
  });

  // It would lie over the next step's Send button, which says it too.
  it("shows no message over the page after somebody's first text", async () => {
    await render(FIRST_RUN);
    await write(TEXT);
    await act(async () => send());
    await until(() => expect(onAdded).toHaveBeenCalledOnce());
    expect(addToast).not.toHaveBeenCalled();
  });

  it("still asks for a title everywhere else", async () => {
    await render();
    expect(host.querySelector('input[name="title"]')).not.toBeNull();
    await write(TEXT);
    await act(async () => send());
    expect(sent()).toEqual([]);
    expect(host.textContent).toContain("agents.sources.text.nameError");
  });
});
