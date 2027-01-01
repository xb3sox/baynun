import { Hono } from "hono";
import * as z from "zod";

import {
  enforceAuth,
  enforceOrganizationPermission,
  validate,
} from "../../middleware";
import { listAuditLog, toWorkspaceEntries } from "./log";
import { listWorkspaceAuditEvents, verifyWorkspaceAuditChain } from "./service";

export const listAuditQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  action: z.string().trim().min(1).max(120).optional(),
  resourceType: z.string().trim().min(1).max(120).optional(),
  /** A person: only what they did themselves. */
  actorId: z.string().trim().min(1).max(120).optional(),
  /** Inclusive. */
  from: z.coerce.date().optional(),
  /** Exclusive. */
  to: z.coerce.date().optional(),
  order: z.enum(["asc", "desc"]).default("desc"),
  cursorSequence: z.coerce.number().int().min(1).optional(),
});

const auditLogQuerySchema = z.object({
  /** Entries older than this one (its sequence number). */
  before: z.coerce.number().int().min(1).max(2_147_483_647).optional(),
});

export const auditRouter = new Hono()
  .use(enforceAuth)
  .get(
    "/",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { audit: ["read"] },
      })(c, next),
    validate("query", listAuditQuerySchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const query = c.req.valid("query");

      const { events, nextCursorSequence } = await listWorkspaceAuditEvents({
        workspaceId,
        limit: query.limit,
        action: query.action,
        resourceType: query.resourceType,
        actorId: query.actorId,
        from: query.from,
        to: query.to,
        order: query.order,
        cursorSequence: query.cursorSequence,
      });

      const entries = await toWorkspaceEntries(workspaceId, events);
      return c.json({
        events: entries.map((entry, i) => ({
          ...entry,
          prevHash: events[i]!.prevHash,
          entryHash: events[i]!.entryHash,
        })),
        nextCursorSequence,
      });
    },
  )
  .get(
    "/log",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { audit: ["read"] },
      })(c, next),
    validate("query", auditLogQuerySchema),
    async (c) =>
      c.json(
        await listAuditLog({
          workspaceId: c.req.param("id") ?? "",
          before: c.req.valid("query").before,
        }),
      ),
  )
  .get(
    "/verify",
    (c, next) =>
      enforceOrganizationPermission({
        organizationId: c.req.param("id"),
        permissions: { audit: ["read"] },
      })(c, next),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const verification = await verifyWorkspaceAuditChain(workspaceId);
      return c.json({ verification });
    },
  );
