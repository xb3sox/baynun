// @vitest-environment jsdom
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AuthProvider } from "@workspace/auth";

import { LoginForm } from "./form";

import type { EmailSend } from "../../lib/use-email-send";
import type { LoginOption } from "./constants";

const cookie = vi.hoisted(() => ({ method: null as string | null }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("~/lib/auth/client", () => ({
  authClient: {
    isLastUsedLoginMethod: (method: string) => cookie.method === method,
  },
}));
vi.mock("./password", () => ({ PasswordLoginForm: () => "password form" }));
vi.mock("../email-form", () => ({ EmailForm: () => "email form" }));

const send: EmailSend = {
  send: () => {},
  isPending: false,
  problem: null,
  wait: { secondsFor: () => 0, start: () => {} },
};

const OPTIONS: LoginOption[] = [AuthProvider.PASSWORD, AuthProvider.MAGIC_LINK];

const selected = (host: HTMLElement) =>
  host.querySelector('[role="tab"][aria-selected="true"]')?.textContent;

describe("LoginForm", () => {
  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  });

  it("opens the last used method without a hydration mismatch", () => {
    // The server cannot read the browser's cookie.
    cookie.method = null;
    const host = document.createElement("div");
    document.body.append(host);
    host.innerHTML = renderToString(
      <LoginForm options={OPTIONS} link={send} code={send} />,
    );

    cookie.method = AuthProvider.MAGIC_LINK;
    const onRecoverableError = vi.fn<(error: unknown) => void>();
    const onError = vi.spyOn(console, "error").mockImplementation(() => {});
    act(() => {
      hydrateRoot(
        host,
        <LoginForm options={OPTIONS} link={send} code={send} />,
        {
          onRecoverableError,
        },
      );
    });

    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    expect(selected(host)).toBe("login.magicLink.labellastUsed");

    const [password] = host.querySelectorAll<HTMLElement>('[role="tab"]');
    act(() => password?.click());
    expect(selected(host)).toBe("password");
  });
});
