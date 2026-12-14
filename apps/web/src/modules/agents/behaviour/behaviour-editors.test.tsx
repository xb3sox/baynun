// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { toBusinessHoursDraft } from "./behaviour";
import { BusinessHoursEditor } from "./business-hours-editor";
import { ClarifyEditor } from "./clarify-editor";
import { FollowUpsEditor } from "./follow-ups-editor";
import { PromptVariablesEditor } from "./prompt-variables-editor";
import { StarterPromptsEditor } from "./starter-prompts-editor";

import type { AppRouter } from "@workspace/api";
import type { ReactNode } from "react";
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

/** Types like a user: React listens for the native input event. */
const type = (input: HTMLInputElement | null | undefined, value: string) => {
  if (!input) throw new Error("No input");
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

describe("agent behaviour editors", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(Response.json({ agent: {} }));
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

  const render = (node: ReactNode) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          {node}
        </QueryClientProvider>,
      ),
    );

  const button = (label: string) => {
    const found = [...host.querySelectorAll("button")].find(
      (item) =>
        item.textContent?.includes(label) ||
        item.getAttribute("aria-label") === label,
    );
    if (!found) throw new Error(`No button ${label}`);
    return found;
  };

  const sentBody = (): unknown => {
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.method).toBe("PATCH");
    return typeof init?.body === "string" ? JSON.parse(init.body) : null;
  };

  it("saves edited starter questions", async () => {
    await render(
      <StarterPromptsEditor
        orgId="org-1"
        agentId="agent-1"
        saved={["Prices?"]}
        canEdit
      />,
    );
    await act(async () => button("agents.behaviour.prompts.add").click());
    const inputs = host.querySelectorAll("input");
    await act(async () => type(inputs[1], " Opening hours? "));
    await act(async () => button("agents.behaviour.prompts.save").click());

    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost/api/organizations/org-1/agents/agent-1",
      expect.anything(),
    );
    expect(sentBody()).toEqual({
      suggestedPrompts: ["Prices?", "Opening hours?"],
    });
  });

  it("turns business hours on with the default work week", async () => {
    await render(
      <BusinessHoursEditor
        orgId="org-1"
        agentId="agent-1"
        saved={toBusinessHoursDraft(null, "Asia/Riyadh")}
        canEdit
      />,
    );
    await act(async () =>
      host.querySelector<HTMLElement>("#behaviour-hours-enabled")?.click(),
    );
    await act(async () => button("agents.behaviour.hours.save").click());

    expect(sentBody()).toMatchObject({
      businessHours: {
        enabled: true,
        timezone: "Asia/Riyadh",
        schedule: [
          { dayOfWeek: 0, startTime: "09:00", endTime: "17:00" },
          { dayOfWeek: 1, startTime: "09:00", endTime: "17:00" },
          { dayOfWeek: 2, startTime: "09:00", endTime: "17:00" },
          { dayOfWeek: 3, startTime: "09:00", endTime: "17:00" },
          { dayOfWeek: 4, startTime: "09:00", endTime: "17:00" },
        ],
      },
    });
  });

  it("flags instruction variables without a value and adds them as rows", async () => {
    await render(
      <PromptVariablesEditor
        orgId="org-1"
        agentId="agent-1"
        saved={null}
        instructions="Serve {company_name} customers in {city}."
        canEdit
      />,
    );
    const missing = () =>
      [...host.querySelectorAll("[data-slot=alert] code")].map(
        (code) => code.textContent,
      );
    // The built-in {company_name} is never missing.
    expect(missing()).toEqual(["{city}"]);

    await act(async () =>
      button("agents.behaviour.variables.addMissing").click(),
    );
    const inputs = host.querySelectorAll("input");
    expect(inputs[0]?.value).toBe("city");
    await act(async () => type(inputs[1], "Riyadh"));
    expect(missing()).toEqual([]);
    await act(async () => button("agents.behaviour.variables.save").click());

    expect(sentBody()).toEqual({ promptVariables: { city: "Riyadh" } });
  });

  it("explains when the published version still needs a variable", async () => {
    fetchMock.mockResolvedValue(
      Response.json(
        { code: "agent.unknown_prompt_variable", message: "Cannot remove" },
        { status: 422 },
      ),
    );
    await render(
      <PromptVariablesEditor
        orgId="org-1"
        agentId="agent-1"
        saved={{ city: "Riyadh" }}
        instructions=""
        canEdit
      />,
    );
    await act(async () => button("agents.behaviour.variables.remove").click());
    await act(async () => button("agents.behaviour.variables.save").click());

    expect(sentBody()).toEqual({ promptVariables: {} });
    expect(host.textContent).toContain("agents.behaviour.variables.inUse");
  });

  it("turns suggested follow-up replies on (issue #101)", async () => {
    await render(
      <FollowUpsEditor orgId="org-1" agentId="agent-1" saved={false} canEdit />,
    );
    const toggle = host.querySelector<HTMLElement>("[role=switch]");
    expect(toggle?.getAttribute("aria-checked")).toBe("false");
    // Labelled by its visible label, described by its hint.
    expect(toggle?.getAttribute("aria-describedby")).toBe(
      "behaviour-follow-ups-on-hint",
    );
    await act(async () => toggle?.click());
    expect(toggle?.getAttribute("aria-checked")).toBe("true");
    await act(async () => button("agents.behaviour.followUps.save").click());

    expect(sentBody()).toEqual({ followUpSuggestions: true });
  });

  it("turns clarifying questions off (issue #622)", async () => {
    await render(
      <ClarifyEditor orgId="org-1" agentId="agent-1" saved canEdit />,
    );
    const toggle = host.querySelector<HTMLElement>("[role=switch]");
    expect(toggle?.getAttribute("aria-checked")).toBe("true");
    expect(toggle?.getAttribute("aria-describedby")).toBe(
      "behaviour-clarify-on-hint",
    );
    await act(async () => toggle?.click());
    await act(async () => button("agents.behaviour.clarify.save").click());

    expect(sentBody()).toEqual({ clarifyingQuestions: false });
  });

  it("sends nothing when the follow-up toggle is unchanged", async () => {
    await render(
      <FollowUpsEditor orgId="org-1" agentId="agent-1" saved canEdit />,
    );
    await act(async () => button("agents.behaviour.followUps.save").click());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows no save button to members who cannot edit", async () => {
    await render(
      <StarterPromptsEditor
        orgId="org-1"
        agentId="agent-1"
        saved={["Prices?"]}
        canEdit={false}
      />,
    );
    expect(host.textContent).toContain("agents.behaviour.readOnly");
    expect(host.querySelector("button[type=submit]")).toBeNull();
  });
});
