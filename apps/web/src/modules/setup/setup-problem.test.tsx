import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "../agents/lib/api-error";
import { SetupProblem } from "./setup-problem";

import type { ReactNode } from "react";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en", exists: () => false },
  }),
}));
vi.mock("../agents/hooks/use-api-error-text", () => ({
  useApiErrorText: () => (error: Error) => `agents: ${error.message}`,
}));
vi.mock("~/modules/auth/lib/form-problem", () => ({
  useFormProblem: (error: Error | null) =>
    error && { message: `auth: ${error.message}` },
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ href, children }: { href: string; children?: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const show = (error: unknown, plansHref?: string) =>
  renderToStaticMarkup(<SetupProblem error={error} plansHref={plansHref} />);
const coded = (code: string) => Object.assign(new Error("why"), { code });

describe("SetupProblem", () => {
  it("says nothing without a problem", () => {
    expect(show(null)).toBe("");
  });

  it("never shows the text of a crash", () => {
    const html = show(new Error("relation does not exist"));
    expect(html).toContain("error.general");
    expect(html).not.toContain("relation");
  });

  it("explains a refusal in the words of whoever refused", () => {
    expect(show(coded("SOME_CODE"))).toContain("auth: why");
    expect(show(new TypeError("offline"))).toContain("agents: offline");
  });

  it("offers the way out that fits, and plans only to who can change them", () => {
    const full = new ApiError(403, "billing.agent_quota_exceeded", "full");
    expect(show(full, "/billing")).toContain("setup.error.plans");
    expect(show(full)).not.toContain("setup.error.plans");
    expect(show(coded("organization:error.agreementChanged"))).toContain(
      "setup.error.reload",
    );
  });
});
