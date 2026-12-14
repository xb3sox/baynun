import { Hono } from "hono";

import { MemberRole } from "@workspace/auth";

import {
  enforceAuth,
  enforceMembership,
  enforceVerifiedUserOnWrites,
} from "../../middleware";
import { extractRequestAuditMeta } from "../audit/service";
import {
  getOrCreateWidgetIdentitySecret,
  rotateWidgetIdentitySecret,
} from "./identity";

import type { User } from "@workspace/auth";
import type { Context, Next } from "hono";

const adminOnly = <P extends string>(
  c: Context<{ Variables: { user: User } }, P>,
  next: Next,
) =>
  enforceMembership({
    organizationId: c.req.param("id") ?? "",
    role: MemberRole.ADMIN,
  })(c, next);

/**
 * `/api/organizations/:id/widget-identity` (issue #514): the secret the
 * website signs its user ids with. Admins only; the secret is sensitive.
 */
export const widgetIdentityRouter = new Hono<{ Variables: { user: User } }>()
  .use(enforceAuth, enforceVerifiedUserOnWrites)
  .get("/", adminOnly, async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({
      secret: await getOrCreateWidgetIdentitySecret(c.req.param("id") ?? ""),
    });
  })
  .post("/rotate", adminOnly, async (c) => {
    c.header("Cache-Control", "no-store");
    const secret = await rotateWidgetIdentitySecret({
      workspaceId: c.req.param("id") ?? "",
      userId: c.var.user.id,
      ...extractRequestAuditMeta(c),
    });
    return c.json({ secret });
  });
