/**
 * Issue #513, slice 2: Google Drive connect stores the refresh token
 * encrypted; disconnect removes it with every source imported from Drive;
 * the routes answer 404 while the flag is off. And the import/disconnect
 * race: a source is added only under the connection lock while the token is
 * stored, so a disconnect never leaves an imported source behind. No
 * request reaches Google.
 */
import { Hono } from "hono";
import { afterAll, describe, expect, it } from "vitest";

import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  dataSource,
  organization,
  user,
  workspaceSecret,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import {
  connectGoogleDrive,
  disconnectGoogleDrive,
  readGoogleDriveRefreshToken,
  readGoogleDriveStatus,
  readOwnGoogleDriveGrant,
} from "../modules/integrations/google-drive/connection";
import {
  googleDriveCallbackRouter,
  googleDrivePickerSession,
  googleDriveRouter,
  setGoogleDriveKnowledgeForTest,
} from "../modules/integrations/google-drive/router";
import {
  GOOGLE_DRIVE_CONNECTOR,
  GOOGLE_DRIVE_REFRESH_TOKEN_SECRET,
  GOOGLE_DRIVE_SCOPE,
  GOOGLE_DRIVE_SCOPE_SECRET,
  LEGACY_GOOGLE_DRIVE_SCOPE,
} from "../modules/integrations/google-drive/service";
import {
  connectorImportGuard,
  importedExternalIds,
} from "../modules/integrations/knowledge-connector";
import { connectNotion } from "../modules/integrations/notion/connection";
import { NOTION_ACCESS_TOKEN_SECRET } from "../modules/integrations/notion/service";
import { onError } from "../utils/on-error";

const RUN_ID = crypto.randomUUID().slice(0, 8);
const orgIds: string[] = [];
const userIds: string[] = [];

async function workspace(label: string) {
  const id = generateId();
  const userId = generateId();
  await db.insert(user).values({
    id: userId,
    name: label,
    email: `i513d-${label}-${RUN_ID}@example.com`,
    emailVerified: true,
  });
  userIds.push(userId);
  await db.insert(organization).values({
    id,
    name: `I513d ${label}`,
    slug: `i513d-${label}-${RUN_ID}`,
    createdAt: new Date(),
  });
  orgIds.push(id);
  const [created] = await db
    .insert(agent)
    .values({ workspaceId: id, name: label, slug: "i513d", status: "active" })
    .returning({ id: agent.id });
  return { id, userId, agentId: created!.id };
}

function sourceValues(
  ws: { id: string; agentId: string },
  metadata: Record<string, unknown>,
) {
  return {
    workspaceId: ws.id,
    agentId: ws.agentId,
    type: "text" as const,
    name: "file",
    contentHash: generateId(),
    metadata,
  };
}

afterAll(async () => {
  setGoogleDriveKnowledgeForTest({ enabled: null, picker: null });
  if (orgIds.length) {
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
});

describe("Issue #513: Google Drive knowledge connector", () => {
  it("stores the refresh token encrypted; disconnect removes it and Drive sources only", async () => {
    const ws = await workspace("drive");
    await connectGoogleDrive({
      workspaceId: ws.id,
      userId: ws.userId,
      refreshToken: "1//fixture-refresh",
      scope: GOOGLE_DRIVE_SCOPE,
    });
    // Notion stays connected: the prefixes do not overlap.
    await connectNotion({
      workspaceId: ws.id,
      userId: ws.userId,
      token: {
        accessToken: "secret_notion",
        notionWorkspaceId: null,
        notionWorkspaceName: null,
      },
    });
    const [row] = await db
      .select()
      .from(workspaceSecret)
      .where(
        and(
          eq(workspaceSecret.workspaceId, ws.id),
          eq(workspaceSecret.name, GOOGLE_DRIVE_REFRESH_TOKEN_SECRET),
        ),
      );
    expect(row?.encryptedValue).not.toContain("1//fixture-refresh");
    expect(await readGoogleDriveRefreshToken(ws.id)).toBe("1//fixture-refresh");

    const [driveSource, notionSource] = await db
      .insert(dataSource)
      .values([
        sourceValues(ws, { integration: "google_drive", externalId: "f1" }),
        sourceValues(ws, { integration: "notion", externalId: "p1" }),
      ])
      .returning({ id: dataSource.id });

    await expect(
      disconnectGoogleDrive({ workspaceId: ws.id, userId: ws.userId }),
    ).resolves.toEqual({ sources: 1 });
    expect(await readGoogleDriveRefreshToken(ws.id)).toBeNull();
    const left = await db
      .select({ id: dataSource.id })
      .from(dataSource)
      .where(inArray(dataSource.id, [driveSource!.id, notionSource!.id]));
    expect(left.map((r) => r.id)).toEqual([notionSource!.id]);
    const [notionToken] = await db
      .select({ name: workspaceSecret.name })
      .from(workspaceSecret)
      .where(
        and(
          eq(workspaceSecret.workspaceId, ws.id),
          eq(workspaceSecret.name, NOTION_ACCESS_TOKEN_SECRET),
        ),
      );
    expect(notionToken).toBeDefined();
    await expect(
      disconnectGoogleDrive({ workspaceId: ws.id, userId: ws.userId }),
    ).resolves.toBeNull();
  });

  it("an import racing a disconnect: the disconnect waits, then removes the source", async () => {
    const ws = await workspace("race");
    await connectGoogleDrive({
      workspaceId: ws.id,
      userId: ws.userId,
      refreshToken: "1//race",
      scope: GOOGLE_DRIVE_SCOPE,
    });
    const grant = await readOwnGoogleDriveGrant(ws.id, ws.userId);
    const guard = connectorImportGuard(GOOGLE_DRIVE_CONNECTOR, ws.id, {
      revision: grant!.revision,
    });
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let markGuarded!: () => void;
    const guarded = new Promise<void>((resolve) => (markGuarded = resolve));
    let sourceId = "";

    const importing = db.transaction(async (tx) => {
      await guard(tx);
      const [row] = await tx
        .insert(dataSource)
        .values(sourceValues(ws, { integration: "google_drive" }))
        .returning({ id: dataSource.id });
      sourceId = row!.id;
      markGuarded();
      await released;
    });
    await guarded;
    const disconnecting = disconnectGoogleDrive({
      workspaceId: ws.id,
      userId: ws.userId,
    });
    // The disconnect waits on the import's lock instead of missing its row.
    await new Promise((resolve) => setTimeout(resolve, 150));
    release();
    await importing;
    await expect(disconnecting).resolves.toEqual({ sources: 1 });
    const left = await db
      .select({ id: dataSource.id })
      .from(dataSource)
      .where(eq(dataSource.id, sourceId));
    expect(left).toEqual([]);

    // After the disconnect, an import adds nothing.
    await expect(
      db.transaction(async (tx) => {
        await guard(tx);
      }),
    ).rejects.toThrow(/not connected/);
  });

  it("only the member who connected can use the grant", async () => {
    const ws = await workspace("owner-only");
    await connectGoogleDrive({
      workspaceId: ws.id,
      userId: ws.userId,
      refreshToken: "1//mine",
      scope: GOOGLE_DRIVE_SCOPE,
    });
    await expect(readOwnGoogleDriveGrant(ws.id, ws.userId)).resolves.toEqual({
      refreshToken: "1//mine",
      revision: expect.any(String),
      isFileScoped: true,
    });
    await expect(
      readOwnGoogleDriveGrant(ws.id, "another-member"),
    ).rejects.toThrow(/Only the member who connected/);
    // Another member reconnects: the first one's grant is gone with it.
    const other = generateId();
    await db.insert(user).values({
      id: other,
      name: "other",
      email: `i513d-other-${RUN_ID}@example.com`,
      emailVerified: true,
    });
    userIds.push(other);
    await connectGoogleDrive({
      workspaceId: ws.id,
      userId: other,
      refreshToken: "1//theirs",
      scope: GOOGLE_DRIVE_SCOPE,
    });
    await expect(readOwnGoogleDriveGrant(ws.id, other)).resolves.toMatchObject({
      refreshToken: "1//theirs",
    });
    await expect(readOwnGoogleDriveGrant(ws.id, ws.userId)).rejects.toThrow(
      /Only the member who connected/,
    );
  });

  it("two imports of one file at once add one source", async () => {
    const ws = await workspace("dupe");
    await connectGoogleDrive({
      workspaceId: ws.id,
      userId: ws.userId,
      refreshToken: "1//dupe",
      scope: GOOGLE_DRIVE_SCOPE,
    });
    const item = { agentId: ws.agentId, externalId: "file-dupe" };
    const grant = await readOwnGoogleDriveGrant(ws.id, ws.userId);
    const guard = connectorImportGuard(GOOGLE_DRIVE_CONNECTOR, ws.id, {
      revision: grant!.revision,
      newItem: item,
    });
    const add = () =>
      db.transaction(async (tx) => {
        await guard(tx);
        await tx.insert(dataSource).values(
          sourceValues(ws, {
            integration: "google_drive",
            externalId: "file-dupe",
          }),
        );
      });
    const outcomes = await Promise.allSettled([add(), add()]);
    expect(outcomes.map((o) => o.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const rejected = outcomes.find((o) => o.status === "rejected");
    expect(String((rejected as PromiseRejectedResult).reason)).toMatch(
      /imported meanwhile/,
    );
  });

  it("knows which folder files the agent already has", async () => {
    const ws = await workspace("imported");
    await db
      .insert(dataSource)
      .values([
        sourceValues(ws, { integration: "google_drive", externalId: "f-old" }),
        sourceValues(ws, { integration: "notion", externalId: "p-other" }),
      ]);
    const imported = await importedExternalIds(GOOGLE_DRIVE_CONNECTOR, {
      workspaceId: ws.id,
      agentId: ws.agentId,
    });
    expect([...imported]).toEqual(["f-old"]);
  });

  it("issue #822: a drive.file grant opens Google Picker; an older drive.readonly one keeps working but must reconnect for it", async () => {
    const ws = await workspace("scope");
    await expect(readGoogleDriveStatus(ws.id)).resolves.toEqual({
      isConnected: false,
      needsReconnect: false,
    });
    setGoogleDriveKnowledgeForTest({ picker: null });
    await expect(
      googleDrivePickerSession(ws.id, ws.userId),
    ).rejects.toMatchObject({ code: "google_drive.unconfigured" });
    setGoogleDriveKnowledgeForTest({
      picker: { apiKey: "picker-key", appId: "123456789012" },
    });
    await expect(
      googleDrivePickerSession(ws.id, ws.userId),
    ).rejects.toMatchObject({ code: "google_drive.not_connected" });

    // Google reported no scope: fails closed.
    await connectGoogleDrive({
      workspaceId: ws.id,
      userId: ws.userId,
      refreshToken: "1//noscope",
      scope: "",
    });
    await expect(readGoogleDriveStatus(ws.id)).resolves.toEqual({
      isConnected: true,
      needsReconnect: true,
    });

    // Connected with drive.file (what #822 asks for).
    await connectGoogleDrive({
      workspaceId: ws.id,
      userId: ws.userId,
      refreshToken: "1//file",
      scope: GOOGLE_DRIVE_SCOPE,
    });
    await expect(readGoogleDriveStatus(ws.id)).resolves.toEqual({
      isConnected: true,
      needsReconnect: false,
    });
    await expect(
      readOwnGoogleDriveGrant(ws.id, ws.userId),
    ).resolves.toMatchObject({ isFileScoped: true });
    // Only the member who connected gets a token.
    await expect(
      googleDrivePickerSession(ws.id, "another-member"),
    ).rejects.toThrow(/Only the member who connected/);

    // A grant from before #822: drive.readonly, no stored scope.
    await connectGoogleDrive({
      workspaceId: ws.id,
      userId: ws.userId,
      refreshToken: "1//legacy",
      scope: LEGACY_GOOGLE_DRIVE_SCOPE,
    });
    await db
      .delete(workspaceSecret)
      .where(
        and(
          eq(workspaceSecret.workspaceId, ws.id),
          eq(workspaceSecret.name, GOOGLE_DRIVE_SCOPE_SECRET),
        ),
      );
    await expect(readGoogleDriveStatus(ws.id)).resolves.toEqual({
      isConnected: true,
      needsReconnect: true,
    });
    // Import and re-sync keep the grant...
    await expect(
      readOwnGoogleDriveGrant(ws.id, ws.userId),
    ).resolves.toMatchObject({
      refreshToken: "1//legacy",
      isFileScoped: false,
    });
    await expect(readGoogleDriveRefreshToken(ws.id)).resolves.toBe("1//legacy");
    // ...but its whole-Drive token never reaches the browser.
    await expect(
      googleDrivePickerSession(ws.id, ws.userId),
    ).rejects.toMatchObject({
      status: 409,
      code: "google_drive.reconnect_required",
    });

    // Disconnect removes the scope with the token.
    await disconnectGoogleDrive({ workspaceId: ws.id, userId: ws.userId });
    await expect(readGoogleDriveStatus(ws.id)).resolves.toEqual({
      isConnected: false,
      needsReconnect: false,
    });
  });

  it("answers 404 on every route but status while the flag is off", async () => {
    const app = new Hono<{ Variables: { locale: string } }>()
      .route("/organizations/:id/integrations/google-drive", googleDriveRouter)
      .route("/integrations/google-drive", googleDriveCallbackRouter)
      .onError(onError);
    const paths = [
      "/organizations/ws_1/integrations/google-drive/files",
      "/integrations/google-drive/callback?code=c&state=s",
    ];
    setGoogleDriveKnowledgeForTest({ enabled: false });
    for (const path of paths) {
      const res = await app.request(`http://localhost:3000${path}`);
      expect(res.status).toBe(404);
    }
    // Status answers `available: false` while off; it still needs a session.
    const status = await app.request(
      "http://localhost:3000/organizations/ws_1/integrations/google-drive",
    );
    expect(status.status).toBe(401);
    setGoogleDriveKnowledgeForTest({ enabled: true });
    for (const path of paths) {
      const res = await app.request(`http://localhost:3000${path}`);
      expect(res.status).not.toBe(404);
    }
  });
});
