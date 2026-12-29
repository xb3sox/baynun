// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { agentModelsSchema } from "../lib/agent-models";
import { ModelField } from "./model-field";

import type { Root } from "react-dom/client";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

const catalog = agentModelsSchema.parse({
  plan: "starter",
  models: [
    {
      model: "gpt-4o-mini",
      provider: "openai",
      dataLocation: "us",
      creditMultiplier: 1,
    },
    {
      model: "anthropic:claude-haiku-5-5",
      provider: "anthropic",
      dataLocation: "us",
      creditMultiplier: 8,
    },
    { model: "qwen3:4b", provider: "openai", creditMultiplier: 1 },
  ],
  lockedModels: [
    {
      model: "compat:humain-ai/ALLaM-7B-Instruct-preview",
      provider: "compat",
      dataLocation: "self_hosted",
      creditMultiplier: 2,
    },
  ],
  defaultModel: "gpt-4o-mini",
});

/** The radio's accessible name, from its aria-labelledby ids. */
const labelOf = (radio: Element) =>
  (radio.getAttribute("aria-labelledby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent)
    .join(" ");

/** The radio's description, from its aria-describedby ids. */
const descriptionOf = (radio: Element) =>
  (radio.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent)
    .join(" ");

/** Issue #534: the picker names each model's provider. */
describe("ModelField", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("labels each model with its name and provider", () => {
    act(() =>
      root.render(
        <ModelField
          idPrefix="agent"
          catalog={catalog}
          hasError={false}
          liveModel="anthropic:claude-haiku-5-5"
          isPublished={false}
          value="anthropic:claude-haiku-5-5"
          onChange={() => undefined}
        />,
      ),
    );
    const radios = [...host.querySelectorAll("[role=radio]")];
    expect(radios.map(labelOf)).toEqual([
      "gpt-4o-mini agents.create.settings.model.provider.openai",
      "claude-haiku-5-5 agents.create.settings.model.provider.anthropic",
      "qwen3:4b agents.create.settings.model.provider.openai",
      "humain-ai/ALLaM-7B-Instruct-preview agents.create.settings.model.provider.compat",
    ]);
  });

  /** Issue #671: each model says where its provider processes chat data. */
  it("describes each model with its data location, when known", () => {
    act(() =>
      root.render(
        <ModelField
          idPrefix="agent"
          catalog={catalog}
          hasError={false}
          liveModel="gpt-4o-mini"
          isPublished={false}
          value="gpt-4o-mini"
          onChange={() => undefined}
        />,
      ),
    );
    const radios = [...host.querySelectorAll("[role=radio]")];
    expect(radios.map(descriptionOf)).toEqual([
      "agents.create.settings.model.dataLocation.us agents.create.settings.model.credits",
      "agents.create.settings.model.dataLocation.us agents.create.settings.model.credits",
      "agents.create.settings.model.credits",
      "agents.create.settings.model.locked agents.create.settings.model.dataLocation.self_hosted agents.create.settings.model.credits",
    ]);
  });

  /** Issue #136: one model on offer leaves nothing to compare. */
  it("shows the hint about larger models only when there is a choice", () => {
    const hint = "agents.create.settings.model.hint";
    const render = (shown: typeof catalog) =>
      act(() =>
        root.render(
          <ModelField
            idPrefix="agent"
            catalog={shown}
            hasError={false}
            liveModel="gpt-4o-mini"
            isPublished={false}
            value="gpt-4o-mini"
            onChange={() => undefined}
          />,
        ),
      );
    render(catalog);
    expect(host.textContent).toContain(hint);
    render({
      ...catalog,
      models: catalog.models.slice(0, 1),
      lockedModels: [],
    });
    expect(host.textContent).not.toContain(hint);
  });
});
