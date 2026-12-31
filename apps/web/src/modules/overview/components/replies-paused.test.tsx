import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { RepliesPaused } from "./replies-paused";

import type { T } from "./overview-parts";
import type { ReactNode } from "react";

vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ href, children }: { href: string; children?: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

/** The real English text, so the test reads what the owner reads. */
const en: unknown = JSON.parse(
  readFileSync(
    new URL(
      "../../../../../../packages/i18n/src/translations/en/dashboard.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const t = ((key: string, values: Record<string, string> = {}) => {
  const text = key
    .split(".")
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown>)[part],
      en,
    );
  return Object.entries(values).reduce(
    (result, [name, value]) => result.replaceAll(`{{${name}}}`, value),
    String(text),
  );
}) as unknown as T;

const render = (paused: "all" | "new" | null) =>
  renderToStaticMarkup(
    <RepliesPaused
      t={t}
      locale="en"
      quota={{ paused, resetsAt: "2027-01-01T00:00:00.000Z" }}
      billingHref="/dashboard/shop/settings/billing"
    />,
  );

describe("RepliesPaused (#1129)", () => {
  it("shows nothing below or close to a limit", () => {
    expect(render(null)).toBe("");
  });

  it("says every reply is paused, why, until when, and links to Billing", () => {
    const html = render("all");
    expect(html).toContain("Automatic replies are paused");
    expect(html).toContain("AI credits");
    expect(html).toContain("1 Jan 2027");
    expect(html).toContain('href="/dashboard/shop/settings/billing"');
  });

  it("says only new conversations wait at the conversation limit", () => {
    const html = render("new");
    expect(html).toContain("Automatic replies are paused in new conversations");
    expect(html).toContain("conversation limit");
    expect(html).toContain('href="/dashboard/shop/settings/billing"');
  });
});
