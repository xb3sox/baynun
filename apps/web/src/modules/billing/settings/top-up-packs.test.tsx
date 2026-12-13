// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TopUpPacks } from "./top-up-packs";

const { checkout, push } = vi.hoisted(() => ({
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
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const PACKS = [
  { id: "topup-1000", credits: 1_000, cost: 4_900, currency: "sar" },
  { id: "topup-5000", credits: 5_000, cost: 19_900, currency: "sar" },
];

const render = async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <TopUpPacks packs={PACKS} referenceId="org-1" />
      </QueryClientProvider>,
    ),
  );
  return { host, root };
};

afterEach(() => {
  checkout.mockClear();
  push.mockClear();
});

describe("TopUpPacks", () => {
  it("lists each configured pack with its credits and VAT-inclusive price", async () => {
    const { host, root } = await render();
    const items = host.querySelectorAll("[data-testid='billing-topup-pack']");

    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain('"credits":"1,000"');
    expect(items[0]?.textContent).toContain('"amount":"49.00"');
    expect(items[1]?.textContent).toContain('"credits":"5,000"');
    expect(items[1]?.textContent).toContain('"amount":"199.00"');
    await act(async () => root.unmount());
  });

  it("Buy starts the checkout for that pack and opens the hosted invoice", async () => {
    const { host, root } = await render();
    const buttons = host.querySelectorAll("button");

    await act(async () => buttons[1]?.click());

    expect(checkout).toHaveBeenCalledTimes(1);
    expect(checkout.mock.calls[0]?.[0]).toMatchObject({
      json: {
        variant: { id: "topup-5000" },
        referenceId: "org-1",
        redirect: { success: window.location.href },
      },
    });
    expect(push).toHaveBeenCalledWith(
      "https://checkout.moyasar.com/invoices/inv_1",
    );
    await act(async () => root.unmount());
  });
});
