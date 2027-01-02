// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { BillingPlan, getPlanEntitlements } from "@workspace/billing";

import { formatCount } from "~/modules/overview/lib/format";

import { BillingEmpty } from "./billing-empty";
import { UsageMeters, UsageUnavailable } from "./usage-meters";

import type { WorkspaceUsage } from "./usage-meters";

vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    i18n: { language: "en" },
  }),
}));

const LIMITS = {
  maxAgents: 3,
  maxMonthlyMessages: 1_000,
  maxStorageBytes: 1_000_000,
};

const USAGE: WorkspaceUsage = {
  agentsCount: 1,
  monthlyMessagesUsed: 200,
  monthlyConversationsUsed: 40,
  conversationLimit: 50,
  resetsAt: "2027-01-01T00:00:00.000Z",
  storageBytesUsed: 1_000,
  activeCredits: 500,
  creditsRemaining: 500,
};

const render = async (usage: WorkspaceUsage) => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () =>
    root.render(<UsageMeters usage={usage} limits={LIMITS} />),
  );
  return { host, root };
};

const fees = (host: HTMLElement) =>
  host.querySelector('[data-testid="billing-whatsapp-fees"]');

const meter = (host: HTMLElement, id: string) =>
  host.querySelector(`[data-testid="billing-usage-${id}"]`);

const value = (used: string, limit: string) =>
  `settings.usage.value ${JSON.stringify({ used, limit })}`;

describe("Conversations meter (#1028)", () => {
  it("shows conversations right after the AI credits, as the API enforces them", async () => {
    const { host, root } = await render(USAGE);
    const bars = [...host.querySelectorAll('[role="progressbar"]')];
    expect(
      bars.slice(0, 2).map((bar) => bar.getAttribute("aria-label")),
    ).toEqual(["settings.usage.messages", "settings.usage.conversations"]);
    expect(bars[1]?.getAttribute("aria-valuenow")).toBe("40");
    expect(bars[1]?.getAttribute("aria-valuemax")).toBe("50");
    expect(bars[1]?.getAttribute("aria-valuetext")).toBe(value("40", "50"));
    expect(host.textContent).not.toContain("Reached");
    await act(async () => root.unmount());
  });

  it("says in words what stops at each limit, and until when", async () => {
    const { host, root } = await render({
      ...USAGE,
      monthlyConversationsUsed: 60,
    });
    expect(meter(host, "conversations")?.textContent).toContain(
      `settings.usage.conversationsReached ${JSON.stringify({ date: "1 Jan 2027" })}`,
    );
    expect(meter(host, "conversations")?.textContent).toContain(
      value("60", "50"),
    );
    expect(host.textContent).not.toContain("messagesReached");
    await act(async () => root.unmount());

    const credits = await render({ ...USAGE, monthlyMessagesUsed: 1_500 });
    expect(meter(credits.host, "messages")?.textContent).toContain(
      "settings.usage.messagesReached",
    );
    await act(async () => credits.root.unmount());
  });

  it("says in words when a limit is close (#1129)", async () => {
    // 80%, as the warning email: 40 of 50, and 1,200 of 1,500 with top-ups.
    const { host, root } = await render({
      ...USAGE,
      monthlyMessagesUsed: 1_200,
    });
    expect(meter(host, "messages")?.textContent).toContain(
      "settings.usage.messagesNear",
    );
    expect(meter(host, "conversations")?.textContent).toContain(
      "settings.usage.conversationsNear",
    );
    expect(host.textContent).not.toContain("Reached");
    await act(async () => root.unmount());

    const below = await render({
      ...USAGE,
      monthlyMessagesUsed: 1_199,
      monthlyConversationsUsed: 39,
    });
    expect(below.host.textContent).not.toContain("Near");
    await act(async () => below.root.unmount());

    const at = await render({
      ...USAGE,
      monthlyMessagesUsed: 1_500,
      monthlyConversationsUsed: 50,
    });
    expect(at.host.textContent).not.toContain("Near");
    await act(async () => at.root.unmount());
  });

  it("starts at zero in a new month", async () => {
    const { host, root } = await render({
      ...USAGE,
      monthlyConversationsUsed: 0,
    });
    expect(meter(host, "conversations")?.textContent).toContain(
      value("0", "50"),
    );
    await act(async () => root.unmount());
  });

  it("shows no bar and no limit while purchased credits lift it", async () => {
    const { host, root } = await render({
      ...USAGE,
      monthlyConversationsUsed: 620,
      conversationLimit: null,
    });
    const row = meter(host, "conversations");
    expect(row?.textContent).toBe(
      "settings.usage.conversations620settings.usage.conversationsNoLimit",
    );
    expect(row?.querySelector('[role="progressbar"]')).toBeNull();
    await act(async () => root.unmount());
  });

  it("says so when the usage could not be loaded", () => {
    expect(renderToStaticMarkup(<UsageUnavailable />)).toContain(
      "settings.usage.unavailable",
    );
  });
});

describe("UsageMeters", () => {
  it("hides the WhatsApp fee line until fees are passed through", async () => {
    const { host, root } = await render({ ...USAGE, whatsappFees: null });
    expect(fees(host)).toBeNull();
    expect(
      host.querySelector('[data-testid="billing-credits-remaining"]')
        ?.textContent,
    ).toBe("500");
    await act(async () => root.unmount());
  });

  it("shows this month's WhatsApp fees in SAR", async () => {
    const { host, root } = await render({
      ...USAGE,
      whatsappFees: { messages: 1_200, amount: 5_163 },
    });
    expect(host.textContent).toContain("settings.usage.whatsappFees");
    expect(fees(host)?.textContent).toBe(
      `settings.usage.whatsappFeesValue ${JSON.stringify({
        count: 1_200,
        messages: "1,200",
        amount: "51.63",
      })}`,
    );
    await act(async () => root.unmount());
  });
});

describe("Storage meter", () => {
  it("says what is used in the unit of the limit", async () => {
    const MB = 1024 * 1024;
    const text = async (used: number, limit: number) => {
      const host = document.createElement("div");
      const root = createRoot(host);
      await act(async () =>
        root.render(
          <UsageMeters
            usage={{ ...USAGE, storageBytesUsed: used }}
            limits={{ ...LIMITS, maxStorageBytes: limit }}
          />,
        ),
      );
      const said = meter(host, "storage")?.textContent;
      await act(async () => root.unmount());
      return said;
    };
    expect(await text(0, 25 * MB)).toContain(value("0 MB", "25 MB"));
    expect(await text(1.5 * MB, 25 * MB)).toContain(value("1.5 MB", "25 MB"));
    expect(await text(512 * MB, 5 * 1024 * MB)).toContain(
      value("0.5 GB", "5 GB"),
    );
  });
});

describe("Current workspace allowance", () => {
  it("names the free plan and only the limit Usage does not show", () => {
    const limits = getPlanEntitlements(BillingPlan.FREE);
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <BillingEmpty workspace={{ limits, trial: null }} />,
    );
    expect(host.textContent).toContain("settings.notEnabled.freeTitle");
    expect(host.textContent).toContain("settings.notEnabled.title");
    expect(
      [...host.querySelectorAll("li")].map((item) => item.textContent),
    ).toEqual([
      `settings.notEnabled.sources {"count":${limits.maxSourcesPerAgent},"value":"${formatCount(limits.maxSourcesPerAgent, "en")}"}`,
    ]);
  });

  it("shows trial limits now, with the Riyadh end date and the later free allowance", () => {
    const limits = getPlanEntitlements(BillingPlan.GROWTH);
    const free = getPlanEntitlements(BillingPlan.FREE);
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <BillingEmpty
        workspace={{
          limits,
          trial: { isActive: true, endsAt: "2027-04-14T22:00:00Z" },
        }}
      />,
    );
    expect(host.textContent).toContain("settings.notEnabled.trialTitle");
    expect(host.textContent).toContain("April 15, 2027");
    expect(host.textContent).toContain(`"count":${free.maxMonthlyMessages},`);
    expect(host.querySelector("ul")?.textContent).toContain(
      `"count":${limits.maxMonthlyMessages},`,
    );
    expect(host.querySelector("ul")?.textContent).not.toContain(
      `"count":${free.maxMonthlyMessages},`,
    );
  });

  it("does not invent a free allowance when entitlements are unavailable", () => {
    const markup = renderToStaticMarkup(<BillingEmpty workspace={null} />);
    expect(markup).toContain("settings.notEnabled.unavailable");
    expect(markup).not.toContain("settings.notEnabled.messages");
  });
});
