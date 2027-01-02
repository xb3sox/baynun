import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { AnalyticsSections } from "./analytics-body";
import { NoAgent, NoConversations } from "./analytics-empty";
import { PeriodLinks } from "./analytics-frame";
import { PerformanceTable } from "./performance-table";

import type { ResolutionReport } from "./resolution-section";
import type { pathsConfig } from "~/config/paths";
import type { Overview, T } from "~/modules/overview/components/overview-parts";

vi.mock("next/navigation", () => ({
  redirect: vi.fn<(href: string) => void>(),
  useRouter: () => ({ refresh: vi.fn<() => void>() }),
  useParams: () => ({ locale: "en" }),
}));
vi.mock("~/lib/api/server", () => ({ api: {} }));
vi.mock("~/lib/i18n", () => ({}));
vi.mock("./agent-filter", () => ({
  AgentFilter: ({ testId }: { testId: string }) => <div data-testid={testId} />,
}));
vi.mock("./analytics-error", () => ({
  AnalyticsError: ({ title }: { title: string }) => (
    <div role="alert">{title}</div>
  ),
}));
vi.mock("./trend-chart", () => ({ TrendChart: () => <figure /> }));

/** Keys and values, so the markup shows what was asked for. */
const t = ((key: string, values?: Record<string, unknown>) =>
  values ? `${key}(${Object.values(values).join(",")})` : key) as unknown as T;

const paths = {
  agents: { unanswered: (id: string) => `/agents/${id}/unanswered` },
  inbox: { conversation: (id: string) => `/inbox/${id}` },
} as unknown as ReturnType<typeof pathsConfig.dashboard.organization>;

const noInsights = {
  sentiment: { analyzed: 0, positive: 0, neutral: 0, negative: 0 },
  topics: [],
  followUp: { count: 0, items: [] },
};
const someInsights = {
  sentiment: { analyzed: 4, positive: 2, neutral: 1, negative: 1 },
  topics: [{ topic: "التوصيل", conversations: 1 }],
  followUp: {
    count: 3,
    items: [
      {
        id: "c1",
        contactName: "سارة",
        title: null,
        topic: null,
        sentiment: "negative",
      },
    ],
  },
};
const none = { met: 0, missed: 0 };

const overview = (overrides: Record<string, unknown> = {}) =>
  ({
    totals: {
      conversations: 2,
      handedOff: 0,
      unanswered: 0,
      aiReplies: 0,
      aiModelReplies: 0,
      aiCredits: 0,
      aiCostUsd: 0,
    },
    previousTotals: {
      conversations: 1,
      handedOff: 0,
      unanswered: 0,
      aiReplies: 0,
      aiModelReplies: 0,
    },
    csat: { up: 0, down: 0 },
    series: [{ date: "2026-12-31", conversations: 2, handedOff: 0 }],
    channels: [
      { channel: "widget", conversations: 1 },
      { channel: "whatsapp", conversations: 1 },
    ],
    sla: { firstResponse: none, nextResponse: none, resolution: none },
    insights: noInsights,
    ...overrides,
  }) as unknown as Overview;

const resolution = (analyzed: number, channel: string | null = null) =>
  ({
    filter: { agentId: null, channel },
    totals: {
      analyzed,
      finished: analyzed,
      pending: 0,
      aiResolved: analyzed,
      outcomes: {
        resolved: analyzed,
        lead: 0,
        booked: 0,
        escalated: 0,
        unresolved: 0,
        ongoing: 0,
      },
      excluded: { humanTookPart: 0, unhappy: 0, cameBack: 0 },
    },
    byAgent: [],
    byChannel: [],
  }) as unknown as ResolutionReport;

const render = (
  data: Overview,
  results: ResolutionReport | null = resolution(0),
  agentId: string | null = null,
) =>
  renderToStaticMarkup(
    <AnalyticsSections
      t={t}
      locale="en"
      overview={data}
      resolution={results}
      query={{ period: 7, agentId }}
      paths={paths}
      channelHref={() => "/analytics"}
    />,
  );

const count = (html: string, text: string) => html.split(text).length - 1;

describe("the period's numbers", () => {
  it("keeps the number alone in its cell and names the one before it", () => {
    const html = render(overview());
    expect(html).toMatch(
      /<dt[^>]*>home\.metrics\.conversations<\/dt><dd[^>]*>2<\/dd>/,
    );
    expect(html).toContain(
      'analytics.metrics.upFrom(1)<span class="sr-only">. analytics.metrics.compared.7</span>',
    );
    expect(html).toContain(">analytics.metrics.compared.7</p>");
    expect(html).not.toContain("analytics.metrics.noEarlier");
  });

  it("says why there is no comparison when the period before is not kept", () => {
    const html = render(overview({ previousTotals: null }));
    expect(html).toContain(">analytics.metrics.noEarlier.7</p>");
    expect(html).not.toContain("analytics.metrics.compared");
    expect(html).not.toContain('data-slot="metric-delta"');
  });

  it("has the cost of a reply only once a reply had one", () => {
    expect(render(overview())).not.toContain("analytics.metrics.costPerReply");
    const html = render(
      overview({
        totals: { ...repliesWith(0), aiModelReplies: 4, aiCostUsd: 0.02 },
      }),
    );
    expect(html).toContain("analytics.metrics.costReplies(4)");
    expect(html).toContain("analytics.metrics.costPerReply");
  });

  it("says that nothing was counted instead of a zero or a wrong comparison", () => {
    const html = render(
      overview({
        totals: {
          conversations: 0,
          handedOff: 0,
          unanswered: 0,
          aiReplies: 0,
          aiModelReplies: 0,
          aiCredits: 0,
          aiCostUsd: 0,
        },
        previousTotals: null,
        csat: { up: 1, down: 1 },
      }),
    );
    expect(html).toMatch(
      /<dt[^>]*>home\.metrics\.conversations<\/dt><dd[^>]*><span[^>]*>home\.metrics\.noData/,
    );
    expect(html).toContain("analytics.metrics.csatNote(1,1)");
    expect(html).not.toContain("analytics.metrics.compared");
    expect(html).not.toContain("analytics.metrics.noEarlier");
  });
});

const repliesWith = (unanswered: number) => ({
  conversations: 2,
  handedOff: 0,
  unanswered,
  aiReplies: 10,
  aiModelReplies: 0,
  aiCredits: 0,
  aiCostUsd: 0,
});

describe("unanswered questions", () => {
  const agents = [
    { id: "a1", name: "Sales" },
    { id: "a2", name: "Support" },
  ];
  const withQuestions = (
    unanswered: [now: number, before: number],
    open: { count: number; items: { agentId: string }[] },
  ) =>
    overview({
      agents,
      attention: { unanswered: open },
      totals: repliesWith(unanswered[0]),
      previousTotals: repliesWith(unanswered[1]),
    });
  const one = { count: 1, items: [{ agentId: "a2" }] };

  it("warns in words when there are more than before, and only then", () => {
    const more = render(withQuestions([3, 2], one));
    expect(more).toMatch(/text-warning"[^>]*>analytics\.metrics\.upFrom\(2\)/);
    expect(count(more, "text-warning")).toBe(1);
    const fewer = render(withQuestions([2, 3], one));
    expect(fewer).toContain("analytics.metrics.downFrom(3)");
    expect(fewer).not.toContain("text-warning");
  });

  it("leads to the agent whose questions are open", () => {
    const html = render(withQuestions([3, 2], one));
    expect(html).toContain('href="/en/agents/a2/unanswered"');
    expect(html).not.toContain("/agents/a1/");
  });

  it("lets the person pick when several agents have some", () => {
    const both = { count: 9, items: [{ agentId: "a2" }] };
    const html = render(withQuestions([3, 2], both));
    expect(html).toMatch(
      /<button[^>]*aria-haspopup="dialog"[^>]*>analytics\.metrics\.seeQuestions/,
    );
    const filtered = render(withQuestions([3, 2], both), undefined, "a1");
    expect(filtered).toContain('href="/en/agents/a1/unanswered"');
  });

  it("leads nowhere when none is left open or none was asked", () => {
    const closed = { count: 0, items: [] };
    for (const data of [
      withQuestions([3, 2], closed),
      withQuestions([0, 2], one),
    ]) {
      expect(render(data)).not.toContain("analytics.metrics.seeQuestions");
    }
  });
});

describe("shares", () => {
  it("draws each bar as long as its percent, not as long as the largest row", () => {
    const html = render(overview());
    const channels = html.slice(html.indexOf("analytics-channels"));
    expect(channels).toContain('data-channel="widget"');
    expect(count(channels, "· 50%")).toBe(2);
    expect(count(channels, "width:50%")).toBe(2);
    expect(channels).not.toContain("width:100%");
  });
});

describe("what is not analysed yet", () => {
  it("is said once for both sections", () => {
    const html = render(overview());
    expect(count(html, "analytics.insights.emptyShared")).toBe(1);
    expect(html).not.toContain("analytics.insights.empty<");
    expect(html).not.toContain("analytics.resolution.empty");
    expect(html).not.toContain("analytics-channel-filter");
  });

  it("keeps the channel filter, or there is no way back from an empty one", () => {
    const html = render(overview(), resolution(0, "whatsapp"));
    expect(html).toContain("analytics-channel-filter");
    expect(count(html, "analytics.resolution.empty")).toBe(1);
    expect(html).not.toContain("analytics.insights.emptyShared");
  });

  it("speaks for one section only while the other has results", () => {
    const results = render(overview(), resolution(4));
    expect(results).toContain("analytics-resolution-rate");
    expect(results).toContain("analytics.insights.empty<");
    const insights = render(overview({ insights: someInsights }));
    expect(insights).toContain("analytics.resolution.empty");
    expect(insights).toContain("analytics.insights.sentiment.positive");
  });

  it("does not call results that failed to load empty", () => {
    const html = render(overview(), null);
    expect(html).toContain("analytics.resolution.error");
    expect(html).toContain("analytics.insights.empty<");
  });
});

describe("customers to get back to", () => {
  it("links each one and counts the ones not listed", () => {
    const html = render(overview({ insights: someInsights }));
    expect(html).toContain('href="/en/inbox/c1"');
    expect(html).toContain("<bdi>سارة</bdi>");
    expect(html).toContain("home.attention.more(2)");
  });
});

describe("response times", () => {
  it("stay away until a target was met or missed", () => {
    expect(render(overview())).not.toContain("analytics.sla.title");
    const html = render(
      overview({
        sla: {
          firstResponse: { met: 3, missed: 1 },
          nextResponse: none,
          resolution: none,
        },
      }),
    );
    expect(html).toContain("75%");
    expect(html).toContain("analytics.sla.note(3,1)");
    expect(count(html, "analytics.sla.none")).toBe(2);
  });
});

describe("empty pages", () => {
  it("offers a new agent only to those who may create one", () => {
    const admin = renderToStaticMarkup(<NoAgent t={t} href="/agents/new" />);
    expect(admin).toContain('data-testid="analytics-empty"');
    expect(admin).toContain("analytics.empty.noAgent.action");
    const member = renderToStaticMarkup(<NoAgent t={t} href={null} />);
    expect(member).toContain("analytics.empty.noAgent.ask");
    expect(member).not.toContain("<a");
  });

  it("sends a new workspace to its setup and any other to a longer period", () => {
    const fresh = renderToStaticMarkup(
      <NoConversations t={t} setupHref="/home" widenHref="/longer" />,
    );
    expect(fresh).toContain("analytics.empty.noData.setup");
    expect(fresh).not.toContain("analytics.empty.noData.widen");
    const quiet = renderToStaticMarkup(
      <NoConversations t={t} setupHref={null} widenHref="/longer" />,
    );
    expect(quiet).toContain("analytics.empty.noData.widen");
  });
});

describe("the period", () => {
  it("is short to the eye and complete by name", () => {
    const html = renderToStaticMarkup(
      <PeriodLinks
        t={t}
        periods={[7, 90]}
        current={90}
        href={(days) => `/analytics?period=${days}`}
      />,
    );
    expect(html).toMatch(
      /<a(?=[^>]*aria-label="home\.period\.90")(?=[^>]*aria-current="page")[^>]*>analytics\.period\.short\.90/,
    );
    expect(count(html, "aria-current")).toBe(1);
  });
});

const time = (average: number | null, median = average) => ({
  averageSeconds: average,
  medianSeconds: median,
});

describe("team performance", () => {
  const html = renderToStaticMarkup(
    <PerformanceTable
      t={t}
      locale="en"
      title="Team members"
      nameLabel="Team member"
      rows={
        [
          {
            id: "u1",
            name: "سارة",
            conversations: 3,
            firstResponse: time(300, 120),
            resolution: time(3600),
            csat: { up: 2, down: 0 },
          },
          {
            id: "u2",
            name: "Omar",
            conversations: 0,
            firstResponse: time(null),
            resolution: time(null),
            csat: { up: 4, down: 1 },
          },
        ] as unknown as Parameters<typeof PerformanceTable>[0]["rows"]
      }
    />,
  );

  it("has one row per person and stays a table when it stands as lists", () => {
    expect(count(html, "data-row-id=")).toBe(2);
    expect(count(html, 'role="rowheader"')).toBe(2);
    expect(count(html, 'role="columnheader"')).toBe(5);
    expect(html).toContain("<bdi>سارة</bdi>");
  });

  it("marks a share of few ratings and says when there is nothing to time", () => {
    expect(html).toContain("analytics.team.fewRatings(2)");
    expect(html).toContain("analytics.team.ratings(5)");
    expect(count(html, "analytics.team.none")).toBe(2);
  });

  it("gives the median only where it differs from the average", () => {
    expect(html).toContain("analytics.team.median(2 min)");
    expect(count(html, "analytics.team.median")).toBe(1);
  });

  it("draws no line for an empty measure on a phone, but keeps its cell", () => {
    expect(count(html, "max-lg:sr-only")).toBe(3);
    expect(count(html, 'role="cell"')).toBe(8);
  });
});
