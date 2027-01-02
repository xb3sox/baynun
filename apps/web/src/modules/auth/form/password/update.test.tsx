// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { initializeServerI18n } from "@workspace/i18n/server";

import { UpdatePasswordForm } from "./update";

const { current, reset } = vi.hoisted(() => ({
  current: { t: (key: string) => key },
  reset: vi.fn<() => Promise<unknown>>(),
}));

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: current.t }),
}));
vi.mock("~/modules/common/hooks/use-locale-router", () => ({
  useLocaleRouter: () => ({ replace: () => undefined }),
}));
vi.mock("~/modules/common/turbo-link", () => ({ TurboLink: "a" }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../lib/api", () => ({
  auth: { mutations: { password: { reset: { mutationFn: reset } } } },
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/** Issue #1130: the words of sign-up, never the validator's own. */
it.each([
  ["en", "Use at least 8 characters."],
  ["ar", "استخدم 8 أحرف على الأقل."],
])(
  "explains a short new password in plain words (%s)",
  async (locale, text) => {
    const i18n = await initializeServerI18n({
      locale,
      defaultLocale: "ar",
      ns: ["auth", "common"],
    });
    const t = i18n.getFixedT(locale, ["auth", "common"]);
    current.t = (key) => t(key as never);
    act(() =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <UpdatePasswordForm token="token" />
        </QueryClientProvider>,
      ),
    );
    const input = host.querySelector<HTMLInputElement>("input");
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, "short");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => host.querySelector<HTMLButtonElement>("[type=submit]")?.click());
    // The check is async: let it land before React shows the result.
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    expect(
      host.querySelector("#update-password-password-error")?.textContent,
    ).toBe(text);
    expect(reset).not.toHaveBeenCalled();
  },
);
