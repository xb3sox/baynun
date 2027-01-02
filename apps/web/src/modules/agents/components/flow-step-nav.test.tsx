// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { FlowStepNav } from "./flow-step-nav";

import type { FlowStep } from "../lib/create-flow";

const steps: { id: FlowStep; label: string }[] = [
  { id: "knowledge", label: "Your business" },
  { id: "preview", label: "Try it" },
  { id: "live", label: "Go live" },
];

const render = (props: {
  busy?: boolean;
  hasAgent?: boolean;
  current?: FlowStep;
}) => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    <FlowStepNav
      label="Setup steps"
      steps={steps}
      current={props.current ?? "preview"}
      hasAgent={props.hasAgent ?? true}
      busy={props.busy ?? false}
      goToLabel={(index) => `Go to step ${index}:`}
      numberLabel={(index) => `Step ${index}:`}
      progressLabel={(index, label) => `Step ${index} of 3: ${label}`}
      onGoTo={() => undefined}
    />,
  );
  return host;
};

const buttonsOf = (host: HTMLElement) => [...host.querySelectorAll("button")];

describe("FlowStepNav", () => {
  it("links every other step once there is an agent", () => {
    const buttons = buttonsOf(render({}));
    // A finished step shows a check mark in place of its number.
    expect(buttons.map((b) => b.textContent)).toEqual([
      "Go to step 1:Your business",
      "Go to step 3:3Go live",
    ]);
    expect(buttons.every((b) => !b.disabled)).toBe(true);
  });

  it("disables every step link while the current step is busy", () => {
    const buttons = buttonsOf(render({ busy: true }));
    expect(buttons).toHaveLength(2);
    expect(buttons.every((b) => b.disabled)).toBe(true);
  });

  it("links nothing before an agent exists", () => {
    expect(
      buttonsOf(render({ hasAgent: false, current: "knowledge" })),
    ).toEqual([]);
  });

  it("marks the current step, and says it in one line on phones", () => {
    const host = render({ current: "live" });
    const current = [...host.querySelectorAll('[aria-current="step"]')];
    expect(current.map((item) => item.textContent)).toEqual([
      "Step 3:3Go live",
    ]);
    expect(host.querySelector("p")?.textContent).toBe("Step 3 of 3: Go live");
  });
});
