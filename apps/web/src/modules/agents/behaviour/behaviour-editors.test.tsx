// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentBehaviourSettings } from "./behaviour-settings";

import type { AppRouter } from "@workspace/api";
import type { Root } from "react-dom/client";

// The real typed client (the app's one checks env on import) over the stubbed fetch.
vi.mock("~/lib/api/client", async () => {
  const { hc } = await import("hono/client");
  return { api: hc<AppRouter>("http://localhost").api };
});

const state = vi.hoisted(() => ({
  mayEdit: true,
  toast: vi.fn<(toast: { title: string }) => void>(),
  /** What differs from the published version. */
  changedFields: [] as string[],
}));

vi.mock("@workspace/i18n", async (original) => ({
  ...(await original<object>()),
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({ toast: { add: state.toast } }));
vi.mock("next/navigation", () => ({
  useParams: () => ({ agentId: "agent-1" }),
  usePathname: () => "/dashboard/acme/agents/agent-1/behaviour",
}));
vi.mock("~/modules/common/forms/leave-guard", () => ({
  LeaveGuard: () => null,
}));
vi.mock("../components/agent-page-skeleton", () => ({
  AgentPageSkeleton: () => "loading",
}));
vi.mock("../hooks/use-agent-workspace", () => ({
  useAgentWorkspace: () => ({
    detail: { changedFields: state.changedFields },
    openTest: () => undefined,
  }),
}));
vi.mock("../hooks/use-api-error-text", () => ({
  useApiErrorText: () => () => "generic error",
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org-1", slug: "acme" },
  }),
}));
vi.mock("~/modules/organization/hooks/use-permission", () => ({
  usePermission: () => ({ allowed: state.mayEdit, isLoading: false }),
}));
vi.mock("~/modules/organization/lib/api", () => ({
  organization: {
    queries: {
      timeZone: () => ({
        queryKey: ["time-zone"],
        queryFn: () => ({ timeZone: "Asia/Riyadh" }),
      }),
    },
  },
}));
vi.mock("~/modules/inbox/lib/api", () => ({
  inbox: {
    queries: {
      labels: () => ({
        queryKey: ["labels"],
        queryFn: () => ({ labels: [{ id: "l1", name: "Refund" }] }),
      }),
    },
  },
}));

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

const PROCEDURES = [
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

const EMPTY = {
  suggestedPrompts: [],
  businessHours: null,
  promptVariables: null,
  followUpSuggestions: false,
  clarifyingQuestions: true,
  analysisSettings: null,
};

/** What the stubbed server holds. */
let agent: Record<string, unknown> = EMPTY;
let version: Record<string, unknown> | null = null;
let answer: () => Response = () => Response.json({ agent: {}, version: null });
let tools: () => Response = () => Response.json({ tools: [TOOL] });

const fetchMock = vi.fn<typeof fetch>();

const MODELS = {
  plan: "pro",
  models: [{ model: "gpt-6-luna", creditMultiplier: 1 }],
  defaultModel: "gpt-6-luna",
};

const field = (selector: string) => {
  const found = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
    selector,
  );
  if (!found) throw new Error(`No field ${selector}`);
  return found;
};

/** Types like a user: React listens for the native input event. */
const type = (selector: string, value: string) =>
  act(async () => {
    const input = field(selector);
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(input),
      "value",
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

const findButton = (label: string) =>
  [...document.querySelectorAll<HTMLElement>("button, [role=menuitem]")].find(
    (item) =>
      item.textContent?.trim() === label ||
      item.getAttribute("aria-label") === label,
  );

const click = (label: string) =>
  act(async () => {
    const found = findButton(label);
    if (!found) throw new Error(`No button ${label}`);
    found.click();
  });

const patches = (): unknown[] =>
  fetchMock.mock.calls.flatMap(([, init]) =>
    init?.method === "PATCH" && typeof init.body === "string"
      ? [JSON.parse(init.body)]
      : [],
  );

const SAVE = "ui.saveChanges";
const key = (name: string) => `agents.behaviour.${name}`;

describe("agent behaviour page", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    state.mayEdit = true;
    state.changedFields = [];
    state.toast.mockReset();
    agent = EMPTY;
    version = { systemPrompt: "Be kind.", modelName: "gpt-6-luna" };
    answer = () => Response.json({ agent: {}, version: null });
    tools = () => Response.json({ tools: [TOOL] });
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url, init) => {
      if (init?.method === "PATCH") return answer();
      const path = url instanceof Request ? url.url : url.toString();
      if (path.endsWith("/tools")) return tools();
      if (path.endsWith("/models")) return Response.json(MODELS);
      return Response.json({ agent, latestVersion: version });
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
    vi.restoreAllMocks();
  });

  const render = async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <AgentBehaviourSettings agentId="agent-1" />
        </QueryClientProvider>,
      ),
    );
    await vi.waitFor(async () => {
      await act(async () => undefined);
      expect(host.textContent).not.toBe("loading");
      expect(client.isFetching()).toBe(0);
    });
    // What arrived last is on the page.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  };

  /** A switch by the hint that describes it. */
  const switchOf = (name: string) => {
    const found = host.querySelector<HTMLElement>(
      `[role=switch][aria-describedby="behaviour-${name}-hint"]`,
    );
    if (!found) throw new Error(`No switch ${name}`);
    return found;
  };

  it("gives every part a distinct key when settings are empty", async () => {
    version = null;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await render();
    expect(host.querySelectorAll("h2")).toHaveLength(5);
    const duplicateKey = error.mock.calls.some((args) =>
      String(args[0]).includes("same key"),
    );
    expect(duplicateKey).toBe(false);
  });

  it("says of every section whether it waits for a publish", async () => {
    await render();
    const group = (name: string) =>
      host.querySelector(`[role=region][aria-label="${name}"]`);
    const parts = (name: string) =>
      [...(group(name)?.querySelectorAll("section") ?? [])].map((section) => [
        section.querySelector("h2")?.textContent,
        section.querySelector("header")?.textContent?.includes(name),
      ]);
    expect(parts("ui.liveWhenPublished")).toEqual([
      [key("instructions.title"), true],
      [key("procedures.title"), true],
    ]);
    expect(parts("ui.liveWhenSaved")).toEqual([
      [key("conversation.title"), true],
      [key("hours.title"), true],
      [key("analysis.title"), true],
    ]);
    expect(host.textContent).not.toContain("ui.needsPublishing");
  });

  it("marks only the section whose change is not published yet", async () => {
    state.changedFields = ["procedures"];
    await render();
    const marked = [...host.querySelectorAll("section")]
      .filter((section) => section.textContent?.includes("ui.needsPublishing"))
      .map((section) => section.querySelector("h2")?.textContent);
    expect(marked).toEqual([key("procedures.title")]);
  });

  it("saves edited starter questions", async () => {
    agent = { ...EMPTY, suggestedPrompts: ["Prices?"] };
    await render();
    expect(findButton(SAVE)).toBeUndefined();
    await click(key("prompts.add"));
    // A blank question is nothing to save.
    expect(findButton(SAVE)).toBeUndefined();
    await type("ol li:nth-child(2) input", " Opening hours? ");
    await click(SAVE);

    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost/api/organizations/org-1/agents/agent-1",
      expect.objectContaining({ method: "PATCH" }),
    );
    expect(patches()).toEqual([
      { suggestedPrompts: ["Prices?", "Opening hours?"] },
    ]);
  });

  it("saves the instructions and the questions in one request", async () => {
    answer = () => Response.json({ agent: {}, version: { id: "v2" } });
    await render();
    await type("#behaviour-instructions", " Be brief. ");
    await click(key("prompts.add"));
    await type("ol li input", "Prices?");
    await click(SAVE);
    expect(patches()).toEqual([
      { systemPrompt: "Be brief.", suggestedPrompts: ["Prices?"] },
    ]);
    expect(state.toast.mock.calls[0]?.[0].title).toBe(
      "agents.settingsPage.savedDraft",
    );
  });

  it("stores the model that really answers with the next version (#1168)", async () => {
    version = { systemPrompt: "Be kind.", modelName: "gpt-4o" };
    await render();
    expect(findButton(SAVE)).toBeUndefined();
    await type("#behaviour-instructions", "Be brief.");
    await click(SAVE);
    expect(patches()).toEqual([
      { systemPrompt: "Be brief.", modelName: "gpt-6-luna" },
    ]);
  });

  it("never sends empty instructions: it says so on the field", async () => {
    await render();
    await type("#behaviour-instructions", "  ");
    await click(SAVE);
    expect(patches()).toEqual([]);
    expect(host.textContent).toContain("agents.settingsPage.instructionsEmpty");
    expect(document.activeElement?.id).toBe("behaviour-instructions");
  });

  it("keeps the text and says why when saving fails", async () => {
    answer = () => Response.json({ message: "no" }, { status: 500 });
    await render();
    await type("#behaviour-instructions", "Be brief.");
    await click(SAVE);
    expect(state.toast.mock.calls[0]?.[0].title).toBe("generic error");
    expect(field("#behaviour-instructions").value).toBe("Be brief.");
    expect(findButton(SAVE)).toBeDefined();
  });

  it("turns business hours on with the default work week", async () => {
    await render();
    await act(async () =>
      host.querySelector<HTMLElement>("#behaviour-hours-enabled")?.click(),
    );
    // Nothing is saved before the hours were seen.
    expect(patches()).toEqual([]);
    await click(SAVE);

    expect(patches()).toEqual([
      {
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
      },
    ]);
  });

  it("flags instruction variables without a value and adds them as rows", async () => {
    version = {
      systemPrompt: "Serve {company_name} customers in {city}.",
      modelName: "gpt-6-luna",
    };
    await render();
    const missing = () =>
      [...host.querySelectorAll("[data-slot=alert] bdi")].map(
        (name) => name.textContent,
      );
    // The built-in {company_name} is never missing.
    expect(missing()).toEqual(["{city}"]);

    await click(key("variables.addMissing"));
    const label = (name: string) =>
      `input[aria-label="${key(`variables.${name}Label`)}"]`;
    expect(field(label("key")).value).toBe("city");
    agent = { ...EMPTY, promptVariables: { city: "Riyadh" } };
    await type(label("value"), "Riyadh");
    await click(SAVE);

    expect(patches()).toEqual([{ promptVariables: { city: "Riyadh" } }]);
    await vi.waitFor(async () => {
      await act(async () => undefined);
      expect(missing()).toEqual([]);
    });
  });

  it("explains when the published version still needs a variable", async () => {
    agent = { ...EMPTY, promptVariables: { city: "Riyadh" } };
    version = { systemPrompt: "Serve {town}.", modelName: "gpt-6-luna" };
    answer = () =>
      Response.json(
        { code: "agent.unknown_prompt_variable", message: "Cannot remove" },
        { status: 422 },
      );
    await render();
    await click(key("variables.addMissing"));
    await click(key("variables.remove"));
    await click(key("variables.remove"));
    await click(SAVE);

    expect(patches()).toEqual([{ promptVariables: {} }]);
    await vi.waitFor(async () => {
      await act(async () => undefined);
      expect(document.querySelector("form [role=alert]")?.textContent).toBe(
        key("variables.inUse"),
      );
    });
  });

  it("turns suggested follow-up replies on (issue #101)", async () => {
    await render();
    const toggle = switchOf("follow-ups-on");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    // Described by its hint.
    expect(host.querySelector("#behaviour-follow-ups-on-hint")).not.toBeNull();
    agent = { ...EMPTY, followUpSuggestions: true };
    await act(async () => toggle.click());
    await vi.waitFor(async () => {
      await act(async () => undefined);
      expect(toggle.getAttribute("aria-checked")).toBe("true");
    });
    expect(patches()).toEqual([{ followUpSuggestions: true }]);
  });

  it("turns clarifying questions off (issue #622)", async () => {
    await render();
    const toggle = switchOf("clarify-on");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(host.querySelector("#behaviour-clarify-on-hint")).not.toBeNull();
    await act(async () => toggle.click());
    expect(patches()).toEqual([{ clarifyingQuestions: false }]);
  });

  it("puts a switch back, and says why, when it cannot save", async () => {
    answer = () => Response.json({ message: "no" }, { status: 500 });
    await render();
    const toggle = switchOf("follow-ups-on");
    await act(async () => toggle.click());
    await vi.waitFor(async () => {
      await act(async () => undefined);
      expect(
        host.querySelector("#behaviour-follow-ups-on-hint [role=alert]")
          ?.textContent,
      ).toBe("generic error");
    });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  it("drops deleted labels when the handoff is turned on", async () => {
    const rule = { field: "sentiment", equals: "negative" };
    agent = {
      ...EMPTY,
      analysisSettings: {
        fields: [],
        rules: [
          { ...rule, priority: "high", labelIds: ["l1", "gone"] },
          { ...rule, labelIds: ["gone"] },
        ],
        negativeSentimentHandoff: false,
      },
    };
    await render();
    await act(async () =>
      host.querySelector<HTMLElement>("#behaviour-analysis-handoff")?.click(),
    );
    expect(patches()).toEqual([
      {
        analysisSettings: {
          fields: [],
          rules: [{ ...rule, priority: "high", labelIds: ["l1"] }],
          negativeSentimentHandoff: true,
        },
      },
    ]);
  });

  it("sends nothing when nothing changed", async () => {
    agent = { ...EMPTY, promptVariables: { city: "Riyadh" } };
    version = { systemPrompt: "Serve {town}.", modelName: "gpt-6-luna" };
    await render();
    await click(key("variables.addMissing"));
    await click(key("variables.remove"));
    await click(key("analysis.editRules"));
    expect(patches()).toEqual([]);
  });

  it("shows members plain text and who can change it", async () => {
    state.mayEdit = false;
    agent = { ...EMPTY, suggestedPrompts: ["Prices?"] };
    version = {
      systemPrompt: "Be kind.",
      modelName: "gpt-6-luna",
      procedures: PROCEDURES,
    };
    await render();
    expect(host.textContent).toContain(key("readOnly"));
    for (const text of ["Be kind.", "Prices?", "Return request"]) {
      expect(host.textContent).toContain(text);
    }
    expect(
      host.querySelector("button, input, textarea, [role=switch]"),
    ).toBeNull();
  });

  describe("procedures (issue #476)", () => {
    beforeEach(() => {
      version = {
        systemPrompt: "Be kind.",
        modelName: "gpt-6-luna",
        procedures: PROCEDURES,
      };
    });

    it("lists procedures with their step count and step actions", async () => {
      await render();
      expect(host.textContent).toContain("Return request");
      expect(host.textContent).toContain("Wants to return an item");
      expect(host.textContent).toContain(key("procedures.stepCount"));
      expect(host.textContent).toContain("Order lookup");
      expect(host.textContent).not.toContain(key("procedures.toolUnavailable"));
    });

    it("marks a procedure whose action is off", async () => {
      tools = () => Response.json({ tools: [{ ...TOOL, enabled: false }] });
      await render();
      expect(host.textContent).toContain(key("procedures.toolUnavailable"));
    });

    it("calls no action unavailable when the actions did not load", async () => {
      tools = () => Response.json({ message: "no" }, { status: 500 });
      await render();
      expect(host.textContent).not.toContain(key("procedures.toolUnavailable"));
      await click("Return request");
      expect(document.body.textContent).toContain("agents.actions.loadError");
    });

    it("creates a procedure and saves the whole list", async () => {
      await render();
      await click(key("procedures.add"));
      await type("#behaviour-procedures-name", "Cancel");
      await type("#behaviour-procedures-trigger", "Wants to cancel");
      await type(
        `textarea[aria-label="${key("procedures.stepInstruction")}"]`,
        " Ask which order ",
      );
      await click(SAVE);
      expect(patches()).toEqual([
        {
          procedures: [
            ...PROCEDURES,
            {
              name: "Cancel",
              trigger: "Wants to cancel",
              steps: [{ instruction: "Ask which order" }],
            },
          ],
        },
      ]);
    });

    it("does not save a procedure without a name", async () => {
      await render();
      await click(key("procedures.add"));
      await click(SAVE);
      expect(patches()).toEqual([]);
      expect(document.body.textContent).toContain(
        key("procedures.errors.required"),
      );
      expect(document.activeElement?.id).toBe("behaviour-procedures-name");
    });

    it("deletes a procedure after confirming", async () => {
      await render();
      await click("ui.moreActions");
      await click("common:delete");
      expect(patches()).toEqual([]);
      await click("common:delete");
      expect(patches()).toEqual([{ procedures: [PROCEDURES[1]] }]);
    });
  });
});
