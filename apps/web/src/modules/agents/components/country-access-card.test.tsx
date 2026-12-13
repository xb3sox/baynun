// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CountryAccessCard } from "./country-access-card";

import type { Root } from "react-dom/client";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: vi.fn<() => void>() },
}));

const fetchMock = vi.fn<typeof fetch>();

/** Types like a user: React listens for the native input event. */
const type = (input: HTMLInputElement | null | undefined, value: string) => {
  if (!input) throw new Error("No input");
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

describe("country access card", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const render = async (saved: unknown) => {
    fetchMock.mockResolvedValue(
      Response.json({ agent: { countryAccess: saved } }),
    );
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <CountryAccessCard orgId="org-1" agentId="agent-1" canEdit />
        </QueryClientProvider>,
      ),
    );
    // The saved rule loads before the editor shows.
    await vi.waitFor(async () => {
      await act(async () => undefined);
      expect(host.querySelector('[role="radio"]')).not.toBeNull();
    });
  };

  const radio = (index: number) => {
    const found = host.querySelectorAll<HTMLElement>('[role="radio"]')[index];
    if (!found) throw new Error(`No radio ${index}`);
    return found;
  };

  const saveButton = () => {
    const found = [...host.querySelectorAll("button")].find((item) =>
      item.textContent?.includes("agents.countryAccess.save"),
    );
    if (!found) throw new Error("No save button");
    return found;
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
    await act(async () => type(host.querySelector("input[dir=ltr]"), "sa, eg"));
    expect(host.textContent).toContain("Saudi Arabia");
    await act(async () => saveButton().click());

    expect(patchBody()).toEqual({
      countryAccess: { mode: "block", countries: ["SA", "EG"] },
    });
  });

  it("needs a country before an allow list is saved", async () => {
    await render(null);
    await act(async () => radio(1).click());

    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "agents.countryAccess.empty",
    );
    expect(saveButton().disabled).toBe(true);
  });

  it("shows the saved rule", async () => {
    await render({ mode: "allow", countries: ["AE"] });

    expect(radio(1).getAttribute("aria-checked")).toBe("true");
    expect(host.querySelector<HTMLInputElement>("input[dir=ltr]")?.value).toBe(
      "AE",
    );
  });
});
