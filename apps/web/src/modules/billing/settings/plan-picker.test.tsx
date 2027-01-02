// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BillingPlan, Currency } from "@workspace/billing";

import { getPricingPlans } from "~/modules/billing/pricing/plans";

import { PlanPicker } from "./plan-picker";

const { checkout, push, refresh, toast } = vi.hoisted(() => ({
  refresh: vi.fn<() => void>(),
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
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh }) }));

const render = async ({
  canCheckout = true,
  isFoundingOpen = false,
  currentPlanId,
  plans = getPricingPlans(),
  defaultCurrency,
  offer,
}: {
  offer?: Parameters<typeof PlanPicker>[0]["offer"];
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
          offer={offer}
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
  refresh.mockClear();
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

  it("says what each plan includes and fills only the recommended button", async () => {
    const { host, root } = await render({ canCheckout: true });
    const plans = plansIn(host);
    expect(plans[0]).toContain('includes.conversations {"value":"500"}');
    expect(plans[1]).toContain('includes.conversations {"value":"2,000"}');
    expect(plans[0]).toContain('includes.members {"value":"5"}');
    const filled = [
      ...host.querySelectorAll("[data-testid='billing-plan'] button"),
    ].map((button) => button.classList.contains("bg-primary"));
    expect(filled).toEqual([true, false]);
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
    expect([...links].map((link) => link.getAttribute("href"))).toEqual([
      "/contact?about=starter",
      "/contact?about=growth",
    ]);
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
    ).toBe("/contact?about=growth");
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

/** `/billing/founding` as the API returns it. */
const offer = (
  reason: "granted" | "none" | "full" | "closed" | "used",
  isFounding: boolean,
) => ({
  reason,
  isLostOnCancel: true,
  months: 24,
  planId: reason === "used" ? "starter" : null,
  endsAt: reason === "used" ? "2028-12-24T00:00:00.000Z" : null,
  quotes: getPricingPlans().flatMap((plan) =>
    [
      { variantId: plan.variantIds.month, cost: plan.monthly },
      { variantId: plan.variantIds.year ?? "", cost: plan.yearly ?? 0 },
    ].map(({ variantId, cost }) => {
      const net = isFounding ? cost / 2 : cost;
      const vat = Math.round(net * 0.15);
      return { variantId, net, vat, total: net + vat, isFounding };
    }),
  ),
});

const choose = (host: HTMLElement) =>
  act(async () =>
    host
      .querySelector<HTMLButtonElement>("[data-testid='billing-plan'] button")
      ?.click(),
  );

const currencyButton = (host: HTMLElement, key: string) =>
  [...host.querySelectorAll("button")].find((el) =>
    el.textContent?.endsWith(key),
  );

describe("PlanPicker with the server's prices (#1033)", () => {
  it("a granted store sees the founding price, VAT, total, lock and what follows", async () => {
    const { host, root } = await render({ offer: offer("granted", true) });
    const [starter] = plansIn(host);
    expect(starter).toContain('pricePerMonth {"amount":"74.50"}');
    expect(starter).toContain('payNow {"total":"85.68","vat":"11.18"}');
    expect(starter).toContain('founding.locked {"months":24}');
    expect(starter).toContain("founding.then");
    expect(starter).toContain('{\\"amount\\":\\"149.00\\"}');
    expect(host.textContent).toContain("founding.granted");

    // The amount shown goes along, so the server can refuse another one.
    await choose(host);
    expect(checkout.mock.calls[0]?.[0]).toMatchObject({
      json: { variant: { id: "starter-month-sar" }, shownTotal: 8_568 },
    });
    await act(async () => root.unmount());
  });

  it.each(["none", "full", "closed"] as const)(
    "an ungranted store sees the list price and why: %s",
    async (reason) => {
      const { host, root } = await render({ offer: offer(reason, false) });
      const [starter] = plansIn(host);
      expect(starter).toContain('pricePerMonth {"amount":"149.00"}');
      expect(starter).toContain('payNow {"total":"171.35","vat":"22.35"}');
      expect(starter).not.toContain("founding.locked");
      expect(host.textContent).toContain(`founding.${reason}`);
      await choose(host);
      expect(checkout.mock.calls[0]?.[0]).toMatchObject({
        json: { shownTotal: 17_135 },
      });
      await act(async () => root.unmount());
    },
  );

  it("only a store that can still get a seat is told how to ask for one", async () => {
    for (const [reason, links] of [
      ["none", 1],
      ["full", 0],
      ["closed", 0],
      ["granted", 0],
    ] as const) {
      const { host, root } = await render({ offer: offer(reason, false) });
      expect(
        host.querySelectorAll("a[href='/contact?about=founding']"),
      ).toHaveLength(links);
      await act(async () => root.unmount());
    }
  });

  it("a used seat names its plan and end", async () => {
    const { host, root } = await render({ offer: offer("used", false) });
    expect(host.textContent).toContain(
      'founding.used {"plan":"plan.starter.name","date":',
    );
    await act(async () => root.unmount());
  });

  it("a changed price is explained and the prices are read again", async () => {
    checkout.mockRejectedValueOnce(
      new Error("refused", {
        cause: {
          code: "billing:error.priceChanged",
          message: "refused",
          timestamp: "now",
          path: "/api",
        },
      }),
    );
    const { host, root } = await render({ offer: offer("granted", true) });
    await choose(host);
    expect(toast).toHaveBeenCalledWith({
      title: "billing:error.priceChanged",
      type: "error",
    });
    expect(refresh).toHaveBeenCalledOnce();
    expect(push).not.toHaveBeenCalled();
    await act(async () => root.unmount());
  });

  const refuseTotal = () =>
    checkout.mockRejectedValueOnce(
      new Error("refused", {
        cause: {
          code: "billing:error.paymentUnavailable",
          message: "refused",
          timestamp: "now",
          path: "/api",
        },
      }),
    );

  it("a payment we can't take says so once: contact us instead of trying again", async () => {
    refuseTotal();
    const { host, root } = await render({ offer: offer("none", false) });
    document.body.append(host);
    await choose(host);
    const alert = host.querySelector("[role='alert']");
    expect(alert?.textContent).toContain("error.paymentUnavailable");
    expect(alert?.querySelector("a")?.getAttribute("href")).toBe(
      "/contact?about=starter",
    );
    expect(document.activeElement).toBe(alert);
    // Only SAR is offered here, so there is no other currency to name.
    expect(alert?.textContent).not.toContain("payInUsd");
    // No second try at the same plan, and no reload that changes nothing.
    const [starter] = host.querySelectorAll("[data-testid='billing-plan']");
    expect(starter?.querySelector("button")).toBeNull();
    expect(starter?.querySelector("a")?.getAttribute("href")).toBe(
      "/contact?about=starter",
    );
    expect(refresh).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    host.remove();
  });

  it("names paying in USD only when the page can switch to it", async () => {
    refuseTotal();
    const { host, root } = await render({
      plans: [
        ...getPricingPlans(),
        ...getPricingPlans(undefined, undefined, Currency.USD),
      ],
    });
    await choose(host);
    expect(host.querySelector("[role='alert']")?.textContent).toContain(
      "payInUsd",
    );
    await act(async () => currencyButton(host, "currencyUsd")?.click());
    // The USD price was not refused.
    expect(host.querySelector("[role='alert']")).toBeNull();
    refuseTotal();
    await choose(host);
    expect(host.querySelector("[role='alert']")?.textContent).not.toContain(
      "payInUsd",
    );
    await act(async () => currencyButton(host, "currencySar")?.click());
    expect(host.querySelector("[role='alert']")?.textContent).not.toContain(
      "payInUsd",
    );
    await act(async () => root.unmount());
  });

  it("a seat not paid yet names the deadline and what cancelling loses", async () => {
    const { host, root } = await render({ offer: offer("granted", true) });
    const text = host.querySelector(
      "[data-testid='founding-reason']",
    )?.textContent;
    // From the offer's config: 1 February 2027, Riyadh.
    expect(text).toContain('"date":"February 1, 2027"');
    expect(text).toContain("founding.lostOnCancel");
    await act(async () => root.unmount());

    // A provider that keeps the price after a cancel does not say it.
    const kept = await render({
      offer: { ...offer("granted", true), isLostOnCancel: false },
    });
    expect(kept.host.textContent).not.toContain("founding.lostOnCancel");
    await act(async () => kept.root.unmount());
  });

  it("without the server's prices, checkout still carries the amount shown", async () => {
    const { host, root } = await render();
    await choose(host);
    expect(checkout.mock.calls[0]?.[0]).toMatchObject({
      json: { shownTotal: 17_135 },
    });
    await act(async () => root.unmount());
  });
});
