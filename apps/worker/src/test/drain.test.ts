import { describe, expect, it } from "vitest";

import {
  DEFAULT_DRAIN_TIMEOUT_MS,
  drainTimeoutFromEnv,
  MAX_DRAIN_TIMEOUT_MS,
} from "../drain";

describe("drainTimeoutFromEnv", () => {
  it("defaults to 30 s", () => {
    expect(DEFAULT_DRAIN_TIMEOUT_MS).toBe(30_000);
    expect(drainTimeoutFromEnv({})).toBe(30_000);
  });

  it("reads WORKER_DRAIN_MS", () => {
    expect(drainTimeoutFromEnv({ WORKER_DRAIN_MS: "8000" })).toBe(8000);
    expect(drainTimeoutFromEnv({ WORKER_DRAIN_MS: " 8000 " })).toBe(8000);
  });

  it.each(["", "0", "-5", "8s", "1.5", "abc"])("ignores %j", (value) => {
    expect(drainTimeoutFromEnv({ WORKER_DRAIN_MS: value })).toBe(30_000);
  });

  it.each(["600001", "2147483648", "99999999999999999999"])(
    "caps %s at 10 minutes",
    (value) => {
      expect(MAX_DRAIN_TIMEOUT_MS).toBe(600_000);
      expect(drainTimeoutFromEnv({ WORKER_DRAIN_MS: value })).toBe(600_000);
    },
  );

  it("keeps the cap itself", () => {
    expect(drainTimeoutFromEnv({ WORKER_DRAIN_MS: "600000" })).toBe(600_000);
  });
});
