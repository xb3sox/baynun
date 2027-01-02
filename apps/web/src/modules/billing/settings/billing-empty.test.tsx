import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { BillingPlan, getPlanEntitlements } from "@workspace/billing";
import { getTranslation } from "@workspace/i18n/server";

import { BillingEmpty } from "./billing-empty";

const copy = vi.hoisted((): { t?: unknown; language: string } => ({
  language: "ar",
}));
vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({ t: copy.t, i18n: { language: copy.language } }),
}));

const GB = 1024 ** 3;

const show = async (locale: string, limits: Record<string, number>) => {
  const { t } = await getTranslation({ locale, ns: ["billing"] });
  copy.t = t;
  copy.language = locale;
  return renderToStaticMarkup(
    <BillingEmpty
      workspace={{
        limits: { ...getPlanEntitlements(BillingPlan.GROWTH), ...limits },
        trial: { isActive: true, endsAt: "2027-04-14T22:00:00Z" },
      }}
    />,
  );
};

describe("the limits of a trial", () => {
  it("counts in Arabic the way people do", async () => {
    const html = await show("ar", {
      maxAgents: 50,
      maxMonthlyMessages: 100_000,
      maxStorageBytes: 5 * GB,
    });
    expect(html).toContain("حتى 50 وكيلًا");
    expect(html).toContain("حتى 100,000 رصيد ذكاء اصطناعي");
    expect(html).toContain("حتى 5 غيغابايت من التخزين");
    expect(html).toContain("الحد المجاني 100 رصيد شهريًا");
    const small = await show("ar", { maxAgents: 1, maxSourcesPerAgent: 5 });
    expect(small).toContain("حتى وكيل واحد");
    expect(small).toContain("حتى 5 مصادر معرفة");
    expect(await show("ar", { maxAgents: 2 })).toContain("حتى وكيلين");
    expect(await show("ar", { maxAgents: 3 })).toContain("حتى 3 وكلاء");
  });

  it("says one thing in the singular in English", async () => {
    const html = await show("en", { maxAgents: 1, maxStorageBytes: 5 * GB });
    expect(html).toContain("Up to 1 agent<");
    expect(html).toContain("Up to 5 GB of storage");
  });
});
