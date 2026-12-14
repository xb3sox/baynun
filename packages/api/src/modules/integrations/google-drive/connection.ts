/**
 * A workspace's Google Drive connection (issue #513): the refresh token
 * lives encrypted in the vault (`integration:google_drive:*`). Files
 * imported from Drive are knowledge sources tagged
 * `metadata.integration = "google_drive"`; a disconnect removes them with
 * the token.
 */
import { db } from "@workspace/db/server";
import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { recordAuditEvent } from "../../audit/service";
import {
  lockConnector,
  readConnectorGrant,
  readConnectorSecret,
  removeConnectorData,
  upsertConnectorSecret,
} from "../knowledge-connector";
import {
  GOOGLE_DRIVE_CONNECTED_BY_SECRET,
  GOOGLE_DRIVE_CONNECTOR,
  GOOGLE_DRIVE_REFRESH_TOKEN_SECRET,
  GOOGLE_DRIVE_SCOPE,
  GOOGLE_DRIVE_SCOPE_SECRET,
  isFileScopedGrant,
} from "./service";

interface RequestMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

/**
 * Stores (or replaces) the workspace's Drive refresh token, encrypted, with
 * the scopes Google granted (default: `drive.file`).
 */
export async function connectGoogleDrive(input: {
  workspaceId: string;
  userId: string;
  refreshToken: string;
  scope?: string;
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
    await upsertConnectorSecret(tx, {
      workspaceId: input.workspaceId,
      name: GOOGLE_DRIVE_CONNECTED_BY_SECRET,
      value: input.userId,
      userId: input.userId,
    });
    await upsertConnectorSecret(tx, {
      workspaceId: input.workspaceId,
      name: GOOGLE_DRIVE_SCOPE_SECRET,
      value: input.scope ?? GOOGLE_DRIVE_SCOPE,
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
 * Connected, and whether the grant predates `drive.file` (#822): it keeps
 * working, but the owner is asked to reconnect for Google Picker.
 */
export async function readGoogleDriveStatus(
  workspaceId: string,
): Promise<{ isConnected: boolean; needsReconnect: boolean }> {
  const grant = await readConnectorGrant(GOOGLE_DRIVE_CONNECTOR, workspaceId, [
    GOOGLE_DRIVE_SCOPE_SECRET,
  ]);
  if (!grant) return { isConnected: false, needsReconnect: false };
  return {
    isConnected: true,
    needsReconnect: !isFileScopedGrant(
      grant.values.get(GOOGLE_DRIVE_SCOPE_SECRET),
    ),
  };
}

/**
 * The workspace's grant, only for the user who connected: it reads their
 * whole Drive, so other members cannot browse or import with it. Token and
 * connecting user are read in one statement, so a reconnect by another
 * member in between cannot pair one's token with the other's id. Null when
 * not connected; throws 403 for another user.
 */
export async function readOwnGoogleDriveGrant(
  workspaceId: string,
  userId: string,
): Promise<{
  refreshToken: string;
  revision: string;
  isFileScoped: boolean;
} | null> {
  const grant = await readConnectorGrant(GOOGLE_DRIVE_CONNECTOR, workspaceId, [
    GOOGLE_DRIVE_CONNECTED_BY_SECRET,
    GOOGLE_DRIVE_SCOPE_SECRET,
  ]);
  if (!grant) return null;
  if (grant.values.get(GOOGLE_DRIVE_CONNECTED_BY_SECRET) !== userId) {
    throw new HttpException(HttpStatusCode.FORBIDDEN, {
      code: "google_drive.not_connecting_user",
      message:
        "Only the member who connected Google Drive can browse or import its files",
    });
  }
  return {
    refreshToken: grant.token,
    revision: grant.revision,
    isFileScoped: isFileScopedGrant(
      grant.values.get(GOOGLE_DRIVE_SCOPE_SECRET),
    ),
  };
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
