import { Hono } from "hono";

import { MemberRole } from "@workspace/auth";

import {
  enforceAuth,
  enforceMembership,
  enforceVerifiedUserOnWrites,
  validate,
} from "../../middleware";
import { staffActorOf } from "../leads/router";
import {
  approveDraftSchema,
  approveMissionDraft,
  cancelMission,
  createMission,
  createMissionSchema,
  getMission,
  listMissionContacts,
  listMissions,
  listMissionContactsQuerySchema,
  rejectMissionDraft,
} from "./service";

import type { User } from "@workspace/auth";
import type { Context, Next } from "hono";

/** Missions message customers on the workspace's behalf: admins only. */
const adminOnly = <P extends string>(
  c: Context<{ Variables: { user: User } }, P>,
  next: Next,
) =>
  enforceMembership({
    organizationId: c.req.param("id") ?? "",
    role: MemberRole.ADMIN,
  })(c, next);

const workspaceOf = (c: Context) => c.req.param("id") ?? "";

export const missionsRouter = new Hono<{ Variables: { user: User } }>()
  .use(enforceAuth, enforceVerifiedUserOnWrites)
  .get("/", adminOnly, async (c) =>
    c.json({ missions: await listMissions(workspaceOf(c)) }),
  )
  .post("/", adminOnly, validate("json", createMissionSchema), async (c) =>
    c.json(
      { mission: await createMission(staffActorOf(c), c.req.valid("json")) },
      201,
    ),
  )
  .get("/:missionId", adminOnly, async (c) =>
    c.json({
      mission: await getMission(workspaceOf(c), c.req.param("missionId")),
    }),
  )
  .post("/:missionId/cancel", adminOnly, async (c) =>
    c.json({
      mission: await cancelMission(staffActorOf(c), c.req.param("missionId")),
    }),
  )
  .get(
    "/:missionId/contacts",
    adminOnly,
    validate("query", listMissionContactsQuerySchema),
    async (c) =>
      c.json({
        contacts: await listMissionContacts(
          workspaceOf(c),
          c.req.param("missionId"),
          c.req.valid("query"),
        ),
      }),
  )
  .post(
    "/:missionId/contacts/:missionContactId/approve",
    adminOnly,
    validate("json", approveDraftSchema),
    async (c) =>
      c.json(
        await approveMissionDraft(
          staffActorOf(c),
          c.req.param("missionId"),
          c.req.param("missionContactId"),
          c.req.valid("json"),
        ),
      ),
  )
  .post("/:missionId/contacts/:missionContactId/reject", adminOnly, async (c) =>
    c.json(
      await rejectMissionDraft(
        staffActorOf(c),
        c.req.param("missionId"),
        c.req.param("missionContactId"),
      ),
    ),
  );
