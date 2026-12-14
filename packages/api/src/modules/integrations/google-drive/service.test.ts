import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { isIntegrationSecretName } from "../../tools/secrets-vault";
import {
  createConnectorState,
  verifyConnectorState,
} from "../connector-oauth-state";
import docMeta from "./fixtures/doc-meta.json";
import files from "./fixtures/files.json";
import refresh from "./fixtures/refresh.json";
import sheetMeta from "./fixtures/sheet-meta.json";
import token from "./fixtures/token.json";
import {
  buildGoogleDriveAuthorizeUrl,
  exchangeGoogleDriveCode,
  GOOGLE_DRIVE_REFRESH_TOKEN_SECRET,
  GOOGLE_DRIVE_SCOPE,
  isFileScopedGrant,
  LEGACY_GOOGLE_DRIVE_SCOPE,
  listGoogleDriveFiles,
  readGoogleDriveFile,
  refreshGoogleDriveAccessToken,
} from "./service";

import type {
  SafeHttpDeps,
  SafeHttpRequestDispatchInput,
} from "../../core/safe-http";

const DOC_ID = "1DocFixtureAAAAAAAAAAAAAAAA";
const APP = { clientId: "client-id", clientSecret: "client-secret-value" };
const docExport = readFileSync(
  new URL("./fixtures/doc-export.txt", import.meta.url),
);

/** A fake Google: no request leaves the process. */
function fakeGoogle(
  handler: (input: SafeHttpRequestDispatchInput) => {
    status: number;
    body: unknown;
  },
): {
  deps: { safeHttpDeps: SafeHttpDeps };
  calls: SafeHttpRequestDispatchInput[];
} {
  const calls: SafeHttpRequestDispatchInput[] = [];
  return {
    calls,
    deps: {
      safeHttpDeps: {
        resolveDns: async () => [{ address: "142.250.1.95", family: 4 }],
        requestImpl: async (input) => {
          calls.push(input);
          const { status, body } = handler(input);
          return {
            status,
            headers: { "content-type": "application/json" },
            bodyBuffer: Buffer.isBuffer(body)
              ? body
              : Buffer.from(JSON.stringify(body)),
          };
        },
      },
    },
  };
}

describe("Google Drive OAuth", () => {
  it("asks for offline, per-file (drive.file) access only", () => {
    const url = new URL(
      buildGoogleDriveAuthorizeUrl({
        clientId: "client-id",
        redirectUri: "https://app.example.com/cb",
        state: "s",
      }),
    );
    expect(url.host).toBe("accounts.google.com");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      scope: GOOGLE_DRIVE_SCOPE,
      access_type: "offline",
      prompt: "consent",
      response_type: "code",
      state: "s",
    });
    expect(GOOGLE_DRIVE_SCOPE).toBe(
      "https://www.googleapis.com/auth/drive.file",
    );
    // No incremental auth: an old drive.readonly grant is not carried over.
    expect(url.searchParams.has("include_granted_scopes")).toBe(false);
  });

  it("tells a drive.file grant from a drive.readonly one", () => {
    expect(isFileScopedGrant(GOOGLE_DRIVE_SCOPE)).toBe(true);
    expect(isFileScopedGrant(`openid ${GOOGLE_DRIVE_SCOPE}`)).toBe(true);
    expect(isFileScopedGrant(LEGACY_GOOGLE_DRIVE_SCOPE)).toBe(false);
    expect(
      isFileScopedGrant(`${GOOGLE_DRIVE_SCOPE} ${LEGACY_GOOGLE_DRIVE_SCOPE}`),
    ).toBe(false);
    // Grants stored before #822 have no scope.
    expect(isFileScopedGrant(null)).toBe(false);
    expect(isFileScopedGrant(undefined)).toBe(false);
    expect(isFileScopedGrant("")).toBe(false);
    // An allow-list: anything broader keeps its token on the server.
    expect(
      isFileScopedGrant(
        `${GOOGLE_DRIVE_SCOPE} https://www.googleapis.com/auth/drive`,
      ),
    ).toBe(false);
    expect(
      isFileScopedGrant(
        `${GOOGLE_DRIVE_SCOPE} https://www.googleapis.com/auth/drive.metadata.readonly`,
      ),
    ).toBe(false);
  });

  it("signs the state, and refuses another connector's secret", () => {
    const state = createConnectorState(
      { workspaceId: "ws_1", userId: "user_1" },
      APP.clientSecret,
    );
    expect(
      verifyConnectorState(state, APP.clientSecret, "google_drive"),
    ).toMatchObject({ workspaceId: "ws_1", userId: "user_1" });
    expect(() =>
      verifyConnectorState(state, "another-secret-value", "google_drive"),
    ).toThrow(/invalid/);
  });

  it("exchanges the code for a refresh token (form-encoded)", async () => {
    const { deps, calls } = fakeGoogle(() => ({ status: 200, body: token }));
    await expect(
      exchangeGoogleDriveCode(
        { ...APP, code: "code-1", redirectUri: "https://app.example.com/cb" },
        deps,
      ),
    ).resolves.toEqual({
      refreshToken: "1//fixture-refresh",
      scope: GOOGLE_DRIVE_SCOPE,
    });
    expect(calls[0]?.url.toString()).toBe(
      "https://oauth2.googleapis.com/token",
    );
    expect(Object.fromEntries(new URLSearchParams(calls[0]?.body))).toEqual({
      grant_type: "authorization_code",
      code: "code-1",
      redirect_uri: "https://app.example.com/cb",
      client_id: "client-id",
      client_secret: "client-secret-value",
    });
  });

  it("stores no scope when Google reports none (fails closed)", async () => {
    const { scope: _scope, ...withoutScope } = token;
    const { deps } = fakeGoogle(() => ({ status: 200, body: withoutScope }));
    await expect(
      exchangeGoogleDriveCode({ ...APP, code: "c", redirectUri: "r" }, deps),
    ).resolves.toEqual({ refreshToken: "1//fixture-refresh", scope: "" });
  });

  it("fails the exchange without a refresh token", async () => {
    const { deps } = fakeGoogle(() => ({ status: 200, body: refresh }));
    await expect(
      exchangeGoogleDriveCode({ ...APP, code: "c", redirectUri: "r" }, deps),
    ).rejects.toThrow(/token exchange failed/);
  });

  it("refreshes the access token, and reports a revoked grant", async () => {
    const ok = fakeGoogle(() => ({ status: 200, body: refresh }));
    await expect(
      refreshGoogleDriveAccessToken(
        { ...APP, refreshToken: "1//fixture-refresh" },
        ok.deps,
      ),
    ).resolves.toBe("ya29.fixture-refreshed");
    const revoked = fakeGoogle(() => ({
      status: 400,
      body: { error: "invalid_grant" },
    }));
    await expect(
      refreshGoogleDriveAccessToken(
        { ...APP, refreshToken: "1//gone" },
        revoked.deps,
      ),
    ).rejects.toThrow(/connect Google Drive again/);
  });
});

describe("Google Drive files (fixtures)", () => {
  it("lists Docs, text files and folders, scoped to a folder", async () => {
    const { deps, calls } = fakeGoogle(() => ({ status: 200, body: files }));
    const listed = await listGoogleDriveFiles(
      "ya29.t",
      { folderId: "1FolderFixtureBBBBBBBBBBBBB" },
      deps,
    );
    expect(listed.map((f) => [f.name, f.isFolder])).toEqual([
      ["Shipping FAQ", false],
      ["Policies", true],
      ["hours.md", false],
    ]);
    const q = calls[0]?.url.searchParams.get("q") ?? "";
    expect(q).toContain("trashed = false");
    expect(q).toContain("'1FolderFixtureBBBBBBBBBBBBB' in parents");
    expect(calls[0]?.headers.authorization).toBe("Bearer ya29.t");
  });

  it("refuses a folder id that could break out of the query", async () => {
    const { deps, calls } = fakeGoogle(() => ({ status: 200, body: files }));
    await expect(
      listGoogleDriveFiles("ya29.t", { folderId: "x' or 'a'='a" }, deps),
    ).rejects.toThrow(/Invalid Google Drive folder id/);
    expect(calls).toHaveLength(0);
  });

  it("exports a Google Doc as text", async () => {
    const { deps, calls } = fakeGoogle((input) =>
      input.url.pathname.endsWith("/export")
        ? { status: 200, body: docExport }
        : { status: 200, body: docMeta },
    );
    const file = await readGoogleDriveFile("ya29.t", DOC_ID, deps);
    expect(file.name).toBe("Shipping FAQ");
    expect(file.content).toBe(
      "Shipping FAQ\r\n\r\nOrders ship within 2 business days.",
    );
    expect(calls[1]?.url.searchParams.get("mimeType")).toBe("text/plain");
    expect(calls.every((c) => c.url.hostname === "www.googleapis.com")).toBe(
      true,
    );
  });

  it("refuses files it cannot read as text", async () => {
    const { deps } = fakeGoogle(() => ({ status: 200, body: sheetMeta }));
    await expect(
      readGoogleDriveFile("ya29.t", "1SheetFixtureDDDDDDDDDDDDDD", deps),
    ).rejects.toThrow(/Only Google Docs and text files/);
  });

  it("reports a file that is not shared, and a malformed id", async () => {
    const { deps, calls } = fakeGoogle(() => ({ status: 404, body: {} }));
    await expect(readGoogleDriveFile("ya29.t", DOC_ID, deps)).rejects.toThrow(
      /not found/,
    );
    await expect(
      readGoogleDriveFile("ya29.t", "../about", deps),
    ).rejects.toThrow(/Invalid Google Drive file id/);
    expect(calls).toHaveLength(1);
  });

  it("keeps the grant in the vault's hidden integration rows", () => {
    expect(isIntegrationSecretName(GOOGLE_DRIVE_REFRESH_TOKEN_SECRET)).toBe(
      true,
    );
  });
});
