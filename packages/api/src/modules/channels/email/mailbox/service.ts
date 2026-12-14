/**
 * Connecting Gmail and Outlook mailboxes (issue #523). The OAuth callback
 * exchanges the code (PKCE), reads the account's address and stores the
 * tokens encrypted on an `email_mailbox` row tied to the workspace's email
 * inbox for that address (created in draft mode when missing), so mail and
 * replies flow through the existing email channel.
 */
import { and, desc, eq } from "@workspace/db";
import { emailChannel, emailMailbox } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { recordAuditEvent } from "../../../audit/service";
import { generateInboundToken, hashInboundToken } from "../service";
import { mailboxRedirectUri, pkceVerifier } from "./config";
import { encryptMailboxTokens } from "./tokens";

import type { MailboxOAuthConfig, MailboxOAuthState } from "./config";
import type { MailboxAdapter } from "./providers";

export type EmailMailboxRow = typeof emailMailbox.$inferSelect;

export type ConnectMailboxOutcome =
  | { status: "connected"; mailboxId: string }
  /** The mailbox is connected to another workspace. */
  | { status: "taken" };

interface AuditMeta {
  ipAddress?: string | null;
  userAgent?: string | null;
}

export async function connectMailbox(
  config: MailboxOAuthConfig,
  state: MailboxOAuthState,
  adapter: MailboxAdapter,
  input: { code: string },
  auditMeta: AuditMeta = {},
): Promise<ConnectMailboxOutcome> {
  const tokens = await adapter.exchangeCode({
    code: input.code,
    codeVerifier: pkceVerifier(state.nonce, config.stateSecret),
    redirectUri: mailboxRedirectUri(config),
  });
  const { email: accountEmail, accountId } = await adapter.fetchAccount(
    tokens.accessToken,
  );

  const outcome = db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(emailMailbox)
      .where(
        and(
          eq(emailMailbox.provider, state.provider),
          eq(emailMailbox.accountId, accountId),
        ),
      )
      .for("update")
      .limit(1);
    if (existing && existing.workspaceId !== state.workspaceId) {
      return { status: "taken" } as const;
    }

    const mailboxId = existing?.id ?? generateId();
    const tokenFields = {
      tokensEncrypted: encryptMailboxTokens(state.workspaceId, mailboxId, {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
      }),
      accessTokenExpiresAt: tokens.expiresAt,
      scope: tokens.scope,
      status: "connected" as const,
      disabledReason: null,
    };

    if (existing) {
      // Reconnect: fresh tokens on the same mailbox and inbox.
      await tx
        .update(emailMailbox)
        .set({ ...tokenFields, accountEmail })
        .where(eq(emailMailbox.id, existing.id));
    } else {
      const inboxId = await findOrCreateInbox(tx, state, accountEmail);
      await tx.insert(emailMailbox).values({
        id: mailboxId,
        workspaceId: state.workspaceId,
        emailChannelId: inboxId,
        provider: state.provider,
        accountEmail,
        accountId,
        createdBy: state.userId,
        ...tokenFields,
      });
    }

    await recordAuditEvent(
      {
        workspaceId: state.workspaceId,
        actorType: "user",
        actorId: state.userId,
        action: existing
          ? "email.mailbox_reconnected"
          : "email.mailbox_connected",
        resourceType: "email_mailbox",
        resourceId: mailboxId,
        ...auditMeta,
        diff: { provider: state.provider, accountEmail },
      },
      tx,
    );
    return { status: "connected", mailboxId } as const;
  });
  // Two first connects of one account at once: the loser is `taken`.
  return outcome.catch((error: unknown) => {
    if (isUniqueViolation(error)) return { status: "taken" } as const;
    throw error;
  });
}

function isUniqueViolation(error: unknown): boolean {
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  return cause?.code === "23505";
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * The workspace's inbox for this address (turned on), or a new draft-mode
 * one.
 */
async function findOrCreateInbox(
  tx: Tx,
  state: MailboxOAuthState,
  address: string,
): Promise<string> {
  const [inbox] = await tx
    .select({ id: emailChannel.id })
    .from(emailChannel)
    .where(
      and(
        eq(emailChannel.workspaceId, state.workspaceId),
        eq(emailChannel.address, address),
      ),
    )
    .limit(1);
  if (inbox) {
    // Connecting a mailbox to it is the admin asking for it to run: this
    // undoes the pause a disconnect left (the mailbox now sends again).
    await tx
      .update(emailChannel)
      .set({ status: "connected" })
      .where(eq(emailChannel.id, inbox.id));
    return inbox.id;
  }
  const [created] = await tx
    .insert(emailChannel)
    .values({
      workspaceId: state.workspaceId,
      agentId: state.agentId,
      address,
      // Mail arrives by push, not the forwarding URL: its token is never shown.
      inboundTokenHash: hashInboundToken(generateInboundToken()),
      replyMode: "draft",
      createdBy: state.userId,
    })
    .returning({ id: emailChannel.id });
  if (!created) throw new Error("Failed to create email inbox");
  return created.id;
}

export async function listMailboxes(
  workspaceId: string,
): Promise<EmailMailboxRow[]> {
  return db
    .select()
    .from(emailMailbox)
    .where(eq(emailMailbox.workspaceId, workspaceId))
    .orderBy(desc(emailMailbox.createdAt));
}

/** Never exposes tokens or push secrets. */
export function serializeMailbox(row: EmailMailboxRow) {
  return {
    id: row.id,
    inboxId: row.emailChannelId,
    provider: row.provider,
    accountEmail: row.accountEmail,
    status: row.status,
    disabledReason: row.disabledReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Deletes the mailbox and its tokens and pauses its inbox; the inbox and
 * its conversations stay.
 * False when no such mailbox is in the workspace.
 */
export async function disconnectMailbox(
  workspaceId: string,
  mailboxId: string,
  actor: { userId: string } & AuditMeta,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [deleted] = await tx
      .delete(emailMailbox)
      .where(
        and(
          eq(emailMailbox.id, mailboxId),
          eq(emailMailbox.workspaceId, workspaceId),
        ),
      )
      .returning();
    if (!deleted) return false;
    // The inbox is paused, not deleted: its drafts were written for the
    // mailbox and must not leave from the platform's address instead. An
    // admin can turn it back on as a forwarding inbox.
    await tx
      .update(emailChannel)
      .set({ status: "disabled" })
      .where(
        and(
          eq(emailChannel.id, deleted.emailChannelId),
          eq(emailChannel.workspaceId, workspaceId),
        ),
      );
    await recordAuditEvent(
      {
        workspaceId,
        actorType: "user",
        actorId: actor.userId,
        action: "email.mailbox_disconnected",
        resourceType: "email_mailbox",
        resourceId: deleted.id,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
        diff: {
          provider: deleted.provider,
          accountEmail: deleted.accountEmail,
        },
      },
      tx,
    );
    return true;
  });
}
