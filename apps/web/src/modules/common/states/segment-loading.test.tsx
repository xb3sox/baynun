// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { SegmentLoading } from "./segment-loading";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const path = vi.hoisted(() => ({ current: "" }));
vi.mock("next/navigation", () => ({ usePathname: () => path.current }));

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
  "settingsPage",
  "agent",
  "workspaces",
  "page",
];

const render = (shape: Shape) => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<SegmentLoading shape={shape} />);
  return host;
};

beforeEach(() => {
  path.current = "";
});

describe("SegmentLoading", () => {
  it.each(SHAPES)("%s says once that it is loading", (shape) => {
    const host = render(shape);
    expect(host.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(host.querySelector(".sr-only")?.textContent).toBe("loading");
  });

  // A heading, list or button here would be read out as real content.
  it.each(SHAPES)("%s hides its shapes from screen readers", (shape) => {
    const host = render(shape);
    host.querySelectorAll('[aria-hidden="true"]').forEach((el) => el.remove());
    expect(
      host.querySelectorAll("h1, h2, h3, ul, li, a, button, [role=list]"),
    ).toHaveLength(0);
  });

  it("the inbox drops the page's padding, like the inbox itself", () => {
    const host = render("inbox");
    expect(host.querySelector("[data-inbox-root]")).not.toBeNull();
    // The end-to-end tests find the open conversation by these.
    expect(
      host.querySelector("[data-inbox-root] :is(section, header)"),
    ).toBeNull();
  });

  // Next.js shows a parent's loading state on the way into a page below it.
  it("a parent draws the page the address names", () => {
    path.current = "/en/dashboard/acme/inbox";
    for (const shape of ["home", "page"] as const) {
      expect(render(shape).querySelector("[data-inbox-root]")).not.toBeNull();
    }
    path.current = "/en/dashboard/acme/agents/a_1";
    expect(render("agents").innerHTML).toBe(render("agent").innerHTML);
  });

  it("a page of its own keeps its own shape", () => {
    path.current = "/en/dashboard/acme/inbox";
    expect(render("leads").querySelector("[data-inbox-root]")).toBeNull();
  });
});
