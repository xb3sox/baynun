import { describe, expect, it } from "vitest";

import { BRAND } from "@workspace/shared/constants";

import { EmailTemplate } from "../types";
import { fixtures } from "./fixtures";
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

const renderSample = <Id extends keyof typeof fixtures>(
  id: Id,
  locale: string,
) => getTemplate({ id, locale, variables: fixtures[id] });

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

describe("account emails", () => {
  // The limits set in `packages/auth/src/server.ts`, pinned by packages/api `auth-link-limits.test.ts`.
  it.each([
    [EmailTemplate.RESET_PASSWORD, "works for one hour", "لمدة ساعة"],
    [EmailTemplate.CONFIRM_EMAIL, "works for one hour", "لمدة ساعة"],
    [EmailTemplate.CHANGE_EMAIL, "works for one hour", "لمدة ساعة"],
    [EmailTemplate.DELETE_ACCOUNT, "works for 24 hours", "لمدة 24 ساعة"],
    [EmailTemplate.MAGIC_LINK, "within 5 minutes", "خلال 5 دقائق"],
    [EmailTemplate.SIGN_IN_OTP, "within 5 minutes", "خلال 5 دقائق"],
    [EmailTemplate.ORGANIZATION_INVITATION, "works for two days", "يومين"],
  ] as const)("%s says how long it works", async (id, en, ar) => {
    expect((await renderSample(id, "en")).text).toContain(en);
    expect((await renderSample(id, "ar")).text).toContain(ar);
  });

  describe.each(LOCALES)("$locale", ({ locale }) => {
    it.each([EmailTemplate.CHANGE_EMAIL, EmailTemplate.DELETE_ACCOUNT])(
      "%s leads who did not ask for it to a new password",
      async (id) => {
        const { html, text } = await renderSample(id, locale);
        const page = `https://app.baynun.example/${locale}/auth/password/forgot`;
        expect(html).toMatch(
          new RegExp(`<a [^>]*href="${page}"[^>]*>[^<]+</a>`),
        );
        expect(text).toContain(page);
        expect(html.match(BUTTON)).toHaveLength(1);
      },
    );
  });

  it.each(LOCALES)(
    "an invitation says whose it is by address too, in $locale",
    async ({ locale }) => {
      const { html, text } = await renderSample(
        EmailTemplate.ORGANIZATION_INVITATION,
        locale,
      );
      for (const body of [html, text]) {
        expect(body).toContain(
          "\u2068سارة\u2069 (\u2068sara@reef.example\u2069)",
        );
      }
    },
  );

  it("prints the button's address as one link that parts between its pieces", async () => {
    const { url } = fixtures[EmailTemplate.CONFIRM_EMAIL];
    const { html } = await renderSample(EmailTemplate.CONFIRM_EMAIL, "en");
    const [, printed = ""] =
      html.match(/<a href="[^"]*"[^>]*>(https:.*?)<\/a>/) ?? [];
    expect(printed).toContain("https://<wbr/>app.baynun.example/<wbr/>api/");
    expect(printed).toContain("verify-email?<wbr/>token=");
    // Nothing but tags between the pieces: a copied address still works.
    expect(printed.replaceAll("<wbr/>", "").replaceAll("&amp;", "&")).toBe(url);
  });
});

describe("the address to copy", () => {
  const COPIED = [
    EmailTemplate.CHANGE_EMAIL,
    EmailTemplate.CONFIRM_EMAIL,
    EmailTemplate.DELETE_ACCOUNT,
    EmailTemplate.MAGIC_LINK,
    EmailTemplate.ORGANIZATION_INVITATION,
    EmailTemplate.RESET_PASSWORD,
  ] as const;

  describe.each([
    { locale: "ar", side: "right" },
    { locale: "en", side: "left" },
  ])("$locale", ({ locale, side }) => {
    it.each(COPIED)("%s ends with it, under its label", async (id) => {
      const { html } = await renderSample(id, locale);
      const card = [...html.matchAll(/<p\b([^>]*)>(.*?)<\/p>/gs)];
      const address = card.findIndex(([, , words]) =>
        words!.includes("<wbr/>"),
      );
      expect(card[address]![1]).toContain('dir="ltr"');
      expect(card[address]![1]).toContain(`text-align:${side}`);
      // Only the footer comes after it, whose words every email has.
      const footer = (await renderSample(EmailTemplate.SIGN_IN_OTP, locale))
        .html;
      for (const [, , words] of card.slice(address + 1)) {
        expect(footer).toContain(words);
      }
    });
  });
});

describe("appointment notice (issue #145)", () => {
  const body = "Your appointment has been cancelled.";
  const appointment = {
    store: "Al Reef Store",
    service: "Haircut",
    at: "2030-01-03T10:30:00.000Z",
    timeZone: "Asia/Riyadh",
  };
  const notice = (
    locale: string,
    status: "confirmed" | "rescheduled" | "rejected" | "cancelled",
  ) =>
    getTemplate({
      id: EmailTemplate.APPOINTMENT_NOTICE,
      locale,
      variables: { body, appointment: { ...appointment, status } },
    });

  it.each([
    ["confirmed", "is confirmed", "تم تأكيد موعدك"],
    ["rescheduled", "has a new time", "وقت جديد لموعدك"],
    ["rejected", "cannot take this appointment", "تعذّر قبول موعدك"],
    ["cancelled", "is cancelled", "تم إلغاء موعدك"],
  ] as const)("%s: the title says the news and the shop", async (...news) => {
    const [status, en, ar] = news;
    for (const [locale, words] of [
      ["en", en],
      ["ar", ar],
    ] as const) {
      const { html, subject, text } = await notice(locale, status);
      const [, title] = html.match(/<h1[^>]*>(.*?)<\/h1>/s) ?? [];
      expect(title).toContain(words);
      expect(title).toContain("Al Reef Store");
      expect(subject).toContain(words);
      expect(subject).toContain("Al Reef Store");
      expect(text).not.toContain(body);
    }
  });

  it("gives the time only of an appointment that stands", async () => {
    const [stands, moved, cancelled, rejected] = await Promise.all([
      notice("en", "confirmed"),
      notice("en", "rescheduled"),
      notice("en", "cancelled"),
      notice("en", "rejected"),
    ]);
    for (const { text } of [stands, moved]) {
      expect(text.replaceAll("\u00a0", " ")).toContain(
        "Thursday, 3 January 2030",
      );
      expect(text).toContain("1:30 pm · Riyadh time");
      expect(text).toContain("Haircut");
    }
    for (const { text } of [cancelled, rejected]) {
      expect(text).not.toMatch(/2030|1:30/);
    }
  });

  it("asks for no reply, since none arrives", async () => {
    const [en, ar] = await Promise.all([
      notice("en", "confirmed"),
      notice("ar", "confirmed"),
    ]);
    expect(en.text).toContain("Replies to this email do not arrive.");
    expect(ar.text).toContain("الردود على هذه الرسالة لا تصلنا.");
  });

  it("is the shop's own email in both languages, whatever the news", async () => {
    for (const { locale, dir } of LOCALES) {
      for (const status of [
        "confirmed",
        "rescheduled",
        "rejected",
        "cancelled",
      ] as const) {
        const { html, subject, text } = await notice(locale, status);
        expect(html).toMatch(new RegExp(`<html[^>]*lang="${locale}"`));
        expect(html).toMatch(new RegExp(`<html[^>]*dir="${dir}"`));
        expect(html.match(/<h1/g)).toHaveLength(1);
        expect(html).not.toContain("<img");
        expect(html).not.toMatch(BUTTON);
        expect(html).toContain("prefers-color-scheme:dark");
        expect(html).not.toMatch(/\drem\b/);
        expect(`${subject}${text}`).not.toMatch(
          /baynun|بَيْنُون|[!！]|\{\{|undefined/i,
        );
        expect(text).toContain("\u2068Al Reef Store\u2069");
        expect(subject.length).toBeLessThanOrEqual(62);
      }
    }
  });

  it("keeps the names people typed as text", async () => {
    const EVIL =
      '</strong><img src=x onerror=alert(1)><a href="https://evil.example">y</a>\u202E\r\nz';
    const { html, subject } = await getTemplate({
      id: EmailTemplate.APPOINTMENT_NOTICE,
      locale: "ar",
      variables: {
        body,
        appointment: {
          ...appointment,
          status: "confirmed",
          store: EVIL,
          service: EVIL,
        },
      },
    });
    expect(html).not.toContain("<img");
    expect(html).not.toContain('href="https://evil.example"');
    expect(html.match(/&lt;img src=x onerror=alert\(1\)&gt;/g)).toHaveLength(2);
    expect(html).not.toContain("\u202E");
    expect(subject).not.toMatch(/[\r\n\u202E]/);
  });

  it.each([{ timeZone: "Mars/Base" }, { at: "soon" }, { at: null }])(
    "shows the stored notice when its time cannot be read: %o",
    async (unreadable) => {
      const { html, text } = await getTemplate({
        id: EmailTemplate.APPOINTMENT_NOTICE,
        locale: "en",
        variables: {
          body,
          appointment: { ...appointment, ...unreadable, status: "confirmed" },
        },
      });
      expect(html).toContain("is confirmed</h1>");
      expect(text).toContain(body);
    },
  );

  it("without them, shows the notice as it is stored", async () => {
    const { html, subject, text } = await getTemplate({
      id: EmailTemplate.APPOINTMENT_NOTICE,
      locale: "en",
      variables: { body },
    });
    expect(subject).toBe("An update on your appointment");
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).not.toContain("<img");
    expect(text).toContain(body);
    expect(text).not.toMatch(/undefined|\{\{/);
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
      for (const value of ["128 (97 ", "82%", "14"]) {
        expect(text).toContain(value);
      }
      // A topic is a name and its count, each in its own column.
      expect(text).toContain("\u2068shipping\u2069: 41");
      expect(html).toMatch(
        /data-fact-label[^>]*>\u2068returns\u2069<\/td><td[^>]*data-fact-value[^>]*>22<\/td>/,
      );
      expect(text).toContain(variables.url);
      expect(html).toContain(`href="${variables.settingsUrl}"`);
      expect(html.match(BUTTON)).toHaveLength(1);
      expect(EMOJI.test(subject)).toBe(false);
      expect(subject.length).toBeLessThanOrEqual(60);
    });
  });

  it("compares the rows whose week before is known", async () => {
    const report = (previous?: typeof before) =>
      getTemplate({
        id: EmailTemplate.WEEKLY_REPORT,
        locale: "en",
        variables: { ...variables, previous },
      });
    const before = { resolutionRate: "", handedOff: "20", unanswered: "9" };

    expect((await report()).text.match(/the week before/g)).toHaveLength(1);
    const { text } = await report(before);
    expect(text).toContain("14 (20 the week before)");
    expect(text).toContain("6 (9 the week before)");
    // No conversations then, so no rate to compare with.
    expect(text).toMatch(/82%$/m);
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

  it("calls the stores the riskiest only when others are left out", async () => {
    const intro = async (needHelp: number) =>
      (
        await getTemplate({
          id: EmailTemplate.HEALTH_DIGEST,
          locale: "en",
          variables: { ...variables, needHelp },
        })
      ).text;
    expect(await intro(2)).toContain("2 of 40 stores score below healthy:");
    expect(await intro(14)).toContain("The riskiest:");
  });

  it("links a store whose page is known", async () => {
    const [first, ...others] = variables.workspaces;
    const url = "https://app.baynun.example/admin/organizations/1";
    const { html, text } = await getTemplate({
      id: EmailTemplate.HEALTH_DIGEST,
      locale: "en",
      variables: { ...variables, workspaces: [{ ...first!, url }, ...others] },
    });
    expect(html).toMatch(
      new RegExp(`<a [^>]*href="${url}"[^>]*>\u2068Acme\u2069</a>`),
    );
    expect(html).toContain(">\u2068Noor\u2069</td>");
    expect(text).toContain(url);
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

describe("facts", () => {
  const receipt = (locale: string) =>
    getTemplate({
      id: EmailTemplate.PAYMENT_RECEIPT,
      locale,
      variables: lifecycle[EmailTemplate.PAYMENT_RECEIPT],
    });

  it("read as one line each in the text version", async () => {
    const { text } = await receipt("en");
    expect(text.replace(/[\u2066-\u2069]/g, "")).toContain(
      "Amount: SAR 449\nPlan: Pro\nDate: 5 December 2026",
    );
  });

  it.each([
    { locale: "ar", side: "left" },
    { locale: "en", side: "right" },
  ])("put the values on the $side in $locale", async ({ locale, side }) => {
    const { html } = await receipt(locale);
    const values = html.match(/<td[^>]*data-fact-value[^>]*>/g) ?? [];
    expect(values).toHaveLength(3);
    for (const cell of values) {
      expect(cell).toContain(`align="${side}"`);
      expect(cell).toContain(`text-align:${side}`);
    }
  });

  it("say each value once", async () => {
    for (const id of [
      EmailTemplate.PAYMENT_RECEIPT,
      EmailTemplate.PAYMENT_FAILED,
      EmailTemplate.PRICE_CHANGE,
      EmailTemplate.RENEWAL_NOTICE,
      EmailTemplate.RENEWAL_OVERDUE,
    ] as const) {
      const { url: _, ...values } = lifecycle[id];
      const { text } = await getTemplate({
        id,
        locale: "en",
        variables: lifecycle[id],
      });
      for (const value of Object.values(values)) {
        if (value === "first") continue;
        const times = text.split(value).length - 1;
        expect({ id, value, times }).toEqual({ id, value, times: 1 });
      }
    }
  });
});

describe("contact form", () => {
  const form = (email: string) =>
    getTemplate({
      id: EmailTemplate.CONTACT_FORM,
      locale: "en",
      variables: { url: URL, name: "Noor", email, message: "One\nTwo" },
    });

  it("answers with one click, only to a plain address", async () => {
    expect((await form("noor@example.com")).html).toContain(
      'href="mailto:noor@example.com"',
    );
    const odd = await form("noor@example.com?bcc=all@example.com");
    expect(odd.html).not.toContain('href="mailto:noor@');
    expect(odd.text).toContain("noor@example.com?bcc=all@example.com");
  });

  it("keeps the sender's line breaks", async () => {
    const { html, text } = await form("noor@example.com");
    expect(html).toMatch(/<div[^>]*>One<\/div><div[^>]*>Two<\/div>/);
    expect(text).toContain("One\nTwo");
  });
});

describe("reply to a visitor", () => {
  const reply = (locale: string, store: string) =>
    getTemplate({
      id: EmailTemplate.VISITOR_REPLY,
      locale,
      variables: {
        store,
        message: "Yes, we have it.\nCome by today.",
        unsubscribeUrl: `${URL}/stop?token=a`,
      },
    });

  it("is in the shop's language, with the reply and a way out", async () => {
    const ar = await reply("ar", "متجر الريف");
    const en = await reply("en", "Al Reef Store");

    expect(ar.html).toMatch(/<html[^>]*dir="rtl"[^>]*lang="ar"/);
    expect(ar.subject).toBe("رد جديد من \u2068متجر الريف\u2069");
    expect(ar.text).toContain("إيقاف رسائل البريد عن هذه المحادثة");
    expect(en.html).toMatch(/<html[^>]*dir="ltr"[^>]*lang="en"/);
    expect(en.subject).toBe("New reply from \u2068Al Reef Store\u2069");
    expect(en.text).toContain("Stop emails about this conversation");
    // The email has no reply address of the shop's, so it says where to write.
    expect(ar.text).toContain("للرد، افتح المحادثة");
    expect(en.text).toContain("To answer, open the chat");
    for (const { html, text } of [ar, en]) {
      expect(text).toContain("Yes, we have it.\nCome by today.");
      expect(html).toContain(`href="${URL}/stop?token=a"`);
      expect(text).toContain(`${URL}/stop?token=a`);
      // A link to a page that asks first is not the email's button.
      expect(html).not.toMatch(BUTTON);
    }
  });

  it.each(LOCALES)(
    "cuts a long name in the $locale subject only",
    async ({ locale }) => {
      const name = "مؤسّسةُ ركنِ الرِّيفِ للعُودِ والعُطورِ الشَّرقيّةِ والهَدايا";
      const { subject, text } = await reply(locale, name);

      expect(subject).toMatch(/…\u2069$/);
      expect([...new Intl.Segmenter().segment(subject)].length).toBeLessThan(
        60,
      );
      // The cut never parts a letter from its vowel mark.
      const kept = subject.slice(subject.indexOf("\u2068") + 1, -2);
      expect(name.startsWith(kept)).toBe(true);
      expect(name.slice(kept.length)).not.toMatch(/^\p{M}/u);
      expect(text).toContain(name);
    },
  );

  it("cannot add a header through the name", async () => {
    const { subject } = await reply("en", "Shop\r\nBcc: all@example.com\0");
    expect(subject).not.toMatch(/\p{Cc}/u);
  });
});
