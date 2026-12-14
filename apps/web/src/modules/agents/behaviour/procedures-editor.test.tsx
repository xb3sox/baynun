// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProceduresEditor } from "./procedures-editor";

import type { SavedProcedure } from "./procedures";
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
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: vi.fn<() => void>() },
}));

const fetchMock = vi.fn<typeof fetch>();

const TOOL = {
  id: "tool_lookup",
  name: "order_lookup",
  displayName: "Order lookup",
  description: "Looks up an order",
  kind: "http_action",
  riskLevel: "read",
  requiresApproval: false,
  enabled: true,
  inputSchema: { properties: {} },
  config: {
    kind: "http_action",
    method: "GET",
    urlTemplate: "https://x.example",
  },
  createdAt: "2026-12-01T00:00:00.000Z",
};

const SAVED: SavedProcedure[] = [
  {
    id: "p1",
    name: "Return request",
    trigger: "Wants to return an item",
    steps: [
      { instruction: "Ask for the order number" },
      { instruction: "Look up the order", toolId: "tool_lookup" },
    ],
  },
  {
    id: "p2",
    name: "Booking",
    trigger: "Wants to book",
    steps: [{ instruction: "Ask for a day" }],
  },
];

/** Types like a user: React listens for the native input event. */
const type = (
  field: HTMLInputElement | HTMLTextAreaElement | null | undefined,
  value: string,
) => {
  if (!field) throw new Error("No field");
  const proto =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
};

const button = (label: string) => {
  const found = [...document.querySelectorAll("button")].find(
    (item) =>
      item.textContent?.trim() === label ||
      item.getAttribute("aria-label") === label,
  );
  if (!found) throw new Error(`No button ${label}`);
  return found;
};

const patchBody = (): unknown => {
  const call = fetchMock.mock.calls.find(
    ([, init]) => init?.method === "PATCH",
  );
  const body = call?.[1]?.body;
  return typeof body === "string" ? JSON.parse(body) : null;
};

describe("procedures editor (issue #476)", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    fetchMock.mockReset();
    // PATCH saves; any GET is the actions list.
    fetchMock.mockImplementation(async (_url, init) =>
      init?.method === "PATCH"
        ? Response.json({ agent: {} })
        : Response.json({ tools: [TOOL] }),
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

  const render = async (canEdit = true) => {
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <ProceduresEditor
            orgId="org-1"
            agentId="agent-1"
            saved={SAVED}
            canEdit={canEdit}
          />
        </QueryClientProvider>,
      ),
    );
    // Let the actions query settle.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  };

  it("lists procedures with their step count and step actions", async () => {
    await render();
    expect(host.textContent).toContain("Return request");
    expect(host.textContent).toContain("Wants to return an item");
    expect(host.textContent).toContain("Order lookup");
  });

  it("creates a procedure and saves the whole list", async () => {
    await render();
    await act(async () => button("agents.behaviour.procedures.add").click());

    type(
      document.querySelector<HTMLInputElement>("#behaviour-procedures-name"),
      "Cancel",
    );
    await act(async () => undefined);
    type(
      document.querySelector<HTMLTextAreaElement>(
        "#behaviour-procedures-trigger",
      ),
      "Wants to cancel",
    );
    await act(async () => undefined);
    const step = [...document.querySelectorAll("textarea")].find(
      (item) =>
        item.getAttribute("aria-label") ===
        "agents.behaviour.procedures.stepInstruction",
    );
    type(step, " Ask which order ");
    await act(async () => undefined);
    await act(async () => button("agents.behaviour.procedures.save").click());

    expect(patchBody()).toEqual({
      procedures: [
        {
          id: "p1",
          name: "Return request",
          trigger: "Wants to return an item",
          steps: [
            { instruction: "Ask for the order number" },
            { instruction: "Look up the order", toolId: "tool_lookup" },
          ],
        },
        {
          id: "p2",
          name: "Booking",
          trigger: "Wants to book",
          steps: [{ instruction: "Ask for a day" }],
        },
        {
          name: "Cancel",
          trigger: "Wants to cancel",
          steps: [{ instruction: "Ask which order" }],
        },
      ],
    });
  });

  it("does not save a procedure without a name", async () => {
    await render();
    await act(async () => button("agents.behaviour.procedures.add").click());
    await act(async () => button("agents.behaviour.procedures.save").click());
    expect(patchBody()).toBeNull();
    expect(document.body.textContent).toContain(
      "agents.behaviour.procedures.errors.required",
    );
  });

  it("deletes a procedure after confirming", async () => {
    await render();
    await act(async () => button("agents.behaviour.procedures.delete").click());
    await act(async () =>
      button("agents.behaviour.procedures.deleteConfirm").click(),
    );
    expect(patchBody()).toEqual({
      procedures: [
        {
          id: "p2",
          name: "Booking",
          trigger: "Wants to book",
          steps: [{ instruction: "Ask for a day" }],
        },
      ],
    });
  });

  it("is read-only without edit rights", async () => {
    await render(false);
    expect(
      [...host.querySelectorAll("button")].map((item) => item.textContent),
    ).toEqual([]);
    expect(host.textContent).toContain("agents.behaviour.readOnly");
  });
});
