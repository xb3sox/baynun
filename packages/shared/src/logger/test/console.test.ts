import { describe, expect, it } from "vitest";

import {
  createJsonLogger,
  isJsonLogFormat,
  safeErrorSummary,
} from "../providers/console";

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  const logger = createJsonLogger({
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  });
  return { logger, out, err, parse };
}

function parse(line: string | undefined): Record<string, unknown> {
  return JSON.parse(line ?? "null") as Record<string, unknown>;
}

describe("isJsonLogFormat", () => {
  it("is on only for LOG_FORMAT=json", () => {
    expect(isJsonLogFormat({ LOG_FORMAT: "json" })).toBe(true);
    expect(isJsonLogFormat({ LOG_FORMAT: " JSON " })).toBe(true);
    expect(isJsonLogFormat({})).toBe(false);
    expect(isJsonLogFormat({ LOG_FORMAT: "text" })).toBe(false);
    expect(isJsonLogFormat({ K_SERVICE: "baynun-worker" })).toBe(false);
  });
});

describe("createJsonLogger", () => {
  it("writes one JSON object per line with severity, message and fields", () => {
    const { logger, out, err, parse } = capture();
    logger.info({ processedCount: 3 }, "Baynun worker loops stopped");
    logger.warn("Disk almost full");
    logger.error({ drainTimeoutMs: 50 }, "Worker drain deadline exceeded");

    expect(out).toHaveLength(2);
    expect(err).toHaveLength(1);
    for (const line of [...out, ...err]) expect(line).not.toContain("\n");
    expect(parse(out[0])).toEqual({
      severity: "INFO",
      message: "Baynun worker loops stopped",
      processedCount: 3,
    });
    expect(parse(out[1])).toEqual({
      severity: "WARNING",
      message: "Disk almost full",
    });
    expect(parse(err[0])).toEqual({
      severity: "ERROR",
      message: "Worker drain deadline exceeded",
      drainTimeoutMs: 50,
    });
  });

  it("joins extra string arguments into the message", () => {
    const { logger, out, parse } = capture();
    logger.info("Starting", "worker", 2);
    expect(parse(out[0])).toEqual({
      severity: "INFO",
      message: "Starting worker 2",
    });
  });

  it("does not let fields override severity or message", () => {
    const { logger, out, parse } = capture();
    logger.info({ severity: "ERROR", message: "spoofed" }, "real");
    expect(parse(out[0])).toMatchObject({ severity: "INFO", message: "real" });
  });

  it("never writes an error's message or stack", () => {
    const secret = "sk_live_SECRET123 +966500000000";
    const error = new TypeError(`insert failed: params ${secret}`);
    const { logger, out, err } = capture();
    logger.error(error, "Direct error");
    logger.error({ error, jobId: "j1" }, "Nested error");
    logger.warn("Arg error", error);
    logger.error(safeErrorSummary(error), "Summarised error");
    logger.error({ ctx: { errors: [error] } }, "Deeply nested error");
    logger.info("Arg with nested error", { cause: error });

    const written = [...out, ...err].join("\n");
    expect(written).not.toContain("SECRET123");
    expect(written).not.toContain("+966500000000");
    expect(written).not.toContain("insert failed");
    expect(written).toContain('"errorName":"TypeError"');
    expect(written).toContain('"jobId":"j1"');
  });

  it("still writes a line when fields cannot be serialised", () => {
    const { logger, out, parse } = capture();
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    logger.info(circular, "Circular");
    expect(parse(out[0])).toMatchObject({
      severity: "INFO",
      message: "Circular",
    });
  });
});

describe("safeErrorSummary", () => {
  it("keeps only the error name", () => {
    expect(safeErrorSummary(new RangeError("secret"))).toEqual({
      errorName: "RangeError",
    });
    expect(safeErrorSummary("secret")).toEqual({ errorName: "Error" });
  });
});
