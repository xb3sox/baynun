/**
 * Issue #513, slice 3: pages and files imported by a knowledge connector
 * are re-read on their schedule with the workspace's stored grant. No
 * request reaches Notion or Google: the reads use fakes.
 */
import { afterAll, describe, expect, it } from "vitest";

import { eq, inArray } from "@workspace/db";
import {
  agent,
  dataSource,
  ingestionJob,
  organization,
  user,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { connectGoogleDrive } from "../modules/integrations/google-drive/connection";
import { GOOGLE_DRIVE_SCOPE } from "../modules/integrations/google-drive/service";
import {
  CONNECTOR_SYNC_FAILURE,
  isConnectorSource,
  readConnectorSource,
} from "../modules/integrations/knowledge-sync";
import { connectNotion } from "../modules/integrations/notion/connection";
import blocksChild from "../modules/integrations/notion/fixtures/blocks-child.json";
import page from "../modules/integrations/notion/fixtures/page.json";
import { publicFailureReason } from "../modules/knowledge/failure-reason";
import { isRemoteSource } from "../modules/knowledge/indexer";
import { enqueueDueSourceResyncs } from "../modules/knowledge/schedule";

import type {
  SafeHttpDeps,
  SafeHttpRequestDispatchInput,
} from "../modules/core/safe-http";

const RUN_ID = crypto.randomUUID().slice(0, 8);
const PAGE_ID = "1a2b3c4d-0000-4000-8000-000000000001";
const orgIds: string[] = [];
const userIds: string[] = [];

function fakeHttp(
  handler: (input: SafeHttpRequestDispatchInput) => {
    status: number;
    body: unknown;
  },
): SafeHttpDeps {
  return {
    resolveDns: async () => [{ address: "208.103.161.1", family: 4 }],
    requestImpl: async (input) => {
      const { status, body } = handler(input);
      return {
        status,
        headers: { "content-type": "application/json" },
        bodyBuffer: Buffer.from(JSON.stringify(body)),
      };
    },
  };
}

async function workspace(label: string) {
  const id = generateId();
  const userId = generateId();
  await db.insert(user).values({
    id: userId,
    name: label,
    email: `i513s-${label}-${RUN_ID}@example.com`,
    emailVerified: true,
  });
  userIds.push(userId);
  await db.insert(organization).values({
    id,
    name: `I513s ${label}`,
    slug: `i513s-${label}-${RUN_ID}`,
    createdAt: new Date(),
  });
  orgIds.push(id);
  const [created] = await db
    .insert(agent)
    .values({ workspaceId: id, name: label, slug: "i513s", status: "active" })
    .returning({ id: agent.id });
  return { id, userId, agentId: created!.id };
}

afterAll(async () => {
  if (orgIds.length) {
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
});

describe("Issue #513: connector sources re-sync", () => {
  it("counts imported sources as remote, and only those", () => {
    const imported = {
      type: "text",
      storagePath: null,
      metadata: { integration: "notion", externalId: PAGE_ID },
    };
    expect(isConnectorSource(imported)).toBe(true);
    expect(isRemoteSource(imported)).toBe(true);
    expect(
      isConnectorSource({ ...imported, metadata: { integration: "notion" } }),
    ).toBe(false);
    expect(
      isConnectorSource({
        ...imported,
        metadata: { integration: "salla", externalId: "x" },
      }),
    ).toBe(false);
  });

  it("re-reads a Notion page with the stored token", async () => {
    const ws = await workspace("read");
    await connectNotion({
      workspaceId: ws.id,
      userId: ws.userId,
      token: {
        accessToken: "secret_sync",
        notionWorkspaceId: null,
        notionWorkspaceName: null,
      },
    });
    const seen: string[] = [];
    const notion = {
      safeHttpDeps: fakeHttp((input) => {
        seen.push(input.headers.authorization ?? "");
        return input.url.pathname.startsWith("/v1/pages/")
          ? { status: 200, body: page }
          : { status: 200, body: blocksChild };
      }),
    };
    const read = await readConnectorSource(
      {
        workspaceId: ws.id,
        metadata: { integration: "notion", externalId: PAGE_ID },
      },
      { notion },
    );
    expect(read.name).toBe("Return policy");
    expect(read.buffer.toString("utf8")).toBe("With tags attached");
    expect(seen.every((h) => h === "Bearer secret_sync")).toBe(true);
  });

  it("fails final when disconnected or unshared, retries otherwise", async () => {
    const ws = await workspace("fail");
    const source = {
      workspaceId: ws.id,
      metadata: { integration: "notion", externalId: PAGE_ID },
    };
    await expect(readConnectorSource(source)).rejects.toThrow(
      CONNECTOR_SYNC_FAILURE.disconnected,
    );
    await connectNotion({
      workspaceId: ws.id,
      userId: ws.userId,
      token: {
        accessToken: "secret_fail",
        notionWorkspaceId: null,
        notionWorkspaceName: null,
      },
    });
    const gone = { safeHttpDeps: fakeHttp(() => ({ status: 404, body: {} })) };
    await expect(readConnectorSource(source, { notion: gone })).rejects.toThrow(
      CONNECTOR_SYNC_FAILURE.gone,
    );
    const down = { safeHttpDeps: fakeHttp(() => ({ status: 503, body: {} })) };
    await expect(readConnectorSource(source, { notion: down })).rejects.toThrow(
      CONNECTOR_SYNC_FAILURE.unreadable,
    );
    const revoked = {
      safeHttpDeps: fakeHttp(() => ({ status: 401, body: {} })),
    };
    await expect(
      readConnectorSource(source, { notion: revoked }),
    ).rejects.toThrow(CONNECTOR_SYNC_FAILURE.disconnected);
    const emptyPage = {
      safeHttpDeps: fakeHttp((input) =>
        input.url.pathname.startsWith("/v1/pages/")
          ? { status: 200, body: page }
          : {
              status: 200,
              body: { results: [], has_more: false, next_cursor: null },
            },
      ),
    };
    await expect(
      readConnectorSource(source, { notion: emptyPage }),
    ).rejects.toThrow(CONNECTOR_SYNC_FAILURE.empty);
    await expect(
      readConnectorSource(
        { ...source, metadata: { integration: "notion", externalId: "x" } },
        { notion: down },
      ),
    ).rejects.toThrow(CONNECTOR_SYNC_FAILURE.gone);
    // Shown to members as written.
    for (const message of Object.values(CONNECTOR_SYNC_FAILURE)) {
      expect(publicFailureReason(message)).toBe(message);
    }
  });

  it("queues a due imported source on its schedule", async () => {
    const ws = await workspace("due");
    await connectGoogleDrive({
      workspaceId: ws.id,
      userId: ws.userId,
      refreshToken: "1//due",
      scope: GOOGLE_DRIVE_SCOPE,
    });
    const longAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    const [due] = await db
      .insert(dataSource)
      .values({
        workspaceId: ws.id,
        agentId: ws.agentId,
        type: "text",
        name: "Shipping FAQ",
        status: "ready",
        contentHash: generateId(),
        syncSchedule: "daily",
        createdAt: longAgo,
        lastSyncedAt: longAgo,
        metadata: {
          integration: "google_drive",
          externalId: "1DocFixtureAAAAAAAAAAAAAAAA",
          inline: true,
        },
      })
      .returning({ id: dataSource.id });
    // A pasted text with a schedule is not re-read: nothing to read it from.
    await db.insert(dataSource).values({
      workspaceId: ws.id,
      agentId: ws.agentId,
      type: "text",
      name: "Pasted",
      status: "ready",
      contentHash: generateId(),
      syncSchedule: "daily",
      createdAt: longAgo,
      lastSyncedAt: longAgo,
      metadata: { inline: true },
    });

    await expect(
      enqueueDueSourceResyncs({
        workspaceId: ws.id,
        isWorkspaceAllowed: async () => true,
      }),
    ).resolves.toEqual({ enqueued: 1, skipped: 0 });
    const jobs = await db
      .select({ sourceId: ingestionJob.sourceId, type: ingestionJob.type })
      .from(ingestionJob)
      .where(eq(ingestionJob.workspaceId, ws.id));
    expect(jobs).toEqual([{ sourceId: due!.id, type: "file" }]);
  });
});
