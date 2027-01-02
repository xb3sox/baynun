// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";

import { agentModelsSchema } from "../lib/agent-models";
import { flowAgentSchema } from "../lib/flow-agent";
import { AgentSettingsSheet } from "./agent-settings-sheet";
import { AnsweringModel } from "./answering-model";
import { ModelField } from "./model-field";

import type { ReactNode } from "react";
import type { Root } from "react-dom/client";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

// Reads the app env; no save here fails.
vi.mock("../hooks/use-api-error-text", () => ({
  useApiErrorText: () => String,
}));

const catalog = {
  plan: "free",
  models: [{ model: "gpt-5-mini", provider: "openai", creditMultiplier: 1 }],
  defaultModel: "gpt-5-mini",
};

const agent = flowAgentSchema.parse({
  agent: {
    id: "agent-1",
    slug: "agent-1",
    name: "Shop",
    status: "active",
    currentReleaseId: "release-1",
    suggestedPrompts: null,
  },
  latestVersion: {
    id: "version-1",
    versionNumber: 1,
    modelName: "gpt-4o-mini",
    systemPrompt: "Help.",
  },
  activeModelName: "gpt-4o-mini",
});

/** Issue #1168: an agent stored with a model that is no longer offered. */
describe("an agent with a retired model", () => {
  let host: HTMLDivElement;
  let root: Root;
  const fetchMock = vi.fn<typeof fetch>(async (_url, init) =>
    Response.json(init?.method === "PATCH" ? {} : catalog),
  );

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("fetch", fetchMock);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    fetchMock.mockClear();
  });

  const render = async (node: ReactNode) => {
    await act(async () =>
      root.render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          {node}
        </QueryClientProvider>,
      ),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  };

  it("shows the model that answers, not the stored one", async () => {
    await render(<AnsweringModel orgId="org-1" stored="gpt-4o-mini" />);
    expect(host.textContent).toBe("gpt-5-mini");
  });

  it("says so when the models cannot be loaded", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 500 }));
    await render(<AnsweringModel orgId="org-1" stored="gpt-4o-mini" />);
    expect(host.textContent).toBe("agents.create.settings.model.loadError");
  });

  it("saves the answering model when the settings are saved", async () => {
    await render(
      <AgentSettingsSheet
        orgId="org-1"
        agent={agent}
        language="ar"
        onLanguageSaved={() => undefined}
      />,
    );
    await act(async () => host.querySelector("button")?.click());
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    await act(async () => document.querySelector("form")?.requestSubmit());
    const patch = fetchMock.mock.calls.find(
      ([, init]) => init?.method === "PATCH",
    );
    expect(JSON.parse(z.string().parse(patch?.[1]?.body))).toEqual({
      modelName: "gpt-5-mini",
    });
  });

  it("drops the unavailable notice once the draft is saved", async () => {
    await render(
      <ModelField
        idPrefix="agent"
        catalog={agentModelsSchema.parse(catalog)}
        hasError={false}
        liveModel="gpt-4o-mini"
        draftModel="gpt-5-mini"
        isPublished
        value="gpt-5-mini"
        onChange={() => undefined}
      />,
    );
    expect(host.textContent).not.toContain(
      "agents.create.settings.model.replaced",
    );
  });
});
