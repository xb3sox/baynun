// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PasswordLoginForm } from "./password";

const signIn = vi.hoisted(() => vi.fn<(input: unknown) => Promise<unknown>>());

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "ar" },
  }),
  localizeHref: (href: string, locale: string) => `/${locale}${href}`,
}));
vi.mock("@workspace/shared/logger", () => ({
  logger: { error: vi.fn<() => void>() },
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("~/modules/common/turbo-link", () => ({ TurboLink: "a" }));
vi.mock("../../lib/api", () => ({
  auth: { mutations: { signIn: { email: { mutationFn: signIn } } } },
}));

const ERROR = "password-login-password-error";

describe("PasswordLoginForm", () => {
  let host: HTMLElement;
  let root: ReturnType<typeof createRoot>;

  const field = (id: string) =>
    host.querySelector<HTMLInputElement>(`#password-login-${id}`)!;
  const type = (id: string, value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(field(id), value);
      field(id).dispatchEvent(new Event("input", { bubbles: true }));
    });
  const submit = () =>
    act(async () => {
      host.querySelector("form")!.requestSubmit();
      await vi.waitFor(() => expect(signIn).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  const alerts = () =>
    [...host.querySelectorAll("[role=alert]")].map((el) => el.textContent);
  const invalid = () =>
    ["email", "password"].map((id) => field(id).getAttribute("aria-invalid"));

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    signIn.mockReset();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <PasswordLoginForm />
        </QueryClientProvider>,
      ),
    );
    type("email", "sara@example.com");
    type("password", "not-the-password");
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("goes on in the language of the page", async () => {
    signIn.mockResolvedValue({});
    await submit();

    expect(signIn.mock.calls[0]?.[0]).toMatchObject({
      callbackURL: "/ar/setup",
    });
  });

  it("says a wrong password once, under it, and marks both fields", async () => {
    signIn.mockRejectedValue({
      status: 401,
      error: { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid" },
    });
    await submit();

    expect(alerts()).toEqual(["auth:error.credentials.wrong"]);
    const message = host.querySelector(`#${ERROR}`);
    expect(message?.textContent).toBe("auth:error.credentials.wrong");
    // The same field group as the password, right after it.
    expect(message?.parentElement?.contains(field("password"))).toBe(true);
    expect(invalid()).toEqual(["true", "true"]);
    expect(field("email").getAttribute("aria-describedby")).toBe(ERROR);
    expect(field("password").getAttribute("aria-describedby")).toBe(ERROR);
  });

  it.each(["email", "password"])(
    "takes it back as soon as the %s changes",
    async (id) => {
      signIn.mockRejectedValue({
        status: 401,
        error: { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid" },
      });
      await submit();
      type(id, id === "email" ? "sara@example.org" : "another-password");
      expect(alerts()).toEqual([]);
      expect(invalid()).toEqual(["false", "false"]);
      expect(field("email").getAttribute("aria-describedby")).toBeNull();
    },
  );

  it("blames neither field when the request itself failed", async () => {
    signIn.mockRejectedValue(new TypeError("Failed to fetch"));
    await submit();
    expect(alerts()).toEqual(["error.general"]);
    expect(invalid()).toEqual(["false", "false"]);
    expect(host.querySelector(`#${ERROR}`)).toBeNull();
  });
});
