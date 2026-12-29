import { Hono } from "hono";

import { updateMemberSchema, updateOrganizationSchema } from "@workspace/auth";

import { validate } from "../../../middleware";
import {
  getInvitationsInputSchema,
  getMembersInputSchema,
  getOrganizationOrdersInputSchema,
  getOrganizationSubscriptionsInputSchema,
  getOrganizationsInputSchema,
} from "../../../schema";
import { listAuditQuerySchema } from "../../audit/router";
import {
  extractRequestAuditMeta,
  listWorkspaceAuditEvents,
} from "../../audit/service";
import {
  getFoundingSeat,
  grantFoundingSeat,
  withdrawFoundingSeat,
} from "../../billing/founding";
import { getInvitations } from "../../organization/queries/invitations";
import { getMembers } from "../../organization/queries/members";
import {
  deleteOrganization,
  deleteOrganizationInvitation,
  deleteOrganizationMember,
  updateOrganizationMember,
} from "./mutations";
import { updateOrganization } from "./mutations";
import {
  getOrganizationOrders,
  getOrganizations,
  getOrganization,
  getOrganizationSubscriptions,
} from "./queries";

import type { User } from "@workspace/auth";

export const organizationsRouter = new Hono<{ Variables: { user: User } }>()
  .get("/", validate("query", getOrganizationsInputSchema), async (c) =>
    c.json(await getOrganizations(c.req.valid("query"))),
  )
  .get("/:id", async (c) =>
    c.json(await getOrganization({ id: c.req.param("id") })),
  )
  .get(
    "/:id/subscriptions",
    validate("query", getOrganizationSubscriptionsInputSchema),
    async (c) =>
      c.json(
        await getOrganizationSubscriptions({
          organizationId: c.req.param("id"),
          ...c.req.valid("query"),
        }),
      ),
  )
  .get(
    "/:id/orders",
    validate("query", getOrganizationOrdersInputSchema),
    async (c) =>
      c.json(
        await getOrganizationOrders({
          organizationId: c.req.param("id"),
          ...c.req.valid("query"),
        }),
      ),
  )
  .delete("/:id", async (c) =>
    c.json(
      await deleteOrganization({
        id: c.req.param("id"),
        actor: { userId: c.var.user.id, ...extractRequestAuditMeta(c) },
      }),
    ),
  )
  .patch("/:id", validate("json", updateOrganizationSchema), async (c) =>
    c.json(
      await updateOrganization({
        id: c.req.param("id"),
        data: c.req.valid("json"),
      }),
    ),
  )
  // Founding-50 seats granted by hand (#1033).
  .get("/:id/founding", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await getFoundingSeat(c.req.param("id")));
  })
  .post("/:id/founding", async (c) =>
    c.json(
      await grantFoundingSeat({
        workspaceId: c.req.param("id"),
        actor: { userId: c.var.user.id, ...extractRequestAuditMeta(c) },
      }),
    ),
  )
  .delete("/:id/founding", async (c) =>
    c.json(
      await withdrawFoundingSeat({
        workspaceId: c.req.param("id"),
        actor: { userId: c.var.user.id, ...extractRequestAuditMeta(c) },
      }),
    ),
  )
  // The full entries, for Baynun's staff only: a workspace gets fewer fields
  // of its own log (audit/log.ts).
  .get("/:id/audit", validate("query", listAuditQuerySchema), async (c) =>
    c.json(
      await listWorkspaceAuditEvents({
        workspaceId: c.req.param("id"),
        ...c.req.valid("query"),
      }),
    ),
  )
  .get("/:id/members", validate("query", getMembersInputSchema), async (c) =>
    c.json(
      await getMembers({
        organizationId: c.req.param("id"),
        ...c.req.valid("query"),
      }),
    ),
  )
  .patch(
    "/:id/members/:memberId",
    validate("json", updateMemberSchema),
    async (c) =>
      c.json(
        await updateOrganizationMember({
          id: c.req.param("memberId"),
          organizationId: c.req.param("id"),
          data: c.req.valid("json"),
          actor: { userId: c.var.user.id, ...extractRequestAuditMeta(c) },
        }),
      ),
  )
  .delete("/:id/members/:memberId", async (c) =>
    c.json(
      await deleteOrganizationMember({
        id: c.req.param("memberId"),
        organizationId: c.req.param("id"),
        actor: { userId: c.var.user.id, ...extractRequestAuditMeta(c) },
      }),
    ),
  )
  .get(
    "/:id/invitations",
    validate("query", getInvitationsInputSchema),
    async (c) =>
      c.json(
        await getInvitations({
          organizationId: c.req.param("id"),
          ...c.req.valid("query"),
        }),
      ),
  )
  .delete("/:id/invitations/:invitationId", async (c) =>
    c.json(
      await deleteOrganizationInvitation({
        id: c.req.param("invitationId"),
        organizationId: c.req.param("id"),
        actor: { userId: c.var.user.id, ...extractRequestAuditMeta(c) },
      }),
    ),
  );
