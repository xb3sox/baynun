import { describe, expect, it } from "vitest";

import { BRAND } from "@workspace/shared/constants";

import { EmailTemplate } from "../types";
import { getTemplate, templates } from "./index";

import type { EmailVariables } from "../types";

const URL = "https://app.baynun.example/dashboard";

/** Sample variables for the lifecycle set (issue #127). */
const lifecycle = {
  [EmailTemplate.WELCOME]: { url: URL },
  [EmailTemplate.TRIAL_ENDING]: { url: URL, endsOn: "12 January 2030" },
  [EmailTemplate.QUOTA_WARNING]: {
    url: URL,
    kind: "conversations",
    used: "40",
    limit: "50",
    resetsOn: "1 January 2027",
    hasHigherPlan: true,
  },
  [EmailTemplate.QUOTA_REACHED]: {
    url: URL,
    kind: "conversations",
    used: "50",
    limit: "50",
    resetsOn: "1 January 2027",
    hasHigherPlan: true,
  },
  [EmailTemplate.HANDOFF_WAITING]: { url: URL, agent: "Al Reef Store" },
  [EmailTemplate.PAYMENT_FAILED]: { url: URL, amount: "SAR 449", plan: "Pro" },
  [EmailTemplate.PAYMENT_RECEIPT]: {
    url: URL,
    amount: "SAR 449",
    plan: "Pro",
    paidOn: "5 December 2026",
  },
  [EmailTemplate.PRICE_CHANGE]: {
    url: URL,
    previousAmount: "SAR 89.00",
    amount: "SAR 99.00",
    renewsOn: "5 January 2027",
  },
  [EmailTemplate.RENEWAL_NOTICE]: {
    url: URL,
    amount: "1,713.50 SAR",
    renewsOn: "5 January 2027",
  },
  [EmailTemplate.RENEWAL_OVERDUE]: {
    url: URL,
    amount: "99.00 SAR",
    downgradesOn: "12 January 2027",
    stage: "first",
  },
  [EmailTemplate.PLAN_DOWNGRADED]: { url: URL },
  [EmailTemplate.EXPORT_READY]: { url: URL, expiresOn: "12 December 2026" },
  [EmailTemplate.SECURITY_ALERT]: {
    url: URL,
    device: "Chrome on macOS",
    time: "5 December 2026, 10:00",
  },
  [EmailTemplate.WAITLIST_CONFIRM]: { url: URL, unsubscribeUrl: `${URL}/out` },
  [EmailTemplate.WAITLIST_INVITE]: { url: URL, unsubscribeUrl: `${URL}/out` },
  [EmailTemplate.WAITLIST_LAUNCH]: { url: URL, unsubscribeUrl: `${URL}/out` },
  [EmailTemplate.WIN_BACK]: { url: URL, unsubscribeUrl: `${URL}/out` },
} satisfies Partial<EmailVariables>;

type LifecycleTemplate = keyof typeof lifecycle;

const LIFECYCLE = Object.keys(lifecycle) as LifecycleTemplate[];
const LOCALES = [
  { locale: "ar", dir: "rtl" },
  { locale: "en", dir: "ltr" },
] as const;

const EMOJI = /\p{Extended_Pictographic}/u;
const BUTTON = /data-email-button/g;

const render = (id: LifecycleTemplate, locale: string) =>
  getTemplate({ id, locale, variables: lifecycle[id] });

describe("lifecycle email templates", () => {
  it("are all registered", () => {
    for (const id of LIFECYCLE) expect(templates[id]).toBeDefined();
  });

  describe.each(LOCALES)("$locale", ({ locale, dir }) => {
    it.each(LIFECYCLE)(
      "%s renders with lang, dir and a text twin",
      async (id) => {
        const { html, text } = await render(id, locale);

        expect(html).toMatch(new RegExp(`<html[^>]*lang="${locale}"`));
        expect(html).toMatch(new RegExp(`<html[^>]*dir="${dir}"`));
        expect(text).toContain(URL);
        expect(text.trim().length).toBeGreaterThan(0);
      },
    );

    it.each(LIFECYCLE)("%s shows logo and support address", async (id) => {
      const { html } = await render(id, locale);

      expect(html).toContain(
        `https://app.baynun.example/images/logo-${locale}.png`,
      );
      expect(html).toMatch(
        /<a[^>]*dir="ltr"[^>]*href="mailto:support@baynun\.example"|<a[^>]*href="mailto:support@baynun\.example"[^>]*dir="ltr"/,
      );
    });

    it.each(LIFECYCLE)("%s names the product Baynun (#658)", async (id) => {
      const { html, text, subject } = await render(id, locale);

      expect(html).toContain(
        `alt="${locale === "ar" ? BRAND.nameAr : BRAND.name}"`,
      );
      expect(`${subject}\n${html}\n${text}`).not.toMatch(
        /\b[W]asil\b|(?<!\p{L})[وبل]?واصل(?!\p{L})/u,
      );
    });

    it.each(LIFECYCLE)("%s links the help centre", async (id) => {
      const { html, text } = await render(id, locale);

      expect(html).toContain(
        `href="https://app.baynun.example/${locale}/docs"`,
      );
      expect(text).toContain(`https://app.baynun.example/${locale}/docs`);
    });

    it.each(LIFECYCLE)("%s has one primary button and no emoji", async (id) => {
      const { html, text, subject } = await render(id, locale);

      expect(html.match(BUTTON)).toHaveLength(1);
      expect(EMOJI.test(subject)).toBe(false);
      expect(EMOJI.test(text)).toBe(false);
    });

    it.each(LIFECYCLE)(
      "%s subject follows the microcopy standard",
      async (id) => {
        const { subject } = await render(id, locale);

        expect(subject.trim()).toBe(subject);
        expect(subject.length).toBeGreaterThan(0);
        expect(subject.length).toBeLessThanOrEqual(60);
        // No exclamation marks, no trailing period, no unfilled variables.
        expect(subject).not.toMatch(/[!！.]$|!/);
        expect(subject).not.toMatch(/\{\{|\}\}/);
      },
    );
  });

  it.each(LIFECYCLE)("%s subject is translated", async (id) => {
    const ar = await render(id, "ar");
    const en = await render(id, "en");

    expect(ar.subject).not.toBe(en.subject);
    expect(ar.subject).toMatch(/\p{Script=Arabic}/u);
  });
});

describe("quota emails (issue #1028)", () => {
  const QUOTA = [
    EmailTemplate.QUOTA_WARNING,
    EmailTemplate.QUOTA_REACHED,
  ] as const;
  const quota = (kind: "credits" | "conversations", hasHigherPlan = true) => ({
    url: URL,
    kind,
    used: "1,600",
    limit: "2,000",
    resetsOn: "1 January 2027",
    hasHigherPlan,
  });

  describe.each(LOCALES)("$locale", ({ locale }) => {
    it.each(QUOTA)(
      "%s says which limit, how much and until when",
      async (id) => {
        const [credits, conversations] = await Promise.all(
          (["credits", "conversations"] as const).map((kind) =>
            getTemplate({ id, locale, variables: quota(kind) }),
          ),
        );
        for (const { text, subject } of [credits!, conversations!]) {
          for (const value of ["1,600", "2,000", "1 January 2027"]) {
            expect(text).toContain(value);
          }
          expect(text).not.toMatch(/\{\{|\}\}|lifecycleEmail/);
          expect(subject.length).toBeLessThanOrEqual(60);
        }
        expect(credits!.subject).not.toBe(conversations!.subject);
      },
    );
  });

  it.each(QUOTA)("%s claims only what stops", async (id) => {
    const text = async (kind: "credits" | "conversations") =>
      (
        await getTemplate({ id, locale: "en", variables: quota(kind) })
      ).text.replace(/\s+/g, " ");
    expect(await text("credits")).toMatch(/all automatic replies/i);
    expect(await text("conversations")).toMatch(
      /automatic replies in new conversations/i,
    );
    expect(await text("conversations")).not.toMatch(/all automatic replies/i);
  });

  it.each(QUOTA)("%s offers an upgrade only when one exists", async (id) => {
    const [higher, highest] = await Promise.all(
      [true, false].map((hasHigherPlan) =>
        getTemplate({
          id,
          locale: "en",
          variables: quota("conversations", hasHigherPlan),
        }),
      ),
    );
    expect(higher!.text).toContain("Upgrade plan");
    expect(highest!.text).not.toMatch(/upgrade|higher plan/i);
    expect(highest!.text).toContain("Open billing");
  });
});

describe("renewal dunning (issue #670)", () => {
  const STAGES = ["first", "reminder", "final"] as const;
  const variables = (stage: (typeof STAGES)[number]) => ({
    url: URL,
    amount: "99.00 SAR",
    downgradesOn: "12 January 2027",
    stage,
  });

  it.each(LOCALES)(
    "$locale has a distinct subject per notice, within the standard",
    async ({ locale }) => {
      const rendered = await Promise.all(
        STAGES.map((stage) =>
          getTemplate({
            id: EmailTemplate.RENEWAL_OVERDUE,
            locale,
            variables: variables(stage),
          }),
        ),
      );
      const subjects = rendered.map((r) => r.subject);
      expect(new Set(subjects).size).toBe(STAGES.length);
      for (const { subject, text } of rendered) {
        expect(subject.length).toBeLessThanOrEqual(60);
        expect(subject).not.toMatch(/[!！.]$|!|\{\{/);
        expect(text).toContain("12 January 2027");
        expect(text).toContain(URL);
      }
      // The final notice says it is the last chance.
      expect(rendered[2]!.text).not.toBe(rendered[0]!.text);
    },
  );
});

describe("existing templates", () => {
  it("without a locale, the footer follows the translation fallback", async () => {
    // Auth emails may pass no locale; the logo and help link must match the
    // language the content falls back to (#851 review).
    const { html, subject } = await getTemplate({
      id: EmailTemplate.MAGIC_LINK,
      variables: { url: "https://app.baynun.example/api/auth/magic-link" },
    });
    const fallback = /\p{Script=Arabic}/u.test(subject) ? "ar" : "en";

    expect(html).toContain(`/images/logo-${fallback}.png`);
    expect(html).toContain(
      `href="https://app.baynun.example/${fallback}/docs"`,
    );
  });

  it.each(LOCALES)("set dir for $locale", async ({ locale, dir }) => {
    const { html } = await getTemplate({
      id: EmailTemplate.CONFIRM_EMAIL,
      locale,
      variables: { url: URL },
    });

    expect(html).toMatch(new RegExp(`<html[^>]*dir="${dir}"`));
  });
});

describe("weekly report (issue #512)", () => {
  const variables = {
    url: `${URL}/acme/analytics?period=7`,
    settingsUrl: `${URL}/acme/settings`,
    workspace: "Acme",
    period: "29 November to 5 December 2026",
    conversations: "128",
    previousConversations: "97",
    resolutionRate: "82%",
    handedOff: "14",
    unanswered: "6",
    topics: ["shipping (41)", "returns (22)"],
  };

  describe.each(LOCALES)("$locale", ({ locale, dir }) => {
    it("renders the numbers, topics, one button and the opt-out link", async () => {
      const { html, text, subject } = await getTemplate({
        id: EmailTemplate.WEEKLY_REPORT,
        locale,
        variables,
      });

      expect(html).toMatch(new RegExp(`<html[^>]*lang="${locale}"`));
      expect(html).toMatch(new RegExp(`<html[^>]*dir="${dir}"`));
      for (const value of ["128", "97", "82%", "14", "shipping (41)"]) {
        expect(text).toContain(value);
      }
      expect(text).toContain(variables.url);
      expect(html).toContain(`href="${variables.settingsUrl}"`);
      expect(html.match(BUTTON)).toHaveLength(1);
      expect(EMOJI.test(subject)).toBe(false);
      expect(subject.length).toBeLessThanOrEqual(60);
    });
  });

  it("says so without conversations or topics", async () => {
    const { text } = await getTemplate({
      id: EmailTemplate.WEEKLY_REPORT,
      locale: "en",
      variables: { ...variables, resolutionRate: "", topics: [] },
    });
    expect(text).toContain("no conversations this week");
    expect(text).toContain("No analysed topics this week.");
  });

  it("has a translated subject", async () => {
    const [ar, en] = await Promise.all(
      (["ar", "en"] as const).map((locale) =>
        getTemplate({ id: EmailTemplate.WEEKLY_REPORT, locale, variables }),
      ),
    );
    expect(ar!.subject).not.toBe(en!.subject);
    expect(ar!.subject).toMatch(/\p{Script=Arabic}/u);
  });
});

describe("AI margin alert (issue #588)", () => {
  const variables = {
    url: "https://app.baynun.example/admin/margins?month=2026-12",
    period: "2026-12",
    threshold: "50%",
    workspaces: [
      { name: "Acme", margin: "32%", revenue: "$26.40", cost: "$17.95" },
      { name: "Noor", margin: "", revenue: "$0.00", cost: "$4.10" },
    ],
    totalSpend: "$1,240.00",
    spendCap: "$1,000.00",
  };

  describe.each(LOCALES)("$locale", ({ locale, dir }) => {
    it("renders each workspace, the cap and one button", async () => {
      const { html, text, subject } = await getTemplate({
        id: EmailTemplate.AI_MARGIN_ALERT,
        locale,
        variables,
      });

      expect(html).toMatch(new RegExp(`<html[^>]*lang="${locale}"`));
      expect(html).toMatch(new RegExp(`<html[^>]*dir="${dir}"`));
      for (const value of ["Acme", "32%", "$17.95", "Noor", "$4.10"]) {
        expect(text).toContain(value);
      }
      expect(text).toContain("$1,240.00");
      expect(text).toContain("$1,000.00");
      expect(text).toContain(variables.url);
      expect(html.match(BUTTON)).toHaveLength(1);
      expect(EMOJI.test(subject)).toBe(false);
      expect(subject.length).toBeLessThanOrEqual(60);
      expect(text).not.toMatch(/\{\{|\}\}/);
    });
  });

  it("leaves out the cap line when it was not crossed", async () => {
    const { text } = await getTemplate({
      id: EmailTemplate.AI_MARGIN_ALERT,
      locale: "en",
      variables: { ...variables, totalSpend: "", spendCap: "" },
    });
    expect(text).not.toContain("monthly cap");
    expect(text).toContain("no revenue");
  });

  it("has a translated subject", async () => {
    const [ar, en] = await Promise.all(
      (["ar", "en"] as const).map((locale) =>
        getTemplate({ id: EmailTemplate.AI_MARGIN_ALERT, locale, variables }),
      ),
    );
    expect(ar!.subject).not.toBe(en!.subject);
    expect(ar!.subject).toMatch(/\p{Script=Arabic}/u);
  });
});

describe("waitlist emails (issue #582)", () => {
  const WAITLIST = [
    EmailTemplate.WAITLIST_CONFIRM,
    EmailTemplate.WAITLIST_INVITE,
    EmailTemplate.WAITLIST_LAUNCH,
  ] as const;

  describe.each(LOCALES)("$locale", ({ locale }) => {
    it.each(WAITLIST)("%s links the action and unsubscribe", async (id) => {
      const { html, text } = await getTemplate({
        id,
        locale,
        variables: { url: URL, unsubscribeUrl: `${URL}/leave` },
      });
      expect(text).toContain(URL);
      expect(html).toContain(`href="${URL}/leave"`);
      expect(html.match(BUTTON)).toHaveLength(1);
    });
  });
});

describe("health digest (issue #586)", () => {
  const variables: EmailVariables[typeof EmailTemplate.HEALTH_DIGEST] = {
    url: "https://app.baynun.example/admin/health",
    week: "2026-W50",
    needHelp: 2,
    total: 40,
    workspaces: [
      {
        name: "Acme",
        score: 15,
        reasons: [
          {
            signal: "payments",
            reason: "failed",
            points: 20,
            values: { count: 1 },
          },
          {
            signal: "conversations",
            reason: "dropped",
            points: 10,
            values: { count: 3, previous: 12 },
          },
        ],
      },
      {
        name: "Noor",
        score: 57,
        reasons: [
          {
            signal: "handover",
            reason: "high",
            points: 15,
            values: { percent: 60, count: 6, total: 10 },
          },
        ],
      },
    ],
  };

  describe.each(LOCALES)("$locale", ({ locale, dir }) => {
    it("renders each store, its score, its reasons and one button", async () => {
      const { html, text, subject } = await getTemplate({
        id: EmailTemplate.HEALTH_DIGEST,
        locale,
        variables,
      });

      expect(html).toMatch(new RegExp(`<html[^>]*lang="${locale}"`));
      expect(html).toMatch(new RegExp(`<html[^>]*dir="${dir}"`));
      for (const value of ["Acme", "15/100", "Noor", "57/100", "12", "60"]) {
        expect(text).toContain(value);
      }
      expect(text).toContain("−20");
      if (locale === "en") {
        expect(text).toContain(
          "Failed payments or past-due subscriptions: 1 (−20)",
        );
        expect(text).toContain("Conversations fell from 12 to 3 this week");
      }
      expect(text).toContain(variables.url);
      expect(html.match(BUTTON)).toHaveLength(1);
      expect(EMOJI.test(subject)).toBe(false);
      expect(subject.length).toBeLessThanOrEqual(60);
      expect(text).not.toMatch(/\{\{|\}\}|healthReasons\./);
    });
  });

  it("says so when every store is healthy", async () => {
    const { text } = await getTemplate({
      id: EmailTemplate.HEALTH_DIGEST,
      locale: "en",
      variables: { ...variables, needHelp: 0, workspaces: [] },
    });
    expect(text).toContain("Every store scores healthy");
  });

  it("has a translated subject", async () => {
    const [ar, en] = await Promise.all(
      (["ar", "en"] as const).map((locale) =>
        getTemplate({ id: EmailTemplate.HEALTH_DIGEST, locale, variables }),
      ),
    );
    expect(ar!.subject).not.toBe(en!.subject);
    expect(ar!.subject).toMatch(/\p{Script=Arabic}/u);
  });
});

describe("win-back (issue #585)", () => {
  it.each(LOCALES)(
    "links the unsubscribe page in $locale",
    async ({ locale }) => {
      const { html, text } = await getTemplate({
        id: EmailTemplate.WIN_BACK,
        locale,
        variables: { url: URL, unsubscribeUrl: `${URL}/out` },
      });

      expect(html).toContain(`href="${URL}/out"`);
      expect(text).toContain(`${URL}/out`);
    },
  );
});
