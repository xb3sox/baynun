import { Hono } from "hono";
import * as z from "zod";

import { MemberRole } from "@workspace/auth";
import {
  canLeaveOrganization,
  getOrganizationsBlockingAccountDeletion,
  registerChatReleaser,
} from "@workspace/auth/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";
import {
  getDeleteUrl,
  getUploadUrl,
  getObjectUrlSchema,
} from "@workspace/storage/server";

import {
  createAvatarPath,
  isOwnedAvatarPath,
  uploadAvatarSchema,
} from "../../lib/avatar";
import {
  enforceAuth,
  enforceVerifiedUser,
  enforceMembership,
  enforceOrganizationPermission,
  enforceOrganizationTwoFactor,
  validate,
} from "../../middleware";
import { getInvitationsInputSchema, getMembersInputSchema } from "../../schema";
import { abuseControlsRouter } from "../abuse/router";
import { agentsRouter } from "../agents/router";
import { appointmentsRouter } from "../appointments/router";
import { assistantRouter } from "../assistant/router";
import { auditRouter } from "../audit/router";
import { extractRequestAuditMeta } from "../audit/service";
import { getAvatarUrl } from "../avatars/url";
import { mailboxChannelRouter } from "../channels/email/mailbox/router";
import { emailChannelRouter } from "../channels/email/router";
import { metaChannelRouter } from "../channels/meta/router";
import { telegramChannelRouter } from "../channels/telegram/router";
import { contactsRouter } from "../contacts/router";
import { chatwootBotRouter } from "../escalation/chatwoot-bot/router";
import { helpdeskRouter } from "../escalation/helpdesk-router";
import { releaseMemberChats } from "../escalation/release";
import { automationRouter } from "../inbox/automation-router";
import { inboxRouter } from "../inbox/router";
import { slaRouter } from "../inbox/sla-router";
import { googleDriveRouter } from "../integrations/google-drive/router";
import { notionRouter } from "../integrations/notion/router";
import { sallaRouter } from "../integrations/salla/router";
import { shopifyRouter } from "../integrations/shopify/router";
import { zidRouter } from "../integrations/zid/router";
import { leadsRouter } from "../leads/router";
import { missionsRouter } from "../missions/router";
import { overviewRouter } from "../overview/router";
import { privacyRouter } from "../privacy/router";
import { apiKeysRouter } from "../public-api/api-keys";
import { secretsRouter } from "../tools/router";
import { voiceCampaignRouter } from "../voice/campaigns-router";
import { voiceChannelRouter } from "../voice/router";
import { webhooksRouter } from "../webhooks/router";
import { whatsappRouter } from "../whatsapp/router";
import { widgetIdentityRouter } from "../widget/identity-router";
import { generateSlug } from "./queries/generate-slug";
import { getInvitations } from "./queries/invitations";
import { getMembers } from "./queries/members";
import { getOrganizationForUser } from "./queries/organizations";
import {
  getWorkspaceTimeZone,
  updateWorkspaceTimeZone,
  updateWorkspaceTimeZoneSchema,
} from "./queries/time-zone";
import {
  getTwoFactorPolicy,
  updateTwoFactorPolicy,
  updateTwoFactorPolicySchema,
} from "./queries/two-factor-policy";

// Better Auth removes members; their open chats go back to the team here.
registerChatReleaser(releaseMemberChats);

export const organizationRouter = new Hono()
  .use(enforceAuth)
  .get(
    "/slug",
    validate(
      "query",
      z.object({
        name: z.string(),
      }),
    ),
    async (c) => c.json(await generateSlug(c.req.valid("query").name)),
  )
  .get("/blocking-account-deletion", async (c) =>
    c.json(
      await getOrganizationsBlockingAccountDeletion({ userId: c.var.user.id }),
    ),
  )
  .get("/:id", async (c) => {
    const id = c.req.param("id");
    const organization = await getOrganizationForUser({
      id,
      userId: c.var.user.id,
      email: c.var.user.email,
      headers: c.req.raw.headers,
    });

    if (!organization) {
      throw new HttpException(HttpStatusCode.FORBIDDEN, {
        code: "error.forbidden",
      });
    }

    return c.json({ organization });
  })
  .get(
    "/:id/two-factor-policy",
    (c, next) =>
      enforceMembership({ organizationId: c.req.param("id") })(c, next),
    async (c) =>
      c.json({
        requireTwoFactor: await getTwoFactorPolicy(c.req.param("id")),
      }),
  )
  // Issue #151: every route registered below is blocked for owners/admins
  // without 2FA when the workspace requires it. The routes above stay open so
  // the dashboard can load and explain how to comply.
  .use("/:id/*", enforceOrganizationTwoFactor)
  .put(
    "/:id/two-factor-policy",
    enforceVerifiedUser,
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: {
          organization: ["update"],
        },
      })(c, next),
    validate("json", updateTwoFactorPolicySchema),
    async (c) =>
      c.json({
        requireTwoFactor: await updateTwoFactorPolicy({
          workspaceId: c.req.param("id"),
          actorId: c.var.user.id,
          requireTwoFactor: c.req.valid("json").requireTwoFactor,
          ...extractRequestAuditMeta(c),
        }),
      }),
  )
  .post(
    "/:id/logo",
    enforceVerifiedUser,
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: {
          organization: ["update"],
        },
      })(c, next),
    validate("json", uploadAvatarSchema),
    async (c) => {
      const { contentType, contentLength } = c.req.valid("json");
      const path = createAvatarPath({
        ownerId: c.req.param("id"),
        contentType,
      });

      const [{ url: uploadUrl }, { url: publicUrl }] = await Promise.all([
        getUploadUrl({ path, contentType, contentLength }),
        getAvatarUrl({ path }),
      ]);

      return c.json({ uploadUrl, publicUrl, path });
    },
  )
  .delete(
    "/:id/logo",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: {
          organization: ["update"],
        },
      })(c, next),
    validate("query", getObjectUrlSchema),
    async (c) => {
      const organizationId = c.req.param("id");
      const { path } = c.req.valid("query");

      if (!isOwnedAvatarPath({ path, ownerId: organizationId })) {
        throw new HttpException(HttpStatusCode.FORBIDDEN, {
          code: "error.forbidden",
        });
      }

      return c.json(await getDeleteUrl({ path }));
    },
  )
  .get(
    "/:id/time-zone",
    (c, next) =>
      enforceMembership({ organizationId: c.req.param("id") })(c, next),
    async (c) =>
      c.json({ timeZone: await getWorkspaceTimeZone(c.req.param("id")) }),
  )
  .put(
    "/:id/time-zone",
    enforceVerifiedUser,
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: {
          organization: ["update"],
        },
      })(c, next),
    validate("json", updateWorkspaceTimeZoneSchema),
    async (c) =>
      c.json({
        timeZone: await updateWorkspaceTimeZone({
          workspaceId: c.req.param("id"),
          actorId: c.var.user.id,
          timeZone: c.req.valid("json").timeZone,
          ...extractRequestAuditMeta(c),
        }),
      }),
  )
  .get(
    "/:id/members",
    validate("query", getMembersInputSchema),
    (c, next) =>
      enforceMembership({ organizationId: c.req.param("id") })(c, next),
    async (c) =>
      c.json(
        await getMembers({
          organizationId: c.req.param("id"),
          ...c.req.valid("query"),
        }),
      ),
  )

  .get(
    "/:id/invitations",
    validate("query", getInvitationsInputSchema),
    // Who may invite may see the invitations, as in better-auth's own list.
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { invitation: ["create"] },
      })(c, next),
    async (c) =>
      c.json(
        await getInvitations({
          organizationId: c.req.param("id"),
          ...c.req.valid("query"),
        }),
      ),
  )
  .get(
    "/:id/can-leave",
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id"),
        role: MemberRole.OWNER,
      })(c, next),
    async (c) =>
      c.json({
        allowed: await canLeaveOrganization({
          organizationId: c.req.param("id"),
          userId: c.var.user.id,
        }),
      }),
  )
  .route("/:id/abuse-controls", abuseControlsRouter)
  .route("/:id/assistant", assistantRouter)
  .route("/:id/audit", auditRouter)
  .route("/:id/inbox", inboxRouter)
  .route("/:id/sla-policies", slaRouter)
  .route("/:id/automation", automationRouter)
  .route("/:id/overview", overviewRouter)
  .route("/:id/privacy", privacyRouter)
  .route("/:id/leads", leadsRouter)
  .route("/:id/contacts", contactsRouter)
  .route("/:id/appointments", appointmentsRouter)
  .route("/:id/secrets", secretsRouter)
  .route("/:id/integrations/salla", sallaRouter)
  .route("/:id/integrations/zid", zidRouter)
  .route("/:id/integrations/shopify", shopifyRouter)
  .route("/:id/integrations/notion", notionRouter)
  .route("/:id/integrations/google-drive", googleDriveRouter)
  .route("/:id/whatsapp", whatsappRouter)
  .route("/:id/missions", missionsRouter)
  .route("/:id/channels/email/mailboxes", mailboxChannelRouter)
  .route("/:id/channels/email", emailChannelRouter)
  .route("/:id/channels/telegram", telegramChannelRouter)
  .route("/:id/channels/voice/campaigns", voiceCampaignRouter)
  .route("/:id/channels/voice", voiceChannelRouter)
  .route("/:id/channels/meta", metaChannelRouter)
  .route("/:id/channels/chatwoot", chatwootBotRouter)
  .route("/:id/channels/helpdesk", helpdeskRouter)
  .route("/:id/webhooks", webhooksRouter)
  .route("/:id/api-keys", apiKeysRouter)
  .route("/:id/widget-identity", widgetIdentityRouter)
  .route("/:id/agents", agentsRouter);
