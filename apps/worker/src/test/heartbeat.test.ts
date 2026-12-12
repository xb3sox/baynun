import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HEARTBEAT_INTERVAL_MS, startHeartbeat } from "../heartbeat";

describe("startHeartbeat", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("beats at most every 5 minutes", () => {
    expect(HEARTBEAT_INTERVAL_MS).toBe(5 * 60_000);
    const beat = vi.fn<() => void>();
    const stop = startHeartbeat(HEARTBEAT_INTERVAL_MS, beat);

    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS - 1);
    expect(beat).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(beat).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS * 2);
    expect(beat).toHaveBeenCalledTimes(3);
    stop();
  });

  it("stops beating once stopped (drain)", () => {
    const beat = vi.fn<() => void>();
    const stop = startHeartbeat(1_000, beat);
    vi.advanceTimersByTime(1_000);
    stop();
    stop();
    vi.advanceTimersByTime(10_000);
    expect(beat).toHaveBeenCalledTimes(1);
  });

  it("logs 'Worker heartbeat' at INFO by default", async () => {
    const { logger } = await import("@workspace/shared/logger");
    const info = vi.spyOn(logger, "info").mockImplementation(() => undefined);
    const stop = startHeartbeat(1_000);
    vi.advanceTimersByTime(1_000);
    stop();
    expect(info).toHaveBeenCalledWith("Worker heartbeat");
    info.mockRestore();
  });
});
