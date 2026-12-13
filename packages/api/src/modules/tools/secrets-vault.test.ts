import { describe, expect, it } from "vitest";

import {
  decryptWorkspaceSecret,
  encryptWorkspaceSecret,
  redactSecretValues,
  redactSecretValuesDeep,
} from "./secrets-vault";

const WORKSPACE = "ws_vault_a";
const NAME = "STRIPE_KEY";
const SECRET = "sk_live_example_value";

function flip(base64: string): string {
  const bytes = Buffer.from(base64, "base64");
  bytes[0] = (bytes[0] ?? 0) ^ 0xff;
  return bytes.toString("base64");
}

describe("secrets vault encryption", () => {
  it("round-trips and never stores the plaintext", () => {
    const encoded = encryptWorkspaceSecret(WORKSPACE, NAME, SECRET);

    expect(encoded).toMatch(/^v1:[^:]+:[^:]+:[^:]+$/);
    expect(encoded).not.toContain(SECRET);
    expect(decryptWorkspaceSecret(WORKSPACE, NAME, encoded)).toBe(SECRET);
  });

  it("uses a fresh IV for every encryption", () => {
    const first = encryptWorkspaceSecret(WORKSPACE, NAME, SECRET);
    const second = encryptWorkspaceSecret(WORKSPACE, NAME, SECRET);

    expect(first).not.toBe(second);
  });

  it("binds the ciphertext to its workspace and secret name", () => {
    const encoded = encryptWorkspaceSecret(WORKSPACE, NAME, SECRET);

    expect(() => decryptWorkspaceSecret("ws_vault_b", NAME, encoded)).toThrow(
      "Failed to decrypt workspace secret",
    );
    expect(() =>
      decryptWorkspaceSecret(WORKSPACE, "OTHER_KEY", encoded),
    ).toThrow("Failed to decrypt workspace secret");
  });

  it("rejects a tampered ciphertext or auth tag", () => {
    const [version, iv, tag, body] = encryptWorkspaceSecret(
      WORKSPACE,
      NAME,
      SECRET,
    ).split(":") as [string, string, string, string];
    for (const forged of [
      [version, iv, tag, flip(body)],
      [version, iv, flip(tag), body],
    ]) {
      expect(() =>
        decryptWorkspaceSecret(WORKSPACE, NAME, forged.join(":")),
      ).toThrow("Failed to decrypt workspace secret");
    }
  });

  it.each([
    ["no version", "abc", "Invalid encrypted secret envelope format"],
    ["unknown version", "v2:a:b:c", "Invalid encrypted secret envelope format"],
    [
      "short IV",
      `v1:${Buffer.alloc(4).toString("base64")}:AAAA:AAAA`,
      "Corrupted secret envelope metadata",
    ],
  ])("rejects a malformed envelope (%s)", (_label, encoded, message) => {
    expect(() => decryptWorkspaceSecret(WORKSPACE, NAME, encoded)).toThrow(
      message,
    );
  });
});

describe("secret redaction", () => {
  it("replaces every occurrence, longest secret first", () => {
    expect(
      redactSecretValues("token abcd and abcdef, abcdef again", [
        "abcd",
        "abcdef",
      ]),
    ).toBe("token [REDACTED] and [REDACTED], [REDACTED] again");
  });

  it("ignores secrets shorter than four characters", () => {
    expect(redactSecretValues("a abc a", ["a", "abc"])).toBe("a abc a");
  });

  it("redacts nested values and keys, dropping prototype keys", () => {
    const payload: unknown = JSON.parse(
      '{"headers":{"Authorization":"Bearer s3cret-value"},"list":["s3cret-value",1],"s3cret-value":true,"__proto__":{"polluted":true}}',
    );

    const redacted = redactSecretValuesDeep(payload, ["s3cret-value"]);

    expect(redacted).toEqual({
      headers: { Authorization: "Bearer [REDACTED]" },
      list: ["[REDACTED]", 1],
      "[REDACTED]": true,
    });
    expect(Object.prototype).not.toHaveProperty("polluted");
  });

  it("stops at the depth limit instead of recursing forever", () => {
    let deep: unknown = "s3cret-value";
    for (let level = 0; level < 40; level++) {
      deep = { next: deep };
    }

    expect(
      JSON.stringify(redactSecretValuesDeep(deep, ["s3cret-value"])),
    ).toContain("[REDACTED_MAX_DEPTH]");
  });
});
