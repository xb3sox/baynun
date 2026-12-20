import { Hono } from "hono";
import { createHash, randomBytes } from "node:crypto";
import * as z from "zod";

import { and, desc, eq, gt, isNull, or } from "@workspace/db";
import { apiKey } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import {
  enforceAuth,
  enforceOrganizationPermission,
  validate,
} from "../../middleware";
import { extractRequestAuditMeta, recordAuditEvent } from "../audit/service";

import type { Permissions } from "@workspace/auth";
import type { Context, Next } from "hono";

export const API_KEY_PREFIX = "wasil_";
export const API_KEY_SCOPES = [
  "messages:send",
  // Zapier REST hooks (#495).
  "webhooks:manage",
  // MCP server (#591).
  "agents:read",
  "knowledge:write",
  "stats:read",
] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];
/**
 * What a key created before scopes existed (empty list) may do: only what
 * the API offered then. Scopes added later must be granted explicitly.
 */
const LEGACY_KEY_SCOPES: ReadonlySet<ApiKeyScope> = new Set<ApiKeyScope>([
  "messages:send",
]);
/** Characters of the key kept in clear so people can tell keys apart. */
const DISPLAY_PREFIX_LENGTH = API_KEY_PREFIX.length + 6;
const MAX_ACTIVE_KEYS_PER_WORKSPACE = 20;
/** `lastUsedAt` is written at most this often per key. */
const LAST_USED_RESOLUTION_MS = 60_000;
/** Expiry choices for a new key (#914); `null` never expires. */
export const API_KEY_EXPIRY_DAYS = [30, 90, 365] as const;
const DEFAULT_API_KEY_EXPIRY_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface AuthenticatedApiKey {
  id: string;
  workspaceId: string;
  scopes: string[];
}

export function hashApiKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

export function generateApiKey(): {
  key: string;
  prefix: string;
  keyHash: string;
} {
  const key = `${API_KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
  return {
    key,
    prefix: key.slice(0, DISPLAY_PREFIX_LENGTH),
    keyHash: hashApiKey(key),
  };
}

/** Keys created with no scopes (legacy) keep only `LEGACY_KEY_SCOPES`. */
export function hasApiKeyScope(scopes: string[], scope: ApiKeyScope): boolean {
  return scopes.length === 0
    ? LEGACY_KEY_SCOPES.has(scope)
    : scopes.includes(scope);
}

const unauthorized = () =>
  new HttpException(HttpStatusCode.UNAUTHORIZED, {
    code: "api.unauthorized",
    message: "Missing, invalid, revoked or expired API key",
  });

/** Not revoked and not past its expiry (null never expires). */
const isUsableKey = (now: Date) =>
  and(
    isNull(apiKey.revokedAt),
    or(isNull(apiKey.expiresAt), gt(apiKey.expiresAt, now)),
  );

/**
 * Resolves `Authorization: Bearer wasil_…` to its workspace. The key is
 * hashed and looked up by hash; revoked and expired keys are refused.
 */
export async function authenticateApiKey(
  authorization: string | undefined,
  now: Date = new Date(),
): Promise<AuthenticatedApiKey> {
  const match = /^Bearer\s+(\S+)$/i.exec(authorization?.trim() ?? "");
  const key = match?.[1];
  if (!key?.startsWith(API_KEY_PREFIX) || key.length > 128) {
    throw unauthorized();
  }
  const [row] = await db
    .select({
      id: apiKey.id,
      workspaceId: apiKey.workspaceId,
      scopes: apiKey.scopes,
      lastUsedAt: apiKey.lastUsedAt,
    })
    .from(apiKey)
    .where(and(eq(apiKey.keyHash, hashApiKey(key)), isUsableKey(now)))
    .limit(1);
  if (!row) throw unauthorized();

  if (
    !row.lastUsedAt ||
    now.getTime() - row.lastUsedAt.getTime() >= LAST_USED_RESOLUTION_MS
  ) {
    await db
      .update(apiKey)
      .set({ lastUsedAt: now })
      .where(eq(apiKey.id, row.id));
  }
  return { id: row.id, workspaceId: row.workspaceId, scopes: row.scopes };
}

const createKeySchema = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z
    .array(z.enum(API_KEY_SCOPES))
    .min(1)
    .default(["messages:send"])
    .transform((scopes) => [...new Set(scopes)]),
  /** Days until the key expires; `null` never expires. Default 90 (#914). */
  expiresInDays: z
    .union([...API_KEY_EXPIRY_DAYS.map((days) => z.literal(days)), z.null()])
    .default(DEFAULT_API_KEY_EXPIRY_DAYS),
});

const keyColumns = {
  id: apiKey.id,
  name: apiKey.name,
  prefix: apiKey.prefix,
  scopes: apiKey.scopes,
  lastUsedAt: apiKey.lastUsedAt,
  revokedAt: apiKey.revokedAt,
  expiresAt: apiKey.expiresAt,
  createdAt: apiKey.createdAt,
};

const can =
  (permissions: Permissions) =>
  (c: Context, next: Next): Promise<void | Response> =>
    enforceOrganizationPermission({
      organizationId: c.req.param("id"),
      permissions,
    })(c, next);

/**
 * Workspace API keys (issue #75), under `/organizations/:id/api-keys`. The
 * plaintext key is returned once on creation; only its hash is stored.
 */
export const apiKeysRouter = new Hono()
  .use(enforceAuth)
  .get("/", can({ apikey: ["read"] }), async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const keys = await db
      .select(keyColumns)
      .from(apiKey)
      .where(eq(apiKey.workspaceId, workspaceId))
      .orderBy(desc(apiKey.createdAt));
    return c.json({ keys });
  })
  .post(
    "/",
    can({ apikey: ["create"] }),
    validate("json", createKeySchema),
    async (c) => {
      const workspaceId = c.req.param("id") ?? "";
      const body = c.req.valid("json");
      const now = new Date();
      const expiresAt =
        body.expiresInDays === null
          ? null
          : new Date(now.getTime() + body.expiresInDays * DAY_MS);

      const active = await db
        .select({ id: apiKey.id })
        .from(apiKey)
        .where(and(eq(apiKey.workspaceId, workspaceId), isUsableKey(now)));
      if (active.length >= MAX_ACTIVE_KEYS_PER_WORKSPACE) {
        throw new HttpException(HttpStatusCode.CONFLICT, {
          code: "api_keys.limit_reached",
          message: `A workspace can have at most ${MAX_ACTIVE_KEYS_PER_WORKSPACE} active API keys`,
        });
      }

      const generated = generateApiKey();
      const created = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(apiKey)
          .values({
            workspaceId,
            name: body.name,
            prefix: generated.prefix,
            keyHash: generated.keyHash,
            scopes: body.scopes,
            expiresAt,
            createdBy: c.var.user.id,
            createdAt: now,
          })
          .returning(keyColumns);
        if (row) {
          await recordAuditEvent(
            {
              workspaceId,
              actorType: "user",
              actorId: c.var.user.id,
              action: "api_key.created",
              resourceType: "api_key",
              resourceId: row.id,
              ...extractRequestAuditMeta(c),
              diff: {
                name: body.name,
                scopes: body.scopes,
                expiresAt: expiresAt?.toISOString() ?? null,
              },
            },
            tx,
          );
        }
        return row;
      });
      if (!created) {
        throw new HttpException(HttpStatusCode.INTERNAL_SERVER_ERROR, {
          code: "api_keys.create_failed",
        });
      }

      return c.json({ key: created, secret: generated.key }, 201);
    },
  )
  .delete("/:keyId", can({ apikey: ["revoke"] }), async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const keyId = c.req.param("keyId") ?? "";
    const revoked = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(apiKey)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(apiKey.id, keyId),
            eq(apiKey.workspaceId, workspaceId),
            isNull(apiKey.revokedAt),
          ),
        )
        .returning({ id: apiKey.id });
      if (row) {
        await recordAuditEvent(
          {
            workspaceId,
            actorType: "user",
            actorId: c.var.user.id,
            action: "api_key.revoked",
            resourceType: "api_key",
            resourceId: row.id,
            ...extractRequestAuditMeta(c),
          },
          tx,
        );
      }
      return row;
    });
    if (!revoked) {
      throw new HttpException(HttpStatusCode.NOT_FOUND, {
        code: "error.not_found",
        message: "API key not found",
      });
    }
    return c.json({ revoked: true });
  });
