import { Hono } from "hono";
import * as z from "zod";

import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { enforceAuth, enforceMembership, validate } from "../../middleware";
import {
  analyticsCsvFilename,
  performanceCsvFilename,
  toAnalyticsCsv,
  toPerformanceCsv,
} from "./export";
import { getStaffPerformance } from "./performance";
import { getResolutionReport, RESOLUTION_CHANNELS } from "./resolution";
import {
  getAgentStats,
  getWorkspaceOverview,
  listAnalyzedConversations,
  listWorkspaceAgents,
  OVERVIEW_PERIODS,
} from "./service";

import type { User } from "@workspace/auth";

const overviewQuerySchema = z.object({
  days: z.coerce.number().pipe(z.literal(OVERVIEW_PERIODS)).default(7),
  // Issue #105: one agent's numbers; omitted means the whole workspace.
  agentId: z.string().trim().min(1).max(200).optional(),
});

/** Issue #607: the overview's period and agent, plus one channel. */
const resolutionQuerySchema = overviewQuerySchema.extend({
  channel: z.enum(RESOLUTION_CHANNELS).optional(),
});

/** Issue #519: days in the workspace's time zone, both inclusive. */
const performanceQuerySchema = z.object({
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});

/** The filtered agent, when it is this workspace's; 404 otherwise. */
async function resolveAgentFilter(workspaceId: string, agentId?: string) {
  if (!agentId) return null;
  const found = (await listWorkspaceAgents(workspaceId)).find(
    (row) => row.id === agentId,
  );
  if (!found) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "error.not_found",
      message: "Agent not found",
    });
  }
  return found;
}

/** Workspace Home and Analytics numbers: read-only, any member. */
export const overviewRouter = new Hono<{ Variables: { user: User } }>()
  .use(enforceAuth)
  .get(
    "/",
    (c, next) =>
      enforceMembership({ organizationId: c.req.param("id") ?? "" })(c, next),
    validate("query", overviewQuerySchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const { days, agentId } = c.req.valid("query");
      const filter = await resolveAgentFilter(workspaceId, agentId);
      // Member-only data (contact names): never stored by a shared cache.
      c.header("cache-control", "private, no-store");
      return c.json(
        await getWorkspaceOverview(workspaceId, days, new Date(), filter?.id),
      );
    },
  )
  .get(
    "/export",
    (c, next) =>
      enforceMembership({ organizationId: c.req.param("id") ?? "" })(c, next),
    validate("query", overviewQuerySchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const { days, agentId } = c.req.valid("query");
      const filter = await resolveAgentFilter(workspaceId, agentId);
      const report = await getWorkspaceOverview(
        workspaceId,
        days,
        new Date(),
        filter?.id,
      );
      const conversations = await listAnalyzedConversations(
        workspaceId,
        report.period.from,
        report.period.until,
        filter?.id,
      );
      const filename = analyticsCsvFilename(
        days,
        report.period.until,
        filter?.id ?? null,
      );
      return c.body(
        toAnalyticsCsv({
          ...report,
          agentName: filter?.name ?? null,
          conversations,
        }),
        200,
        {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": `attachment; filename="${filename}"`,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      );
    },
  )
  .get(
    "/resolution",
    (c, next) =>
      enforceMembership({ organizationId: c.req.param("id") ?? "" })(c, next),
    validate("query", resolutionQuerySchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const { days, agentId, channel } = c.req.valid("query");
      const filter = await resolveAgentFilter(workspaceId, agentId);
      c.header("cache-control", "private, no-store");
      return c.json(
        await getResolutionReport(workspaceId, days, {
          agentId: filter?.id,
          channel,
        }),
      );
    },
  )
  .get(
    "/performance",
    (c, next) =>
      enforceMembership({ organizationId: c.req.param("id") ?? "" })(c, next),
    validate("query", performanceQuerySchema),
    async (c) => {
      // Staff names and numbers: never stored by a shared cache.
      c.header("cache-control", "private, no-store");
      return c.json(
        await getStaffPerformance(
          c.req.param("id") ?? "",
          c.req.valid("query"),
        ),
      );
    },
  )
  .get(
    "/performance/export",
    (c, next) =>
      enforceMembership({ organizationId: c.req.param("id") ?? "" })(c, next),
    validate("query", performanceQuerySchema),
    async (c) => {
      const report = await getStaffPerformance(
        c.req.param("id") ?? "",
        c.req.valid("query"),
      );
      return c.body(toPerformanceCsv(report), 200, {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${performanceCsvFilename(report.range)}"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
    },
  )
  .get(
    "/agents",
    (c, next) =>
      enforceMembership({ organizationId: c.req.param("id") ?? "" })(c, next),
    async (c) => {
      c.header("cache-control", "private, no-store");
      const days = 30;
      return c.json({
        days,
        agents: await getAgentStats(c.req.param("id") ?? "", days),
      });
    },
  );
