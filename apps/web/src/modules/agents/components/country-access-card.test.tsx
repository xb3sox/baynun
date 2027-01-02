// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UnsavedChanges } from "~/modules/common/forms/unsaved";

import { CountryAccessCard } from "./country-access-card";

import type { Root } from "react-dom/client";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) =>
      values?.country ? `${key}(${values.country})` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: vi.fn<() => void>() },
}));

vi.mock("~/modules/common/forms/leave-guard", () => ({
  LeaveGuard: () => null,
}));

const fetchMock = vi.fn<typeof fetch>();
const onInvalid = vi.fn<() => void>();

const button = (name: string) => {
  const found = [...document.querySelectorAll("button")].find(
    (item) =>
      item.textContent?.includes(name) ||
      item.getAttribute("aria-label")?.includes(name),
  );
  if (!found) throw new Error(`No button ${name}`);
  return found;
};

const options = () => [
  ...document.querySelectorAll<HTMLElement>('[role="option"]'),
];

describe("country access card", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    fetchMock.mockReset();
    onInvalid.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    // jsdom has none; the list of countries asks for it.
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    Element.prototype.scrollIntoView = () => undefined;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const render = async (saved: unknown, canEdit = true) => {
    fetchMock.mockResolvedValue(
      Response.json({ agent: { countryAccess: saved } }),
    );
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <UnsavedChanges>
            <CountryAccessCard
              orgId="org-1"
              agentId="agent-1"
              canEdit={canEdit}
              onInvalid={onInvalid}
            />
          </UnsavedChanges>
        </QueryClientProvider>,
      ),
    );
    // The saved rule loads before the editor shows.
    await vi.waitFor(async () => {
      await act(async () => undefined);
      expect(
        host.querySelector('[role="radio"]') !== null ||
          host.textContent?.includes("agents.countryAccess.modes."),
      ).toBe(true);
    });
  };

  const radio = (index: number) => {
    const found = host.querySelectorAll<HTMLElement>('[role="radio"]')[index];
    if (!found) throw new Error(`No radio ${index}`);
    return found;
  };

  const save = () => act(async () => button("ui.saveChanges").click());

  /** Opens the list once and picks each country from it. */
  const pick = async (...names: string[]) => {
    await act(async () => button("agents.countryAccess.add").click());
    for (const name of names) {
      const option = options().find(({ textContent }) => textContent === name);
      if (!option) throw new Error(`No country ${name}`);
      await act(async () => option.click());
    }
  };

  const patchBody = (): unknown => {
    const init = fetchMock.mock.calls.find(
      ([, options]) => options?.method === "PATCH",
    )?.[1];
    return typeof init?.body === "string" ? JSON.parse(init.body) : null;
  };

  it("saves a block list as upper-case codes", async () => {
    await render(null);
    await act(async () => radio(2).click());
    await pick("Saudi Arabia", "Egypt");
    // Named above the list, and no longer in it.
    expect(host.textContent).toContain("Saudi Arabia");
    expect(options().map(({ textContent }) => textContent)).not.toContain(
      "Egypt",
    );
    await save();

    expect(patchBody()).toEqual({
      countryAccess: { mode: "block", countries: ["SA", "EG"] },
    });
  });

  it("needs a country before an allow list is saved", async () => {
    await render(null);
    await act(async () => radio(1).click());
    await save();

    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "agents.countryAccess.empty",
    );
    expect(onInvalid).toHaveBeenCalledOnce();
    expect(patchBody()).toBeNull();
  });

  it("shows the saved rule, and takes a country out of it", async () => {
    await render({ mode: "allow", countries: ["AE", "SA"] });

    expect(radio(1).getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).toContain("United Arab Emirates");
    await act(async () =>
      button("agents.countryAccess.remove(United Arab Emirates)").click(),
    );
    await save();
    expect(patchBody()).toEqual({
      countryAccess: { mode: "allow", countries: ["SA"] },
    });
  });

  it("forgets the list once everyone can chat", async () => {
    await render({ mode: "block", countries: ["AE"] });
    await act(async () => radio(0).click());
    await save();
    expect(patchBody()).toEqual({
      countryAccess: { mode: "off", countries: [] },
    });
  });

  it("shows a member the rule in words, with nothing to change", async () => {
    await render({ mode: "block", countries: ["AE"] }, false);
    expect(host.textContent).toContain("agents.countryAccess.modes.block");
    expect(host.textContent).toContain("United Arab Emirates");
    expect(host.querySelector('[role="radio"]')).toBeNull();
  });
});
