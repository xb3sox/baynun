// @vitest-environment jsdom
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

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey?: readonly unknown[] }) =>
    JSON.stringify(options.queryKey ?? []).includes("time")
      ? { data: { timeZone: "Asia/Riyadh" }, isPending: false }
      : {
          isError: false,
          // An agent with no prompt variables and no analysis settings:
          // both are null, which once gave two editors the key "null".
          data: {
            agent: {
              suggestedPrompts: [],
              businessHours: null,
              promptVariables: null,
              followUpSuggestions: false,
              clarifyingQuestions: true,
              analysisSettings: null,
            },
            latestVersion: null,
          },
        },
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({ activeOrganization: { id: "org_1" } }),
}));
vi.mock("~/modules/organization/hooks/use-permission", () => ({
  usePermission: () => ({ allowed: true, isLoading: false }),
}));
vi.mock("~/modules/organization/lib/api", () => ({
  organization: {
    queries: { timeZone: () => ({ queryKey: ["time-zone"] }) },
  },
}));
const { stub } = vi.hoisted(() => ({ stub: () => null }));
vi.mock("../analysis/analysis-settings-editor", () => ({
  AnalysisSettingsEditor: stub,
}));
vi.mock("./business-hours-editor", () => ({ BusinessHoursEditor: stub }));
vi.mock("./clarify-editor", () => ({ ClarifyEditor: stub }));
vi.mock("./follow-ups-editor", () => ({ FollowUpsEditor: stub }));
vi.mock("./procedures-editor", () => ({ ProceduresEditor: stub }));
vi.mock("./prompt-variables-editor", () => ({ PromptVariablesEditor: stub }));
vi.mock("./starter-prompts-editor", () => ({ StarterPromptsEditor: stub }));

describe("AgentBehaviourSettings", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  it("gives every editor a distinct key when settings are empty", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await act(async () => root.render(<AgentBehaviourSettings agentId="a" />));
    const duplicateKey = error.mock.calls.some((args) =>
      String(args[0]).includes("same key"),
    );
    expect(duplicateKey).toBe(false);
  });
});
