import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { sql } from "@workspace/db";
import { workerHeartbeat } from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { appRouter } from "../index";
import { recordWorkerHeartbeat } from "../worker-heartbeat";

const get = (path: string) =>
  appRouter.request(`http://localhost:3000/api/${path}`);

const ageHeartbeat = (seconds: number) =>
  db.update(workerHeartbeat).set({
    beatAt: sql`now() - make_interval(secs => ${seconds})`,
  });

const clear = async () => {
  await db.delete(workerHeartbeat);
};

describe("/api/worker-health", () => {
  beforeEach(clear);
  afterAll(clear);

  it("answers 503 when no worker ever beat", async () => {
    const res = await get("worker-health");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "unavailable" });
  });

  it("answers 200 on a fresh heartbeat, with no details", async () => {
    await recordWorkerHeartbeat();
    const res = await get("worker-health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("still answers 200 just under 5 minutes", async () => {
    await recordWorkerHeartbeat();
    await ageHeartbeat(4 * 60 + 30);
    expect((await get("worker-health")).status).toBe(200);
  });

  it("answers 503 on a heartbeat older than 5 minutes, and web readiness stays 200", async () => {
    await recordWorkerHeartbeat();
    await ageHeartbeat(5 * 60 + 1);
    const res = await get("worker-health");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "unavailable" });
    expect((await get("ready")).status).toBe(200);
  });

  it("recovers with the next beat, from any instance, in one row", async () => {
    await recordWorkerHeartbeat();
    await ageHeartbeat(3600);
    await Promise.all([recordWorkerHeartbeat(), recordWorkerHeartbeat()]);
    expect((await get("worker-health")).status).toBe(200);
    expect(await db.select().from(workerHeartbeat)).toHaveLength(1);
  });
});
