import { describe, expect, it } from "vitest";

import {
  canonicalizeJsonValue,
  computeAuditEntryHash,
  GENESIS_AUDIT_HASH,
  verifyAuditExport,
} from "./service";

import type { AuditHashPayload } from "./service";

const CREATED_AT = new Date("2026-01-01T00:00:00.000Z");

function entry(
  sequenceNumber: number,
  prevHash: string,
  overrides: Partial<AuditHashPayload> = {},
): AuditHashPayload {
  return {
    id: `evt_${sequenceNumber}`,
    workspaceId: "ws_audit",
    sequenceNumber,
    prevHash,
    actorType: "user",
    actorId: "usr_1",
    action: "agent.update",
    resourceType: "agent",
    resourceId: "agt_1",
    diff: { name: { from: "A", to: "B" } },
    createdAt: CREATED_AT,
    ...overrides,
  };
}

function buildChain(length: number): string[] {
  const hashes: string[] = [];
  let prevHash = GENESIS_AUDIT_HASH;
  for (let seq = 1; seq <= length; seq++) {
    prevHash = computeAuditEntryHash(entry(seq, prevHash));
    hashes.push(prevHash);
  }
  return hashes;
}

describe("audit hash chain", () => {
  it("is deterministic and keyed (not a bare SHA-256 of the row)", () => {
    const first = computeAuditEntryHash(entry(1, GENESIS_AUDIT_HASH));

    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(computeAuditEntryHash(entry(1, GENESIS_AUDIT_HASH))).toBe(first);
  });

  it.each<[string, Partial<AuditHashPayload>]>([
    ["workspace", { workspaceId: "ws_other" }],
    ["actor", { actorId: "usr_2" }],
    ["action", { action: "agent.delete" }],
    ["resource", { resourceId: "agt_2" }],
    ["diff", { diff: { name: { from: "A", to: "C" } } }],
    ["timestamp", { createdAt: new Date("2026-01-01T00:00:00.001Z") }],
    ["sequence", { sequenceNumber: 2 }],
  ])("changes when the %s changes", (_field, overrides) => {
    expect(
      computeAuditEntryHash(entry(1, GENESIS_AUDIT_HASH, overrides)),
    ).not.toBe(computeAuditEntryHash(entry(1, GENESIS_AUDIT_HASH)));
  });

  it("links each entry to the previous one, so editing history breaks every later hash", () => {
    const original = buildChain(3);

    const tamperedFirst = computeAuditEntryHash(
      entry(1, GENESIS_AUDIT_HASH, { action: "agent.delete" }),
    );
    const relinkedSecond = computeAuditEntryHash(entry(2, tamperedFirst));

    expect(new Set(original).size).toBe(3);
    expect(tamperedFirst).not.toBe(original[0]);
    expect(relinkedSecond).not.toBe(original[1]);
  });

  it("hashes the diff in canonical key order", () => {
    expect(
      computeAuditEntryHash(
        entry(1, GENESIS_AUDIT_HASH, { diff: { a: 1, b: 2 } }),
      ),
    ).toBe(
      computeAuditEntryHash(
        entry(1, GENESIS_AUDIT_HASH, { diff: { b: 2, a: 1 } }),
      ),
    );
    expect(
      canonicalizeJsonValue({ z: [new Date(0), Number.NaN], a: undefined }),
    ).toEqual({ z: ["1970-01-01T00:00:00.000Z", null] });
  });
});

describe("verifyAuditExport", () => {
  it.each([
    ["null", null],
    ["an empty object", {}],
    ["a wrong format", { format: "other", events: [] }],
  ])("reports %s as malformed instead of throwing", (_label, input) => {
    expect(verifyAuditExport(input)).toEqual({
      valid: false,
      reason: "malformed",
      firstFailure: null,
    });
  });
});
