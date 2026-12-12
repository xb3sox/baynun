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
 * Wasil's SAR catalog (#350, #115). Costs are in halalas, BEFORE 15% VAT;
 * checkout charges `addVat(cost)`. Annual = 10 x monthly ("2 months free");
 * never a separately invented price. Monthly quotas come from
 * `PLAN_ENTITLEMENTS`, the limits the product enforces.
 */
const SAR = "sar";
const ANNUAL_MONTHS_CHARGED = 10;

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

const sarPlanVariants = (plan: string, monthlyHalalas: number) =>
  [
    {
      id: `${plan}-month-sar`,
      cost: monthlyHalalas,
      currency: SAR,
      type: BillingType.FLAT,
      interval: RecurringInterval.MONTH,
      model: BillingModel.RECURRING,
    },
    {
      id: `${plan}-year-sar`,
      cost: monthlyHalalas * ANNUAL_MONTHS_CHARGED,
      currency: SAR,
      type: BillingType.FLAT,
      interval: RecurringInterval.YEAR,
      model: BillingModel.RECURRING,
    },
  ] as const;

export const config = billingConfigSchema.parse({
  plans: [
    {
      id: BillingPlan.FREE,
      name: "plan.free.name",
      description: "plan.free.description",
      features: Object.values(FEATURES[BillingPlan.FREE]),
      variants: [
        {
          id: "free-month-sar",
          cost: 0,
          currency: SAR,
          type: BillingType.FLAT,
          interval: RecurringInterval.MONTH,
          model: BillingModel.RECURRING,
        },
      ],
    },
    {
      id: BillingPlan.STARTER,
      name: "plan.starter.name",
      description: "plan.starter.description",
      badge: "plan.starter.badge",
      features: Object.values(FEATURES[BillingPlan.STARTER]),
      variants: sarPlanVariants(BillingPlan.STARTER, 14_900),
    },
    {
      id: BillingPlan.GROWTH,
      name: "plan.growth.name",
      description: "plan.growth.description",
      features: Object.values(FEATURES[BillingPlan.GROWTH]),
      variants: sarPlanVariants(BillingPlan.GROWTH, 44_900),
    },
  ],
  // Owner-set top-up packs (#412). Halalas, VAT included and charged as is,
  // unlike plan prices, which are pre-VAT and get VAT added at checkout.
  topUpPacks: [
    { id: "topup-1000", credits: 1_000, cost: 4_900, currency: "sar" },
    { id: "topup-5000", credits: 5_000, cost: 19_900, currency: "sar" },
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
