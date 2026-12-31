// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { toAppearanceDraft } from "./appearance";
import { AppearanceEditor } from "./appearance-editor";

import type { Root } from "react-dom/client";
import type { useUnsavedSection } from "~/modules/common/forms/unsaved";

const { section, patch } = vi.hoisted(() => ({
  section: { current: null as unknown },
  patch: vi.fn<(request: unknown) => Promise<Response>>(),
}));

vi.mock("~/lib/api/client", () => ({
  api: {
    organizations: { ":id": { agents: { ":agentId": { $patch: patch } } } },
  },
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "ar" } }),
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: vi.fn<() => void>() },
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({ activeOrganization: { slug: "org" } }),
}));
// What the page's one Save bar gets from this form.
vi.mock("~/modules/common/forms/unsaved", () => ({
  useUnsavedSection: (_id: string, value: unknown) => {
    section.current = value;
  },
}));

const form = () => section.current as Parameters<typeof useUnsavedSection>[1];

describe("the corner of the chat button", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    patch.mockReset();
    patch.mockImplementation(async () => Response.json({}));
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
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
  });

  const render = (canHideBadge = true) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <AppearanceEditor
            orgId="org-1"
            agentId="agent-1"
            agentName="Bot"
            questions={[]}
            canEdit
            isAdmin
            onInvalid={() => undefined}
            saved={{
              draft: toAppearanceDraft({ position: "bottom-right" }),
              hasOwnColor: false,
            }}
            canHideBadge={canHideBadge}
            isPlanKnown
          />
        </QueryClientProvider>,
      ),
    );

  const radio = (key: string) => {
    const found = [
      ...host.querySelectorAll<HTMLElement>('[role="radio"]'),
    ].find((item) => item.textContent === `agents.appearance.${key}`);
    if (!found) throw new Error(`No choice ${key}`);
    return found;
  };
  const isChosen = (key: string) =>
    radio(key).getAttribute("aria-checked") === "true";
  /** The side of the screen the button is on in the picture. */
  const side = () => {
    const picture = host.querySelector<HTMLElement>(
      '[data-testid="widget-preview"]',
    );
    const isStart = picture?.className.includes("items-start");
    return (picture?.dir === "rtl") === isStart ? "right" : "left";
  };

  it("is named as the page in the picture shows it, on both pages", async () => {
    await render();
    // Saved "bottom-right" is the corner of an English page.
    expect(isChosen("positions.bottom-left")).toBe(true);
    expect(side()).toBe("left");
    await act(async () => radio("previewPage.en").click());
    expect(isChosen("positions.bottom-right")).toBe(true);
    expect(side()).toBe("right");
    // Looking at the other page changes nothing.
    expect(form().isDirty).toBe(false);
  });

  it("goes where it is told on the Arabic page, and saves the English corner", async () => {
    await render();
    await act(async () => radio("positions.bottom-right").click());
    expect(isChosen("positions.bottom-right")).toBe(true);
    expect(side()).toBe("right");
    expect(form().isDirty).toBe(true);
    await act(async () => {
      await form().save();
    });
    expect(patch).toHaveBeenCalledWith(
      expect.objectContaining({
        json: { branding: { position: "bottom-left" } },
      }),
    );
  });

  it("shows no switch for a badge the plan keeps on", async () => {
    await render(false);
    expect(host.querySelector('[role="switch"]')).toBeNull();
    expect(host.textContent).toContain("agents.appearance.badgeAlways");
    await render(true);
    expect(host.querySelector('[role="switch"]')).not.toBeNull();
  });
});
