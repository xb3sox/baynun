import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { GuestNotice, VerifyNotice } from "./account-needed";

import type { ReactNode } from "react";

const verification = vi.hoisted(() => ({
  current: { isPending: false, problem: null as { message: string } | null },
  send: vi.fn<(email: string) => void>(),
}));

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("~/modules/auth/lib/api", () => ({
  auth: { mutations: { email: { sendVerification: {} } } },
}));
vi.mock("~/modules/auth/lib/use-email-send", () => ({
  useEmailSend: () => ({ ...verification.current, send: verification.send }),
}));
vi.mock("~/modules/auth/form/check-inbox", () => ({ CheckInbox: () => null }));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ href, children }: { href: string; children?: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const verify = () =>
  renderToStaticMarkup(<VerifyNotice email="sara@rosecorner.sa" />);

describe("an account that cannot own a workspace yet", () => {
  beforeEach(() => {
    verification.current = { isPending: false, problem: null };
  });

  it("sends a guest to sign up, and back to the set-up after it", () => {
    const html = renderToStaticMarkup(<GuestNotice />);
    expect(html).toContain("setup.guest.title");
    expect(html).toContain("/auth/register?redirectTo=%2Fsetup");
  });

  it("names the address to confirm, and sends no email by itself", () => {
    const html = verify();
    expect(html).toContain("sara@rosecorner.sa");
    expect(html).toContain("setup.verify.send");
    expect(verification.send).not.toHaveBeenCalled();
  });

  it("says why the email was not sent, and lets the person try again", () => {
    verification.current = { isPending: false, problem: { message: "slow" } };
    expect(verify()).toContain("slow");
    expect(verify()).not.toContain("disabled=");
  });
});
