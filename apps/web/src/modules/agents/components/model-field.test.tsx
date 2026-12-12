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
    { model: "gpt-4o-mini", provider: "openai", creditMultiplier: 1 },
    {
      model: "anthropic:claude-haiku-5-5",
      provider: "anthropic",
      creditMultiplier: 8,
    },
  ],
  lockedModels: [
    {
      model: "compat:humain-ai/ALLaM-7B-Instruct-preview",
      provider: "compat",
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
      "humain-ai/ALLaM-7B-Instruct-preview agents.create.settings.model.provider.compat",
    ]);
  });
});
