import { Hono } from "hono";

import { MemberRole } from "@workspace/auth";

import {
  enforceAuth,
  enforceMembership,
  enforceVerifiedUserOnWrites,
  validate,
} from "../../middleware";
import { extractRequestAuditMeta } from "../audit/service";
import {
  cancelVoiceCampaign,
  createVoiceCampaign,
  createVoiceCampaignSchema,
  getVoiceCampaign,
  listVoiceCampaigns,
} from "./campaigns";

import type { User } from "@workspace/auth";
import type { Context, Next } from "hono";

const memberAtLeast =
  (role: MemberRole) =>
  <P extends string>(
    c: Context<{ Variables: { user: User } }, P>,
    next: Next,
  ) =>
    enforceMembership({ organizationId: c.req.param("id") ?? "", role })(
      c,
      next,
    );

function actorOf(c: Context<{ Variables: { user: User } }>) {
  return {
    workspaceId: c.req.param("id") ?? "",
    userId: c.var.user.id,
    ...extractRequestAuditMeta(c),
  };
}

/**
 * `/api/organizations/:id/channels/voice/campaigns` (issue #530): admins
 * start and cancel outbound call campaigns; members read their results.
 */
export const voiceCampaignRouter = new Hono<{ Variables: { user: User } }>()
  .use(enforceAuth, enforceVerifiedUserOnWrites)
  .get("/", memberAtLeast(MemberRole.MEMBER), async (c) =>
    c.json({ campaigns: await listVoiceCampaigns(c.req.param("id") ?? "") }),
  )
  .post(
    "/",
    memberAtLeast(MemberRole.ADMIN),
    validate("json", createVoiceCampaignSchema),
    async (c) =>
      c.json(
        {
          campaign: await createVoiceCampaign(actorOf(c), c.req.valid("json")),
        },
        201,
      ),
  )
  .get("/:campaignId", memberAtLeast(MemberRole.MEMBER), async (c) =>
    c.json(
      await getVoiceCampaign(
        c.req.param("id") ?? "",
        c.req.param("campaignId"),
      ),
    ),
  )
  .post("/:campaignId/cancel", memberAtLeast(MemberRole.ADMIN), async (c) =>
    c.json({
      campaign: await cancelVoiceCampaign(
        actorOf(c),
        c.req.param("campaignId"),
      ),
    }),
  );
