import { Hono } from "hono";
import * as z from "zod";

import { MemberRole } from "@workspace/auth";
import { eq } from "@workspace/db";
import { helpdeskConnection } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException, generateId } from "@workspace/shared/utils";

import {
  enforceAuth,
  enforceMembership,
  enforceVerifiedUserOnWrites,
  validate,
} from "../../middleware";
import { extractRequestAuditMeta, recordAuditEvent } from "../audit/service";
import { helpdeskErrorStatus } from "./helpdesk-common";
import {
  decryptHelpdeskCredentials,
  encryptHelpdeskCredentials,
  normalizeHelpdeskAccountId,
  releaseHelpdeskHandoffs,
  verifyHelpdeskCredentials,
} from "./helpdesk-service";
import { helpdeskWebhookPath } from "./helpdesk-webhook";

import type { HelpdeskCredentials } from "./helpdesk-service";
import type { User } from "@workspace/auth";
import type { SelectHelpdeskConnection } from "@workspace/db/schema";
import type { Context, Next } from "hono";

const secret = z.string().trim().min(8).max(512);
const accountId = z.string().trim().min(1).max(253);

const connectSchema = z.discriminatedUnion("provider", [
  z.object({
    provider: z.literal("zendesk"),
    accountId,
    email: z.string().trim().email().max(320),
    apiToken: secret,
    webhookSecret: secret.optional(),
  }),
  z.object({
    provider: z.literal("hubspot"),
    accountId,
    apiToken: secret,
    webhookSecret: secret.optional(),
  }),
  z.object({
    provider: z.literal("freshdesk"),
    accountId,
    apiToken: secret,
    // Chosen by the admin and sent by Freshdesk as a header: keep it long.
    webhookSecret: z.string().trim().min(24).max(512).optional(),
  }),
]);

const updateSchema = z.object({ enabled: z.boolean() });

const adminOnly = <P extends string>(
  c: Context<{ Variables: { user: User } }, P>,
  next: Next,
) =>
  enforceMembership({
    organizationId: c.req.param("id") ?? "",
    role: MemberRole.ADMIN,
  })(c, next);

function notFound(): HttpException {
  return new HttpException(HttpStatusCode.NOT_FOUND, {
    code: "error.not_found",
    message: "No helpdesk is connected",
  });
}

/** Two admins connecting at once: the second gets a retryable 409. */
function rethrowConflict(error: unknown): never {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  if (cause?.code !== "23505") throw error;
  throw new HttpException(HttpStatusCode.CONFLICT, {
    code: "helpdesk.conflict",
    message: "The helpdesk connection changed meanwhile. Try again.",
  });
}

/**
 * The vendor refused the entered credentials (422, the admin fixes them) or
 * could not be asked (502, retryable). Nothing is saved either way.
 */
function credentialsNotVerified(
  provider: SelectHelpdeskConnection["provider"],
  error: unknown,
): never {
  const status = helpdeskErrorStatus(error);
  if (status === 401 || status === 403) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "helpdesk.invalid_credentials",
      message: "The helpdesk refused these credentials",
    });
  }
  if (status === 404) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "helpdesk.invalid_account",
      message: "No helpdesk account was found at this address",
    });
  }
  logger.warn(
    { action: "helpdesk.verify_failed", provider, status: status ?? null },
    "Helpdesk credentials could not be checked",
  );
  throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
    code: "helpdesk.unreachable",
    message: "Could not reach the helpdesk to check the credentials",
  });
}

/** Never returns a secret: only whether a webhook secret is set. */
function serializeConnection(row: SelectHelpdeskConnection) {
  let credentials: HelpdeskCredentials | null = null;
  try {
    credentials = decryptHelpdeskCredentials(row);
  } catch {
    // Unreadable (rotated vault key): reconnecting replaces it.
  }
  return {
    id: row.id,
    provider: row.provider,
    accountId: row.accountId,
    enabled: row.enabled,
    email: credentials?.email ?? null,
    credentialsReadable: credentials !== null,
    hasWebhookSecret: Boolean(credentials?.webhookSecret),
    webhookPath: helpdeskWebhookPath(row.id),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function savedWebhookSecret(
  row: SelectHelpdeskConnection,
): Pick<HelpdeskCredentials, "webhookSecret"> {
  try {
    const { webhookSecret } = decryptHelpdeskCredentials(row);
    return webhookSecret ? { webhookSecret } : {};
  } catch {
    return {};
  }
}

async function findConnection(workspaceId: string) {
  const [row] = await db
    .select()
    .from(helpdeskConnection)
    .where(eq(helpdeskConnection.workspaceId, workspaceId))
    .limit(1);
  return row;
}

/**
 * Staff API: `/api/organizations/:id/channels/helpdesk` (owner and admins).
 * One helpdesk per workspace; credentials go in, never out.
 */
export const helpdeskRouter = new Hono<{ Variables: { user: User } }>()
  .use(enforceAuth, enforceVerifiedUserOnWrites)
  .get("/", adminOnly, async (c) => {
    const row = await findConnection(c.req.param("id") ?? "");
    return c.json({ connection: row ? serializeConnection(row) : null });
  })
  /**
   * Connects a helpdesk or replaces the workspace's one. The same provider
   * and account keeps its id (webhook URL and open tickets); anything else
   * starts a new connection.
   */
  .put("/", adminOnly, validate("json", connectSchema), async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const userId = c.var.user.id;
    const body = c.req.valid("json");
    const normalizedAccountId = normalizeHelpdeskAccountId(
      body.provider,
      body.accountId,
    );
    if (!normalizedAccountId) {
      throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
        code: "helpdesk.invalid_account",
        message:
          body.provider === "hubspot"
            ? "Enter your HubSpot Hub ID (numbers only)"
            : "Enter your helpdesk subdomain, like acme",
      });
    }
    const entered: HelpdeskCredentials = {
      apiToken: body.apiToken,
      ...("email" in body ? { email: body.email } : {}),
      ...(body.webhookSecret ? { webhookSecret: body.webhookSecret } : {}),
    };
    // A mistyped or revoked token is refused now, not at the first handoff.
    await verifyHelpdeskCredentials(
      { provider: body.provider, accountId: normalizedAccountId },
      entered,
    ).catch((error: unknown) => credentialsNotVerified(body.provider, error));

    const saved = await db
      .transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(helpdeskConnection)
          .where(eq(helpdeskConnection.workspaceId, workspaceId))
          .limit(1)
          .for("update");
        const keep =
          existing?.provider === body.provider &&
          existing.accountId === normalizedAccountId;
        // Another helpdesk: the old one's open handoffs go back to the AI.
        const released =
          existing && !keep
            ? await releaseHelpdeskHandoffs(tx, {
                workspaceId,
                connectionId: existing.id,
                actor: { type: "user", id: userId },
                reason: "helpdesk_replaced",
              })
            : [];
        if (existing && !keep) {
          await tx
            .delete(helpdeskConnection)
            .where(eq(helpdeskConnection.id, existing.id));
        }
        // An empty webhook secret on the same account keeps the saved one.
        const credentials: HelpdeskCredentials =
          keep && !entered.webhookSecret
            ? { ...entered, ...savedWebhookSecret(existing) }
            : entered;
        const id = keep ? existing.id : generateId();
        const credentialsEncrypted = encryptHelpdeskCredentials(
          workspaceId,
          id,
          credentials,
        );
        const [row] = keep
          ? await tx
              .update(helpdeskConnection)
              .set({ credentialsEncrypted, enabled: true })
              .where(eq(helpdeskConnection.id, id))
              .returning()
          : await tx
              .insert(helpdeskConnection)
              .values({
                id,
                workspaceId,
                provider: body.provider,
                accountId: normalizedAccountId,
                credentialsEncrypted,
                createdBy: userId,
              })
              .returning();
        if (!row) throw new Error("Failed to save helpdesk connection");
        await recordAuditEvent(
          {
            workspaceId,
            actorType: "user",
            actorId: userId,
            action: keep
              ? "helpdesk.credentials_updated"
              : "helpdesk.connected",
            resourceType: "helpdesk_connection",
            resourceId: row.id,
            ...extractRequestAuditMeta(c),
            diff: {
              provider: row.provider,
              accountId: row.accountId,
              webhookSecret: Boolean(credentials.webhookSecret),
              replaced: existing && !keep ? existing.provider : null,
              releasedConversations: released.length,
            },
          },
          tx,
        );
        return row;
      })
      .catch(rethrowConflict);
    return c.json({ connection: serializeConnection(saved) });
  })
  .patch("/", adminOnly, validate("json", updateSchema), async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const userId = c.var.user.id;
    const body = c.req.valid("json");
    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(helpdeskConnection)
        .set({ enabled: body.enabled })
        .where(eq(helpdeskConnection.workspaceId, workspaceId))
        .returning();
      if (!row) throw notFound();
      // Turned off: its open handoffs go back to the AI.
      const released = body.enabled
        ? []
        : await releaseHelpdeskHandoffs(tx, {
            workspaceId,
            connectionId: row.id,
            actor: { type: "user", id: userId },
            reason: "helpdesk_disabled",
          });
      await recordAuditEvent(
        {
          workspaceId,
          actorType: "user",
          actorId: userId,
          action: body.enabled ? "helpdesk.enabled" : "helpdesk.disabled",
          resourceType: "helpdesk_connection",
          resourceId: row.id,
          ...extractRequestAuditMeta(c),
          diff: {
            enabled: body.enabled,
            releasedConversations: released.length,
          },
        },
        tx,
      );
      return row;
    });
    return c.json({ connection: serializeConnection(updated) });
  })
  .delete("/", adminOnly, async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const userId = c.var.user.id;
    await db.transaction(async (tx) => {
      const [row] = await tx
        .select({
          id: helpdeskConnection.id,
          provider: helpdeskConnection.provider,
        })
        .from(helpdeskConnection)
        .where(eq(helpdeskConnection.workspaceId, workspaceId))
        .limit(1)
        .for("update");
      if (!row) throw notFound();
      // Its open handoffs go back to the AI before the tickets are dropped.
      const released = await releaseHelpdeskHandoffs(tx, {
        workspaceId,
        connectionId: row.id,
        actor: { type: "user", id: userId },
        reason: "helpdesk_disconnected",
      });
      await tx
        .delete(helpdeskConnection)
        .where(eq(helpdeskConnection.id, row.id));
      await recordAuditEvent(
        {
          workspaceId,
          actorType: "user",
          actorId: userId,
          action: "helpdesk.disconnected",
          resourceType: "helpdesk_connection",
          resourceId: row.id,
          ...extractRequestAuditMeta(c),
          diff: {
            provider: row.provider,
            releasedConversations: released.length,
          },
        },
        tx,
      );
    });
    return c.json({ disconnected: true });
  });
