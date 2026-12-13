import { Hono } from "hono";
import * as z from "zod";

import { MemberRole } from "@workspace/auth";
import {
  conversationChannelEnum,
  conversationPriorityEnum,
} from "@workspace/db/schema";

import {
  enforceAuth,
  enforceMembership,
  enforceVerifiedUserOnWrites,
  validate,
} from "../../middleware";
import { extractRequestAuditMeta } from "../audit/service";
import {
  createSlaPolicy,
  deleteSlaPolicy,
  listSlaPolicies,
  updateSlaPolicy,
} from "./sla";

import type { SlaActor } from "./sla";
import type { User } from "@workspace/auth";
import type { Context, Next } from "hono";

/** Up to 30 days, in business minutes; null: not tracked. */
const minutes = z
  .number()
  .int()
  .min(1)
  .max(30 * 24 * 60)
  .nullable();

/** Every channel but the playground (internal tests never get an SLA). */
const SLA_CHANNELS = conversationChannelEnum.enumValues.filter(
  (channel) => channel !== "playground",
) as [
  Exclude<(typeof conversationChannelEnum.enumValues)[number], "playground">,
  ...Exclude<
    (typeof conversationChannelEnum.enumValues)[number],
    "playground"
  >[],
];

const unique = <T>(values: T[]) => [...new Set(values)];

const policyFields = {
  name: z.string().trim().min(1).max(80),
  enabled: z.boolean(),
  firstResponseMinutes: minutes,
  nextResponseMinutes: minutes,
  resolutionMinutes: minutes,
  businessHoursOnly: z.boolean(),
  priorities: z
    .array(z.enum(conversationPriorityEnum.enumValues))
    .max(4)
    .transform(unique),
  channels: z.array(z.enum(SLA_CHANNELS)).max(10).transform(unique),
  labelIds: z
    .array(z.string().trim().min(1).max(128))
    .max(20)
    .transform(unique),
  position: z.number().int().min(0).max(1000),
};

const createPolicySchema = z.object({
  name: policyFields.name,
  enabled: policyFields.enabled.default(true),
  firstResponseMinutes: policyFields.firstResponseMinutes.default(null),
  nextResponseMinutes: policyFields.nextResponseMinutes.default(null),
  resolutionMinutes: policyFields.resolutionMinutes.default(null),
  businessHoursOnly: policyFields.businessHoursOnly.default(true),
  priorities: policyFields.priorities.default([]),
  channels: policyFields.channels.default([]),
  labelIds: policyFields.labelIds.default([]),
  position: policyFields.position.default(0),
});

const updatePolicySchema = z
  .object(policyFields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to update" });

/** Any member reads the policies; admins and owners manage them. */
const member =
  (role: MemberRole = MemberRole.MEMBER) =>
  <P extends string>(
    c: Context<{ Variables: { user: User } }, P>,
    next: Next,
  ) =>
    enforceMembership({ organizationId: c.req.param("id") ?? "", role })(
      c,
      next,
    );

function actorOf(c: Context<{ Variables: { user: User } }>): SlaActor {
  return {
    workspaceId: c.req.param("id") ?? "",
    userId: c.var.user.id,
    ...extractRequestAuditMeta(c),
  };
}

/** Inbox SLA policies (issue #521), under `/organizations/:id/sla-policies`. */
export const slaRouter = new Hono<{ Variables: { user: User } }>()
  .use(enforceAuth, enforceVerifiedUserOnWrites)
  .get("/", member(), async (c) =>
    c.json({ policies: await listSlaPolicies(c.req.param("id") ?? "") }),
  )
  .post(
    "/",
    member(MemberRole.ADMIN),
    validate("json", createPolicySchema),
    async (c) =>
      c.json(
        { policy: await createSlaPolicy(actorOf(c), c.req.valid("json")) },
        201,
      ),
  )
  .patch(
    "/:policyId",
    member(MemberRole.ADMIN),
    validate("json", updatePolicySchema),
    async (c) =>
      c.json({
        policy: await updateSlaPolicy(
          actorOf(c),
          c.req.param("policyId"),
          c.req.valid("json"),
        ),
      }),
  )
  .delete("/:policyId", member(MemberRole.ADMIN), async (c) => {
    await deleteSlaPolicy(actorOf(c), c.req.param("policyId"));
    return c.json({ success: true });
  });
