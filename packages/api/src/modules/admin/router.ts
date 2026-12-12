import { Hono } from "hono";

import { enforceAdmin, enforceAuth, validate } from "../../middleware";
import {
  getFunnelInputSchema,
  getHealthInputSchema,
  getMarginsInputSchema,
} from "../../schema";
import { getSellerProfile } from "../billing/zatca/seller";
import { challengeAdminRouter } from "../challenge/router";
import { listCancellations } from "./cancellations/queries";
import { getCustomersCount } from "./customers/queries";
import { customersRouter } from "./customers/router";
import { demoRouter } from "./demo/router";
import { getFunnel } from "./funnel/queries";
import { getHealthReport } from "./health/queries";
import { marginPeriod } from "./margins/calc";
import { getMarginReport } from "./margins/queries";
import { getOrganizationsCount } from "./organizations/queries";
import { organizationsRouter } from "./organizations/router";
import { getUsersCount } from "./users/queries";
import { usersRouter } from "./users/router";
import { waitlistRouter } from "./waitlist/router";

export const adminRouter = new Hono()
  .use(enforceAuth)
  .use(enforceAdmin)
  .route("/users", usersRouter)
  .route("/organizations", organizationsRouter)
  .route("/customers", customersRouter)
  .route("/waitlist", waitlistRouter)
  .route("/demo", demoRouter)
  // Dialect challenge scoreboard review (issue #583).
  .route("/challenge", challengeAdminRouter)
  .get("/summary", async (c) => {
    const [users, organizations, customers] = await Promise.all([
      getUsersCount(),
      getOrganizationsCount(),
      getCustomersCount(),
    ]);

    // Tax invoicing status: env NAMES that are missing/invalid, never values.
    const seller = getSellerProfile();
    const invoicing = seller.enabled
      ? { enabled: true, problems: [] as string[] }
      : { enabled: false, problems: seller.problems };

    return c.json({ users, organizations, customers, invoicing });
  })
  .get("/funnel", validate("query", getFunnelInputSchema), async (c) =>
    c.json(await getFunnel(c.req.valid("query"))),
  )
  // Cancel flow exit survey answers (issue #585).
  .get("/cancellations", async (c) => c.json(await listCancellations()))
  // AI cost vs revenue per workspace for one UTC month (issue #588).
  .get("/margins", validate("query", getMarginsInputSchema), async (c) =>
    c.json(
      await getMarginReport(
        c.req.valid("query").month ?? marginPeriod(new Date()),
      ),
    ),
  )
  // Customer health score per workspace, riskiest first (issue #586).
  .get("/health", validate("query", getHealthInputSchema), async (c) =>
    c.json(await getHealthReport(c.req.valid("query"))),
  );
