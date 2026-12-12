import { Hono } from "hono";

import { getDemoBotStatus } from "./service";

/** Public demo page data (issue #580): the token is the link's secret. */
export const demoPublicRouter = new Hono().get("/:token", async (c) => {
  c.header("Cache-Control", "no-store");
  return c.json(await getDemoBotStatus(c.req.param("token")));
});
