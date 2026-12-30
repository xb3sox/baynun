// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { SegmentLoading } from "./segment-loading";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("~/lib/i18n", () => ({
  getTranslation: async () => ({ t: (key: string) => key }),
}));
vi.mock("~/modules/common/layout/dashboard/settings-tabs", () => ({
  SettingsTabsSlot: () => null,
}));

type Shape = Parameters<typeof SegmentLoading>[0]["shape"];

const SHAPES: Shape[] = [
  "home",
  "analytics",
  "teamPerformance",
  "list",
  "leads",
  "appointments",
  "agents",
  "record",
  "form",
  "inbox",
  "settings",
  "settingsSection",
];

const render = async (shape: Shape) => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(await SegmentLoading({ shape }));
  return host;
};

describe("SegmentLoading", () => {
  it.each(SHAPES)("%s says once that it is loading", async (shape) => {
    const host = await render(shape);
    expect(host.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(host.querySelector(".sr-only")?.textContent).toBe("loading");
  });

  // A heading, list or button here would be read out as real content.
  it.each(SHAPES)("%s hides its shapes from screen readers", async (shape) => {
    const host = await render(shape);
    host.querySelectorAll('[aria-hidden="true"]').forEach((el) => el.remove());
    expect(
      host.querySelectorAll("h1, h2, h3, ul, li, a, button, [role=list]"),
    ).toHaveLength(0);
  });

  it("the inbox drops the page's padding, like the inbox itself", async () => {
    const host = await render("inbox");
    expect(host.querySelector("[data-inbox-root]")).not.toBeNull();
    // The end-to-end tests find the open conversation by these.
    expect(
      host.querySelector("[data-inbox-root] :is(section, header)"),
    ).toBeNull();
  });
});
