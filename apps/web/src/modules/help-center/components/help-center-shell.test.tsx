import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

vi.mock("~/lib/i18n", () => ({
  getLocale: async () => "en",
  getTranslation: async () => ({
    t: (key: string, values?: { name: string }) =>
      values ? `${values.name} Help Center` : key,
  }),
}));

vi.mock("~/modules/common/skip-link", () => ({ SkipLink: () => null }));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
}));

import { HelpCenterShell } from "./help-center-shell";

// An Arabic business name would otherwise turn the English title around it
// right-to-left.
it("keeps the business name's direction apart from the title's", async () => {
  const html = renderToStaticMarkup(
    await HelpCenterShell({
      workspace: { name: "متجر", slug: "shop" },
      children: null,
    }),
  );
  expect(html).toContain("<span>\u2068متجر\u2069 Help Center</span>");
});
