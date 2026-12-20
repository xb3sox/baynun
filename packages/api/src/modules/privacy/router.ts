/**
 * Workspace privacy controls (issue #76), under
 * `/api/organizations/:id/privacy`: the data export (owners only), the
 * conversation retention window (owners change it) and contact erase (owners
 * and admins). Workspace erase runs through Better Auth's
 * `/organization/delete` (owners only).
 */
import { Hono } from "hono";
import * as z from "zod";

import { MemberRole } from "@workspace/auth";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import {
  enforceAuth,
  enforceMembership,
  enforceVerifiedUser,
  validate,
} from "../../middleware";
import {
  checkAndConsumeRateLimits,
  throwRateLimitExceeded,
} from "../abuse/rate-limiter";
import { extractRequestAuditMeta, recordAuditEvent } from "../audit/service";
import { buildWorkspaceExport } from "./export";
import {
  getConversationRetentionDays,
  updateConversationRetentionDays,
  updateRetentionSchema,
} from "./retention";
import { eraseContact } from "./service";

import type { User } from "@workspace/auth";

/** The contact id, repeated in the body as confirmation. */
const eraseContactSchema = z.object({
  confirm: z.string().trim().min(1).max(128),
});

/** Exports per workspace per hour (docs/data-map.md §3). */
const EXPORT_LIMIT_PER_HOUR = 5;
const HOUR_MS = 60 * 60 * 1000;

function exportFilename(workspaceId: string, exportedAt: string): string {
  const id = workspaceId.replace(/[^A-Za-z0-9_-]/g, "_");
  return `baynun-export-${id}-${exportedAt.slice(0, 10)}.json`;
}

export const privacyRouter = new Hono<{ Variables: { user: User } }>()
  .use(enforceAuth)
  .get(
    "/retention",
    (c, next) =>
      enforceMembership({ organizationId: c.req.param("id") ?? "" })(c, next),
    async (c) =>
      c.json({
        retentionDays: await getConversationRetentionDays(
          c.req.param("id") ?? "",
        ),
      }),
  )
  .put(
    "/retention",
    enforceVerifiedUser,
    // A shorter window deletes data: owners only, like deleting the workspace.
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
        role: MemberRole.OWNER,
      })(c, next),
    validate("json", updateRetentionSchema),
    async (c) =>
      c.json({
        retentionDays: await updateConversationRetentionDays({
          workspaceId: c.req.param("id") ?? "",
          actorId: c.var.user.id,
          retentionDays: c.req.valid("json").retentionDays,
          ...extractRequestAuditMeta(c),
        }),
      }),
  )
  .post(
    "/export",
    enforceVerifiedUser,
    // One file holds every contact, message, lead and member email: owners only.
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
        role: MemberRole.OWNER,
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const outcome = await checkAndConsumeRateLimits([
        {
          scope: "workspace",
          key: `privacy-export:${workspaceId}`,
          limit: EXPORT_LIMIT_PER_HOUR,
          windowMs: HOUR_MS,
        },
      ]);
      if (!outcome.allowed && outcome.exceeded) {
        throwRateLimitExceeded(outcome.exceeded);
      }

      const result = await buildWorkspaceExport(workspaceId);
      // No file leaves without its audit event: a failed write fails the call.
      await recordAuditEvent({
        workspaceId,
        actorType: "user",
        actorId: c.var.user.id,
        action: "workspace.data_exported",
        resourceType: "organization",
        resourceId: workspaceId,
        ...extractRequestAuditMeta(c),
        diff: { counts: result.counts, truncated: result.truncated },
      });

      return c.body(JSON.stringify(result.file), 200, {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="${exportFilename(workspaceId, result.file.exportedAt)}"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
    },
  )
  .post(
    "/contacts/:contactId/erase",
    enforceVerifiedUser,
    (c, next) =>
      enforceMembership({
        organizationId: c.req.param("id") ?? "",
        role: MemberRole.ADMIN,
      })(c, next),
    validate("json", eraseContactSchema),
    async (c) => {
      const contactId = c.req.param("contactId");
      if (c.req.valid("json").confirm !== contactId) {
        throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
          code: "privacy.confirmation_mismatch",
          message: "Repeat the contact id to confirm the erase",
        });
      }

      return c.json(
        await eraseContact({
          workspaceId: c.req.param("id") ?? "",
          contactId,
          actor: { userId: c.var.user.id, ...extractRequestAuditMeta(c) },
        }),
      );
    },
  );
