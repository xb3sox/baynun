import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { getPricingPlans } from "~/modules/billing/pricing/plans";

import { withoutApprovedHosting } from "./approved-hosting";
import {
  CLAIM_FEATURES,
  CLAIM_KEYS,
  CLAIM_PATTERNS,
  claimKey,
  claims,
} from "./claims";

import type { ClaimFlag, Claims } from "./claims";

interface Tree {
  [key: string]: string | Tree;
}

const FLAGS = Object.keys(claims) as ClaimFlag[];

const read = (locale: string, ns = "marketing") =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../../../packages/i18n/src/translations/${locale}/${ns}.json`,
        import.meta.url,
      ),
      "utf8",
    ),
  ) as Tree;

const flatten = (tree: Tree, prefix = ""): [string, string][] =>
  Object.entries(tree).flatMap(([key, value]) =>
    typeof value === "string"
      ? [[`${prefix}${key}`, value] as [string, string]]
      : flatten(value, `${prefix}${key}.`),
  );

/**
 * The marketing strings that can render under the given claims: every
 * string, except a claim's `Live` variants while that claim is off.
 */
const renderable = (locale: string, state: Claims) => {
  const hidden = new Set(
    FLAGS.filter((flag) => !state[flag]).flatMap((flag) =>
      CLAIM_KEYS[flag].map((key) => claimKey(key, true)),
    ),
  );
  return flatten(read(locale)).filter(([key]) => !hidden.has(key));
};

/**
 * "Not yet" wording for a claim. Once the claim is on, none of it may still
 * render, or the page would contradict its own `Live` copy.
 */
const PENDING_PATTERNS: Partial<Record<ClaimFlag, RegExp>> = {
  whatsappLive: /hasn't launched|لم نطلق/i,
  pricesPublished:
    /prices (?:are )?not published|aren't final|الأسعار لم تُنشر|لم تُعتمد/i,
  paymentsLive: /aren't final|still being decided|لم تُعتمد|قيد الإعداد/i,
};

/**
 * The marketing strings that can render under the given claims, with each
 * claim's "not yet" keys swapped out for its `Live` variants while it is on.
 */
const rendered = (locale: string, state: Claims) => {
  const replaced = new Set(
    FLAGS.filter((flag) => state[flag]).flatMap((flag) => CLAIM_KEYS[flag]),
  );
  return renderable(locale, state).filter(([key]) => !replaced.has(key));
};

/** `WHATSAPP` → `feature.whatsapp`, as the pricing page keys it. */
const featureKey = (feature: string) =>
  `feature.${feature.toLowerCase().replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())}`;

/** `docs/BRAND.md`, the copy rules AI-drafted posts follow. */
const brandGuide = () =>
  readFileSync(new URL("../../../../docs/BRAND.md", import.meta.url), "utf8");

/** The "Social" section of `docs/BRAND.md`. */
const brandSocialSection = () =>
  brandGuide()
    .split(/^## /m)
    .find((section) => /^\d+\. Social\b/.test(section)) ?? "";

/**
 * Wording that has the agent hand a conversation to the team by itself when
 * it can't answer. It doesn't: the refusal is saved and logged as an
 * unresolved question, and the customer asks for a person instead.
 */
const AUTO_HANDOFF =
  /سأحو\u0651?لك|يحو\u0651?ل المحادثة|I'll connect you|hands? (?:the )?(?:conversation|chat) (?:over|to)/gi;

const allOn = Object.fromEntries(FLAGS.map((flag) => [flag, true])) as Record<
  ClaimFlag,
  boolean
>;

describe("claims registry", () => {
  it("ships with only owner-approved claims on (#121)", () => {
    expect(claims).toEqual({
      whatsappLive: false,
      pricesPublished: true,
      paymentsLive: false,
      zatcaLive: false,
      pdplReviewed: false,
      hasCustomerProof: false,
      dataResidency: false,
      orderStatusLive: false,
    });
  });

  it("lists every claim in the social rules of BRAND.md", () => {
    const social = brandSocialSection();
    expect(FLAGS.filter((flag) => !social.includes(`\`${flag}\``))).toEqual([]);
  });

  it("never has the agent hand a chat over by itself in BRAND.md", () => {
    expect(brandGuide().match(AUTO_HANDOFF)).toBeNull();
  });

  it("picks the Live variant only when the claim holds", () => {
    expect(claimKey("landing.pricing.body", false)).toBe(
      "landing.pricing.body",
    );
    expect(claimKey("landing.pricing.body", true)).toBe(
      "landing.pricing.bodyLive",
    );
  });

  describe.each(["ar", "en"])("%s marketing copy", (locale) => {
    const strings = new Map(flatten(read(locale)));

    it("states the Founding-50 terms as built (#121)", () => {
      const founding = strings.get("landing.pricing.founding") ?? "";
      for (const slot of ["stores", "date", "percent", "months"]) {
        expect(founding).toContain(`{{${slot}}}`);
      }
      // Price locked for `FOUNDING_OFFER.months`; plan limits are not.
      expect(founding).toMatch(/price locked|السعر ثابتًا/);
      expect(founding).toMatch(/limits aren't locked|حدود الخطة غير ثابتة/);
      expect(founding).not.toMatch(CLAIM_PATTERNS.paymentsLive);
    });

    it("says who qualifies for Founding-50 and how (#1033)", () => {
      const how = strings.get("landing.pricing.foundingHow") ?? "";
      expect(how).toMatch(/ask us.*before you pay|اطلب.*قبل الدفع/i);
      expect(how).toMatch(/one seat per store|مقعدًا واحدًا لكل متجر/i);
    });

    it("has both variants for every claim-backed key", () => {
      const missing = FLAGS.flatMap((flag) =>
        CLAIM_KEYS[flag].flatMap((key) => [key, claimKey(key, true)]),
      ).filter((key) => !strings.has(key));
      expect(missing).toEqual([]);
    });

    it.each(FLAGS)("renders no %s wording while that claim is off", (flag) => {
      // Every other claim on, so only this flag hides its wording.
      const state = { ...allOn, [flag]: false };
      const offenders = renderable(locale, state)
        .filter(([, text]) => CLAIM_PATTERNS[flag].test(text))
        .map(([key]) => key);
      expect(offenders).toEqual([]);
    });

    it.each(FLAGS.filter((flag) => CLAIM_KEYS[flag].length > 0))(
      "states the %s claim once it is on",
      (flag) => {
        for (const key of CLAIM_KEYS[flag]) {
          expect(strings.get(claimKey(key, true))).toMatch(
            CLAIM_PATTERNS[flag],
          );
        }
      },
    );

    it.each(FLAGS.filter((flag) => PENDING_PATTERNS[flag]))(
      "drops every 'not yet' %s line once that claim is on",
      (flag) => {
        const pending = PENDING_PATTERNS[flag];
        // Every other claim off, so only this flag swaps its copy.
        const state = Object.fromEntries(
          FLAGS.map((other) => [other, other === flag]),
        ) as Record<ClaimFlag, boolean>;
        const offenders = rendered(locale, state)
          .filter(([, text]) => pending?.test(text))
          .map(([key]) => key);
        expect(offenders).toEqual([]);
      },
    );
  });

  describe.each(["ar", "en"])("%s pricing plan copy (billing)", (locale) => {
    const planStrings = flatten(read(locale, "billing")).filter(([key]) =>
      /^(plan|feature)\./.test(key),
    );

    it.each(FLAGS)("renders no %s wording while that claim is off", (flag) => {
      const gated = new Set(
        Object.entries(CLAIM_FEATURES)
          .filter(([, f]) => f === flag)
          .map(([feature]) => featureKey(feature)),
      );
      const offenders = planStrings
        .filter(([key]) => !gated.has(key))
        .filter(([, text]) => CLAIM_PATTERNS[flag].test(text))
        .map(([key]) => key);
      expect(offenders).toEqual([]);
    });
  });
});

/** The plans that show a feature under the given claims. */
const plansListing = (feature: string, state: Claims) =>
  getPricingPlans(undefined, state)
    .filter((plan) => plan.features.includes(feature))
    .map((plan) => plan.id);

/** Owner decisions 2026-12-24: each plan lists what works on day one. */
describe("plan features under the claims (#1032)", () => {
  it("lists order status on no plan while its claim is off", () => {
    expect(plansListing("ORDER_LOOKUP", claims)).toEqual([]);
    expect(
      plansListing("ORDER_LOOKUP", { ...allOn, orderStatusLive: false }),
    ).toEqual([]);
  });

  it("lists order status on Starter and Growth once its claim is on", () => {
    expect(
      plansListing("ORDER_LOOKUP", { ...claims, orderStatusLive: true }),
    ).toEqual(["starter", "growth"]);
  });

  it("lists appointment requests on every plan, whatever the claims", () => {
    for (const state of [claims, allOn]) {
      expect(plansListing("APPOINTMENTS", state)).toEqual([
        "free",
        "starter",
        "growth",
      ]);
    }
  });

  it("sets Starter apart from Free by its limits", () => {
    const launch = { ...claims, whatsappLive: false, orderStatusLive: false };
    const [free, starter] = getPricingPlans(undefined, launch);
    expect(starter?.features).toEqual(free?.features);
    expect([starter?.monthlyConversations, starter?.members]).toEqual([500, 5]);
  });

  it.each(["ar", "en"])(
    "sells appointments as no plan's own (%s)",
    (locale) => {
      const offenders = flatten(read(locale, "billing"))
        .filter(([key]) => /^plan\..*\.description$/.test(key))
        .filter(([, text]) => /appointment|موعد|مواعيد/i.test(text));
      expect(offenders).toEqual([]);
    },
  );
});

/**
 * #911 (owner decision in #121): help and legal pages name no hosting country
 * or region while `dataResidency` is off. Marketing copy is covered above.
 */
describe("hosting location in help and legal copy (#911)", () => {
  const content = new URL(
    "../../../../packages/cms/src/collections/",
    import.meta.url,
  );
  const pages = ["docs", "legal"].flatMap((collection) => {
    const dir = new URL(`${collection}/content/`, content);
    return readdirSync(dir).flatMap((slug) =>
      ["ar", "en"].map(
        (locale) => `${collection}/content/${slug}/${locale}.mdx`,
      ),
    );
  });

  it.skipIf(claims.dataResidency).each(pages)(
    "%s claims no hosting location",
    (page) => {
      const lines = readFileSync(new URL(page, content), "utf8")
        .split("\n")
        .filter((line) =>
          CLAIM_PATTERNS.dataResidency.test(withoutApprovedHosting(line)),
        );
      expect(lines).toEqual([]);
    },
  );
});

it.each([
  "Your data is hosted in Saudi Arabia.",
  "The app is hosted in Ireland. Backups are stored in Saudi Arabia.",
  "Your data is hosted in Germany.",
  "Your data is hosted in Ireland and Saudi Arabia.",
  "Your data is hosted in Ireland or Germany.",
  "تُستضاف بياناتك في السعودية، والنسخ في أيرلندا.",
  "تُستضاف بياناتك في أيرلندا. وتُحفظ النسخ داخل المملكة.",
])("still fails a hosting claim the owner did not approve: %s", (line) => {
  expect(withoutApprovedHosting(line)).toMatch(CLAIM_PATTERNS.dataResidency);
});

it.each(["ar", "en"])("says where data is hosted (%s)", (locale) => {
  for (const page of [
    `docs/content/privacy-and-data/${locale}.mdx`,
    `blog/content/chatbase-vs-baynun/${locale}.mdx`,
  ]) {
    const text = readFileSync(
      new URL(
        `../../../../packages/cms/src/collections/${page}`,
        import.meta.url,
      ),
      "utf8",
    );
    expect(text).toMatch(/Ireland|أيرلندا/);
    expect(text).not.toMatch(
      /haven't published|hasn't published|لم ننشر|لم ينشر/,
    );
  }
});

/** The hosting-location claims in a Markdown text, wrapped lines joined. */
const hostingClaims = (text: string) =>
  withoutApprovedHosting(
    text.replace(/\r?\n(?!\s*(?:\r?\n|[-*]\s|[#|>]|\d+\.))\s*/g, " "),
  )
    // Google's own name for the staging region, not a claim to customers.
    .replaceAll("me-central2 (Dammam)", "me-central2")
    .split("\n")
    .filter((line) => CLAIM_PATTERNS.dataResidency.test(line));

/**
 * #1034: support replies are copied from `docs/runbooks`, so they follow the
 * same rule. Wrapped lines are joined first: a claim may span two of them.
 */
describe("hosting location in runbooks (#1034)", () => {
  const runbooks = new URL("../../../../docs/runbooks/", import.meta.url);

  it
    .skipIf(claims.dataResidency)
    .each(readdirSync(runbooks).filter((file) => file.endsWith(".md")))(
    "%s claims no hosting location",
    (file) => {
      expect(
        hostingClaims(readFileSync(new URL(file, runbooks), "utf8")),
      ).toEqual([]);
    },
  );

  it.each([
    "- **EN:** Primary data is hosted in Saudi Arabia. Providers that process\n  data outside the Kingdom are listed on our sub-processors page.",
    "- **EN:** Primary data is hosted in\n  Saudi Arabia.",
    "- **EN:** Your data is stored in Saudi Arabia.",
    "- **AR:** تستضاف بياناتك في السعودية.",
    "- **AR:** بياناتك مخزنة داخل المملكة.",
    "- **AR:** تُستضاف البيانات الأساسية في السعودية، والمزودون الذين يعالجون\n  البيانات خارج المملكة مذكورون في صفحة المعالجين الفرعيين.",
  ])("fails on the old support answer: %s", (answer) => {
    expect(hostingClaims(answer)).toHaveLength(1);
  });
});

/**
 * What each landing section shows the agent doing (#1057), and the test of the
 * real API that proves it. A section that shows an ability is listed here; an
 * ability sold as a plan feature must also be on every plan.
 */
interface LandingAbility {
  readonly proof: string;
  readonly test: string;
  readonly feature?: string;
}

const LANDING_ABILITIES: Readonly<Record<string, readonly LandingAbility[]>> = {
  // Its line and four films: cited answers, an appointment request, a person.
  hero: [
    {
      proof: "chat-embedding-fallback.test.ts",
      test: "answers from the knowledge base, cites it",
      feature: "CITED_ANSWERS",
    },
    {
      proof: "leads-appointments.test.ts",
      test: "APPT: creates a request",
      feature: "APPOINTMENTS",
    },
    {
      proof: "handoff-state-machine.test.ts",
      test: "built-in escalation (default) moves to waiting",
      feature: "HUMAN_HANDOFF",
    },
  ],
  // Its four rows: waiting, unanswered, appointment, contact details.
  picture: [
    {
      proof: "handoff-state-machine.test.ts",
      test: "built-in escalation (default) moves to waiting",
      feature: "HUMAN_HANDOFF",
    },
    {
      proof: "unanswered-queue.test.ts",
      test: "shows the open count on the Home overview",
    },
    {
      proof: "leads-appointments.test.ts",
      test: "APPT: creates a request",
      feature: "APPOINTMENTS",
    },
    {
      proof: "leads-appointments.test.ts",
      test: "lead with null email linked to a contact",
    },
  ],
  inbox: [
    {
      proof: "handoff-state-machine.test.ts",
      test: "stores visitor messages and makes no AI call while a human handles the conversation",
      feature: "HUMAN_HANDOFF",
    },
  ],
  answers: [
    {
      proof: "chat-embedding-fallback.test.ts",
      test: "answers from the knowledge base, cites it",
      feature: "CITED_ANSWERS",
    },
  ],
  booking: [
    {
      proof: "leads-appointments.test.ts",
      test: "lead + appointment combine",
      feature: "APPOINTMENTS",
    },
    {
      proof: "leads-appointments.test.ts",
      test: "appointment transitions follow the table",
    },
  ],
  steps: [
    {
      proof: "agent-procedures.test.ts",
      test: "picks a procedure, follows its steps in order",
    },
    {
      proof: "handoff-state-machine.test.ts",
      test: "built-in escalation (default) moves to waiting",
      feature: "HUMAN_HANDOFF",
    },
  ],
  gaps: [
    {
      proof: "phase-2-slice-2.test.ts",
      test: "auto-captures unresolved inquiries on refusal and resolves them via one-click Q&A ingestion",
    },
  ],
};

/** Landing copy that shows no ability of its own. */
const LANDING_REST = [
  "example",
  "faq",
  "final",
  "footer",
  "meta",
  "pricing",
  "share",
];

/** Wording for things that are off at launch, or that the agent never does (BRAND §1.2). */
const NEVER_ON_LANDING = {
  ar: /قائمة واحدة|ما يحتاجك|صفحتك الرئيسية|يحجز|24\s*\/\s*7|على مدار الساعة|الأول|الأفضل|100\s*%|لا يخطئ|شوبيفاي|!/,
  en: /\bone list\b|\bbooks?\b|24\s*\/\s*7|around the clock|\bbest\b|100\s*%|never wrong|\bShopify\b|\binstant(?:ly)?\b|escalat|!/i,
} as const;

describe("landing abilities (#1057)", () => {
  const abilities = Object.values(LANDING_ABILITIES).flat();

  it.each(["ar", "en"] as const)(
    "has every %s landing section either proven or without an ability",
    (locale) => {
      const landing = read(locale).landing as Tree;
      expect(Object.keys(landing).sort()).toEqual(
        [...Object.keys(LANDING_ABILITIES), ...LANDING_REST].sort(),
      );
    },
  );

  it.each(abilities)("$proof still proves: $test", ({ proof, test }) => {
    const source = readFileSync(
      new URL(`../../../../packages/api/src/test/${proof}`, import.meta.url),
      "utf8",
    );
    const titles = [...source.matchAll(/^\s*it\("([^"]+)"/gm)].map(
      ([, title]) => title,
    );
    expect(titles.some((title) => title?.includes(test))).toBe(true);
    // A proof that does not run proves nothing.
    expect(source).not.toMatch(/\b(?:describe|it|test)\.(?:skip|only|todo)\b/);
  });

  it.each(["ar", "en"] as const)(
    "names the groups of the sample panel as the dashboard does (%s)",
    (locale) => {
      const { rows } = (read(locale).landing as Tree).picture as {
        rows: Record<string, { kind: string }>;
      };
      const panel = (read(locale, "dashboard").home as Tree)
        .attention as Record<string, string>;
      expect(rows.question?.kind).toBe(panel.unanswered);
      // An unanswered request is not yet an appointment (#1054).
      expect(rows.appointment?.kind).toBe(panel.appointmentRequests);
      expect(rows.lead?.kind).toBe(panel.newLeads);
    },
  );

  it("shows only plan features that every plan has today", () => {
    const features = abilities.flatMap(({ feature }) => feature ?? []);
    for (const feature of new Set(features)) {
      expect(plansListing(feature, claims)).toEqual([
        "free",
        "starter",
        "growth",
      ]);
    }
  });

  it.each(["ar", "en"] as const)("overclaims nothing (%s)", (locale) => {
    const offenders = flatten(read(locale).landing as Tree)
      // Billing terms: how long a discount lasts, not what the agent does.
      .filter(([key]) => !key.startsWith("pricing."))
      .filter(([, text]) => NEVER_ON_LANDING[locale].test(text))
      .map(([key]) => key);
    expect(offenders).toEqual([]);
  });
});
