import { BillingPlan } from "../types";

/** Feature keys shown per plan; labels live in billing.json `feature.*`. */
const FREE_FEATURES = {
  WEBSITE_WIDGET: "WEBSITE_WIDGET",
  CITED_ANSWERS: "CITED_ANSWERS",
  HUMAN_HANDOFF: "HUMAN_HANDOFF",
} as const;

const STARTER_FEATURES = {
  ...FREE_FEATURES,
  WHATSAPP: "WHATSAPP",
  ORDER_LOOKUP: "ORDER_LOOKUP",
} as const;

const GROWTH_FEATURES = {
  ...STARTER_FEATURES,
  ANALYTICS: "ANALYTICS",
  APPOINTMENTS: "APPOINTMENTS",
  NO_BRANDING: "NO_BRANDING",
} as const;

export const FEATURES = {
  [BillingPlan.FREE]: FREE_FEATURES,
  [BillingPlan.STARTER]: STARTER_FEATURES,
  [BillingPlan.GROWTH]: GROWTH_FEATURES,
} as const;

export type Feature = (typeof GROWTH_FEATURES)[keyof typeof GROWTH_FEATURES];
