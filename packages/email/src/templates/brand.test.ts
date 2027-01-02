import { describe, expect, it } from "vitest";

import { BRAND } from "@workspace/shared/constants";

import { EmailTemplate } from "../types";
import { fixtures } from "./fixtures";
import { getTemplate } from "./index";

/**
 * Every email against docs/BRAND.md (issue #1059): one logo in the email's
 * language, the approved voice, and values from people that stay text.
 */

const LOCALES = [
  { locale: "ar", dir: "rtl", align: "right", name: BRAND.nameAr },
  { locale: "en", dir: "ltr", align: "left", name: BRAND.name },
] as const;

const ALL = Object.values(EmailTemplate);

/** A store writes to its own customer here: not a Baynun email. */
const UNBRANDED = new Set<EmailTemplate>([
  EmailTemplate.APPOINTMENT_NOTICE,
  EmailTemplate.VISITOR_REPLY,
]);
/** Their wording belongs to #1028. */
const QUOTA = new Set<EmailTemplate>([
  EmailTemplate.QUOTA_WARNING,
  EmailTemplate.QUOTA_REACHED,
]);
const VOICE = ALL.filter((id) => !QUOTA.has(id));

const render = (id: EmailTemplate, locale: string) =>
  getTemplate({ id, locale, variables: fixtures[id] });

const images = (html: string) => html.match(/<img\b[^>]*>/g) ?? [];

/** BRAND §2, §3, §6 and §7.5, as far as a pattern can hold them. */
const NEVER = {
  en: /[!]|\bassistants?\b|\bhand(ed|s|ing)?[ -]?(off|to|a)\b|escalat|organi[sz]ation|\bbeta\b|magic|seamless|revolution|guarantee|in minutes|instant|24\/7|every store|open to all|nothing to worry|sorry to see|whatsapp|shopify|salla|connect your store/i,
  ar: /[!！]|مساعدك|تسليم|سلّم|منظمة|مؤسسة|النسخة التجريبية|سحري|ثوري|مضمون|خلال دقائق فقط|لكل المتاجر|لا داعي للقلق|يؤسفنا|عفو|بوت|دردشة|واتساب|سلة|زد|اربط متجرك|أهلًا|قريبًا سيرد/u,
} as const;

describe.each(LOCALES)("brand in $locale", ({ locale, dir, align, name }) => {
  it.each(ALL)("%s has one logo, in its language", async (id) => {
    const { html, text, subject } = await render(id, locale);
    if (UNBRANDED.has(id)) {
      expect(images(html)).toEqual([]);
      const words = `${subject}\n${text.replace(/https?:\/\/\S+/g, "")}`;
      expect(words).not.toMatch(/baynun|بَيْنُون/i);
      return;
    }
    const [logo, ...more] = images(html);
    expect(more).toEqual([]);
    expect(logo).toContain(
      `src="https://app.baynun.example/images/logo-${locale}.png"`,
    );
    // Images blocked: the name shows, in the email's language.
    expect(logo).toContain(`alt="${name}"`);
  });

  it.each(ALL)("%s sets direction inside the body too", async (id) => {
    const { html } = await render(id, locale);
    const body = html.slice(html.indexOf("<body"));
    // Webmail drops <html> and <body>, so the card carries them itself.
    expect(body.slice(body.indexOf(">") + 1)).toMatch(
      new RegExp(`<\\w+[^>]*dir="${dir}"[^>]*text-align:${align}`),
    );
    expect(html).toMatch(new RegExp(`<html[^>]*lang="${locale}"`));
    const bodyTag = html.match(/<body[^>]*>/)?.[0];
    expect(bodyTag).toContain(`dir="${dir}"`);
    expect(bodyTag).toContain(`lang="${locale}"`);
  });

  it.each(ALL)("%s is ready for dark mode", async (id) => {
    const { html } = await render(id, locale);
    expect(html).toContain('name="color-scheme" content="light dark"');
    expect(html).toContain("prefers-color-scheme:dark");
  });

  // Older Outlook ignores `rem`, and Gmail cuts an email at 102 KB.
  it.each(ALL)("%s has sizes in px and stays small", async (id) => {
    const { html } = await render(id, locale);
    expect(html).not.toMatch(/\drem\b/);
    expect(Buffer.byteLength(html)).toBeLessThan(40_000);
  });

  it.each(ALL)("%s has one heading, written the same in text", async (id) => {
    const { html, text } = await render(id, locale);
    const headings = [...html.matchAll(/<h1[^>]*>(.*?)<\/h1>/gs)];
    expect(headings).toHaveLength(1);
    const words = headings[0]![1]!
      .replace(/<!-- -->|<\/?span[^>]*>/g, "")
      .replace(/&#x27;/g, "'")
      .replace(/\s+/g, " ");
    expect(words).not.toMatch(/[<>]/);
    expect(text.replace(/\s+/g, " ")).toContain(words);
  });

  it.each(ALL)("%s opens with its preview line", async (id) => {
    const { html } = await render(id, locale);
    const preview = html.indexOf("data-skip-in-text");
    expect(preview).toBeGreaterThan(0);
    const logo = html.indexOf("<img");
    if (logo > 0) expect(preview).toBeLessThan(logo);
  });

  it.each(ALL)("%s never letter-spaces words", async (id) => {
    const { html } = await render(id, locale);
    const spaced = html.match(/<(\w+)[^>]*letter-spacing:[^>]*>/g) ?? [];
    // Only the digits of the sign-in code.
    expect(spaced.filter((tag) => !tag.startsWith("<code"))).toEqual([]);
  });

  it.each(VOICE)("%s follows the voice", async (id) => {
    const { subject, text } = await render(id, locale);
    // The admins' margin alert names the cost of the WhatsApp channel.
    const words =
      id === EmailTemplate.AI_MARGIN_ALERT
        ? subject
        : text.replace(/https?:\/\/\S+/g, "");
    expect(`${subject}\n${words}`).not.toMatch(NEVER[locale]);
    expect(subject.length).toBeLessThanOrEqual(60);
    expect(`${subject}${text}`).not.toMatch(/\{\{|\}\}|undefined/);
  });

  it.each([
    EmailTemplate.WAITLIST_CONFIRM,
    EmailTemplate.WAITLIST_INVITE,
    EmailTemplate.WAITLIST_LAUNCH,
  ])("%s says invited stores only", async (id) => {
    const { text } = await render(id, locale);
    expect(text).toMatch(
      locale === "ar" ? /للمتاجر المدعوة فقط/ : /open to invited stores only/,
    );
  });

  it("welcomes with what Baynun is, and promises no workspace", async () => {
    const { subject, text } = await render(EmailTemplate.WELCOME, locale);
    expect(text).toContain(
      locale === "ar"
        ? "وكيل ذكي لخدمة العملاء"
        : "AI customer agent for your website",
    );
    expect(`${subject}${text}`).not.toMatch(/workspace|مساحة/);
  });
});

describe("values from people", () => {
  const EVIL =
    '</strong><bold>x</bold><img src=x onerror=alert(1)><a href="https://evil.example">y</a>\u202E\r\nz';
  const hostile = {
    [EmailTemplate.ORGANIZATION_INVITATION]: {
      ...fixtures[EmailTemplate.ORGANIZATION_INVITATION],
      inviter: EVIL,
      inviterEmail: EVIL,
      organization: EVIL,
    },
    [EmailTemplate.CHANGE_EMAIL]: {
      ...fixtures[EmailTemplate.CHANGE_EMAIL],
      newEmail: EVIL,
    },
    [EmailTemplate.HANDOFF_WAITING]: {
      ...fixtures[EmailTemplate.HANDOFF_WAITING],
      agent: EVIL,
      workspace: EVIL,
    },
    [EmailTemplate.SECURITY_ALERT]: {
      ...fixtures[EmailTemplate.SECURITY_ALERT],
      device: EVIL,
    },
    [EmailTemplate.WEEKLY_REPORT]: {
      ...fixtures[EmailTemplate.WEEKLY_REPORT],
      workspace: EVIL,
      topics: [EVIL],
    },
    [EmailTemplate.CONTACT_FORM]: {
      ...fixtures[EmailTemplate.CONTACT_FORM],
      name: EVIL,
      email: EVIL,
      message: EVIL,
    },
    [EmailTemplate.AI_MARGIN_ALERT]: {
      ...fixtures[EmailTemplate.AI_MARGIN_ALERT],
      workspaces: [{ name: EVIL, margin: "1%", revenue: "$1", cost: "$1" }],
    },
    [EmailTemplate.HEALTH_DIGEST]: {
      ...fixtures[EmailTemplate.HEALTH_DIGEST],
      workspaces: [{ name: EVIL, score: 1, reasons: [] }],
    },
    [EmailTemplate.APPOINTMENT_NOTICE]: { body: EVIL },
    [EmailTemplate.VISITOR_REPLY]: {
      ...fixtures[EmailTemplate.VISITOR_REPLY],
      store: EVIL,
      message: EVIL,
    },
  };
  const ids = Object.keys(hostile) as (keyof typeof hostile)[];

  describe.each(LOCALES)("$locale", ({ locale }) => {
    it.each(ids)("%s keeps them as text", async (id) => {
      const evil = await getTemplate({ id, locale, variables: hostile[id] });

      expect(images(evil.html).length).toBeLessThanOrEqual(1);
      expect(evil.html).not.toContain('href="https://evil.example"');
      expect(evil.html).toContain("&lt;bold&gt;x&lt;/bold&gt;");
      expect(evil.html).toContain("&lt;img src=x onerror=alert(1)&gt;");
      expect(evil.html).not.toContain("<bold");
      // Nor turned into the template's own bold.
      expect(evil.html).not.toMatch(/<strong[^>]*>x<\/strong>/);
      // An override in a name must not reverse the text after it.
      expect(evil.html).not.toContain("\u202E");
      expect(evil.subject).not.toMatch(/[\r\n]/);
    });
  });

  it.each([
    [EmailTemplate.HANDOFF_WAITING, "Al Reef Store"],
    [EmailTemplate.HANDOFF_WAITING, "Noor Boutique"],
    [EmailTemplate.ORGANIZATION_INVITATION, "Al Reef Store"],
    [EmailTemplate.WEEKLY_REPORT, "Al Reef Store"],
    [EmailTemplate.HEALTH_DIGEST, "Al Reef Store"],
    [EmailTemplate.AI_MARGIN_ALERT, "Noor Boutique"],
    [EmailTemplate.SECURITY_ALERT, "Chrome on macOS"],
    [EmailTemplate.CHANGE_EMAIL, "new.owner@example.com"],
    [EmailTemplate.VISITOR_REPLY, "Al Reef Store"],
  ] as const)(
    "%s keeps the direction of a Latin name in Arabic",
    async (id, value) => {
      const { html, text } = await render(id, "ar");
      expect(html).toContain(`\u2068${value}\u2069`);
      expect(text).toContain(`\u2068${value}\u2069`);
    },
  );

  // Windows draws bold Latin heavier than the bold Arabic beside it.
  it.each([
    [
      "24 Al Reef",
      '<span style="font-weight:600">\u206824 Al Reef\u2069</span>',
    ],
    ["متجر الريف", "\u2068متجر الريف\u2069"],
  ])("weighs %s like the rest of an Arabic title", async (store, name) => {
    const { html } = await getTemplate({
      id: EmailTemplate.VISITOR_REPLY,
      locale: "ar",
      variables: { ...fixtures[EmailTemplate.VISITOR_REPLY], store },
    });
    expect(html).toMatch(/<h1[^>]*font-weight:700/);
    expect(html).toContain(`>رد جديد من ${name}</h1>`);
  });
});

describe("codes and amounts inside Arabic", () => {
  it("keep their left-to-right order", async () => {
    const margins = await getTemplate({
      id: EmailTemplate.AI_MARGIN_ALERT,
      locale: "ar",
      variables: fixtures[EmailTemplate.AI_MARGIN_ALERT],
    });
    const health = await getTemplate({
      id: EmailTemplate.HEALTH_DIGEST,
      locale: "ar",
      variables: fixtures[EmailTemplate.HEALTH_DIGEST],
    });

    for (const value of ["$26.40", "$17.95", "$1,240.00"]) {
      expect(margins.text).toContain(`\u2066${value}\u2069`);
    }
    expect(health.text).toContain("\u206625/100\u2069");
  });

  it.each([
    [EmailTemplate.TRIAL_ENDING, "12\u00a0January\u00a02027"],
    [EmailTemplate.EXPORT_READY, "12\u00a0December\u00a02026"],
  ])("%s keeps its date on one line", async (id, date) => {
    expect((await render(id, "en")).html).toContain(date);
    expect((await render(id, "ar")).html).toContain(date);
  });

  it("let a date with its weekday and time wrap around the date", async () => {
    const { html } = await getTemplate({
      id: EmailTemplate.TRIAL_ENDING,
      locale: "ar",
      variables: {
        ...fixtures[EmailTemplate.TRIAL_ENDING],
        endsOn: "الخميس، 30 سبتمبر 2027 في 11:30 م",
      },
    });
    expect(html).toContain("الخميس، 30\u00a0سبتمبر\u00a02027 في 11:30 م</h1>");
  });

  it("name the month and the week as a person reads them", async () => {
    const [margins, health] = await Promise.all([
      render(EmailTemplate.AI_MARGIN_ALERT, "ar"),
      render(EmailTemplate.HEALTH_DIGEST, "ar"),
    ]);
    expect(margins.text).toContain("ديسمبر 2026");
    expect(health.text).toContain("أسبوع 7 ديسمبر 2026");
    expect(margins.text + health.text).not.toMatch(/2026-(?:12|W50)/);
  });

  it("keep a minus sign before its number", async () => {
    const [{ text: margins }, { text: health }] = await Promise.all([
      getTemplate({
        id: EmailTemplate.AI_MARGIN_ALERT,
        locale: "ar",
        variables: {
          ...fixtures[EmailTemplate.AI_MARGIN_ALERT],
          workspaces: [
            { name: "متجر", margin: "-12%", revenue: "$1", cost: "$2" },
          ],
        },
      }),
      render(EmailTemplate.HEALTH_DIGEST, "ar"),
    ]);
    expect(margins).toContain("\u2066-12%\u2069");
    expect(health).toContain("(\u200e−20)");
  });

  const lines = "نعم، المقاس متوفر.\nIs it the L (blue)?\n1234";

  it.each([
    [EmailTemplate.APPOINTMENT_NOTICE, { body: lines }],
    [
      EmailTemplate.VISITOR_REPLY,
      { ...fixtures[EmailTemplate.VISITOR_REPLY], message: lines },
    ],
    [
      EmailTemplate.CONTACT_FORM,
      { ...fixtures[EmailTemplate.CONTACT_FORM], message: lines },
    ],
  ] as const)(
    "%s lets each line of a message set its own direction",
    async (id, variables) => {
      const { html } = await getTemplate({ id, locale: "ar", variables });
      // One side for all of it, so only the marks at a line's end move.
      expect(html).toMatch(
        /<div data-message="true" dir="rtl"[^>]*text-align:\s*right[^>]*><div dir="rtl">نعم، المقاس متوفر\.<\/div><div dir="ltr">Is it the L \(blue\)\?<\/div><div>1234<\/div><\/div>/,
      );
    },
  );
});
