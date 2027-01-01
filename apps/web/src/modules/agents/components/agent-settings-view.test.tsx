// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentWorkspaceContext } from "../hooks/use-agent-workspace";
import { AgentSettingsView } from "./agent-settings-view";

import type { AgentDetail } from "../lib/api";
import type { Root } from "react-dom/client";

const state = vi.hoisted(() => ({
  mayEdit: true,
  section: undefined as
    | {
        isDirty: boolean;
        save: () => Promise<boolean | void>;
        reset: () => void;
      }
    | undefined,
  patch: vi.fn<(request: { json: Record<string, unknown> }) => unknown>(),
  toast: vi.fn<(toast: { title: string }) => void>(),
}));

vi.mock("@workspace/i18n", async (original) => ({
  ...(await original<object>()),
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({ toast: { add: state.toast } }));
vi.mock("~/lib/api/client", () => ({
  api: {
    organizations: {
      ":id": { agents: { ":agentId": { $patch: state.patch } } },
    },
  },
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({
    activeOrganization: { id: "org", slug: "acme" },
  }),
}));
vi.mock("~/modules/organization/hooks/use-permission", () => ({
  usePermission: () => ({ allowed: state.mayEdit, isLoading: false }),
}));
vi.mock("../hooks/use-api-error-text", () => ({
  useApiErrorText: () => () => "the reason",
}));
vi.mock("~/modules/common/forms/unsaved", () => ({
  UnsavedChanges: ({ children }: { children: React.ReactNode }) => children,
  useUnsavedSection: (_id: string, section: typeof state.section) => {
    state.section = section;
  },
}));
vi.mock("../lib/api", () => ({
  agents: {
    queries: { detail: () => ({ queryKey: ["agent", "org", "a1"] }) },
  },
}));
vi.mock("../lib/agent-models", async (original) => ({
  ...(await original<object>()),
  agentModelsQuery: () => ({
    queryKey: ["models"],
    queryFn: () => Promise.reject(new Error("not in this test")),
    staleTime: Infinity,
  }),
}));

const offered = {
  provider: "openai",
  creditMultiplier: 1,
  dataLocation: "us",
};

const detail = (modelName: string) =>
  ({
    agent: { id: "a1", name: "Sara", slug: "sara", currentReleaseId: "r1" },
    language: "en",
    activeModelName: modelName,
    latestVersion: {
      id: "v1",
      versionNumber: 1,
      systemPrompt: "Be kind.",
      refusalPhrase: "I don't know.",
      replyStyle: "mirror",
      modelName,
      temperature: 0.2,
      maxTokens: 1000,
    },
  }) as unknown as AgentDetail;

describe("AgentSettingsView", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    state.mayEdit = true;
    state.section = undefined;
    state.toast.mockReset();
    state.patch.mockReset();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const render = (modelName = "gpt-6-luna") => {
    const client = new QueryClient();
    client.setQueryData(["models"], {
      models: [{ ...offered, model: "gpt-6-luna" }],
      lockedModels: [],
      defaultModel: "gpt-6-luna",
    });
    act(() =>
      root.render(
        <QueryClientProvider client={client}>
          <AgentWorkspaceContext
            value={{
              detail: detail(modelName),
              liveVersion: 1,
              newestVersion: 1,
              hasDraft: false,
              publishWaiting: false,
              openTest: () => undefined,
            }}
          >
            <AgentSettingsView />
          </AgentWorkspaceContext>
        </QueryClientProvider>,
      ),
    );
    return client;
  };

  const type = (id: string, value: string) => {
    const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `#agent-settings-${id}`,
    );
    if (!field) throw new Error(`no field ${id}`);
    act(() => {
      Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(field),
        "value",
      )?.set?.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  const save = async () => {
    let result: boolean | void = undefined;
    await act(async () => {
      result = await state.section?.save();
    });
    return result;
  };

  const answer = (version: object | null) =>
    state.patch.mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ agent: { id: "a1" }, version }),
    });

  /** What reaches the server: JSON leaves out what is undefined. */
  const sent = (): unknown =>
    JSON.parse(JSON.stringify(state.patch.mock.calls[0]?.[0].json));

  it("has nothing to save when it opens, even on a retired model", () => {
    render("gpt-4o");
    expect(state.section?.isDirty).toBe(false);
  });

  it("sends a new name alone: a rename never makes a draft", async () => {
    answer(null);
    render("gpt-4o");
    type("name", " Nora ");
    expect(await save()).toBe(true);
    expect(sent()).toEqual({ name: "Nora" });
    expect(state.toast.mock.calls[0]?.[0].title).toBe(
      "agents.create.settings.saved",
    );
  });

  it("saves the can't-answer reply as a draft", async () => {
    answer({ id: "v2" });
    render();
    type("refusalPhrase", "Ask our team.");
    expect(await save()).toBe(true);
    expect(sent()).toEqual({ refusalPhrase: "Ask our team." });
    expect(state.toast.mock.calls[0]?.[0].title).toBe(
      "agents.settingsPage.savedDraft",
    );
  });

  it("tells the header at once what waits to be published", async () => {
    answer({ id: "v2", versionNumber: 2 });
    const client = render();
    const key = ["agent", "org", "a1"];
    client.setQueryData(key, { ...detail("gpt-6-luna"), changedFields: [] });
    type("name", "Nora");
    type("refusalPhrase", "Ask our team.");
    await save();
    expect(client.getQueryData(key)).toMatchObject({
      latestVersion: { versionNumber: 2 },
      changedFields: ["refusalPhrase"],
    });
  });

  it("keeps a draft in sight that a language switch made", async () => {
    answer({ id: "v2", versionNumber: 2 });
    const client = render();
    const key = ["agent", "org", "a1"];
    client.setQueryData(key, { ...detail("gpt-6-luna"), changedFields: [] });
    type("name", "Nora");
    await save();
    expect(client.getQueryData(key)).toMatchObject({
      changedFields: ["systemPrompt"],
    });
  });

  it("stores the model that really answers with the next version (#1168)", async () => {
    answer({ id: "v2" });
    render("gpt-4o");
    type("refusalPhrase", "Ask our team.");
    await save();
    expect(sent()).toEqual({
      refusalPhrase: "Ask our team.",
      modelName: "gpt-6-luna",
    });
  });

  it("never sends an empty field: it says so on the field", async () => {
    render();
    type("refusalPhrase", "  ");
    expect(await save()).toBe(false);
    expect(state.patch).not.toHaveBeenCalled();
    expect(host.textContent).toContain("agents.settingsPage.fallbackEmpty");
    expect(document.activeElement?.id).toBe("agent-settings-refusalPhrase");
  });

  it("keeps the text and says why when saving fails", async () => {
    state.patch.mockResolvedValue({
      ok: false,
      status: 500,
      json: () => Promise.resolve({}),
    });
    render();
    type("name", "Nora");
    expect(await save()).toBe(false);
    expect(state.toast.mock.calls[0]?.[0].title).toBe("the reason");
    expect(
      host.querySelector<HTMLInputElement>("#agent-settings-name")?.value,
    ).toBe("Nora");
  });

  it("sends one save when it is asked twice", async () => {
    answer(null);
    render();
    type("name", "Nora");
    await act(async () => {
      await Promise.all([state.section?.save(), state.section?.save()]);
    });
    expect(state.patch).toHaveBeenCalledOnce();
  });

  it("shows a member plain text and who can change it", () => {
    state.mayEdit = false;
    render();
    expect(host.textContent).toContain("agents.settingsPage.readOnly");
    expect(host.textContent).toContain("I don't know.");
    expect(host.querySelector("input, textarea")).toBeNull();
    expect(state.section).toBeUndefined();
  });
});
