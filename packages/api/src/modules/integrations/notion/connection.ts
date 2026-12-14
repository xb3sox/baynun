/**
 * A workspace's Notion connection (issue #513): the token lives encrypted in
 * the vault (`integration:notion:*`), the same way Shopify, Salla and Zid
 * keep theirs. Pages imported from Notion are knowledge sources tagged
 * `metadata.integration = "notion"`; a disconnect removes them with the token.
 */
import { and, eq, inArray, like, sql } from "@workspace/db";
import {
  dataSource,
  ingestionJob,
  workspaceSecret,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";

import { recordAuditEvent } from "../../audit/service";
import {
  decryptWorkspaceSecret,
  encryptWorkspaceSecret,
} from "../../tools/secrets-vault";
import {
  NOTION_ACCESS_TOKEN_SECRET,
  NOTION_SECRET_PREFIX,
  NOTION_SOURCE_INTEGRATION,
} from "./service";

import type { AuditTx } from "../../audit/service";
import type { NotionToken } from "./service";

interface RequestMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

export interface ConnectNotionInput {
  workspaceId: string;
  userId: string;
  token: NotionToken;
  requestMeta?: RequestMeta;
}

export interface DisconnectNotionInput {
  workspaceId: string;
  userId: string;
  requestMeta?: RequestMeta;
}

/** The workspace's knowledge sources imported from Notion. */
export const notionSourceCondition = (workspaceId: string) =>
  and(
    eq(dataSource.workspaceId, workspaceId),
    sql`${dataSource.metadata}->>'integration' = ${NOTION_SOURCE_INTEGRATION}`,
  );

/** Stores (or replaces) the workspace's Notion token, encrypted. */
export async function connectNotion(input: ConnectNotionInput): Promise<void> {
  await db.transaction(async (tx) => {
    await lockNotionWorkspace(tx, input.workspaceId);
    const encryptedValue = encryptWorkspaceSecret(
      input.workspaceId,
      NOTION_ACCESS_TOKEN_SECRET,
      input.token.accessToken,
    );
    await tx
      .insert(workspaceSecret)
      .values({
        workspaceId: input.workspaceId,
        name: NOTION_ACCESS_TOKEN_SECRET,
        encryptedValue,
        keyVersion: 1,
        createdBy: input.userId,
      })
      .onConflictDoUpdate({
        target: [workspaceSecret.workspaceId, workspaceSecret.name],
        set: {
          encryptedValue,
          keyVersion: sql`${workspaceSecret.keyVersion} + 1`,
        },
      });
    await recordAuditEvent(
      {
        workspaceId: input.workspaceId,
        actorType: "user",
        actorId: input.userId,
        action: "integration.notion_connected",
        resourceType: "integration",
        resourceId: input.token.notionWorkspaceId ?? "notion",
        ...input.requestMeta,
        diff: { notionWorkspaceName: input.token.notionWorkspaceName },
      },
      tx,
    );
  });
}

/**
 * The workspace's Notion token; null when it is not connected, or the token
 * cannot be decrypted (the owner connects again).
 */
export async function readNotionAccessToken(
  workspaceId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ encryptedValue: workspaceSecret.encryptedValue })
    .from(workspaceSecret)
    .where(
      and(
        eq(workspaceSecret.workspaceId, workspaceId),
        eq(workspaceSecret.name, NOTION_ACCESS_TOKEN_SECRET),
      ),
    );
  if (!row) return null;
  try {
    return decryptWorkspaceSecret(
      workspaceId,
      NOTION_ACCESS_TOKEN_SECRET,
      row.encryptedValue,
    );
  } catch {
    return null;
  }
}

/**
 * Removes the token and every knowledge source imported from Notion (their
 * chunks and jobs cascade). Jobs are locked before sources, the order an
 * indexing run takes them in, so a run writing its result is waited for.
 * Null when the workspace had neither.
 */
export async function disconnectNotion(
  input: DisconnectNotionInput,
): Promise<{ sources: number } | null> {
  return db.transaction(async (tx) => {
    await lockNotionWorkspace(tx, input.workspaceId);
    const secrets = await tx
      .delete(workspaceSecret)
      .where(
        and(
          eq(workspaceSecret.workspaceId, input.workspaceId),
          // The prefix holds no LIKE wildcards (`_`, `%`).
          like(workspaceSecret.name, `${NOTION_SECRET_PREFIX}%`),
        ),
      )
      .returning({ name: workspaceSecret.name });
    const imported = tx
      .select({ id: dataSource.id })
      .from(dataSource)
      .where(notionSourceCondition(input.workspaceId));
    await tx
      .select({ id: ingestionJob.id })
      .from(ingestionJob)
      .where(
        and(
          eq(ingestionJob.workspaceId, input.workspaceId),
          inArray(ingestionJob.sourceId, imported),
        ),
      )
      .orderBy(ingestionJob.id)
      .for("update");
    await tx
      .select({ id: dataSource.id })
      .from(dataSource)
      .where(notionSourceCondition(input.workspaceId))
      .orderBy(dataSource.id)
      .for("update");
    const sources = await tx
      .delete(dataSource)
      .where(notionSourceCondition(input.workspaceId))
      .returning({ id: dataSource.id });
    if (secrets.length === 0 && sources.length === 0) return null;
    await recordAuditEvent(
      {
        workspaceId: input.workspaceId,
        actorType: "user",
        actorId: input.userId,
        action: "integration.notion_disconnected",
        resourceType: "integration",
        resourceId: "notion",
        ...input.requestMeta,
        diff: { sources: sources.length },
      },
      tx,
    );
    return { sources: sources.length };
  });
}

/** One connect or disconnect of a workspace at a time. */
async function lockNotionWorkspace(
  tx: AuditTx,
  workspaceId: string,
): Promise<void> {
  const key = `notion-connection:${workspaceId}`;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
}
