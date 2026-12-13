import * as z from "zod";

import {
  InvitationStatus,
  MemberRole,
  SocialProvider,
  UserRole,
} from "@workspace/auth";
import { PaymentStatus, SubscriptionStatus } from "@workspace/billing";
import {
  challengeDialectEnum,
  selectCustomerSchema,
  selectOrderSchema,
  selectSubscriptionSchema,
} from "@workspace/db/schema";
import { offsetPaginationSchema } from "@workspace/shared/schema";

import {
  sortQuerySchema,
  multiValueQuerySchema,
  rangeQuerySchema,
  booleanQuerySchema,
} from "./shared";

export const getUsersInputSchema = offsetPaginationSchema.extend({
  sort: sortQuerySchema.optional(),
  q: z.string().optional(),
  role: multiValueQuerySchema(z.enum(UserRole)).optional(),
  twoFactorEnabled: multiValueQuerySchema(booleanQuerySchema).optional(),
  banned: multiValueQuerySchema(booleanQuerySchema).optional(),
  createdAt: rangeQuerySchema.optional(),
});

export type GetUsersInput = z.infer<typeof getUsersInputSchema>;

export const getUsersResponseSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      createdAt: z.coerce.date(),
      updatedAt: z.coerce.date(),
      email: z.string(),
      emailVerified: z.boolean(),
      name: z.string(),
      image: z.string().nullish(),
      twoFactorEnabled: z.boolean().nullable(),
      isAnonymous: z.boolean(),
      banned: z.boolean().nullable(),
      role: z.string().nullish(),
      banReason: z.string().nullish(),
      banExpires: z.coerce.date().nullish(),
    }),
  ),
  total: z.number(),
});

export type GetUsersResponse = z.infer<typeof getUsersResponseSchema>;

export const getUserAccountsInputSchema = offsetPaginationSchema.extend({
  sort: sortQuerySchema.optional(),
  providerId: multiValueQuerySchema(
    z.enum(["credential", ...Object.values(SocialProvider)]),
  ).optional(),
  createdAt: rangeQuerySchema.optional(),
  updatedAt: rangeQuerySchema.optional(),
});

export type GetUserAccountsInput = z.infer<typeof getUserAccountsInputSchema>;

export const getUserSubscriptionsInputSchema = offsetPaginationSchema.extend({
  sort: sortQuerySchema.optional(),
  status: multiValueQuerySchema(z.enum(SubscriptionStatus)).optional(),
  createdAt: rangeQuerySchema.optional(),
});

export type GetUserSubscriptionsInput = z.infer<
  typeof getUserSubscriptionsInputSchema
>;

export const getUserSubscriptionsResponseSchema = z.object({
  data: z.array(selectSubscriptionSchema),
  total: z.number(),
});

export type GetUserSubscriptionsResponse = z.infer<
  typeof getUserSubscriptionsResponseSchema
>;

export const getUserOrdersInputSchema = offsetPaginationSchema.extend({
  sort: sortQuerySchema.optional(),
  status: multiValueQuerySchema(z.enum(PaymentStatus)).optional(),
  store: multiValueQuerySchema(z.string()).optional(),
  createdAt: rangeQuerySchema.optional(),
});
export type GetUserOrdersInput = z.infer<typeof getUserOrdersInputSchema>;

export const getUserOrdersResponseSchema = z.object({
  data: z.array(selectOrderSchema),
  total: z.number(),
});
export type GetUserOrdersResponse = z.infer<typeof getUserOrdersResponseSchema>;

export const getUserAccountsResponseSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      userId: z.string(),
      providerId: z.string(),
      accountId: z.string(),
      createdAt: z.coerce.date(),
      updatedAt: z.coerce.date(),
    }),
  ),
  total: z.number(),
});

export type GetUserAccountsResponse = z.infer<
  typeof getUserAccountsResponseSchema
>;

export const getUserMembershipsInputSchema = offsetPaginationSchema.extend({
  sort: sortQuerySchema.optional(),
  role: multiValueQuerySchema(z.enum(MemberRole)).optional(),
  createdAt: rangeQuerySchema.optional(),
});

export type GetUserMembershipsInput = z.infer<
  typeof getUserMembershipsInputSchema
>;

export const getUserMembershipsResponseSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      organizationId: z.string(),
      role: z.enum(MemberRole),
      createdAt: z.coerce.date(),
      userId: z.string(),
      organization: z.object({
        id: z.string(),
        name: z.string(),
        slug: z.string().nullish(),
        logo: z.string().nullish(),
      }),
      user: z.object({
        id: z.string(),
        name: z.string(),
        email: z.string(),
      }),
    }),
  ),
  total: z.number(),
});

export type GetUserMembershipsResponse = z.infer<
  typeof getUserMembershipsResponseSchema
>;

export const getUserInvitationsInputSchema = offsetPaginationSchema.extend({
  sort: sortQuerySchema.optional(),
  role: multiValueQuerySchema(z.enum(MemberRole)).optional(),
  status: multiValueQuerySchema(z.enum(InvitationStatus)).optional(),
  expiresAt: rangeQuerySchema.optional(),
});

export type GetUserInvitationsInput = z.infer<
  typeof getUserInvitationsInputSchema
>;

export const getUserInvitationsResponseSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      email: z.string(),
      role: z.enum(MemberRole),
      status: z.enum(InvitationStatus),
      expiresAt: z.coerce.date(),
      createdAt: z.coerce.date(),
      inviterId: z.string(),
      organizationId: z.string(),
      organization: z.object({
        id: z.string(),
        name: z.string(),
        logo: z.string().nullish(),
      }),
    }),
  ),
  total: z.number(),
});

export type GetUserInvitationsResponse = z.infer<
  typeof getUserInvitationsResponseSchema
>;

export const getOrganizationsInputSchema = offsetPaginationSchema.extend({
  sort: sortQuerySchema.optional(),
  q: z.string().optional(),
  createdAt: rangeQuerySchema.optional(),
  members: rangeQuerySchema.optional(),
});

export type GetOrganizationsInput = z.infer<typeof getOrganizationsInputSchema>;

export const getOrganizationsResponseSchema = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      slug: z.string().nullish(),
      logo: z.string().nullish(),
      createdAt: z.coerce.date(),
      members: z.number(),
    }),
  ),
  total: z.number(),
  max: z.object({
    members: z.number(),
  }),
});

export type GetOrganizationsResponse = z.infer<
  typeof getOrganizationsResponseSchema
>;

export const getOrganizationResponseSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    slug: z.string().nullish(),
    logo: z.string().nullish(),
    createdAt: z.coerce.date(),
  })
  .nullable();

export type GetOrganizationResponse = z.infer<
  typeof getOrganizationResponseSchema
>;

export const getOrganizationSubscriptionsInputSchema =
  offsetPaginationSchema.extend({
    sort: sortQuerySchema.optional(),
    status: multiValueQuerySchema(z.enum(SubscriptionStatus)).optional(),
    createdAt: rangeQuerySchema.optional(),
  });

export type GetOrganizationSubscriptionsInput = z.infer<
  typeof getOrganizationSubscriptionsInputSchema
>;

export const getOrganizationSubscriptionsResponseSchema = z.object({
  data: z.array(selectSubscriptionSchema),
  total: z.number(),
});

export type GetOrganizationSubscriptionsResponse = z.infer<
  typeof getOrganizationSubscriptionsResponseSchema
>;

export const getOrganizationOrdersInputSchema = offsetPaginationSchema.extend({
  sort: sortQuerySchema.optional(),
  status: multiValueQuerySchema(z.enum(PaymentStatus)).optional(),
  store: multiValueQuerySchema(z.string()).optional(),
  createdAt: rangeQuerySchema.optional(),
});

export type GetOrganizationOrdersInput = z.infer<
  typeof getOrganizationOrdersInputSchema
>;

export const getOrganizationOrdersResponseSchema = z.object({
  data: z.array(selectOrderSchema),
  total: z.number(),
});

export type GetOrganizationOrdersResponse = z.infer<
  typeof getOrganizationOrdersResponseSchema
>;

export const getCustomersInputSchema = offsetPaginationSchema.extend({
  sort: sortQuerySchema.optional(),
  q: z.string().optional(),
  provider: multiValueQuerySchema(z.string()).optional(),
  subscriptions: rangeQuerySchema.optional(),
  orders: rangeQuerySchema.optional(),
  createdAt: rangeQuerySchema.optional(),
});

export type GetCustomersInput = z.infer<typeof getCustomersInputSchema>;

export const getCustomersResponseSchema = z.object({
  data: z.array(
    selectCustomerSchema.extend({
      user: z
        .object({
          name: z.string(),
          image: z.string().nullish(),
        })
        .nullable(),
      organization: z
        .object({
          name: z.string(),
          logo: z.string().nullish(),
        })
        .nullable(),
      subscriptions: z.number(),
      orders: z.number(),
    }),
  ),
  total: z.number(),
  max: z.object({
    subscriptions: z.number(),
    orders: z.number(),
  }),
  options: z.object({
    provider: z.array(z.string()),
  }),
});

export type GetCustomersResponse = z.infer<typeof getCustomersResponseSchema>;

export const getFunnelInputSchema = z.object({
  // Cohort: workspaces created in the last `days` days.
  days: z.coerce.number().int().min(1).max(365).default(30),
});

export type GetFunnelInput = z.infer<typeof getFunnelInputSchema>;

export const getMarginsInputSchema = z.object({
  // UTC month, `YYYY-MM`; defaults to the current month.
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
});

export type GetMarginsInput = z.infer<typeof getMarginsInputSchema>;

const marginMoney = z.number();

export const getMarginsResponseSchema = z.object({
  period: z.string(),
  rows: z.array(
    z.object({
      workspaceId: z.string(),
      name: z.string(),
      aiCostUsd: marginMoney,
      whatsappMessages: z.number(),
      whatsappFeesUsd: marginMoney,
      revenueUsd: marginMoney,
      grossMarginUsd: marginMoney,
      marginPercent: z.number().nullable(),
      belowThreshold: z.boolean(),
    }),
  ),
  totals: z.object({
    aiCostUsd: marginMoney,
    whatsappFeesUsd: marginMoney,
    revenueUsd: marginMoney,
    grossMarginUsd: marginMoney,
    marginPercent: z.number().nullable(),
  }),
  thresholds: z.object({
    alertMarginPercent: z.number(),
    monthlySpendCapUsd: z.number().nullable(),
    minAlertCostUsd: z.number(),
  }),
  overSpendCap: z.boolean(),
  sarPerUsd: z.number(),
  unconvertedCurrencies: z.array(z.string()),
  unattributedRevenueUsd: z.number(),
});

export type GetMarginsResponse = z.infer<typeof getMarginsResponseSchema>;

const healthLevel = z.enum(["at_risk", "watch", "healthy"]);

export const getHealthInputSchema = z.object({
  // Only this level's workspaces; all by default.
  level: healthLevel.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export type GetHealthInput = z.infer<typeof getHealthInputSchema>;

const healthSignal = z.enum([
  "activation",
  "conversations",
  "handover",
  "quota",
  "ownerLogin",
  "payments",
]);

export const getHealthResponseSchema = z.object({
  generatedAt: z.string(),
  total: z.number(),
  levels: z.record(healthLevel, z.number()),
  weights: z.record(healthSignal, z.number()),
  levelBelow: z.object({ atRisk: z.number(), watch: z.number() }),
  rows: z.array(
    z.object({
      workspaceId: z.string(),
      name: z.string(),
      createdAt: z.string(),
      score: z.number(),
      level: healthLevel,
      contributions: z.array(
        z.object({
          signal: healthSignal,
          points: z.number(),
          weight: z.number(),
          reason: z.string(),
          values: z.record(z.string(), z.number()),
        }),
      ),
    }),
  ),
});

export type GetHealthResponse = z.infer<typeof getHealthResponseSchema>;

/** Dialect challenge scoreboard (issue #583), in display order. */
export const CHALLENGE_DIALECTS = challengeDialectEnum.enumValues;
export const challengeDialectSchema = z.enum(CHALLENGE_DIALECTS);
export type ChallengeDialect = z.infer<typeof challengeDialectSchema>;

export const getChallengeRepliesInputSchema = z.object({
  /** Every reply shown with consent, instead of the newest replies. */
  published: booleanQuerySchema.optional(),
});

export const reviewChallengeReplyInputSchema = z.object({
  dialect: challengeDialectSchema,
  isWrong: z.boolean(),
  hasConsent: z.boolean(),
});

export type ReviewChallengeReplyInput = z.infer<
  typeof reviewChallengeReplyInputSchema
>;

export const getChallengeRepliesResponseSchema = z.object({
  configured: z.boolean(),
  replies: z.array(
    z.object({
      id: z.string(),
      createdAt: z.string(),
      question: z.string().nullable(),
      reply: z.string(),
      isRefusal: z.boolean(),
      /** Null until the owner tags it (counted as `other`). */
      dialect: challengeDialectSchema.nullable(),
      isWrong: z.boolean(),
      hasConsent: z.boolean(),
    }),
  ),
});

export type GetChallengeRepliesResponse = z.infer<
  typeof getChallengeRepliesResponseSchema
>;

const challengeTotalsSchema = z.object({
  answered: z.number(),
  refused: z.number(),
  wrong: z.number(),
});

export const challengeScoreboardSchema = z.object({
  configured: z.boolean(),
  generatedAt: z.string(),
  total: challengeTotalsSchema,
  dialects: z.array(
    challengeTotalsSchema.extend({ dialect: challengeDialectSchema }),
  ),
  /** Replies shown with the asker's consent, newest first. */
  examples: z.array(
    z.object({
      dialect: challengeDialectSchema,
      outcome: z.enum(["answered", "refused", "wrong"]),
      question: z.string().nullable(),
      reply: z.string(),
    }),
  ),
});

export type ChallengeScoreboard = z.infer<typeof challengeScoreboardSchema>;

/** Cancel flow exit survey answers (issue #585), newest first. */
export const getCancellationsResponseSchema = z.object({
  rows: z.array(
    z.object({
      id: z.string(),
      workspaceId: z.string(),
      workspaceName: z.string().nullable(),
      workspaceSlug: z.string().nullable(),
      subscriptionId: z.string(),
      variantId: z.string(),
      reason: z.enum([
        "price",
        "not_enough_value",
        "missing_feature",
        "switching_tool",
        "other",
      ]),
      details: z.string().nullable(),
      outcome: z.enum(["canceled", "downgraded", "portal_pending"]),
      downgradeVariantId: z.string().nullable(),
      periodEndsAt: z.string(),
      createdAt: z.string(),
      winBackResult: z.string().nullable(),
    }),
  ),
});

export type GetCancellationsResponse = z.infer<
  typeof getCancellationsResponseSchema
>;
