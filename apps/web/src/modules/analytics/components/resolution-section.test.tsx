import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { ResolutionSection } from "./resolution-section";

import type { ResolutionReport } from "./resolution-section";
import type { T } from "~/modules/overview/components/overview-parts";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn<(href: string) => void>() }),
  useParams: () => ({ locale: "ar" }),
}));
vi.mock("@workspace/i18n", () => ({
  localizeHref: (href: string) => href,
}));
// The filter's options live in a Select popup that static markup does not
// render, so list them as plain options to check what the section offers.
vi.mock("./agent-filter", () => ({
  AgentFilter: ({
    testId,
    options,
  }: {
    testId: string;
    options: readonly { value: string; label: string; href: string }[];
  }) => (
    <select data-testid={testId}>
      {options.map((option) => (
        <option key={option.value} value={option.href}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

/** Keys and values, so the markup shows what was asked for. */
const t = ((key: string, values?: Record<string, unknown>) =>
  values ? `${key} ${JSON.stringify(values)}` : key) as unknown as T;

const report = (
  overrides: Partial<ResolutionReport["totals"]> = {},
  filter: ResolutionReport["filter"] = { agentId: null, channel: null },
): ResolutionReport => ({
  period: {
    days: 7,
    from: "2026-12-03T00:00:00.000Z",
    until: "2026-12-10T00:00:00.000Z",
    timeZone: "UTC",
  },
  filter,
  agents: [
    { id: "a1", name: "Store" },
    { id: "a2", name: "متجر" },
  ],
  totals: {
    analyzed: 15,
    finished: 14,
    pending: 2,
    aiResolved: 3,
    rate: 0.25,
    outcomes: {
      resolved: 6,
      lead: 1,
      booked: 1,
      escalated: 1,
      unresolved: 3,
      ongoing: 1,
    },
    excluded: { humanTookPart: 1, unhappy: 2, cameBack: 0 },
    ...overrides,
  },
  byChannel: [
    {
      channel: "widget",
      analyzed: 12,
      finished: 11,
      pending: 0,
      aiResolved: 2,
      rate: 2 / 11,
    },
    {
      channel: "whatsapp",
      analyzed: 1,
      finished: 1,
      pending: 0,
      aiResolved: 1,
      rate: 1,
    },
  ],
  byAgent: [
    {
      agentId: "a1",
      name: "Store",
      analyzed: 12,
      finished: 11,
      pending: 0,
      aiResolved: 2,
      rate: 2 / 11,
    },
    {
      agentId: "a2",
      name: "متجر",
      analyzed: 1,
      finished: 1,
      pending: 0,
      aiResolved: 1,
      rate: 1,
    },
  ],
});

const render = (data: ResolutionReport, locale = "en") =>
  renderToStaticMarkup(
    <ResolutionSection
      t={t}
      report={data}
      locale={locale}
      channelHref={(channel) =>
        `/analytics?period=7${channel ? `&channel=${channel}` : ""}`
      }
    />,
  );

describe("ResolutionSection (issue #607)", () => {
  it("shows the strict rate, the outcomes, the exclusions and the rate by agent", () => {
    const html = render(report());
    expect(html).toMatch(/data-testid="analytics-resolution-rate">25\D*%/);
    expect(html).toContain("analytics.resolution.rateNote");
    expect(html).toContain(
      "{&quot;resolved&quot;:&quot;3&quot;,&quot;settled&quot;:&quot;12&quot;}",
    );
    // Finished in the last 7 days: not counted yet, said so.
    expect(html).toContain(
      "analytics.resolution.pending {&quot;n&quot;:&quot;2&quot;}",
    );
    for (const outcome of [
      "resolved",
      "lead",
      "booked",
      "escalated",
      "unresolved",
      "ongoing",
    ]) {
      expect(html).toContain(`analytics.resolution.outcomes.${outcome}`);
    }
    expect(html).toContain("analytics.resolution.excluded.humanTookPart");
    expect(html).toContain("analytics.resolution.excluded.unhappy");
    // Only reasons that excluded something are listed.
    expect(html).not.toContain("analytics.resolution.excluded.cameBack");
    expect(html).toContain("analytics.resolution.byAgent");
    expect(html).toContain("<bdi>متجر</bdi>");
  });

  it("offers every channel but the playground as a URL filter", () => {
    const html = render(report());
    expect(html).toContain('data-testid="analytics-channel-filter"');
    expect(html).toContain('value="/analytics?period=7&amp;channel=whatsapp"');
    expect(html).toContain('value="/analytics?period=7"');
    expect(html).not.toContain("channel=playground");
  });

  it("shows the rate by channel once a channel is picked", () => {
    const html = render(report({}, { agentId: null, channel: "whatsapp" }));
    expect(html).toContain("analytics.resolution.byChannel");
    expect(html).toContain("inbox.channels.whatsapp");
  });

  it("explains an empty period instead of a 0% rate", () => {
    const html = render(
      report({
        analyzed: 0,
        finished: 0,
        pending: 0,
        aiResolved: 0,
        rate: null,
      }),
    );
    expect(html).toContain("analytics.resolution.empty");
    expect(html).not.toContain("analytics-resolution-rate");
  });

  it("keeps Latin digits in Arabic, as the rest of the product", () => {
    expect(render(report(), "ar")).toMatch(
      /analytics-resolution-rate">[^<]*25[^<]*%/,
    );
  });
});
