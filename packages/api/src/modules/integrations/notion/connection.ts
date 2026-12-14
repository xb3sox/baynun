/**
 * A workspace's Notion connection (issue #513): the token lives encrypted in
 * the vault (`integration:notion:*`), the same way Shopify, Salla and Zid
 * keep theirs. Pages imported from Notion are knowledge sources tagged
 * `metadata.integration = "notion"`; a disconnect removes them with the token.
 */
import { db } from "@workspace/db/server";

import { recordAuditEvent } from "../../audit/service";
import {
  knowledgeConnector,
  lockConnector,
  readConnectorGrant,
  readConnectorSecret,
  removeConnectorData,
  upsertConnectorSecret,
} from "../knowledge-connector";
import {
  NOTION_ACCESS_TOKEN_SECRET,
  NOTION_SOURCE_INTEGRATION,
} from "./service";

import type { NotionToken } from "./service";

export const NOTION_CONNECTOR = knowledgeConnector(
  NOTION_SOURCE_INTEGRATION,
  "access_token",
);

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

/** Stores (or replaces) the workspace's Notion token, encrypted. */
export async function connectNotion(input: ConnectNotionInput): Promise<void> {
  await db.transaction(async (tx) => {
    await lockConnector(tx, NOTION_CONNECTOR, input.workspaceId, "exclusive");
    await upsertConnectorSecret(tx, {
      workspaceId: input.workspaceId,
      name: NOTION_ACCESS_TOKEN_SECRET,
      value: input.token.accessToken,
      userId: input.userId,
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
  return readConnectorSecret(workspaceId, NOTION_ACCESS_TOKEN_SECRET);
}

/** The token with its revision, for an import (see `connectorImportGuard`). */
export async function readNotionGrant(workspaceId: string) {
  return readConnectorGrant(NOTION_CONNECTOR, workspaceId);
}

/**
 * Removes the token and every knowledge source imported from Notion (their
 * chunks and jobs cascade). Null when the workspace had neither.
 */
export async function disconnectNotion(
  input: DisconnectNotionInput,
): Promise<{ sources: number } | null> {
  return db.transaction(async (tx) => {
    await lockConnector(tx, NOTION_CONNECTOR, input.workspaceId, "exclusive");
    const removed = await removeConnectorData(
      tx,
      NOTION_CONNECTOR,
      input.workspaceId,
    );
    if (removed.secrets === 0 && removed.sources === 0) return null;
    await recordAuditEvent(
      {
        workspaceId: input.workspaceId,
        actorType: "user",
        actorId: input.userId,
        action: "integration.notion_disconnected",
        resourceType: "integration",
        resourceId: "notion",
        ...input.requestMeta,
        diff: { sources: removed.sources },
      },
      tx,
    );
    return { sources: removed.sources };
  });
}
