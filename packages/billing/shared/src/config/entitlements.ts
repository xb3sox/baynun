import { BillingPlan } from "../types";

export interface PlanEntitlements {
  plan: BillingPlan;
  maxAgents: number;
  maxSourcesPerAgent: number;
  /** Workspace members, owner included (Better Auth `membershipLimit`). */
  maxMembers: number;
  /** AI credits per UTC month: the fair-use ceiling under the quota. */
  maxMonthlyMessages: number;
  /** Conversations the agent answers per UTC month: the plan quota (#350). */
  maxMonthlyConversations: number;
  maxStorageBytes: number;
  maxCrawlPages: number;
  allowTools: boolean;
  /** May set an hourly, daily or weekly source re-sync (else manual only). */
  allowScheduledResync: boolean;
  /** May hide the widget's "Powered by" badge (`branding.showPoweredBy`). */
  allowHidePoweredBy: boolean;
  /** Agent web searches and page reads per UTC month (issue #509). */
  maxMonthlyWebLookups: number;
  /** Phone call minutes the agent answers per UTC month (issue #526). */
  maxMonthlyVoiceMinutes: number;
  defaultMonthlySpendCapUsd: number;
  workspaceRequestsPerMinute: number;
}

export const PLAN_ENTITLEMENTS: Record<BillingPlan, PlanEntitlements> = {
  [BillingPlan.FREE]: {
    plan: BillingPlan.FREE,
    maxAgents: 3,
    maxSourcesPerAgent: 20,
    maxMembers: 2,
    maxMonthlyMessages: 100,
    maxMonthlyConversations: 50,
    maxStorageBytes: 25 * 1024 * 1024,
    maxCrawlPages: 10,
    allowTools: false,
    allowScheduledResync: false,
    allowHidePoweredBy: false,
    maxMonthlyWebLookups: 50,
    maxMonthlyVoiceMinutes: 0,
    defaultMonthlySpendCapUsd: 5,
    workspaceRequestsPerMinute: 120,
  },
  [BillingPlan.STARTER]: {
    plan: BillingPlan.STARTER,
    maxAgents: 10,
    maxSourcesPerAgent: 50,
    maxMembers: 5,
    maxMonthlyMessages: 5_000,
    maxMonthlyConversations: 500,
    maxStorageBytes: 500 * 1024 * 1024,
    maxCrawlPages: 50,
    allowTools: true,
    allowScheduledResync: true,
    // The "Powered by" badge stays on Starter; hiding it is Growth (#350).
    allowHidePoweredBy: false,
    maxMonthlyWebLookups: 2_000,
    // #903 proposal (owner to confirm): docs/plans/voice-minute-cost.md.
    maxMonthlyVoiceMinutes: 10,
    defaultMonthlySpendCapUsd: 5,
    workspaceRequestsPerMinute: 300,
  },
  [BillingPlan.GROWTH]: {
    plan: BillingPlan.GROWTH,
    maxAgents: 50,
    maxSourcesPerAgent: 250,
    maxMembers: 15,
    maxMonthlyMessages: 100_000,
    maxMonthlyConversations: 2_000,
    maxStorageBytes: 5 * 1024 * 1024 * 1024,
    maxCrawlPages: 50,
    allowTools: true,
    allowScheduledResync: true,
    allowHidePoweredBy: true,
    maxMonthlyWebLookups: 20_000,
    // #903 proposal (owner to confirm): docs/plans/voice-minute-cost.md.
    maxMonthlyVoiceMinutes: 30,
    defaultMonthlySpendCapUsd: 15,
    workspaceRequestsPerMinute: 1200,
  },
};

/**
 * Worst-case cost of one voice minute in USD (#903): an outbound call to a
 * Saudi mobile over the #481 stack, rounded up. Derivation and sources:
 * docs/plans/voice-minute-cost.md.
 */
export const VOICE_COST_PER_MINUTE_USD = 0.38;

/** Lowest gross margin a paid plan may reach at full use (#903). */
export const MIN_GROSS_MARGIN_AT_FULL_USE = 0.5;

export function getPlanEntitlements(planId?: string | null): PlanEntitlements {
  if (planId === BillingPlan.GROWTH) {
    return PLAN_ENTITLEMENTS[BillingPlan.GROWTH];
  }
  if (planId === BillingPlan.STARTER) {
    return PLAN_ENTITLEMENTS[BillingPlan.STARTER];
  }
  return PLAN_ENTITLEMENTS[BillingPlan.FREE];
}

/** A new workspace gets the top plan's limits for this many days, no card. */
export const TRIAL_DAYS = 14;

/** The plan whose limits a trial grants. */
export const TRIAL_PLAN: BillingPlan = BillingPlan.GROWTH;

/** When a trial started at `start` ends. */
export const trialEndsAtFrom = (start: Date) =>
  new Date(start.getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000);

export interface WorkspaceTrial {
  endsAt: Date;
  isActive: boolean;
}

export interface ResolvedEntitlements {
  limits: PlanEntitlements;
  /** The workspace trial, if it ever had one; null when it never did. */
  trial: WorkspaceTrial | null;
}

/**
 * The limits a workspace gets: its paid plan's, else the trial plan's while
 * the trial runs, else the free plan's.
 */
export function resolveEntitlements({
  plan,
  trialEndsAt,
  now = new Date(),
}: {
  plan?: string | null;
  trialEndsAt: Date | null;
  now?: Date;
}): ResolvedEntitlements {
  const limits = getPlanEntitlements(plan);
  if (!trialEndsAt) return { limits, trial: null };
  const isActive = trialEndsAt.getTime() > now.getTime();
  const trial = { endsAt: trialEndsAt, isActive };
  if (isActive && limits.plan === BillingPlan.FREE) {
    return { limits: PLAN_ENTITLEMENTS[TRIAL_PLAN], trial };
  }
  return { limits, trial };
}
