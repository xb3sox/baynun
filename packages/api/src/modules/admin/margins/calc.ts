/**
 * AI cost vs revenue per workspace and UTC month (#588): pure arithmetic,
 * no database. Everything is reported in USD: AI costs are metered in USD
 * (`ai_cost_event`), WhatsApp template fees are estimated in USD from a rate
 * card, and SAR revenue (halalas) is converted at a configured fixed rate
 * (`BILLING_SAR_PER_USD`, default the 3.75 peg). Revenue that is in neither
 * currency is left out and its currency listed, never guessed.
 */

export const WHATSAPP_CATEGORIES = [
  "marketing",
  "utility",
  "authentication",
] as const;

export type WhatsAppCategory = (typeof WHATSAPP_CATEGORIES)[number];

/** SAR is pegged to the dollar at 3.75. */
export const DEFAULT_SAR_PER_USD = 3.75;
export const DEFAULT_ALERT_MARGIN_PERCENT = 50;
/** Below this monthly cost (USD) a workspace never alerts: noise, not loss. */
export const DEFAULT_MIN_ALERT_COST_USD = 1;
/**
 * Estimated USD per delivered template message, by category (Meta's
 * per-message pricing for Saudi Arabia numbers; verify against the current
 * rate card and override with `WHATSAPP_TEMPLATE_FEES_USD`). Service replies
 * inside the 24h window are free and not counted.
 */
export const DEFAULT_WHATSAPP_FEES_USD: Record<WhatsAppCategory, number> = {
  marketing: 0.0455,
  utility: 0.0115,
  authentication: 0.0115,
};

export interface MarginConfig {
  /** A workspace alerts when its gross margin drops below this percent. */
  alertMarginPercent: number;
  /** Platform-wide monthly AI spend cap (USD); null: no cap alert. */
  monthlySpendCapUsd: number | null;
  sarPerUsd: number;
  whatsappFeesUsd: Record<WhatsAppCategory, number>;
  minAlertCostUsd: number;
}

/**
 * Reads `AI_MARGIN_ALERT_PERCENT`, `AI_MONTHLY_SPEND_CAP_USD`,
 * `BILLING_SAR_PER_USD` and `WHATSAPP_TEMPLATE_FEES_USD`.
 */
export type MarginEnv = Readonly<Record<string, string | undefined>>;

/** The margin settings from the environment; malformed values fall back. */
export function marginConfigFromEnv(
  source: MarginEnv = process.env,
): MarginConfig {
  const percent = toNumber(source.AI_MARGIN_ALERT_PERCENT);
  const cap = toNumber(source.AI_MONTHLY_SPEND_CAP_USD);
  const rate = toNumber(source.BILLING_SAR_PER_USD);
  return {
    alertMarginPercent:
      percent !== null && percent >= 0 && percent <= 100
        ? percent
        : DEFAULT_ALERT_MARGIN_PERCENT,
    monthlySpendCapUsd: cap !== null && cap > 0 ? cap : null,
    sarPerUsd: rate !== null && rate > 0 ? rate : DEFAULT_SAR_PER_USD,
    whatsappFeesUsd: parseWhatsAppFees(source.WHATSAPP_TEMPLATE_FEES_USD),
    minAlertCostUsd: DEFAULT_MIN_ALERT_COST_USD,
  };
}

/**
 * `marketing=0.0455,utility=0.0115`: categories not listed keep the default
 * rate; a malformed entry makes the whole value fall back to the defaults.
 */
export function parseWhatsAppFees(
  raw: string | undefined,
): Record<WhatsAppCategory, number> {
  const fees = { ...DEFAULT_WHATSAPP_FEES_USD };
  if (!raw?.trim()) return fees;
  for (const entry of raw.split(",")) {
    const [name, value] = entry.split("=").map((part) => part.trim());
    const fee = toNumber(value);
    if (!isCategory(name) || fee === null || fee < 0) {
      return { ...DEFAULT_WHATSAPP_FEES_USD };
    }
    fees[name] = fee;
  }
  return fees;
}

/** `YYYY-MM` of the UTC month `at` falls in. */
export const marginPeriod = (at: Date) =>
  `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, "0")}`;

/** `[start, end)` of a `YYYY-MM` UTC month. */
export function monthBounds(period: string): { start: Date; end: Date } {
  const [year = 1970, month = 1] = period.split("-").map(Number);
  return {
    start: new Date(Date.UTC(year, month - 1, 1)),
    end: new Date(Date.UTC(year, month, 1)),
  };
}

/** Converts minor units (halalas, cents) to USD; null for other currencies. */
export function minorToUsd(
  amountMinor: number,
  currency: string,
  sarPerUsd: number,
): number | null {
  const code = currency.trim().toLowerCase();
  if (code === "usd") return amountMinor / 100;
  if (code === "sar") return amountMinor / 100 / sarPerUsd;
  return null;
}

/** A paid amount earned evenly over `[startsAt, endsAt)` (a paid period). */
export interface SpreadRevenue {
  workspaceId: string;
  amountMinor: number;
  currency: string;
  startsAt: Date;
  endsAt: Date;
}

/** A recurring price active over `[activeFrom, activeTo)`, per month. */
export interface RateRevenue {
  workspaceId: string;
  monthlyMinor: number;
  currency: string;
  activeFrom: Date;
  activeTo: Date;
}

/** Money received once, inside the month (one-time plans, top-ups). */
export interface CashRevenue {
  workspaceId: string;
  amountMinor: number;
  currency: string;
}

export interface WhatsAppTemplateCount {
  workspaceId: string;
  /** Null when the template was deleted: charged at the marketing rate. */
  category: string | null;
  count: number;
}

export interface MarginInput {
  period: string;
  workspaces: { id: string; name: string }[];
  aiCosts: { workspaceId: string; costUsd: number }[];
  whatsapp: WhatsAppTemplateCount[];
  spread: SpreadRevenue[];
  rates: RateRevenue[];
  cash: CashRevenue[];
  config: MarginConfig;
  /**
   * Revenue is earned up to this instant, like costs, which are
   * month-to-date: in the current month the margin compares like with like.
   * Defaults to the end of the month (no clipping).
   */
  now?: Date;
}

export interface MarginRow {
  workspaceId: string;
  name: string;
  aiCostUsd: number;
  whatsappMessages: number;
  whatsappFeesUsd: number;
  revenueUsd: number;
  grossMarginUsd: number;
  /** Null without revenue (any cost is then a loss). */
  marginPercent: number | null;
  belowThreshold: boolean;
}

export interface MarginTotals {
  aiCostUsd: number;
  whatsappFeesUsd: number;
  revenueUsd: number;
  grossMarginUsd: number;
  marginPercent: number | null;
}

export interface MarginReport {
  period: string;
  rows: MarginRow[];
  totals: MarginTotals;
  thresholds: {
    alertMarginPercent: number;
    monthlySpendCapUsd: number | null;
    minAlertCostUsd: number;
  };
  /** Total AI spend has reached the platform cap. */
  overSpendCap: boolean;
  sarPerUsd: number;
  /** Revenue currencies that could not be converted (left out). */
  unconvertedCurrencies: string[];
  /** Revenue billed to a reference that is no workspace (e.g. a user). */
  unattributedRevenueUsd: number;
}

interface Acc {
  aiCostUsd: number;
  whatsappMessages: number;
  whatsappFeesUsd: number;
  revenueUsd: number;
}

/**
 * The month's AI cost, WhatsApp fees, revenue and gross margin per
 * workspace, worst margin first, with platform totals.
 */
export function computeMarginReport(input: MarginInput): MarginReport {
  const { config } = input;
  const { start, end } = monthBounds(input.period);
  const monthMs = end.getTime() - start.getTime();
  // Earned so far: the current month only up to now.
  const earnedTo =
    input.now && input.now.getTime() < end.getTime() ? input.now : end;
  const acc = new Map<string, Acc>();
  const unconverted = new Set<string>();
  const get = (id: string) => {
    let entry = acc.get(id);
    if (!entry) {
      entry = {
        aiCostUsd: 0,
        whatsappMessages: 0,
        whatsappFeesUsd: 0,
        revenueUsd: 0,
      };
      acc.set(id, entry);
    }
    return entry;
  };
  const addRevenue = (id: string, minor: number, currency: string) => {
    if (minor === 0) return;
    const usd = minorToUsd(minor, currency, config.sarPerUsd);
    if (usd === null) {
      unconverted.add(currency.toLowerCase());
      return;
    }
    get(id).revenueUsd += usd;
  };

  for (const cost of input.aiCosts)
    get(cost.workspaceId).aiCostUsd += cost.costUsd;
  for (const sent of input.whatsapp) {
    const entry = get(sent.workspaceId);
    const category = whatsappCategoryOf(sent.category);
    entry.whatsappMessages += sent.count;
    entry.whatsappFeesUsd += sent.count * config.whatsappFeesUsd[category];
  }
  for (const item of input.spread) {
    const length = item.endsAt.getTime() - item.startsAt.getTime();
    if (length <= 0) continue;
    const share =
      overlapMs(item.startsAt, item.endsAt, start, earnedTo) / length;
    addRevenue(item.workspaceId, item.amountMinor * share, item.currency);
  }
  for (const item of input.rates) {
    // The monthly price times the share of this month it was active.
    const share =
      overlapMs(item.activeFrom, item.activeTo, start, earnedTo) / monthMs;
    addRevenue(item.workspaceId, item.monthlyMinor * share, item.currency);
  }
  for (const item of input.cash) {
    addRevenue(item.workspaceId, item.amountMinor, item.currency);
  }

  const names = new Map(input.workspaces.map((w) => [w.id, w.name]));
  // Billed to a user (personal billing) or a deleted workspace: shown as a
  // total, never silently dropped.
  const unattributedRevenueUsd = usd(
    [...acc]
      .filter(([id]) => !names.has(id))
      .reduce((total, [, entry]) => total + entry.revenueUsd, 0),
  );
  const rows: MarginRow[] = [...acc]
    .filter(([id]) => names.has(id))
    .map(([workspaceId, entry]) => {
      const cost = entry.aiCostUsd + entry.whatsappFeesUsd;
      const marginPercent = percentOf(
        entry.revenueUsd - cost,
        entry.revenueUsd,
      );
      return {
        workspaceId,
        name: names.get(workspaceId)!,
        aiCostUsd: usd(entry.aiCostUsd),
        whatsappMessages: entry.whatsappMessages,
        whatsappFeesUsd: usd(entry.whatsappFeesUsd),
        revenueUsd: usd(entry.revenueUsd),
        grossMarginUsd: usd(entry.revenueUsd - cost),
        marginPercent,
        belowThreshold:
          cost >= config.minAlertCostUsd &&
          (marginPercent === null || marginPercent < config.alertMarginPercent),
      };
    })
    .filter(
      (row) =>
        row.aiCostUsd > 0 || row.whatsappFeesUsd > 0 || row.revenueUsd > 0,
    )
    .sort(byWorstMargin);

  const sum = (pick: (row: MarginRow) => number) =>
    usd(rows.reduce((total, row) => total + pick(row), 0));
  const totals: MarginTotals = {
    aiCostUsd: sum((row) => row.aiCostUsd),
    whatsappFeesUsd: sum((row) => row.whatsappFeesUsd),
    revenueUsd: sum((row) => row.revenueUsd),
    grossMarginUsd: sum((row) => row.grossMarginUsd),
    marginPercent: null,
  };
  totals.marginPercent = percentOf(totals.grossMarginUsd, totals.revenueUsd);

  return {
    period: input.period,
    rows,
    totals,
    thresholds: {
      alertMarginPercent: config.alertMarginPercent,
      monthlySpendCapUsd: config.monthlySpendCapUsd,
      minAlertCostUsd: config.minAlertCostUsd,
    },
    overSpendCap:
      config.monthlySpendCapUsd !== null &&
      totals.aiCostUsd >= config.monthlySpendCapUsd,
    sarPerUsd: config.sarPerUsd,
    unconvertedCurrencies: [...unconverted].sort(),
    unattributedRevenueUsd,
  };
}

/** A template's fee category; a deleted template counts as marketing. */
export function whatsappCategoryOf(
  category: string | null | undefined,
): WhatsAppCategory {
  return isCategory(category) ? category : "marketing";
}

function overlapMs(from: Date, to: Date, start: Date, end: Date): number {
  const lo = Math.max(from.getTime(), start.getTime());
  const hi = Math.min(to.getTime(), end.getTime());
  return Math.max(0, hi - lo);
}

/** Rows with no revenue first (most cost first), then lowest margin. */
function byWorstMargin(a: MarginRow, b: MarginRow): number {
  if (a.marginPercent === null || b.marginPercent === null) {
    if (a.marginPercent === b.marginPercent) {
      return (
        b.aiCostUsd + b.whatsappFeesUsd - (a.aiCostUsd + a.whatsappFeesUsd)
      );
    }
    return a.marginPercent === null ? -1 : 1;
  }
  return a.marginPercent - b.marginPercent || a.name.localeCompare(b.name);
}

function percentOf(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return Math.round((part / whole) * 1000) / 10;
}

/** USD to 4 decimals: AI costs are fractions of a cent per turn. */
const usd = (value: number) => Math.round(value * 10_000) / 10_000;

function toNumber(value: string | undefined): number | null {
  if (value === undefined || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isCategory(
  value: string | null | undefined,
): value is WhatsAppCategory {
  return (WHATSAPP_CATEGORIES as readonly string[]).includes(value ?? "");
}
