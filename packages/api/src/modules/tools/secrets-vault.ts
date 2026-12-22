import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";

import { HttpStatusCode, NodeEnv } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { env } from "../../env";

/**
 * Prefix for vault rows owned by an integration (e.g. Shopify). It fails the
 * user secret name pattern, so users cannot create or reference these rows.
 */
export const INTEGRATION_SECRET_PREFIX = "integration:";

export function isIntegrationSecretName(name: string): boolean {
  return name.startsWith(INTEGRATION_SECRET_PREFIX);
}

// HKDF labels are frozen ids, not branding (#28): changing them after launch
// makes every stored secret undecryptable. Rotate via a new versioned id.
const KEY_INFO = "baynun-aes-256-gcm-v1";
const KEY_SALT = "baynun-secrets-vault";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const DANGEROUS_OBJECT_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function deriveVaultKey(): Buffer {
  const masterKey =
    env.NODE_ENV === NodeEnv.PRODUCTION
      ? env.SECRETS_ENCRYPTION_KEY
      : (env.SECRETS_ENCRYPTION_KEY ?? env.BETTER_AUTH_SECRET);
  if (!masterKey || masterKey.length < 16) {
    throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
      code: "secrets.vault_unconfigured",
      message: "Secrets encryption key material is not configured",
    });
  }

  return Buffer.from(
    hkdfSync("sha256", masterKey, KEY_SALT, KEY_INFO, KEY_BYTES),
  );
}

function buildSecretAad(workspaceId: string, secretName: string): Buffer {
  return Buffer.from(`${workspaceId}:${secretName}`, "utf8");
}

export function encryptWorkspaceSecret(
  workspaceId: string,
  secretName: string,
  plaintext: string,
): string {
  const key = deriveVaultKey();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(buildSecretAad(workspaceId, secretName));
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return `v1:${iv.toString("base64")}:${authTag.toString("base64")}:${encrypted.toString("base64")}`;
}

export function decryptWorkspaceSecret(
  workspaceId: string,
  secretName: string,
  encoded: string,
): string {
  const parts = encoded.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
      code: "secrets.decryption_failed",
      message: "Invalid encrypted secret envelope format",
    });
  }

  const iv = Buffer.from(parts[1] ?? "", "base64");
  const authTag = Buffer.from(parts[2] ?? "", "base64");
  const ciphertext = Buffer.from(parts[3] ?? "", "base64");

  if (iv.length !== IV_BYTES || authTag.length !== TAG_BYTES) {
    throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
      code: "secrets.decryption_failed",
      message: "Corrupted secret envelope metadata",
    });
  }

  try {
    const key = deriveVaultKey();
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(buildSecretAad(workspaceId, secretName));
    decipher.setAuthTag(authTag);
    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
      code: "secrets.decryption_failed",
      message: "Failed to decrypt workspace secret",
    });
  }
}

export function redactSecretValues(text: string, secrets: string[]): string {
  let result = text;
  const uniqueSecrets = [...new Set(secrets.filter((s) => s.length >= 4))].sort(
    (a, b) => b.length - a.length,
  );

  for (const secret of uniqueSecrets) {
    result = result.replaceAll(secret, "[REDACTED]");
  }
  return result;
}

export function redactSecretValuesDeep(
  value: unknown,
  secrets: string[],
  depth = 0,
): unknown {
  if (typeof value === "string") {
    return redactSecretValues(value, secrets);
  }
  if (depth >= 32) {
    return value === null || typeof value !== "object"
      ? value
      : "[REDACTED_MAX_DEPTH]";
  }
  if (Array.isArray(value)) {
    return value.map((item) =>
      redactSecretValuesDeep(item, secrets, depth + 1),
    );
  }
  if (value !== null && typeof value === "object") {
    const redacted: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (DANGEROUS_OBJECT_KEYS.has(k)) {
        continue;
      }
      const safeKey = redactSecretValues(k, secrets);
      if (DANGEROUS_OBJECT_KEYS.has(safeKey)) {
        continue;
      }
      Object.defineProperty(redacted, safeKey, {
        value: redactSecretValuesDeep(v, secrets, depth + 1),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return redacted;
  }
  return value;
}
