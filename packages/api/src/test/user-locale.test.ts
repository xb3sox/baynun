/**
 * Issue #1128: the language a person signs up in is kept on their account and
 * the emails sent later use it. Real auth handler and database.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { saveUserLocale } from "@workspace/auth/server";
import { eq, inArray } from "@workspace/db";
import { member, organization, quotaNotice, user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { config } from "@workspace/i18n";

import { appRouter } from "../index";
import { notifyPriceChange } from "../modules/billing/price-change";
import { notifyQuotaThresholds } from "../modules/billing/quota-notice";
import { notifyDowngradeWarning } from "../modules/billing/renewal-downgrade";
import { notifyRenewalNotice } from "../modules/billing/renewal-notice";

vi.mock("@workspace/email/server", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendEmail: async () => undefined,
}));

const ORIGIN = "http://localhost:3000";
const RUN = crypto.randomUUID().slice(0, 8);
const ORG = `locale-${RUN}`;
const emailOf = (label: string) => `locale-${label}-${RUN}@example.com`;
const people = ["english", "arabic", "unknown"] as const;
const signedUp: string[] = [];

const findUser = async (email: string) => {
  const [row] = await db
    .select({ id: user.id, locale: user.locale })
    .from(user)
    .where(eq(user.email, email));
  return row!;
};

const signUp = async (label: string, headers: Record<string, string>) => {
  const email = emailOf(label);
  signedUp.push(email);
  const res = await appRouter.request(`${ORIGIN}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
    body: JSON.stringify({ email, password: "TestPassword123!", name: label }),
  });
  expect(res.status).toBe(200);
  expect(await res.text()).not.toContain('"locale"');
  return findUser(email);
};

beforeAll(async () => {
  process.env.URL ??= ORIGIN;
  await db.insert(organization).values({
    id: ORG,
    name: "Locale",
    slug: ORG,
    createdAt: new Date(),
  });
  await db.insert(user).values(
    people.map((label) => ({
      id: `${ORG}-${label}`,
      name: label,
      email: emailOf(label),
      emailVerified: true,
      locale: { english: "en", arabic: "ar", unknown: null }[label],
    })),
  );
  await db.insert(member).values(
    people.map((label) => ({
      id: `${ORG}-${label}-m`,
      organizationId: ORG,
      userId: `${ORG}-${label}`,
      role: "owner",
      createdAt: new Date(),
    })),
  );
});

afterAll(async () => {
  await db.delete(quotaNotice).where(eq(quotaNotice.workspaceId, ORG));
  await db.delete(organization).where(eq(organization.id, ORG));
  await db
    .delete(user)
    .where(inArray(user.email, [...people.map(emailOf), ...signedUp]));
});

describe("the language of an account (#1128)", () => {
  it.each(["en", "ar"])("is the page's at sign-up (%s)", async (locale) => {
    const created = await signUp(`page-${locale}`, {
      cookie: `locale=${locale}`,
      "accept-language": "ar,en;q=0.5",
    });
    expect(created.locale).toBe(locale);
  });

  it("changes with the switch, and only to a language Baynun has", async () => {
    const { id } = await signUp("switch", { cookie: "locale=ar" });
    await saveUserLocale(id, "en");
    expect((await findUser(emailOf("switch"))).locale).toBe("en");
    await saveUserLocale(id, "xx");
    expect((await findUser(emailOf("switch"))).locale).toBe("en");
  });
});

interface Sent {
  to: string;
  locale: string;
  variables: unknown;
}

const moment = new Date("2027-03-13T12:00:00Z");
const notice = {
  referenceId: ORG,
  invoiceUrl: `${ORIGIN}/invoice`,
  amount: 9_900,
  previousAmount: 8_900,
  currency: "SAR",
  periodEndsAt: moment,
  downgradesAt: moment,
  stage: 0,
};

type Send = (email: Sent) => Promise<void>;
const emails: [string, string, (send: Send) => Promise<unknown>][] = [
  ["limit warning", "resetsOn", (send) => quotaEmail(800, send)],
  ["limit reached", "resetsOn", (send) => quotaEmail(1000, send)],
  [
    "price change",
    "renewsOn",
    (send) => notifyPriceChange(notice as never, { send, isConfigured }),
  ],
  [
    "renewal",
    "renewsOn",
    (send) => notifyRenewalNotice(notice as never, { send, isConfigured }),
  ],
  [
    "overdue renewal",
    "downgradesOn",
    (send) => notifyDowngradeWarning(notice as never, { send, isConfigured }),
  ],
];

const isConfigured = () => true;
const quotaEmail = (used: number, send: Send) =>
  notifyQuotaThresholds(
    {
      workspaceId: ORG,
      quota: {
        used,
        limit: 1000,
        conversationsUsed: 0,
        conversationLimit: 500,
        hasHigherPlan: true,
        checkedAt: moment,
      },
    },
    { send, isConfigured },
  );

describe("emails to the owners of one workspace (#1128)", () => {
  it.each(emails)(
    "the %s email is in each owner's language",
    async (_name, date, notify) => {
      const sent: Sent[] = [];
      await notify(async (email) => {
        sent.push(email);
      });

      const byOwner = Object.fromEntries(sent.map((mail) => [mail.to, mail]));
      expect(byOwner[emailOf("english")]?.locale).toBe("en");
      expect(byOwner[emailOf("arabic")]?.locale).toBe("ar");
      // Not known: as before.
      expect(byOwner[emailOf("unknown")]?.locale).toBe(config.defaultLocale);
      // The dates in it too.
      const dateOf = (label: string) =>
        Reflect.get(Object(byOwner[emailOf(label)]?.variables), date);
      expect(dateOf("english")).toMatch(/Mar|Apr/);
      expect(dateOf("arabic")).toMatch(/مارس|أبريل/);
    },
  );
});
