import { describe, expect, it } from "vitest";

import { appRouter } from "../index";
import { createReadyRouter } from "../monitor";

const ORIGIN = "http://localhost:3000";

describe("/api/ready", () => {
  it("answers 200 when the database responds", async () => {
    const res = await appRouter.request(`${ORIGIN}/api/ready`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("answers 503 without error details when the database check fails", async () => {
    const router = createReadyRouter(() =>
      Promise.reject(new Error("connect ECONNREFUSED 10.0.0.5:5432")),
    );
    const res = await router.request("/");
    expect(res.status).toBe(503);
    const body = await res.text();
    expect(JSON.parse(body)).toEqual({ status: "unavailable" });
    expect(body).not.toContain("ECONNREFUSED");
  });

  it("answers 503 when the database check hangs past the timeout", async () => {
    const router = createReadyRouter(() => new Promise(() => {}), 20);
    const res = await router.request("/");
    expect(res.status).toBe(503);
  });
});
