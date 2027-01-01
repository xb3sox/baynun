import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AnalyticsPageError } from "./analytics-page-error";

const here = vi.hoisted(() => ({ path: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn<() => void>() }),
  useParams: () => ({ locale: "ar", organization: "acme" }),
  usePathname: () => here.path,
}));
vi.mock("@workspace/monitoring-web", () => ({
  captureException: vi.fn<() => void>(),
}));
vi.mock("@workspace/i18n", async (original) => ({
  ...(await original<object>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: {} }),
  Trans: ({
    i18nKey,
    components,
  }: {
    i18nKey: string;
    components: { support: React.ReactNode };
  }) => (
    <>
      {i18nKey}
      {components.support}
    </>
  ),
}));

const render = () =>
  renderToStaticMarkup(
    <AnalyticsPageError error={new Error("chunk")} retry={() => undefined} />,
  );

describe("an Analytics page that broke", () => {
  beforeEach(() => {
    here.path = "/ar/dashboard/acme/analytics";
  });

  it("keeps the title and both tabs, and says what did not load", () => {
    const html = render();
    expect(html).toMatch(/<h1[^>]*>analytics\.heading<\/h1>/);
    expect(html).toMatch(
      /<a(?=[^>]*aria-current="page")(?=[^>]*data-testid="analytics-tab-overview")/,
    );
    expect(html).toContain('href="/ar/dashboard/acme/analytics/team"');
    expect(html).toContain("analytics.error.title");
    expect(html.split("analytics.error.retry")).toHaveLength(2);
  });

  it("knows it stands on Team performance", () => {
    here.path = "/ar/dashboard/acme/analytics/team";
    const html = render();
    expect(html).toMatch(
      /<a(?=[^>]*aria-current="page")(?=[^>]*data-testid="analytics-tab-team")/,
    );
    expect(html).toContain("analytics.team.error.title");
  });

  it("links to support", () => {
    expect(render()).toContain('href="/ar/contact"');
  });
});
