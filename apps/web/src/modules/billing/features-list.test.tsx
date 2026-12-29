import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { BillingPlan } from "@workspace/billing";

import { claims } from "~/config/claims";

import { FeaturesList } from "./features-list";

vi.mock("@workspace/i18n", () => ({
  isKey: () => true,
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));

describe("FeaturesList (billing page, #1032)", () => {
  it.each([BillingPlan.STARTER, BillingPlan.GROWTH])(
    "lists on %s only the features whose claim holds",
    (planId) => {
      const html = renderToStaticMarkup(<FeaturesList planId={planId} />);
      expect(html).toContain("feature.appointments");
      expect(html.includes("feature.orderLookup")).toBe(claims.orderStatusLive);
      expect(html.includes("feature.whatsapp")).toBe(claims.whatsappLive);
    },
  );
});
