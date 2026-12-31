import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import * as z from "zod";

import {
  HttpStatusCode,
  KNOWLEDGE_MAX_INLINE_CHARS,
  KNOWLEDGE_MAX_NAME_CHARS,
  NodeEnv,
} from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { env } from "../../../env";
import {
  enforceAuth,
  enforceOrganizationPermission,
  enforceVerifiedUserOnWrites,
  validate,
} from "../../../middleware";
import { extractRequestAuditMeta } from "../../audit/service";
import { enqueueInlineSource } from "../../knowledge/router";
import { returnToStartOnFailure } from "../connect-return";
import {
  connectorReturnPathSchema,
  connectorReturnUrl,
  createConnectorState,
  verifyConnectorState,
} from "../connector-oauth-state";
import {
  connectorImportGuard,
  connectorNotConnected,
  findConnectorSource,
  importedExternalIds,
  removeConnectorSource,
} from "../knowledge-connector";
import {
  connectGoogleDrive,
  disconnectGoogleDrive,
  readGoogleDriveStatus,
  readOwnGoogleDriveGrant,
} from "./connection";
import {
  buildGoogleDriveAuthorizeUrl,
  driveIdSchema,
  exchangeGoogleDriveCode,
  GOOGLE_DRIVE_CONNECTOR,
  listGoogleDriveFiles,
  readGoogleDriveFile,
  refreshGoogleDriveAccessToken,
} from "./service";

import type { GoogleDriveHttpDeps } from "./service";

const CALLBACK_PATH = "/api/integrations/google-drive/callback";
/** Files one import request reads; each becomes one knowledge source. */
const MAX_FILES_PER_IMPORT = 20;

let driveEnabledTestOverride: boolean | null = null;
let driveHttpDepsForTest: GoogleDriveHttpDeps = {};
let pickerConfigForTest: PickerConfig | null = null;

interface PickerConfig {
  apiKey: string;
  appId: string;
}

/** The Drive connector (issue #513) ships dark: on only with the flag. */
export function isGoogleDriveKnowledgeEnabled(): boolean {
  return (
    (driveEnabledTestOverride ?? env.GOOGLE_DRIVE_KNOWLEDGE_ENABLED) === true
  );
}

/** Test hooks; ignored in production. */
export function setGoogleDriveKnowledgeForTest(input: {
  enabled?: boolean | null;
  httpDeps?: GoogleDriveHttpDeps;
  picker?: PickerConfig | null;
}): void {
  if (env.NODE_ENV === NodeEnv.PRODUCTION) return;
  if (input.enabled !== undefined) driveEnabledTestOverride = input.enabled;
  if (input.httpDeps) driveHttpDepsForTest = input.httpDeps;
  if (input.picker !== undefined) pickerConfigForTest = input.picker;
}

/** While the flag is off, every Drive route answers like a missing one. */
const requireDriveEnabled = createMiddleware(async (c, next) => {
  if (!isGoogleDriveKnowledgeEnabled()) return c.notFound();
  await next();
});

/** Where the browser comes back to (default: the dashboard). */
const authorizeSchema = z.object({
  returnPath: connectorReturnPathSchema.optional(),
});

const callbackQuerySchema = z.object({
  code: z.string().min(1).max(2048),
  state: z.string().min(1).max(2048),
});

const filesQuerySchema = z.object({ folderId: driveIdSchema.optional() });

const importSchema = z
  .object({
    agentId: z.string().trim().min(1).max(128),
    /** Re-read on this schedule (hourly/daily/weekly: plans that allow it). */
    syncSchedule: z.enum(["manual", "hourly", "daily", "weekly"]).optional(),
    fileIds: z.array(driveIdSchema).max(MAX_FILES_PER_IMPORT).default([]),
    /** A folder: its Docs and text files (not subfolders) are imported. */
    folderId: driveIdSchema.optional(),
  })
  .refine((body) => body.fileIds.length > 0 || body.folderId, {
    message: "Pick files or a folder",
  });

interface DriveAppConfig {
  clientId: string;
  clientSecret: string;
  baseUrl: string;
  redirectUri: string;
}

function getDriveConfig(): DriveAppConfig {
  if (
    !env.GOOGLE_DRIVE_CLIENT_ID ||
    !env.GOOGLE_DRIVE_CLIENT_SECRET ||
    !env.URL
  ) {
    throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
      code: "google_drive.unconfigured",
      message: "Google Drive app credentials are not configured",
    });
  }
  const baseUrl = env.URL.replace(/\/+$/, "");
  return {
    clientId: env.GOOGLE_DRIVE_CLIENT_ID,
    clientSecret: env.GOOGLE_DRIVE_CLIENT_SECRET,
    baseUrl,
    redirectUri: `${baseUrl}${CALLBACK_PATH}`,
  };
}

function readCallback(query: Record<string, string>) {
  const config = getDriveConfig();
  const parsed = callbackQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "google_drive.invalid_callback",
      message: "Google callback is missing its code or state",
    });
  }
  const state = verifyConnectorState(
    parsed.data.state,
    config.clientSecret,
    "google_drive",
  );
  return { config, state, code: parsed.data.code };
}

/**
 * Google Picker (issue #822): the browser key and the Cloud project number
 * the picked files are granted to. Unset: no picker.
 */
function getPickerConfig(): PickerConfig {
  if (pickerConfigForTest) return pickerConfigForTest;
  if (!env.GOOGLE_DRIVE_PICKER_API_KEY || !env.GOOGLE_DRIVE_APP_ID) {
    throw new HttpException(HttpStatusCode.SERVICE_UNAVAILABLE, {
      code: "google_drive.unconfigured",
      message: "Google Picker is not configured",
    });
  }
  return {
    apiKey: env.GOOGLE_DRIVE_PICKER_API_KEY,
    appId: env.GOOGLE_DRIVE_APP_ID,
  };
}

/**
 * A fresh access token for the workspace's grant, for its connecting user,
 * and the grant's revision (see `connectorImportGuard`).
 */
async function requireGrant(
  workspaceId: string,
  userId: string,
): Promise<{ accessToken: string; revision: string }> {
  const grant = await readOwnGoogleDriveGrant(workspaceId, userId);
  if (!grant) throw connectorNotConnected(GOOGLE_DRIVE_CONNECTOR);
  const config = getDriveConfig();
  const accessToken = await refreshGoogleDriveAccessToken(
    { ...config, refreshToken: grant.refreshToken },
    driveHttpDepsForTest,
  );
  return { accessToken, revision: grant.revision };
}

/** Browser redirect target registered as the Google OAuth redirect URI. */
export const googleDriveCallbackRouter = new Hono().get(
  "/callback",
  requireDriveEnabled,
  // An expired state still names the page to go back to (`now` = 0).
  returnToStartOnFailure(
    "google_drive",
    (raw) =>
      verifyConnectorState(
        raw,
        getDriveConfig().clientSecret,
        "google_drive",
        0,
      ).returnPath ?? "/dashboard",
  ),
  enforceAuth,
  (c, next) =>
    enforceOrganizationPermission({
      organizationId: readCallback(c.req.query()).state.workspaceId,
      permissions: { knowledge: ["create"] },
    })(c, next),
  async (c) => {
    const { config, state, code } = readCallback(c.req.query());
    const userId = c.var.user.id;
    if (state.userId !== userId) {
      throw new HttpException(HttpStatusCode.FORBIDDEN, {
        code: "google_drive.invalid_state",
        message: "Google Drive OAuth was started by a different user",
      });
    }
    const { refreshToken, scope } = await exchangeGoogleDriveCode(
      { ...config, code },
      driveHttpDepsForTest,
    );
    await connectGoogleDrive({
      workspaceId: state.workspaceId,
      userId,
      refreshToken,
      scope,
      requestMeta: extractRequestAuditMeta(c),
    });
    return c.redirect(
      connectorReturnUrl(config.baseUrl, state, "google_drive"),
      302,
    );
  },
);

const canManageKnowledge = createMiddleware((c, next) =>
  enforceOrganizationPermission({
    organizationId: c.req.param("id"),
    permissions: { knowledge: ["create"] },
  })(c, next),
);

/** Workspace-scoped Drive endpoints: /organizations/:id/integrations/google-drive */
export const googleDriveRouter = new Hono()
  // Status first, before the flag check: while the flag is off it answers
  // `available: false` (not 404), so the dashboard hides the card without a
  // failed request. Every other route answers 404 while off.
  .get("/", enforceAuth, canManageKnowledge, async (c) => {
    const available = isGoogleDriveKnowledgeEnabled();
    const { isConnected, needsReconnect } = available
      ? await readGoogleDriveStatus(c.req.param("id") ?? "")
      : { isConnected: false, needsReconnect: false };
    return c.json({ available, isConnected, needsReconnect });
  })
  .use(requireDriveEnabled)
  .use(enforceAuth, enforceVerifiedUserOnWrites)
  .use(canManageKnowledge)
  .post("/authorize", validate("json", authorizeSchema), async (c) => {
    const config = getDriveConfig();
    const state = createConnectorState(
      {
        workspaceId: c.req.param("id") ?? "",
        userId: c.var.user.id,
        returnPath: c.req.valid("json").returnPath,
      },
      config.clientSecret,
    );
    return c.json({
      url: buildGoogleDriveAuthorizeUrl({
        clientId: config.clientId,
        redirectUri: config.redirectUri,
        state,
      }),
    });
  })
  // Google Picker (issue #822); never cached.
  .post("/picker", async (c) => {
    const session = await googleDrivePickerSession(
      c.req.param("id") ?? "",
      c.var.user.id,
    );
    c.header("Cache-Control", "no-store");
    return c.json(session);
  })
  .get("/files", validate("query", filesQuerySchema), async (c) => {
    const { accessToken } = await requireGrant(
      c.req.param("id") ?? "",
      c.var.user.id,
    );
    const files = await listGoogleDriveFiles(
      accessToken,
      c.req.valid("query"),
      driveHttpDepsForTest,
    );
    return c.json({ files });
  })
  .post("/import", validate("json", importSchema), async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const { agentId, syncSchedule, fileIds, folderId } = c.req.valid("json");
    // One grant for the whole request; each source is added only while the
    // workspace still holds it.
    const { accessToken, revision } = await requireGrant(
      workspaceId,
      c.var.user.id,
    );
    const folderFiles = folderId
      ? (
          await listGoogleDriveFiles(
            accessToken,
            { folderId },
            driveHttpDepsForTest,
          )
        ).filter((child) => !child.isFolder)
      : [];
    const { batch, skipped } = planDriveImport({
      fileIds,
      folderFileIds: folderFiles.map((file) => file.id),
      imported: folderId
        ? await importedExternalIds(GOOGLE_DRIVE_CONNECTOR, {
            workspaceId,
            agentId,
          })
        : new Set(),
    });
    const results: ImportResult[] = [];
    for (const fileId of batch) {
      try {
        results.push(
          await importFile({
            workspaceId,
            agentId,
            syncSchedule,
            fileId,
            accessToken,
            revision,
            userId: c.var.user.id,
            auditMeta: extractRequestAuditMeta(c),
          }),
        );
      } catch (error) {
        if (!(error instanceof HttpException)) throw error;
        results.push({
          fileId,
          status: "failed",
          code: error.code ?? "google_drive.import_failed",
        });
      }
    }
    return c.json({ results, skipped }, 202);
  })
  .delete("/", async (c) => {
    const workspaceId = c.req.param("id") ?? "";
    const removed = await disconnectGoogleDrive({
      workspaceId,
      userId: c.var.user.id,
      requestMeta: extractRequestAuditMeta(c),
    });
    if (!removed) throw connectorNotConnected(GOOGLE_DRIVE_CONNECTOR);
    // Not revoked at Google: a revoke ends the user's whole grant to this
    // app, which would break the same account in their other workspaces.
    return c.json({ disconnected: true, sources: removed.sources });
  });

/**
 * What the browser needs to open Google Picker: a short-lived access token
 * of the connecting user's own `drive.file` grant. A `drive.readonly` grant
 * (before #822) is refused: its token reads the whole Drive.
 */
export async function googleDrivePickerSession(
  workspaceId: string,
  userId: string,
): Promise<PickerConfig & { accessToken: string }> {
  const picker = getPickerConfig();
  // Checked before a token is minted.
  const grant = await readOwnGoogleDriveGrant(workspaceId, userId);
  if (!grant) throw connectorNotConnected(GOOGLE_DRIVE_CONNECTOR);
  if (!grant.isFileScoped) {
    throw new HttpException(HttpStatusCode.CONFLICT, {
      code: "google_drive.reconnect_required",
      message: "Connect Google Drive again to pick files",
    });
  }
  const accessToken = await refreshGoogleDriveAccessToken(
    { ...getDriveConfig(), refreshToken: grant.refreshToken },
    driveHttpDepsForTest,
  );
  return { accessToken, ...picker };
}

/**
 * Which files one import reads (at most MAX_FILES_PER_IMPORT): the picked
 * files, then the folder's files the agent has no source for yet, then its
 * already imported ones (a refresh). So importing a large folder again adds
 * the rest instead of the same first files. `skipped` counts only new files
 * left out: an already imported one that did not fit is only a refresh.
 */
export function planDriveImport(input: {
  fileIds: readonly string[];
  folderFileIds: readonly string[];
  imported: ReadonlySet<string>;
}): { batch: string[]; skipped: number } {
  const newFolderIds = input.folderFileIds.filter(
    (id) => !input.imported.has(id),
  );
  const ids = new Set([
    ...input.fileIds,
    ...newFolderIds,
    ...input.folderFileIds,
  ]);
  const batch = [...ids].slice(0, MAX_FILES_PER_IMPORT);
  const queuedNow = new Set(batch);
  return {
    batch,
    skipped: newFolderIds.filter((id) => !queuedNow.has(id)).length,
  };
}

type ImportResult =
  | { fileId: string; status: "queued"; sourceId: string; jobId: string }
  | { fileId: string; status: "empty" | "removed" }
  | { fileId: string; status: "failed"; code: string };

/**
 * Reads one file and queues it as a knowledge source, under the connection
 * lock and only while the workspace holds the grant the file was read with:
 * an import racing a disconnect (or reconnect) never re-creates removed
 * sources. An emptied file removes its source the same way.
 */
async function importFile(input: {
  workspaceId: string;
  agentId: string;
  syncSchedule?: "manual" | "hourly" | "daily" | "weekly";
  fileId: string;
  accessToken: string;
  revision: string;
  userId: string;
  auditMeta: { ipAddress: string | null; userAgent: string | null };
}): Promise<ImportResult> {
  const file = await readGoogleDriveFile(
    input.accessToken,
    input.fileId,
    driveHttpDepsForTest,
  );
  // Importing a file again replaces the text of its source.
  const sourceId = await findConnectorSource(GOOGLE_DRIVE_CONNECTOR, {
    workspaceId: input.workspaceId,
    agentId: input.agentId,
    externalId: file.id,
  });
  if (!file.content) {
    // A file emptied in Drive takes its old text out of knowledge too.
    const isRemoved =
      sourceId !== undefined &&
      (await removeConnectorSource(GOOGLE_DRIVE_CONNECTOR, {
        workspaceId: input.workspaceId,
        sourceId,
        revision: input.revision,
        userId: input.userId,
        auditMeta: input.auditMeta,
      }));
    return { fileId: file.id, status: isRemoved ? "removed" : "empty" };
  }
  const queued = await enqueueInlineSource({
    workspaceId: input.workspaceId,
    agentId: input.agentId,
    actor: { type: "user", id: input.userId },
    auditMeta: input.auditMeta,
    body: {
      name: file.name.slice(0, KNOWLEDGE_MAX_NAME_CHARS),
      type: "text",
      contentType:
        file.mimeType === "text/markdown" ? "text/markdown" : "text/plain",
      content: file.content.slice(0, KNOWLEDGE_MAX_INLINE_CHARS),
      sourceId,
      syncSchedule: input.syncSchedule,
    },
    // Added only while the workspace still holds this grant.
    guard: connectorImportGuard(GOOGLE_DRIVE_CONNECTOR, input.workspaceId, {
      revision: input.revision,
      newItem: sourceId
        ? undefined
        : { agentId: input.agentId, externalId: file.id },
    }),
    extraMetadata: {
      integration: GOOGLE_DRIVE_CONNECTOR.integration,
      externalId: file.id,
      externalUrl: file.url,
    },
  });
  return { fileId: file.id, status: "queued", ...queued };
}
