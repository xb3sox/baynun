import { Hono } from "hono";
import * as z from "zod";

import { MemberRole } from "@workspace/auth";

import {
  enforceAuth,
  enforceMembership,
  enforceVerifiedUserOnWrites,
  validate,
} from "../../middleware";
import { extractRequestAuditMeta } from "../audit/service";
import {
  createMacro,
  createRule,
  deleteMacro,
  deleteRule,
  listMacros,
  listRuleRuns,
  listRules,
  runMacro,
  updateMacro,
  updateRule,
} from "./automation";
import {
  createMacroSchema,
  createRuleSchema,
  runMacroSchema,
  updateMacroSchema,
  updateRuleSchema,
} from "./automation-schema";

import type { InboxActor } from "./service";
import type { User } from "@workspace/auth";
import type { Context, Next } from "hono";

const runsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** Owners and admins manage rules and macros; any member runs a macro. */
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

function actorOf(c: Context<{ Variables: { user: User } }>): InboxActor {
  return {
    workspaceId: c.req.param("id") ?? "",
    userId: c.var.user.id,
    ...extractRequestAuditMeta(c),
  };
}

/** Inbox automation rules and macros (issue #479), at `/:id/automation`. */
export const automationRouter = new Hono<{ Variables: { user: User } }>()
  .use(enforceAuth, enforceVerifiedUserOnWrites)
  .get("/rules", member(MemberRole.ADMIN), async (c) =>
    c.json({ rules: await listRules(c.req.param("id") ?? "") }),
  )
  .post(
    "/rules",
    member(MemberRole.ADMIN),
    validate("json", createRuleSchema),
    async (c) =>
      c.json({ rule: await createRule(actorOf(c), c.req.valid("json")) }, 201),
  )
  .patch(
    "/rules/:ruleId",
    member(MemberRole.ADMIN),
    validate("json", updateRuleSchema),
    async (c) =>
      c.json({
        rule: await updateRule(
          actorOf(c),
          c.req.param("ruleId"),
          c.req.valid("json"),
        ),
      }),
  )
  .delete("/rules/:ruleId", member(MemberRole.ADMIN), async (c) => {
    await deleteRule(actorOf(c), c.req.param("ruleId"));
    return c.json({ success: true });
  })
  .get(
    "/rules/:ruleId/runs",
    member(MemberRole.ADMIN),
    validate("query", runsQuerySchema),
    async (c) =>
      c.json({
        runs: await listRuleRuns(
          c.req.param("id") ?? "",
          c.req.param("ruleId"),
          c.req.valid("query").limit,
        ),
      }),
  )
  .get("/macros", member(), async (c) =>
    c.json({ macros: await listMacros(c.req.param("id") ?? "") }),
  )
  .post(
    "/macros",
    member(MemberRole.ADMIN),
    validate("json", createMacroSchema),
    async (c) =>
      c.json(
        { macro: await createMacro(actorOf(c), c.req.valid("json")) },
        201,
      ),
  )
  .patch(
    "/macros/:macroId",
    member(MemberRole.ADMIN),
    validate("json", updateMacroSchema),
    async (c) =>
      c.json({
        macro: await updateMacro(
          actorOf(c),
          c.req.param("macroId"),
          c.req.valid("json"),
        ),
      }),
  )
  .delete("/macros/:macroId", member(MemberRole.ADMIN), async (c) => {
    await deleteMacro(actorOf(c), c.req.param("macroId"));
    return c.json({ success: true });
  })
  .post(
    "/macros/:macroId/run",
    member(),
    validate("json", runMacroSchema),
    async (c) =>
      c.json(
        await runMacro(
          actorOf(c),
          c.req.param("macroId"),
          c.req.valid("json").conversationId,
        ),
      ),
  );
