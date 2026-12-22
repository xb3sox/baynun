import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// #28, #945: brand strings that feed key derivation or hashing are frozen ids
// (ADR-019). Migration 0022's backfill keeps the pre-#945 prefix, but applied
// migrations are immutable and that backfill never runs again.
const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

const vault = read("../modules/tools/secrets-vault.ts");
const auditService = read("../modules/audit/service.ts");

describe("frozen derivation constants (#28, #945)", () => {
  it("vault HKDF labels use baynun ids", () => {
    expect(vault).toContain('const KEY_INFO = "baynun-aes-256-gcm-v1";');
    expect(vault).toContain('const KEY_SALT = "baynun-secrets-vault";');
  });

  it("audit chain uses the baynun-audit-v1 prefix and key labels", () => {
    expect(auditService).toContain("`baynun-audit-v1:${");
    expect(auditService).toContain(
      'const AUDIT_KEY_SALT = "baynun-audit-chain";',
    );
    expect(auditService).toContain(
      'const AUDIT_KEY_INFO = "baynun-audit-hmac-sha256-v1";',
    );
  });

  it("no relluma ids remain in derivation inputs", () => {
    for (const source of [vault, auditService]) {
      expect(source.toLowerCase()).not.toContain("relluma");
    }
  });
});
