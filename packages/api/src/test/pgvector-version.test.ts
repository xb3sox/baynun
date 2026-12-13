import { describe, expect, it } from "vitest";

import {
  checkPgvectorVersion,
  describePgvectorProblem,
  isPgvectorVersionSupported,
  MIN_PGVECTOR_VERSION,
} from "@workspace/db/pgvector";
import { db } from "@workspace/db/server";

// Retrieval sets `hnsw.iterative_scan`, which pgvector added in 0.8.0; older
// servers fail every knowledge-backed chat turn with a 500 (#463).
describe("pgvector minimum version", () => {
  it("requires 0.8.0", () => {
    expect(MIN_PGVECTOR_VERSION).toBe("0.8.0");
  });

  it.each([
    ["0.6.0", false],
    ["0.7.4", false],
    ["0.8.0", true],
    ["0.8.1", true],
    ["0.8", true],
    ["0.10.0", true],
    ["1.0.0", true],
    [" 0.8.0 ", true],
    ["", false],
    ["not-a-version", false],
  ])("compares %j numerically: supported = %s", (version, expected) => {
    expect(isPgvectorVersionSupported(version)).toBe(expected);
  });

  it("compares against a given minimum", () => {
    expect(isPgvectorVersionSupported("0.8.0", "0.8.1")).toBe(false);
    expect(isPgvectorVersionSupported("0.9.0", "0.8.1")).toBe(true);
    expect(isPgvectorVersionSupported("0.8.0", "garbage")).toBe(false);
  });

  it("explains a missing extension", () => {
    const problem = describePgvectorProblem(null);
    expect(problem).toContain("not installed");
    expect(problem).toContain("0.8.0");
  });

  it("explains a too-old version and how to fix it", () => {
    const problem = describePgvectorProblem("0.6.0");
    expect(problem).toContain("pgvector 0.6.0");
    expect(problem).toContain("0.8.0 or later");
    expect(problem).toContain("ALTER EXTENSION vector UPDATE");
  });

  it("reports nothing for a supported version", () => {
    expect(describePgvectorProblem("0.8.0")).toBeNull();
    expect(describePgvectorProblem("1.0.0")).toBeNull();
  });
});

describe("checkPgvectorVersion (database)", () => {
  it("reads extversion of the installed vector extension", async () => {
    const result = await checkPgvectorVersion(db);
    expect(result.version).toMatch(/^\d+\.\d+/);
    expect(result.minimum).toBe(MIN_PGVECTOR_VERSION);
    expect(result.problem === null).toBe(
      isPgvectorVersionSupported(result.version ?? ""),
    );
  });

  it("reports the installed version when it is below the minimum", async () => {
    const result = await checkPgvectorVersion(db, "999.0.0");
    expect(result.problem).toContain(`pgvector ${result.version} is too old`);
    expect(result.problem).toContain("999.0.0 or later");
  });

  it("passes when the installed version meets the minimum", async () => {
    const result = await checkPgvectorVersion(db, "0.0.1");
    expect(result.problem).toBeNull();
  });
});
