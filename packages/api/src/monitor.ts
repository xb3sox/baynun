import { Hono } from "hono";
import { statusMonitor } from "hono-status-monitor";

import { db } from "@workspace/db/server";
import { NodeEnv } from "@workspace/shared/constants";

import { env } from "./env";
import { enforceAdmin, enforceAuth } from "./middleware";
import { assertWorkerHeartbeatFresh } from "./worker-heartbeat";

import type { User } from "@workspace/auth";

const log = console.log;
console.log = () => {};

export const monitor: ReturnType<typeof statusMonitor> = statusMonitor({
  healthCheck: async () => {
    const start = performance.now();
    await db.execute(`SELECT 1`);
    return {
      connected: true,
      latencyMs: performance.now() - start,
    };
  },
});

console.log = log;

/**
 * `GET /api/status`: the monitor's metrics as JSON (host, memory, load,
 * route stats, database health). Open in local development only; anywhere
 * else it needs a signed-in global admin. The library's HTML dashboard is
 * not served: it loads Chart.js from a CDN without integrity checks.
 */
export const statusRouter = new Hono<{ Variables: { user: User } }>()
  .use(async (c, next) => {
    if (env.NODE_ENV === NodeEnv.DEVELOPMENT) {
      await next();
      return;
    }
    await enforceAuth(c, async () => {
      await enforceAdmin(c, next);
    });
  })
  .get("/", async (c) =>
    c.json({
      snapshot: await monitor.getMetrics(),
      charts: monitor.getCharts(),
    }),
  );

const READY_TIMEOUT_MS = 3000;

const pingDatabase = async (): Promise<void> => {
  await db.execute(`SELECT 1`);
};

/**
 * `GET /api/ready`: public readiness probe for uptime monitors. Answers 200
 * when the database responds within the timeout, else 503. It never returns
 * error details. Mounted after the global IP rate limiter because every call
 * touches the database.
 */
export const createReadyRouter = (
  check: () => Promise<void> = pingDatabase,
  timeoutMs = READY_TIMEOUT_MS,
) =>
  new Hono().get("/", async (c) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
    });
    try {
      await Promise.race([check(), timeout]);
      return c.json({ status: "ok" });
    } catch {
      return c.json({ status: "unavailable" }, 503);
    } finally {
      clearTimeout(timer);
    }
  });

export const readyRouter = createReadyRouter();

/**
 * `GET /api/worker-health`: the same public answer about the background
 * worker (#1036): 200 while some worker instance beat in the last 5 minutes,
 * else 503. Separate from `/api/ready`, so a stopped worker never reads as
 * the web app being down.
 */
export const workerHealthRouter = createReadyRouter(assertWorkerHeartbeatFresh);

/** `GET /api/health`: public liveness probe for load balancers and E2E. */
export const healthRouter = new Hono().get("/", (c) =>
  c.json({ status: "ok" }),
);
