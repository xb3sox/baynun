/**
 * Customer health score (#586): pure rules, no database. Each workspace
 * starts at 100 and loses the points of every risk signal it shows, so the
 * score is explained by the signals' contributions, which always add up:
 * `score = 100 - sum(points)`. The weights add up to 100, so the score is
 * 0 to 100. Lower is riskier.
 */

/** The signals, in the order they are shown. */
export const HEALTH_SIGNALS = [
  "activation",
  "conversations",
  "handover",
  "quota",
  "ownerLogin",
  "payments",
] as const;

export type HealthSignal = (typeof HEALTH_SIGNALS)[number];

/** Most points each signal can take off; they add up to 100. */
export const HEALTH_WEIGHTS: Record<HealthSignal, number> = {
  activation: 20,
  conversations: 20,
  handover: 15,
  quota: 10,
  ownerLogin: 15,
  payments: 20,
};

/** The rules' thresholds; see each `score*` rule. */
export const HEALTH_THRESHOLDS = {
  /** Below this many conversations in 7 days is "low". */
  lowWeeklyConversations: 5,
  /** A week at or below this share of the previous one has "dropped". */
  dropShare: 0.5,
  /** The handover rate needs this many conversations in 7 days. */
  minHandoverConversations: 5,
  /** Handover rate (0 to 1) that costs part, and all, of its weight. */
  handoverWatch: 0.25,
  handoverHigh: 0.5,
  /** Share of the monthly AI quota used that costs part of its weight. */
  quotaWatch: 0.8,
  /** Days since an owner was last signed in: part, then all, of its weight. */
  ownerIdleWatchDays: 14,
  ownerIdleHighDays: 30,
  /** Failed payments count for this many days. */
  failedPaymentDays: 30,
} as const;

/**
 * Every reason a signal can give, fine first: the translation keys under
 * `healthReasons.<signal>` (common namespace, both locales).
 */
export const HEALTH_REASONS = {
  activation: ["activated", "notActivated"],
  conversations: ["ok", "low", "dropped", "none"],
  handover: ["tooFew", "ok", "elevated", "high"],
  quota: ["noLimit", "ok", "near", "reached"],
  ownerLogin: ["unknown", "recent", "idle", "idleLong"],
  payments: ["ok", "failed"],
} as const satisfies Record<HealthSignal, readonly string[]>;

type ReasonOf<Signal extends HealthSignal> =
  (typeof HEALTH_REASONS)[Signal][number];

/** Scores below these are "at risk", then "watch"; the rest "healthy". */
export const HEALTH_LEVEL_BELOW = { atRisk: 50, watch: 75 } as const;

export const HEALTH_LEVELS = ["at_risk", "watch", "healthy"] as const;

export type HealthLevel = (typeof HEALTH_LEVELS)[number];

/** The facts one workspace is scored on, all read from the database. */
export interface HealthMetrics {
  /** It has had at least one cited (sourced, not refused) AI answer. */
  activated: boolean;
  /** Customer conversations (not the playground) in the last 7 days. */
  conversations7d: number;
  /** The same, in the 7 days before that. */
  conversationsPrev7d: number;
  /** Of `conversations7d`, those a person took part in (a handoff). */
  handedOver7d: number;
  /** AI credits used this UTC month, and the enforced limit. */
  quotaUsed: number;
  quotaLimit: number;
  /** The last time any owner was signed in; null: unknown (no session). */
  ownerLastSeenAt: Date | null;
  /** Failed payments not paid since, plus past-due subscriptions. */
  failedPayments: number;
}

/** One signal's contribution to the score, and why. */
export interface HealthContribution {
  signal: HealthSignal;
  /** Points taken off the score (0 when the signal is fine). */
  points: number;
  /** The most this signal can take off. */
  weight: number;
  /** Why, as a translation key under `healthReasons.<signal>`. */
  reason: string;
  /** The numbers the reason is written with (counts, percents, days). */
  values: Record<string, number>;
}

export interface HealthScore {
  score: number;
  level: HealthLevel;
  contributions: HealthContribution[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The score of one workspace at `now`, with every signal's contribution. */
export function scoreHealth(metrics: HealthMetrics, now: Date): HealthScore {
  const contributions = HEALTH_SIGNALS.map((signal) => {
    const { reason, share } = RULES[signal](metrics, now);
    const weight = HEALTH_WEIGHTS[signal];
    return {
      signal,
      points: Math.round(weight * share),
      weight,
      reason,
      values: VALUES[signal](metrics, now),
    };
  });
  const lost = contributions.reduce((sum, entry) => sum + entry.points, 0);
  const score = Math.max(0, 100 - lost);
  return { score, level: healthLevel(score), contributions };
}

export function healthLevel(score: number): HealthLevel {
  if (score < HEALTH_LEVEL_BELOW.atRisk) return "at_risk";
  if (score < HEALTH_LEVEL_BELOW.watch) return "watch";
  return "healthy";
}

/** Handovers over the week's conversations; null below the minimum. */
export function handoverRate(metrics: HealthMetrics): number | null {
  if (metrics.conversations7d < HEALTH_THRESHOLDS.minHandoverConversations) {
    return null;
  }
  return metrics.handedOver7d / metrics.conversations7d;
}

/** Share of the monthly quota used; null without a limit. */
export function quotaShare(metrics: HealthMetrics): number | null {
  return metrics.quotaLimit > 0 ? metrics.quotaUsed / metrics.quotaLimit : null;
}

/** Whole days since an owner was last signed in; null: unknown. */
export function ownerIdleDays(
  metrics: HealthMetrics,
  now: Date,
): number | null {
  if (!metrics.ownerLastSeenAt) return null;
  return Math.max(
    0,
    Math.floor((now.getTime() - metrics.ownerLastSeenAt.getTime()) / DAY_MS),
  );
}

interface RuleResult<Signal extends HealthSignal> {
  reason: ReasonOf<Signal>;
  /** Share of the weight lost, 0 to 1. */
  share: number;
}

const RULES: {
  [Signal in HealthSignal]: (
    metrics: HealthMetrics,
    now: Date,
  ) => RuleResult<Signal>;
} = {
  // Never gave a cited answer: the store never got value from the agent.
  activation: (metrics) =>
    metrics.activated
      ? { reason: "activated", share: 0 }
      : { reason: "notActivated", share: 1 },

  // No customers talking to it, few, or half as many as the week before.
  conversations: (metrics) => {
    const { conversations7d: current, conversationsPrev7d: previous } = metrics;
    if (current === 0) return { reason: "none", share: 1 };
    if (
      previous >= HEALTH_THRESHOLDS.lowWeeklyConversations &&
      current <= previous * HEALTH_THRESHOLDS.dropShare
    ) {
      return { reason: "dropped", share: 0.5 };
    }
    if (current < HEALTH_THRESHOLDS.lowWeeklyConversations) {
      return { reason: "low", share: 0.5 };
    }
    return { reason: "ok", share: 0 };
  },

  // The AI hands many conversations to a person: it is not answering them.
  handover: (metrics) => {
    const rate = handoverRate(metrics);
    if (rate === null) return { reason: "tooFew", share: 0 };
    if (rate >= HEALTH_THRESHOLDS.handoverHigh) {
      return { reason: "high", share: 1 };
    }
    if (rate >= HEALTH_THRESHOLDS.handoverWatch) {
      return { reason: "elevated", share: 0.5 };
    }
    return { reason: "ok", share: 0 };
  },

  // At the limit AI replies stop; near it they soon will.
  quota: (metrics) => {
    const share = quotaShare(metrics);
    if (share === null) return { reason: "noLimit", share: 0 };
    if (share >= 1) return { reason: "reached", share: 1 };
    if (share >= HEALTH_THRESHOLDS.quotaWatch) {
      return { reason: "near", share: 0.5 };
    }
    return { reason: "ok", share: 0 };
  },

  // Nobody who owns the store looks at it any more.
  ownerLogin: (metrics, now) => {
    const days = ownerIdleDays(metrics, now);
    // No session on record: sign-out deletes it, so this is unknown, not
    // idle, and costs nothing.
    if (days === null) return { reason: "unknown", share: 0 };
    if (days > HEALTH_THRESHOLDS.ownerIdleHighDays) {
      return { reason: "idleLong", share: 1 };
    }
    if (days > HEALTH_THRESHOLDS.ownerIdleWatchDays) {
      return { reason: "idle", share: 0.5 };
    }
    return { reason: "recent", share: 0 };
  },

  // A payment failed (and was not paid since), or a subscription is past due.
  payments: (metrics) =>
    metrics.failedPayments > 0
      ? { reason: "failed", share: 1 }
      : { reason: "ok", share: 0 },
};

const percent = (share: number | null) =>
  share === null ? 0 : Math.round(share * 100);

const VALUES: Record<
  HealthSignal,
  (metrics: HealthMetrics, now: Date) => Record<string, number>
> = {
  activation: () => ({}),
  conversations: (metrics) => ({
    count: metrics.conversations7d,
    previous: metrics.conversationsPrev7d,
  }),
  handover: (metrics) => ({
    percent: percent(handoverRate(metrics)),
    count: metrics.handedOver7d,
    total: metrics.conversations7d,
  }),
  quota: (metrics) => ({
    percent: percent(quotaShare(metrics)),
    used: metrics.quotaUsed,
    limit: metrics.quotaLimit,
  }),
  ownerLogin: (metrics, now) => ({ days: ownerIdleDays(metrics, now) ?? 0 }),
  payments: (metrics) => ({ count: metrics.failedPayments }),
};

export interface HealthRow extends HealthScore {
  workspaceId: string;
  name: string;
  createdAt: Date;
  metrics: HealthMetrics;
}

const paymentPoints = (row: HealthScore) =>
  row.contributions.find((entry) => entry.signal === "payments")?.points ?? 0;

/** Riskiest first: lowest score, then most points lost to payments, then name. */
export function sortByRisk<Row extends HealthRow>(rows: Row[]): Row[] {
  return [...rows].sort(
    (a, b) =>
      a.score - b.score ||
      paymentPoints(b) - paymentPoints(a) ||
      a.name.localeCompare(b.name) ||
      a.workspaceId.localeCompare(b.workspaceId),
  );
}

/** The ISO week `at` falls in (UTC), as `YYYY-Www`: the digest period. */
export function isoWeek(at: Date): string {
  const day = new Date(
    Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()),
  );
  // Thursday of this week decides the year.
  const weekday = day.getUTCDay() || 7;
  day.setUTCDate(day.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((day.getTime() - yearStart) / DAY_MS + 1) / 7);
  return `${day.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}
