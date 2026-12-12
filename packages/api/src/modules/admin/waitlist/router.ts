import { Hono } from "hono";

import {
  inviteWaitlistEntry,
  listWaitlist,
  sendWaitlistLaunch,
} from "../../waitlist/service";

/** Waitlist list, beta invites and the launch email (issue #582). */
export const waitlistRouter = new Hono()
  .get("/", async (c) => c.json(await listWaitlist()))
  .post("/launch", async (c) => c.json(await sendWaitlistLaunch()))
  .post("/:id/invite", async (c) => {
    await inviteWaitlistEntry(c.req.param("id"));
    return c.json({ ok: true });
  });
