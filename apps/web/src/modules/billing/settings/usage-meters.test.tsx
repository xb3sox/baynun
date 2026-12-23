// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { BillingPlan, getPlanEntitlements } from "@workspace/billing";

import { BillingEmpty } from "./billing-empty";
import { UsageMeters } from "./usage-meters";

import type { WorkspaceUsage } from "./usage-meters";

vi.mock("@workspace/i18n", () => ({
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

describe("Current workspace allowance", () => {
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
    expect(host.textContent).toContain(`"credits":${free.maxMonthlyMessages}`);
    expect(host.querySelector("ul")?.textContent).toContain(
      `"count":${limits.maxMonthlyMessages}}`,
    );
    expect(host.querySelector("ul")?.textContent).not.toContain(
      `"count":${free.maxMonthlyMessages}}`,
    );
  });

  it("does not invent a free allowance when entitlements are unavailable", () => {
    const markup = renderToStaticMarkup(<BillingEmpty workspace={null} />);
    expect(markup).toContain("settings.notEnabled.unavailable");
    expect(markup).not.toContain("settings.notEnabled.messages");
  });
});
