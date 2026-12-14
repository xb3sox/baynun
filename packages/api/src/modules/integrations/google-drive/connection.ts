/**
 * A workspace's Google Drive connection (issue #513): the refresh token
 * lives encrypted in the vault (`integration:google_drive:*`). Files
 * imported from Drive are knowledge sources tagged
 * `metadata.integration = "google_drive"`; a disconnect removes them with
 * the token.
 */
import { db } from "@workspace/db/server";

import { recordAuditEvent } from "../../audit/service";
import {
  lockConnector,
  readConnectorSecret,
  removeConnectorData,
  upsertConnectorSecret,
} from "../knowledge-connector";
import {
  GOOGLE_DRIVE_CONNECTOR,
  GOOGLE_DRIVE_REFRESH_TOKEN_SECRET,
} from "./service";

interface RequestMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

/** Stores (or replaces) the workspace's Drive refresh token, encrypted. */
export async function connectGoogleDrive(input: {
  workspaceId: string;
  userId: string;
  refreshToken: string;
  requestMeta?: RequestMeta;
}): Promise<void> {
  await db.transaction(async (tx) => {
    await lockConnector(
      tx,
      GOOGLE_DRIVE_CONNECTOR,
      input.workspaceId,
      "exclusive",
    );
    await upsertConnectorSecret(tx, {
      workspaceId: input.workspaceId,
      name: GOOGLE_DRIVE_REFRESH_TOKEN_SECRET,
      value: input.refreshToken,
      userId: input.userId,
    });
    await recordAuditEvent(
      {
        workspaceId: input.workspaceId,
        actorType: "user",
        actorId: input.userId,
        action: "integration.google_drive_connected",
        resourceType: "integration",
        resourceId: "google_drive",
        ...input.requestMeta,
      },
      tx,
    );
  });
}

/** The stored refresh token; null when not connected or unreadable. */
export async function readGoogleDriveRefreshToken(
  workspaceId: string,
): Promise<string | null> {
  return readConnectorSecret(workspaceId, GOOGLE_DRIVE_REFRESH_TOKEN_SECRET);
}

/**
 * Removes the token and every source imported from Drive. Null when the
 * workspace had neither.
 */
export async function disconnectGoogleDrive(input: {
  workspaceId: string;
  userId: string;
  requestMeta?: RequestMeta;
}): Promise<{ sources: number } | null> {
  return db.transaction(async (tx) => {
    await lockConnector(
      tx,
      GOOGLE_DRIVE_CONNECTOR,
      input.workspaceId,
      "exclusive",
    );
    const removed = await removeConnectorData(
      tx,
      GOOGLE_DRIVE_CONNECTOR,
      input.workspaceId,
    );
    if (removed.secrets === 0 && removed.sources === 0) return null;
    await recordAuditEvent(
      {
        workspaceId: input.workspaceId,
        actorType: "user",
        actorId: input.userId,
        action: "integration.google_drive_disconnected",
        resourceType: "integration",
        resourceId: "google_drive",
        ...input.requestMeta,
        diff: { sources: removed.sources },
      },
      tx,
    );
    return { sources: removed.sources };
  });
}
