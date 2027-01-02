// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RegisterFlow } from "./register";

const { check, signUp, refresh } = vi.hoisted(() => ({
  check: vi.fn<() => Promise<Response>>(),
  signUp: vi.fn<(body: { email: string }) => Promise<unknown>>(),
  refresh: vi.fn<() => void>(),
}));

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ locale: "en" }),
}));
vi.mock("~/modules/common/turbo-link", () => ({ TurboLink: "a" }));
vi.mock("~/config/auth", () => ({
  authConfig: {
    providers: { password: true, emailOtp: true, anonymous: false, oAuth: [] },
  },
}));
vi.mock("~/lib/api/client", () => ({
  api: { auth: { "invitation-status": { $post: check } } },
}));
vi.mock("./lib/api", () => {
  const mutation = { mutationFn: () => Promise.resolve({}) };
  return {
    auth: {
      mutations: {
        signUp: { email: { mutationFn: signUp } },
        signIn: { emailOtp: mutation },
        email: { sendVerification: mutation },
        emailOtp: { sendVerificationOtp: mutation },
      },
    },
  };
});
vi.mock("./form/social-providers", () => ({ SocialProviders: () => null }));

const EMAIL = "sara@example.com";

const until = (expectation: () => void) =>
  act(async () => {
    await vi.waitFor(expectation);
  });

describe("RegisterFlow", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  const show = (isInvited: boolean) =>
    act(() =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <RegisterFlow
            email={EMAIL}
            inviteToken="signed"
            isInvited={isInvited}
            isInviteOnly
            socialProviders={[]}
          />
        </QueryClientProvider>,
      ),
    );
  const emailField = () =>
    host.querySelector<HTMLInputElement>("input[type=email]");
  const submit = async () => {
    const password = host.querySelector<HTMLInputElement>("#register-password");
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(password, "TestPassword123!");
      password?.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    act(() =>
      host
        .querySelector<HTMLButtonElement>("#register-form [type=submit]")
        ?.click(),
    );
  };

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    vi.clearAllMocks();
    check.mockResolvedValue(Response.json({ status: "open" }));
    signUp.mockResolvedValue({});
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("keeps the invited email as it is, in both ways to sign up", async () => {
    show(true);
    expect(emailField()?.readOnly).toBe(true);
    expect(host.textContent).toContain("register.invitedEmail");

    const other = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "register.useCode",
    );
    act(() => other?.click());
    expect(host.querySelector("#register-password")).toBeNull();
    expect(emailField()?.readOnly).toBe(true);
  });

  it("says the link was sent once it really was", async () => {
    show(true);
    await submit();
    await until(() =>
      expect(host.textContent).toContain("register.success.title"),
    );
    expect(signUp.mock.calls[0]?.[0]).toMatchObject({ email: EMAIL });
    expect(host.textContent).not.toContain("inbox.changeEmail");
  });

  it("sends nothing when the invitation ended in the meantime", async () => {
    check.mockResolvedValue(Response.json({ status: "canceled" }));
    show(true);
    await submit();
    await until(() => expect(refresh).toHaveBeenCalledOnce());
    expect(signUp).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("success.title");
  });

  it("still signs up when the check fails", async () => {
    check.mockRejectedValue(new Error("offline"));
    show(true);
    await submit();
    await until(() => expect(signUp).toHaveBeenCalledOnce());
  });

  it("never says a link was sent without a signed invitation", async () => {
    show(false);
    expect(emailField()?.readOnly).toBe(false);
    await submit();
    await until(() =>
      expect(host.textContent).toContain("register.inviteOnly.sent.title"),
    );
    expect(check).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("register.success.title");
    expect(host.textContent).not.toContain("inbox.sentTo");
  });
});
