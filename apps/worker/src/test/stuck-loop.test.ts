import { once } from "node:events";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { logger } from "@workspace/shared/logger";

import { createLoopWatch, maxPassMsOf } from "../heartbeat";
import { runWorker } from "../index";

import type { RunWorkerOptions } from "../index";

const MAX_PASS_MS = 400;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check: () => boolean) {
  const deadline = Date.now() + 10_000;
  while (!check() && Date.now() < deadline) await sleep(10);
  expect(check()).toBe(true);
}

/** Starts a worker whose only injected work is the Telegram sweep. */
function startWorker(options: Partial<RunWorkerOptions>) {
  const controller = new AbortController();
  const beats: number[] = [];
  const run = runWorker({
    // No such workspace: the database loops find nothing and stay idle.
    workspaceId: "wrk_heartbeat_none",
    billingReconcile: null,
    conversationAnalysis: null,
    missions: null,
    livenessFile: null,
    pollIntervalMs: 20,
    drainTimeoutMs: 10_000,
    maxRssMb: Number.POSITIVE_INFINITY,
    maxPassMs: MAX_PASS_MS,
    recordIntervalMs: 20,
    recordHeartbeat: async () => {
      beats.push(Date.now());
    },
    signal: controller.signal,
    ...options,
  });
  return {
    beats,
    stop: () => {
      controller.abort();
      return run;
    },
  };
}

describe("worker heartbeat and stuck loops", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("beats while every loop is idle, however long the wait", async () => {
    const worker = startWorker({
      telegramOutbox: async () => ({ conversations: 0 }),
      telegramOutboxIntervalMs: 60 * 60_000,
    });
    await sleep(MAX_PASS_MS * 3);
    const before = worker.beats.length;
    await waitFor(() => worker.beats.length > before);
    expect(await worker.stop()).toBe(0);
  }, 30_000);

  it("stops beating when one loop hangs, though the others run", async () => {
    const error = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    const info = vi.spyOn(logger, "info");
    const worker = startWorker({
      drainTimeoutMs: 50,
      heartbeatIntervalMs: 20,
      telegramOutbox: () => new Promise(() => {}),
    });
    const stuckLines = () =>
      error.mock.calls.filter(
        ([fields, message]) =>
          message === "Worker loop stuck; heartbeat withheld" &&
          JSON.stringify(fields).includes("telegram-outbox"),
      );
    await waitFor(() => stuckLines().length > 0);
    const before = worker.beats.length;
    const lines = () =>
      info.mock.calls.filter(([line]) => line === "Worker heartbeat").length;
    const linesBefore = lines();
    await sleep(300);
    // It beat while the pass was still within its limit, and not after.
    expect(before).toBeGreaterThan(0);
    expect(worker.beats.length).toBe(before);
    expect(linesBefore).toBeGreaterThan(0);
    expect(lines()).toBe(linesBefore);
    // Named once for the logs, not once per tick.
    expect(stuckLines()).toHaveLength(1);
    await worker.stop();
  }, 30_000);

  it("beats again once the slow pass ends", async () => {
    vi.spyOn(logger, "error").mockImplementation(() => undefined);
    const release = new AbortController();
    const worker = startWorker({
      telegramOutbox: async () => {
        await once(release.signal, "abort");
        return { conversations: 0 };
      },
      telegramOutboxIntervalMs: 60 * 60_000,
    });
    await sleep(MAX_PASS_MS * 3);
    const before = worker.beats.length;
    release.abort();
    await waitFor(() => worker.beats.length > before);
    expect(await worker.stop()).toBe(0);
  }, 30_000);

  it("survives a failing write, never overlaps writes and stops on shutdown", async () => {
    vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    let calls = 0;
    let active = 0;
    let maxActive = 0;
    const worker = startWorker({
      recordHeartbeat: async () => {
        calls += 1;
        active += 1;
        maxActive = Math.max(maxActive, active);
        await sleep(60);
        active -= 1;
        throw new Error("connect ECONNREFUSED");
      },
    });
    await waitFor(() => calls > 1);
    expect(maxActive).toBe(1);
    expect(await worker.stop()).toBe(0);
    const after = calls;
    await sleep(100);
    expect(calls).toBe(after);
  }, 30_000);
});

/** A loop that never calls begin() can hang without anyone noticing. */
it("has every loop mark its passes", () => {
  const source = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
  const loops = source
    .split(/^(?:export )?async function /m)
    .filter((body) => /^run\w+Loop\(/.test(body));
  // Every loop is started through start(), which hands it its marks.
  expect(source.match(/start\("[\w-]+", run\w+Loop\)/g)).toHaveLength(
    loops.length,
  );
  const unmarked = loops.filter((body) => !body.includes("pass?.begin()"));
  expect(unmarked.map((body) => body.slice(0, body.indexOf("(")))).toEqual([]);
});

describe("createLoopWatch", () => {
  it("measures each pass from its own start, so back-to-back passes are fine", () => {
    let now = 0;
    const watch = createLoopWatch({ now: () => now });
    const loop = watch.loop("webhooks");
    const limit = maxPassMsOf("webhooks");
    for (let i = 0; i < 5; i += 1) {
      loop.begin();
      now += limit;
      expect(watch.stuckLoops()).toEqual([]);
    }
    now += 1;
    expect(watch.stuckLoops()).toEqual([
      { loop: "webhooks", busyMs: limit + 1 },
    ]);
    loop.idle();
    now += limit * 10;
    expect(watch.stuckLoops()).toEqual([]);
  });

  it("allows an ingestion attempt its full 30 minutes", () => {
    expect(maxPassMsOf("ingestion")).toBeGreaterThan(30 * 60_000);
    // A mission contact is leased for 15 minutes.
    expect(maxPassMsOf("missions")).toBeGreaterThan(15 * 60_000);
  });
});
