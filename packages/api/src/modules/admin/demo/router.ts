import { Hono } from "hono";

import { validate } from "../../../middleware";
import {
  createSalesDemoBotsSchema,
  createSalesDemoBots,
  listDemoBots,
} from "../../demo/service";

import type { User } from "@workspace/auth";

/** Sales mode (issue #580): demo bots for a list of store URLs. */
export const demoRouter = new Hono<{ Variables: { user: User } }>()
  .get("/", async (c) => c.json(await listDemoBots()))
  .post("/", validate("json", createSalesDemoBotsSchema), async (c) => {
    const body = c.req.valid("json");
    const results = await createSalesDemoBots({
      urls: body.urls,
      locale: body.locale,
      userId: c.var.user.id,
      batchId: body.batchId,
    });
    return c.json({ results });
  });
