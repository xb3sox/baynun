// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BillingPlan, Currency } from "@workspace/billing";

import { getPricingPlans } from "~/modules/billing/pricing/plans";

import { PlanPicker } from "./plan-picker";

const { checkout, push, toast } = vi.hoisted(() => ({
  toast: vi.fn<(toast: { title: string; type: string }) => void>(),
  checkout: vi.fn<(data: unknown) => Promise<{ url: string }>>(() =>
    Promise.resolve({ url: "https://checkout.moyasar.com/invoices/inv_1" }),
  ),
  push: vi.fn<(url: string) => void>(),
}));

vi.mock("~/modules/billing/lib/api", () => ({
  billing: {
    mutations: {
      checkout: {
        create: {
          mutationKey: ["billing", "checkout"],
          mutationFn: checkout,
        },
      },
    },
  },
}));
vi.mock("@workspace/ui-web/toast", () => ({ toast: { add: toast } }));
vi.mock("@workspace/i18n", () => ({
  isKey: () => true,
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("~/modules/common/turbo-link", () => ({
  TurboLink: ({ href, children }: { href: string; children: unknown }) => (
    <a href={href}>{children as string}</a>
  ),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const render = async ({
  canCheckout = true,
  isFoundingOpen = false,
  currentPlanId,
  plans = getPricingPlans(),
  defaultCurrency,
}: {
  canCheckout?: boolean;
  isFoundingOpen?: boolean;
  currentPlanId?: BillingPlan;
  plans?: ReturnType<typeof getPricingPlans>;
  defaultCurrency?: Currency;
} = {}) => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <PlanPicker
          plans={plans}
          defaultCurrency={defaultCurrency}
          referenceId="org-1"
          canCheckout={canCheckout}
          isFoundingOpen={isFoundingOpen}
          currentPlanId={currentPlanId}
        />
      </QueryClientProvider>,
    ),
  );
  return { host, root };
};

const plansIn = (host: HTMLElement) =>
  [...host.querySelectorAll("[data-testid='billing-plan']")].map(
    (item) => item.textContent ?? "",
  );

const periodButton = (host: HTMLElement, key: string) =>
  [...host.querySelectorAll("button[aria-pressed]")].find((button) =>
    button.textContent?.startsWith(key),
  ) as HTMLButtonElement;

afterEach(() => {
  checkout.mockClear();
  push.mockClear();
  toast.mockClear();
});

describe("PlanPicker (#590)", () => {
  it("shows the paid plans monthly, before and with VAT", async () => {
    const { host, root } = await render();
    const plans = plansIn(host);
    expect(plans).toHaveLength(2);
    expect(plans[0]).toContain('pricePerMonth {"amount":"149.00"}');
    expect(plans[0]).toContain('withVat {"amount":"171.35"}');
    expect(plans[1]).toContain('pricePerMonth {"amount":"449.00"}');
    expect(plans[0]).not.toContain("foundingPrice");
    await act(async () => root.unmount());
  });

  it("switches to yearly: 10 x monthly with VAT, and checks out the year", async () => {
    const { host, root } = await render();
    const yearly = periodButton(host, "settings.plans.yearly");
    expect(yearly.textContent).toContain('"count":2');
    await act(async () => yearly.click());
    expect(yearly.getAttribute("aria-pressed")).toBe("true");

    const plans = plansIn(host);
    expect(plans[0]).toContain('pricePerYear {"amount":"1,490.00"}');
    expect(plans[0]).toContain('withVat {"amount":"1,713.50"}');
    expect(plans[1]).toContain('pricePerYear {"amount":"4,490.00"}');

    const choose = host.querySelectorAll<HTMLButtonElement>(
      "[data-testid='billing-plan'] button",
    );
    await act(async () => choose[0]?.click());
    expect(checkout.mock.calls[0]?.[0]).toMatchObject({
      json: { variant: { id: "starter-year-sar" }, referenceId: "org-1" },
    });
    expect(push).toHaveBeenCalledWith(
      "https://checkout.moyasar.com/invoices/inv_1",
    );
    await act(async () => root.unmount());
  });

  it("shows the Founding-50 price for either period while sales starts plans", async () => {
    const { host, root } = await render({
      isFoundingOpen: true,
      canCheckout: false,
    });
    expect(plansIn(host)[0]).toContain('foundingPrice {"amount":"74.50"}');
    await act(async () => periodButton(host, "settings.plans.yearly").click());
    expect(plansIn(host)[0]).toContain('foundingPrice {"amount":"745.00"}');
    await act(async () => root.unmount());
  });

  it("never shows a founding price next to checkout, which does not apply it", async () => {
    const { host, root } = await render({ isFoundingOpen: true });
    expect(host.textContent).not.toContain("foundingPrice");
    await act(async () => root.unmount());
  });

  it("links to sales instead of checkout while paid checkout is off", async () => {
    const { host, root } = await render({ canCheckout: false });
    expect(
      host.querySelectorAll("[data-testid='billing-plan'] button"),
    ).toHaveLength(0);
    const links = host.querySelectorAll("[data-testid='billing-plan'] a");
    expect(links).toHaveLength(2);
    expect(links[0]?.getAttribute("href")).toBe("/contact");
    expect(host.textContent).toContain("settings.plans.description");
    expect(host.textContent).not.toContain("descriptionLive");
    await act(async () => root.unmount());
  });

  it("offers an active Starter period only the higher plans, through sales (#95)", async () => {
    const { host, root } = await render({
      currentPlanId: BillingPlan.STARTER,
      // Sales path with the offer open: only `!isUpgrade` hides the price.
      canCheckout: false,
      isFoundingOpen: true,
    });
    const plans = plansIn(host);
    expect(plans).toHaveLength(1);
    expect(plans[0]).toContain('pricePerMonth {"amount":"449.00"}');
    // Checkout would sell a second period beside the active one.
    expect(
      host.querySelectorAll("[data-testid='billing-plan'] button"),
    ).toHaveLength(0);
    expect(
      host
        .querySelector("[data-testid='billing-plan'] a")
        ?.getAttribute("href"),
    ).toBe("/contact");
    expect(host.textContent).toContain("settings.plans.upgradeTitle");
    expect(host.textContent).toContain(
      'settings.plans.upgradeDescription {"plan":"plan.starter.name"}',
    );
    expect(host.textContent).not.toContain("foundingPrice");
    await act(async () => root.unmount());
  });

  it.each([
    [
      "billing:error.refundedSubscriptionRenews",
      "billing:error.refundedSubscriptionRenews",
    ],
    ["billing:error.priceNotFound", "error.checkout"],
  ])("explains a refused checkout: %s (#980)", async (code, title) => {
    checkout.mockRejectedValueOnce(
      new Error("refused", {
        cause: { code, message: "refused", timestamp: "now", path: "/api" },
      }),
    );
    const { host, root } = await render();
    const choose = host.querySelector<HTMLButtonElement>(
      "[data-testid='billing-plan'] button",
    );
    await act(async () => choose?.click());
    expect(toast).toHaveBeenCalledWith({ title, type: "error" });
    await act(async () => root.unmount());
  });

  it("renders nothing for an active period on the top plan", async () => {
    const { host, root } = await render({ currentPlanId: BillingPlan.GROWTH });
    expect(host.querySelector("[data-testid='billing-plans']")).toBeNull();
    await act(async () => root.unmount());
  });
});

describe("PlanPicker in USD (#902)", () => {
  const both = [
    ...getPricingPlans(),
    ...getPricingPlans(undefined, undefined, Currency.USD),
  ];

  it("shows USD without VAT outside Saudi Arabia and checks out USD", async () => {
    const { host, root } = await render({
      plans: both,
      defaultCurrency: Currency.USD,
    });
    const plans = plansIn(host);
    expect(plans).toHaveLength(2);
    expect(plans[0]).toContain('pricePerMonthUsd {"amount":"39.00"}');
    expect(plans[1]).toContain('pricePerMonthUsd {"amount":"119.00"}');
    expect(plans[0]).not.toContain("withVat");

    await act(async () => periodButton(host, "settings.plans.yearly").click());
    expect(plansIn(host)[0]).toContain('pricePerYearUsd {"amount":"390.00"}');
    const choose = host.querySelectorAll<HTMLButtonElement>(
      "[data-testid='billing-plan'] button",
    );
    await act(async () => choose[0]?.click());
    expect(checkout.mock.calls[0]?.[0]).toMatchObject({
      json: { variant: { id: "starter-year-usd" } },
    });
    await act(async () => root.unmount());
  });

  it("switches currency by hand", async () => {
    const { host, root } = await render({
      plans: both,
      defaultCurrency: Currency.USD,
    });
    await act(async () =>
      periodButton(host, "settings.plans.currencySar").click(),
    );
    expect(plansIn(host)[0]).toContain('pricePerMonth {"amount":"149.00"}');
    expect(plansIn(host)[0]).toContain('withVat {"amount":"171.35"}');
    await act(async () => root.unmount());
  });

  it("shows the Founding-50 price in USD too", async () => {
    const { host, root } = await render({
      plans: both,
      defaultCurrency: Currency.USD,
      isFoundingOpen: true,
      canCheckout: false,
    });
    expect(plansIn(host)[0]).toContain('foundingPriceUsd {"amount":"19.50"}');
    await act(async () => root.unmount());
  });

  it("offers no currency switch when only one currency is given", async () => {
    const { host, root } = await render();
    expect(host.textContent).not.toContain("settings.plans.currencyUsd");
    await act(async () => root.unmount());
  });
});
