/**
 * Re-reading knowledge sources imported by a connector (issue #513: Notion,
 * Google Drive), for a scheduled or manual re-sync. The worker loads this
 * lazily for sources whose `metadata.integration` is a connector's.
 */
import { KNOWLEDGE_MAX_INLINE_CHARS } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { env } from "../../env";
import { readGoogleDriveRefreshToken } from "./google-drive/connection";
import {
  GOOGLE_DRIVE_CONNECTOR,
  readGoogleDriveFile,
  refreshGoogleDriveAccessToken,
} from "./google-drive/service";
import { readNotionAccessToken } from "./notion/connection";
import { NOTION_SOURCE_INTEGRATION, readNotionPage } from "./notion/service";

import type { GoogleDriveHttpDeps } from "./google-drive/service";
import type { NotionHttpDeps } from "./notion/service";

/** The integrations whose sources the worker re-reads through a connector. */
export const CONNECTOR_SOURCE_INTEGRATIONS = [
  NOTION_SOURCE_INTEGRATION,
  GOOGLE_DRIVE_CONNECTOR.integration,
] as const;

/**
 * The stored failure messages (public, see knowledge/failure-reason.ts):
 * the worker treats `disconnected`, `gone` and `empty` as final
 * (reconnecting or re-importing is the fix) and retries `unreadable` like a
 * website that did not answer.
 */
export const CONNECTOR_SYNC_FAILURE = {
  disconnected: "Knowledge connector is not connected",
  gone: "The connected page or file is no longer shared",
  unreadable: "The connected page or file could not be read",
  empty: "The connected page or file is empty",
} as const;

export interface ConnectorSyncDeps {
  notion?: NotionHttpDeps;
  googleDrive?: GoogleDriveHttpDeps;
}

function isConnectorSyncFailure(error: unknown): boolean {
  return (
    error instanceof Error &&
    Object.values(CONNECTOR_SYNC_FAILURE).some((m) => m === error.message)
  );
}

/** Whether the source was imported by a connector and can be re-read. */
export function isConnectorSource(source: {
  storagePath: string | null;
  metadata: Record<string, unknown> | null;
}): boolean {
  const integration = source.metadata?.integration;
  return (
    !source.storagePath &&
    typeof source.metadata?.externalId === "string" &&
    CONNECTOR_SOURCE_INTEGRATIONS.some((value) => value === integration)
  );
}

/** The item's current text, read with the workspace's stored grant. */
export async function readConnectorSource(
  source: { workspaceId: string; metadata: Record<string, unknown> | null },
  deps: ConnectorSyncDeps = {},
): Promise<{ buffer: Buffer; name: string }> {
  const rawId = source.metadata?.externalId;
  const externalId = typeof rawId === "string" ? rawId : "";
  try {
    const item =
      source.metadata?.integration === NOTION_SOURCE_INTEGRATION
        ? await readNotionItem(source.workspaceId, externalId, deps)
        : await readDriveItem(source.workspaceId, externalId, deps);
    if (!item.content.trim()) throw new Error(CONNECTOR_SYNC_FAILURE.empty);
    // The same cap as an import, so a re-sync never indexes more.
    const content = item.content.slice(0, KNOWLEDGE_MAX_INLINE_CHARS);
    return { buffer: Buffer.from(content, "utf8"), name: item.name };
  } catch (error) {
    if (isConnectorSyncFailure(error)) throw error;
    const code = error instanceof HttpException ? (error.code ?? "") : "";
    if (code.endsWith(".unauthorized")) {
      throw new Error(CONNECTOR_SYNC_FAILURE.disconnected, {
        cause: error,
      });
    }
    // Gone, no longer readable as text, or an id that cannot be one: final.
    // (A 403 stays retried: Drive also uses it for rate limits.)
    if (
      code.endsWith("_not_found") ||
      code.endsWith(".unsupported_file") ||
      code.endsWith("_id")
    ) {
      throw new Error(CONNECTOR_SYNC_FAILURE.gone, {
        cause: error,
      });
    }
    throw new Error(CONNECTOR_SYNC_FAILURE.unreadable, { cause: error });
  }
}

async function readNotionItem(
  workspaceId: string,
  pageId: string,
  deps: ConnectorSyncDeps,
): Promise<{ content: string; name: string }> {
  const token = await readNotionAccessToken(workspaceId);
  if (!token) {
    throw new Error(CONNECTOR_SYNC_FAILURE.disconnected);
  }
  const page = await readNotionPage(token, pageId, deps.notion);
  return { content: page.content, name: page.title };
}

async function readDriveItem(
  workspaceId: string,
  fileId: string,
  deps: ConnectorSyncDeps,
): Promise<{ content: string; name: string }> {
  const refreshToken = await readGoogleDriveRefreshToken(workspaceId);
  if (
    !refreshToken ||
    !env.GOOGLE_DRIVE_CLIENT_ID ||
    !env.GOOGLE_DRIVE_CLIENT_SECRET
  ) {
    throw new Error(CONNECTOR_SYNC_FAILURE.disconnected);
  }
  const accessToken = await refreshGoogleDriveAccessToken(
    {
      clientId: env.GOOGLE_DRIVE_CLIENT_ID,
      clientSecret: env.GOOGLE_DRIVE_CLIENT_SECRET,
      refreshToken,
    },
    deps.googleDrive,
  );
  const file = await readGoogleDriveFile(accessToken, fileId, deps.googleDrive);
  return { content: file.content, name: file.name };
}
