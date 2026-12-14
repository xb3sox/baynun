/**
 * Google Drive knowledge connector (issue #513), slice 2: OAuth connect
 * (offline, `drive.file`: only what the owner picks in Google Picker, issue
 * #822), list Docs and text files (optionally in a folder), and read one as
 * text. Every call goes through safe HTTP to Google; tests pass a fake.
 */
import * as z from "zod";

import { HttpStatusCode } from "@workspace/shared/constants";
import { HttpException } from "@workspace/shared/utils";

import { safeHttpRequest } from "../../core/safe-http";
import { knowledgeConnector } from "../knowledge-connector";
import { parseJson } from "../salla/service";

import type { SafeHttpDeps } from "../../core/safe-http";

const OAUTH_HOST = "oauth2.googleapis.com";
const DRIVE_HOST = "www.googleapis.com";
const DRIVE_API = `https://${DRIVE_HOST}/drive/v3`;
const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
/** Per-file access: the files and folders the owner picks (issue #822). */
export const GOOGLE_DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
/** Grants made before #822: the whole Drive, read-only. */
export const LEGACY_GOOGLE_DRIVE_SCOPE =
  "https://www.googleapis.com/auth/drive.readonly";
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_LIST_BYTES = 1_048_576;
/** A file read for knowledge; larger exports are refused by safe HTTP. */
const MAX_FILE_BYTES = 2 * 1_048_576;
export const MAX_DRIVE_FILES_LISTED = 100;

export const GOOGLE_DOC_MIME = "application/vnd.google-apps.document";
export const GOOGLE_FOLDER_MIME = "application/vnd.google-apps.folder";
/** What can be imported: Google Docs (exported as text) and text files. */
const TEXT_MIMES = ["text/plain", "text/markdown"] as const;
const IMPORTABLE_MIMES: readonly string[] = [GOOGLE_DOC_MIME, ...TEXT_MIMES];

export const GOOGLE_DRIVE_CONNECTOR = knowledgeConnector(
  "google_drive",
  "refresh_token",
);
export const GOOGLE_DRIVE_REFRESH_TOKEN_SECRET =
  GOOGLE_DRIVE_CONNECTOR.tokenSecret;
/** Who connected: only they browse and import, it is their Drive. */
export const GOOGLE_DRIVE_CONNECTED_BY_SECRET = `${GOOGLE_DRIVE_CONNECTOR.secretPrefix}connected_by`;
/** The scopes Google granted; missing on grants made before #822. */
export const GOOGLE_DRIVE_SCOPE_SECRET = `${GOOGLE_DRIVE_CONNECTOR.secretPrefix}scope`;

/** Scopes a picker token may carry besides `drive.file`: identity only. */
const PICKER_SAFE_SCOPES: ReadonlySet<string> = new Set([
  GOOGLE_DRIVE_SCOPE,
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
]);

/**
 * A `drive.file` grant and nothing broader (an allow-list): the browser may
 * get its access token for Google Picker. Any other grant (`drive.readonly`
 * from before #822, full `drive`, or no stored scope) keeps importing and
 * re-syncing, but its token never leaves the server: the owner is asked to
 * reconnect.
 */
export function isFileScopedGrant(scope: string | null | undefined): boolean {
  const scopes = (scope ?? "").split(" ").filter(Boolean);
  return (
    scopes.includes(GOOGLE_DRIVE_SCOPE) &&
    scopes.every((value) => PICKER_SAFE_SCOPES.has(value))
  );
}

export interface GoogleDriveHttpDeps {
  safeHttpDeps?: SafeHttpDeps;
}

export interface GoogleAppCredentials {
  clientId: string;
  clientSecret: string;
}

/** Drive file and folder ids. */
export const driveIdSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{10,128}$/);

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().optional(),
});

const fileSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  mimeType: z.string(),
  modifiedTime: z.string().optional(),
  webViewLink: z.string().optional(),
});

const fileListSchema = z.object({ files: z.array(fileSchema) });

export interface DriveFileSummary {
  id: string;
  name: string;
  mimeType: string;
  isFolder: boolean;
  modifiedAt: string | null;
  url: string | null;
}

export function buildGoogleDriveAuthorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_DRIVE_SCOPE);
  // A refresh token, every time: Drive is re-read without the owner.
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("state", input.state);
  return url.toString();
}

/** Exchanges the code for the refresh token stored in the vault. */
export async function exchangeGoogleDriveCode(
  input: GoogleAppCredentials & { code: string; redirectUri: string },
  deps: GoogleDriveHttpDeps = {},
): Promise<{ refreshToken: string; scope: string }> {
  const response = await oauthRequest(
    "/token",
    {
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: input.redirectUri,
      client_id: input.clientId,
      client_secret: input.clientSecret,
    },
    deps,
  );
  const parsed = parseJson(response.bodyBuffer, tokenResponseSchema);
  if (response.status !== 200 || !parsed?.refresh_token) {
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "google_drive.token_exchange_failed",
      message: `Google token exchange failed with HTTP ${response.status}`,
    });
  }
  // The scopes Google granted; none reported, none assumed: the grant then
  // fails closed (the owner is asked to reconnect).
  return {
    refreshToken: parsed.refresh_token,
    scope: parsed.scope?.trim() ?? "",
  };
}

/** A short-lived access token for the stored refresh token. */
export async function refreshGoogleDriveAccessToken(
  input: GoogleAppCredentials & { refreshToken: string },
  deps: GoogleDriveHttpDeps = {},
): Promise<string> {
  const response = await oauthRequest(
    "/token",
    {
      grant_type: "refresh_token",
      refresh_token: input.refreshToken,
      client_id: input.clientId,
      client_secret: input.clientSecret,
    },
    deps,
  );
  const parsed = parseJson(response.bodyBuffer, tokenResponseSchema);
  if (response.status === 400 || response.status === 401) {
    throw new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "google_drive.unauthorized",
      message: "Google refused the stored grant; connect Google Drive again",
    });
  }
  if (response.status !== 200 || !parsed) throw driveFailed(response.status);
  return parsed.access_token;
}

/**
 * Docs, text files and folders the owner can read, newest edits first;
 * with `folderId`, only that folder's direct children.
 */
export async function listGoogleDriveFiles(
  accessToken: string,
  options: { folderId?: string } = {},
  deps: GoogleDriveHttpDeps = {},
): Promise<DriveFileSummary[]> {
  const mimes = [...IMPORTABLE_MIMES, GOOGLE_FOLDER_MIME]
    .map((mime) => `mimeType = '${mime}'`)
    .join(" or ");
  const clauses = ["trashed = false", `(${mimes})`];
  if (options.folderId !== undefined) {
    // Validated: the id cannot close the quoted string.
    const folderId = driveIdSchema.safeParse(options.folderId);
    if (!folderId.success) {
      throw new HttpException(HttpStatusCode.BAD_REQUEST, {
        code: "google_drive.invalid_folder_id",
        message: "Invalid Google Drive folder id",
      });
    }
    clauses.push(`'${folderId.data}' in parents`);
  }
  const query = new URLSearchParams({
    q: clauses.join(" and "),
    fields: "files(id,name,mimeType,modifiedTime,webViewLink)",
    orderBy: "modifiedTime desc",
    pageSize: String(MAX_DRIVE_FILES_LISTED),
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
  });
  const response = await driveRequest(
    `/files?${query}`,
    accessToken,
    MAX_LIST_BYTES,
    deps,
  );
  const parsed = parseJson(response.bodyBuffer, fileListSchema);
  if (response.status !== 200 || !parsed) throw driveFailed(response.status);
  return parsed.files.map(toFileSummary);
}

/** One Doc or text file, as text. */
export async function readGoogleDriveFile(
  accessToken: string,
  fileId: string,
  deps: GoogleDriveHttpDeps = {},
): Promise<DriveFileSummary & { content: string }> {
  const parsedId = driveIdSchema.safeParse(fileId);
  if (!parsedId.success) {
    throw new HttpException(HttpStatusCode.BAD_REQUEST, {
      code: "google_drive.invalid_file_id",
      message: "Invalid Google Drive file id",
    });
  }
  const id = encodeURIComponent(parsedId.data);
  const metaQuery = new URLSearchParams({
    fields: "id,name,mimeType,modifiedTime,webViewLink",
    supportsAllDrives: "true",
  });
  const metaResponse = await driveRequest(
    `/files/${id}?${metaQuery}`,
    accessToken,
    MAX_LIST_BYTES,
    deps,
  );
  if (metaResponse.status === 404) {
    throw new HttpException(HttpStatusCode.NOT_FOUND, {
      code: "google_drive.file_not_found",
      message: "The Google Drive file was not found or is not shared",
    });
  }
  const file = parseJson(metaResponse.bodyBuffer, fileSchema);
  if (metaResponse.status !== 200 || !file) {
    throw driveFailed(metaResponse.status);
  }
  if (!IMPORTABLE_MIMES.includes(file.mimeType)) {
    throw new HttpException(HttpStatusCode.UNPROCESSABLE_ENTITY, {
      code: "google_drive.unsupported_file",
      message: "Only Google Docs and text files can be imported",
    });
  }
  const contentPath =
    file.mimeType === GOOGLE_DOC_MIME
      ? `/files/${id}/export?mimeType=text%2Fplain`
      : `/files/${id}?alt=media&supportsAllDrives=true`;
  const contentResponse = await driveRequest(
    contentPath,
    accessToken,
    MAX_FILE_BYTES,
    deps,
  );
  if (contentResponse.status !== 200) {
    throw driveFailed(contentResponse.status);
  }
  return {
    ...toFileSummary(file),
    // Docs exports start with a byte-order mark.
    content: contentResponse.bodyBuffer
      .toString("utf8")
      .replace(/^﻿/, "")
      .trim(),
  };
}

function toFileSummary(file: z.infer<typeof fileSchema>): DriveFileSummary {
  return {
    id: file.id,
    name: file.name.trim() || "Untitled",
    mimeType: file.mimeType,
    isFolder: file.mimeType === GOOGLE_FOLDER_MIME,
    modifiedAt: file.modifiedTime ?? null,
    url: file.webViewLink ?? null,
  };
}

function driveFailed(status: number): HttpException {
  if (status === 401) {
    return new HttpException(HttpStatusCode.BAD_GATEWAY, {
      code: "google_drive.unauthorized",
      message: "Google refused the token; connect Google Drive again",
    });
  }
  return new HttpException(HttpStatusCode.BAD_GATEWAY, {
    code: "google_drive.request_failed",
    message: `Google Drive request failed with HTTP ${status}`,
  });
}

async function oauthRequest(
  path: "/token",
  form: Record<string, string>,
  deps: GoogleDriveHttpDeps,
) {
  return safeHttpRequest(
    {
      url: `https://${OAUTH_HOST}${path}`,
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams(form).toString(),
      requireHttps: true,
      allowedHosts: [OAUTH_HOST],
      maxRedirects: 0,
      sameOriginOnly: true,
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxBytes: MAX_LIST_BYTES,
    },
    deps.safeHttpDeps,
  );
}

async function driveRequest(
  path: string,
  accessToken: string,
  maxBytes: number,
  deps: GoogleDriveHttpDeps,
) {
  return safeHttpRequest(
    {
      url: `${DRIVE_API}${path}`,
      method: "GET",
      headers: { authorization: `Bearer ${accessToken}` },
      requireHttps: true,
      allowedHosts: [DRIVE_HOST],
      maxRedirects: 0,
      sameOriginOnly: true,
      timeoutMs: REQUEST_TIMEOUT_MS,
      maxBytes,
    },
    deps.safeHttpDeps,
  );
}
