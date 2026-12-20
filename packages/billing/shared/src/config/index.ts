import {
  BillingModel,
  BillingPlan,
  RecurringInterval,
  SubscriptionStatus,
  MobileStore,
  BillingType,
} from "../types";
import { FEATURES } from "./features";
import { billingConfigSchema } from "./schema";

import type { BillingConfig } from "./schema";

/**
 * Standard KSA VAT rate, 15% since 1 July 2020, in basis points so all math
 * stays in integers. The ZATCA invoice split reads the same constant.
 */
export const VAT_RATE_BASIS_POINTS = 1500;

/**
 * Server-side switch for paid checkout. Off until the owner turns payments
 * on (with `claims.paymentsLive` on the web), so a SAR price in the catalog
 * is not by itself a way to take real money.
 */
export const PAID_CHECKOUT_ENABLED: boolean = false;

/**
 * Currencies plans are sold in (#902). SAR (#350, #115) in halalas, BEFORE
 * 15% VAT, checkout charges `addVat(cost)`; USD in cents, no VAT (the seller
 * is a US company, not VAT-registered). Annual = 10 x monthly ("2 months
 * free"); never a separately invented price. Monthly quotas come from
 * `PLAN_ENTITLEMENTS`, the limits the product enforces, the same for every
 * currency: a plan's variants differ in price only.
 */
export const Currency = {
  SAR: "sar",
  USD: "usd",
} as const;
export type Currency = (typeof Currency)[keyof typeof Currency];

const SAR = Currency.SAR;
const ANNUAL_MONTHS_CHARGED = 10;

/** Monthly list price of each paid plan, in its currency's minor unit. */
const MONTHLY_PRICES = {
  [BillingPlan.STARTER]: { [Currency.SAR]: 14_900, [Currency.USD]: 3_900 },
  [BillingPlan.GROWTH]: { [Currency.SAR]: 44_900, [Currency.USD]: 11_900 },
} as const satisfies Record<string, Record<Currency, number>>;

/** Whether checkout adds KSA VAT on top of a price in `currency`. */
export const isVatCharged = (currency: string) =>
  currency.toLowerCase() === Currency.SAR;

/**
 * The currency a visitor sees by default (#902): SAR inside Saudi Arabia,
 * USD outside. An unknown country (no trusted proxy header) shows SAR, the
 * launch market; the pricing page also offers a manual switch.
 */
export const currencyForCountry = (country?: string | null): Currency =>
  !country || country.toUpperCase() === "SA" ? Currency.SAR : Currency.USD;

/**
 * Founding-50 (#350, revised 2026-12-11): the first 50 stores that sign
 * before 1 February 2027 (Riyadh time) pay 50% off their plan for 24 months,
 * at the plan's quota as it is when they sign. Moyasar checkout and
 * renewals charge `foundingPrice()` to a workspace holding one of the
 * `stores` seats (#689); the seat count is bounded in the database too.
 */
export const FOUNDING_OFFER = {
  percentOff: 50,
  stores: 50,
  months: 24,
  signBefore: new Date("2027-02-01T00:00:00+03:00"),
} as const;

/** Whether the Founding-50 offer still takes new stores at `now`. */
export const isFoundingOfferOpen = (now: Date = new Date()) =>
  now.getTime() < FOUNDING_OFFER.signBefore.getTime();

/** A paid plan's monthly and yearly variants in one currency. */
export const planVariants = (
  plan: keyof typeof MONTHLY_PRICES,
  currency: Currency,
) => {
  const monthly = MONTHLY_PRICES[plan][currency];
  return [
    {
      id: `${plan}-month-${currency}`,
      cost: monthly,
      currency,
      type: BillingType.FLAT,
      interval: RecurringInterval.MONTH,
      model: BillingModel.RECURRING,
    },
    {
      id: `${plan}-year-${currency}`,
      cost: monthly * ANNUAL_MONTHS_CHARGED,
      currency,
      type: BillingType.FLAT,
      interval: RecurringInterval.YEAR,
      model: BillingModel.RECURRING,
    },
  ] as const;
};

const paidPlanVariants = (plan: keyof typeof MONTHLY_PRICES) =>
  Object.values(Currency).flatMap((currency) => planVariants(plan, currency));

export const config = billingConfigSchema.parse({
  plans: [
    {
      id: BillingPlan.FREE,
      name: "plan.free.name",
      description: "plan.free.description",
      features: Object.values(FEATURES[BillingPlan.FREE]),
      variants: Object.values(Currency).map((currency) => ({
        id: `free-month-${currency}`,
        cost: 0,
        currency,
        type: BillingType.FLAT,
        interval: RecurringInterval.MONTH,
        model: BillingModel.RECURRING,
      })),
    },
    {
      id: BillingPlan.STARTER,
      name: "plan.starter.name",
      description: "plan.starter.description",
      badge: "plan.starter.badge",
      features: Object.values(FEATURES[BillingPlan.STARTER]),
      variants: paidPlanVariants(BillingPlan.STARTER),
    },
    {
      id: BillingPlan.GROWTH,
      name: "plan.growth.name",
      description: "plan.growth.description",
      features: Object.values(FEATURES[BillingPlan.GROWTH]),
      variants: paidPlanVariants(BillingPlan.GROWTH),
    },
  ],
  // Owner-set top-up packs (#412). Halalas, VAT included and charged as is,
  // unlike plan prices, which are pre-VAT and get VAT added at checkout.
  topUpPacks: [
    { id: "topup-1000", credits: 1_000, cost: 4_900, currency: SAR },
    { id: "topup-5000", credits: 5_000, cost: 19_900, currency: SAR },
  ],
}) satisfies BillingConfig;

export * from "./entitlements";
export * from "./features";
export * from "./schema";

export const ACTIVE_SUBSCRIPTION_STATUSES = [
  SubscriptionStatus.ACTIVE,
  SubscriptionStatus.TRIALING,
];

/**
 * Stores whose subscription rows are paid periods with no provider-side
 * renewal (Moyasar invoices): active only until `periodEndsAt`.
 */
export const PERIOD_BOUND_STORES: readonly string[] = ["moyasar"];

export const MOBILE_STORE_LINKS = {
  [MobileStore.APP_STORE]: "https://apps.apple.com/account/subscriptions",
  [MobileStore.PLAY_STORE]:
    "https://play.google.com/store/account/subscriptions",
} as const satisfies Record<MobileStore, string>;
