/**
 * Identity verification for logged-in website users (issue #514). The
 * website signs its user id on its own server with the workspace's secret:
 * `hex(HMAC-SHA256(secret, userId))`. The widget sends `{ userId, signature }`
 * with each turn; a valid signature links the conversation to the workspace's
 * contact for that user. A missing or bad signature is simply anonymous.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import * as z from "zod";

import { and, eq, isNull, sql } from "@workspace/db";
import {
  contact,
  conversation,
  lead,
  widgetIdentitySecret,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { logger } from "@workspace/shared/logger";
import { HttpException } from "@workspace/shared/utils";

import { recordAuditEvent } from "../audit/service";
import { lockChatAfterContact } from "../privacy/contact-links";
import {
  decryptWorkspaceSecret,
  encryptWorkspaceSecret,
} from "../tools/secrets-vault";

import type { AuditTx } from "../audit/service";

/** Vault AAD name: binds the envelope to this use within its workspace. */
const SECRET_AAD = "widget_identity:secret";
const SIGNATURE_HEX = /^[0-9a-f]{64}$/i;

/**
 * What the widget sends. Anything malformed becomes `undefined` (anonymous)
 * rather than a 400, so a broken site integration never blocks the chat.
 */
export const widgetIdentitySchema = z
  .object({
    userId: z.string().trim().min(1).max(256),
    signature: z.string().max(128),
  })
  .optional()
  .catch(undefined);

export type WidgetIdentity = z.infer<typeof widgetIdentitySchema>;

/**
 * The same identity from headers, for routes without a JSON body (GET). The
 * user id is percent-encoded (header values must be Latin-1); one that does
 * not decode is anonymous.
 */
export function widgetIdentityFromHeaders(headers: Headers): WidgetIdentity {
  const rawUserId = headers.get("x-widget-user-id");
  const signature = headers.get("x-widget-user-signature");
  if (!rawUserId || !signature) return undefined;
  let userId: string;
  try {
    userId = decodeURIComponent(rawUserId);
  } catch {
    return undefined;
  }
  return widgetIdentitySchema.parse({ userId, signature });
}

/** What the website computes on its server (also used by tests). */
export function signWidgetIdentity(secret: string, userId: string): string {
  return createHmac("sha256", secret).update(userId, "utf8").digest("hex");
}

/** Constant-time check of a hex signature for `userId`. */
export function verifyWidgetIdentitySignature(
  secret: string,
  userId: string,
  signature: string,
): boolean {
  if (!SIGNATURE_HEX.test(signature)) return false;
  const expected = createHmac("sha256", secret).update(userId, "utf8").digest();
  const actual = Buffer.from(signature, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const generateSecret = () => randomBytes(32).toString("base64url");

async function readSecret(workspaceId: string): Promise<string | null> {
  const [row] = await db
    .select({ secretEncrypted: widgetIdentitySecret.secretEncrypted })
    .from(widgetIdentitySecret)
    .where(eq(widgetIdentitySecret.workspaceId, workspaceId))
    .limit(1);
  if (!row) return null;
  return decryptWorkspaceSecret(workspaceId, SECRET_AAD, row.secretEncrypted);
}

/** The workspace's secret, created on first read (owner settings). */
export async function getOrCreateWidgetIdentitySecret(
  workspaceId: string,
): Promise<string> {
  const existing = await readSecret(workspaceId);
  if (existing) return existing;
  await db
    .insert(widgetIdentitySecret)
    .values({
      workspaceId,
      secretEncrypted: encryptWorkspaceSecret(
        workspaceId,
        SECRET_AAD,
        generateSecret(),
      ),
    })
    .onConflictDoNothing({ target: widgetIdentitySecret.workspaceId });
  // A concurrent first read may have won the insert: return what is stored.
  const stored = await readSecret(workspaceId);
  if (!stored) throw new Error("Widget identity secret was not stored");
  return stored;
}

export interface IdentityActor {
  workspaceId: string;
  userId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

/** Replaces the secret: every signature made with the old one stops verifying. */
export async function rotateWidgetIdentitySecret(
  actor: IdentityActor,
): Promise<string> {
  const secret = generateSecret();
  const secretEncrypted = encryptWorkspaceSecret(
    actor.workspaceId,
    SECRET_AAD,
    secret,
  );
  await db.transaction(async (tx) => {
    await tx
      .insert(widgetIdentitySecret)
      .values({
        workspaceId: actor.workspaceId,
        secretEncrypted,
        rotatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: widgetIdentitySecret.workspaceId,
        set: { secretEncrypted, rotatedAt: new Date() },
      });
    await recordAuditEvent(
      {
        workspaceId: actor.workspaceId,
        actorType: "user",
        actorId: actor.userId,
        resourceType: "widget_identity_secret",
        resourceId: actor.workspaceId,
        action: "widget_identity.secret_rotated",
        ipAddress: actor.ipAddress ?? null,
        userAgent: actor.userAgent ?? null,
      },
      tx,
    );
  });
  return secret;
}

/**
 * The verified website user id, or null (anonymous) when there is no
 * identity, the workspace has no secret yet, or the signature is wrong.
 */
export async function resolveWidgetIdentity(
  workspaceId: string,
  identity: WidgetIdentity,
): Promise<string | null> {
  if (!identity) return null;
  let secret: string | null;
  try {
    secret = await readSecret(workspaceId);
  } catch (error) {
    logger.warn({ error }, "Widget identity secret could not be read");
    return null;
  }
  if (!secret) return null;
  return verifyWidgetIdentitySignature(
    secret,
    identity.userId,
    identity.signature,
  )
    ? identity.userId
    : null;
}

export const identityMismatch = () =>
  new HttpException(HttpStatusCode.CONFLICT, {
    code: "widget.identity_mismatch",
    message: "This conversation belongs to another signed-in user",
  });

/**
 * A conversation verified as one website user is that user's only: every
 * read or write on it must carry the same verified identity, so another
 * user (or a logged-out visitor) on the same device gets a 409 and starts a
 * new conversation. Anonymous conversations pass.
 */
export async function assertConversationIdentity(input: {
  workspaceId: string;
  contactId: string | null;
  identity: WidgetIdentity;
}): Promise<void> {
  if (!input.contactId) return;
  const [row] = await db
    .select({ externalId: contact.externalId })
    .from(contact)
    .where(
      and(
        eq(contact.id, input.contactId),
        eq(contact.workspaceId, input.workspaceId),
      ),
    )
    .limit(1);
  if (!row?.externalId) return;
  const verified = await resolveWidgetIdentity(
    input.workspaceId,
    input.identity,
  );
  if (verified !== row.externalId) throw identityMismatch();
}

export type IdentityLink = "linked" | "conflict" | "skipped";

/**
 * Links the conversation to the workspace's contact for this verified user.
 * - No contact yet: links the verified contact (created on first sight).
 * - An anonymous contact (pre-chat or captured details), and the user has no
 *   verified contact yet: that contact becomes the verified one, in place,
 *   so nothing it holds is orphaned.
 * - An anonymous contact, and the user already has a verified contact: left
 *   alone (merging contacts is a staff decision, #480).
 * - Another verified user's contact: "conflict" (checked under the row
 *   lock, so overlapping turns of two users cannot both pass).
 * A failure is logged, never thrown, so the visitor's reply still streams.
 */
export async function linkVerifiedIdentity(input: {
  workspaceId: string;
  agentId: string;
  conversationId: string;
  externalId: string;
}): Promise<IdentityLink> {
  try {
    return await db.transaction(async (tx): Promise<IdentityLink> => {
      const [conv] = await tx
        .select({
          visitorId: conversation.visitorId,
          channel: conversation.channel,
        })
        .from(conversation)
        .where(
          and(
            eq(conversation.id, input.conversationId),
            eq(conversation.workspaceId, input.workspaceId),
            eq(conversation.agentId, input.agentId),
          ),
        )
        .limit(1);
      if (!conv) return "skipped";

      const verifiedContact = (executor: AuditTx) =>
        executor
          .select({ id: contact.id })
          .from(contact)
          .where(
            and(
              eq(contact.workspaceId, input.workspaceId),
              eq(contact.externalId, input.externalId),
            ),
          )
          .limit(1);

      // A chat with no contact gets the verified one, created on first
      // sight: it is locked before the chat, like any contact.
      const chat = await lockChatAfterContact(tx, input, async (savepoint) => {
        await savepoint
          .insert(contact)
          .values({
            workspaceId: input.workspaceId,
            externalId: input.externalId,
            visitorId: conv.visitorId,
            channel: conv.channel,
          })
          .onConflictDoNothing({
            target: [contact.workspaceId, contact.externalId],
            where: sql`${contact.externalId} IS NOT NULL`,
          });
        await verifiedContact(savepoint).for("key share");
      });
      if (!chat) return "skipped";

      if (chat.contactId) {
        const [current] = await tx
          .select({ id: contact.id, externalId: contact.externalId })
          .from(contact)
          .where(
            and(
              eq(contact.id, chat.contactId),
              eq(contact.workspaceId, input.workspaceId),
            ),
          )
          .limit(1)
          // Not "update": another chat of this contact may share its lock.
          .for("no key update");
        if (!current) return "skipped";
        if (current.externalId) {
          return current.externalId === input.externalId
            ? "linked"
            : "conflict";
        }
        const [taken] = await verifiedContact(tx);
        if (taken) return "skipped";
        const promoted = await tx
          .update(contact)
          .set({ externalId: input.externalId })
          .where(
            and(
              eq(contact.id, current.id),
              eq(contact.workspaceId, input.workspaceId),
            ),
          )
          .returning({ id: contact.id });
        return promoted.length > 0 ? "linked" : "skipped";
      }

      const [verified] = await verifiedContact(tx);
      if (!verified) return "skipped";
      await tx
        .update(conversation)
        .set({ contactId: verified.id })
        .where(
          and(
            eq(conversation.id, input.conversationId),
            eq(conversation.workspaceId, input.workspaceId),
          ),
        );
      // Leads captured before the link had no contact: give them this one.
      await tx
        .update(lead)
        .set({ contactId: verified.id })
        .where(
          and(
            eq(lead.conversationId, input.conversationId),
            eq(lead.workspaceId, input.workspaceId),
            isNull(lead.contactId),
          ),
        );
      return "linked";
    });
  } catch (error) {
    logger.warn({ error }, "Verified widget identity could not be linked");
    return "skipped";
  }
}
