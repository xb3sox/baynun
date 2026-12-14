/**
 * Issue #513, slice 1: a workspace connects Notion; the token is stored
 * encrypted in the vault, and a disconnect removes it with every knowledge
 * source imported from Notion (other sources stay). The routes answer 404
 * while the flag is off. No request reaches Notion.
 */
import { Hono } from "hono";
import { afterAll, describe, expect, it } from "vitest";

import { and, eq, inArray } from "@workspace/db";
import {
  agent,
  auditEvent,
  dataSource,
  organization,
  user,
  workspaceSecret,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import {
  connectNotion,
  disconnectNotion,
  readNotionAccessToken,
} from "../modules/integrations/notion/connection";
import {
  notionCallbackRouter,
  notionRouter,
  setNotionKnowledgeForTest,
} from "../modules/integrations/notion/router";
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
    email: `i513-${label}-${RUN_ID}@example.com`,
    emailVerified: true,
  });
  userIds.push(userId);
  await db.insert(organization).values({
    id,
    name: `I513 ${label}`,
    slug: `i513-${label}-${RUN_ID}`,
    createdAt: new Date(),
  });
  orgIds.push(id);
  const [created] = await db
    .insert(agent)
    .values({ workspaceId: id, name: label, slug: "i513", status: "active" })
    .returning({ id: agent.id });
  return { id, userId, agentId: created!.id };
}

async function addSource(
  ws: { id: string; agentId: string },
  metadata: Record<string, unknown>,
) {
  const [row] = await db
    .insert(dataSource)
    .values({
      workspaceId: ws.id,
      agentId: ws.agentId,
      type: "text",
      name: "page",
      contentHash: generateId(),
      metadata,
    })
    .returning({ id: dataSource.id });
  return row!.id;
}

const TOKEN = {
  accessToken: "secret_fixture_token",
  notionWorkspaceId: "notion-ws-fixture",
  notionWorkspaceName: "Acme Docs",
};

afterAll(async () => {
  setNotionKnowledgeForTest({ enabled: null });
  if (orgIds.length) {
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
  if (userIds.length) await db.delete(user).where(inArray(user.id, userIds));
});

describe("Issue #513: Notion knowledge connector", () => {
  it("stores the token encrypted and reads it back", async () => {
    const ws = await workspace("connect");
    await connectNotion({
      workspaceId: ws.id,
      userId: ws.userId,
      token: TOKEN,
    });

    const [row] = await db
      .select()
      .from(workspaceSecret)
      .where(
        and(
          eq(workspaceSecret.workspaceId, ws.id),
          eq(workspaceSecret.name, NOTION_ACCESS_TOKEN_SECRET),
        ),
      );
    expect(row?.encryptedValue).toBeDefined();
    expect(row?.encryptedValue).not.toContain(TOKEN.accessToken);
    expect(await readNotionAccessToken(ws.id)).toBe(TOKEN.accessToken);

    // Connecting again replaces the token.
    await connectNotion({
      workspaceId: ws.id,
      userId: ws.userId,
      token: { ...TOKEN, accessToken: "secret_second_token" },
    });
    expect(await readNotionAccessToken(ws.id)).toBe("secret_second_token");
    const audits = await db
      .select()
      .from(auditEvent)
      .where(
        and(
          eq(auditEvent.workspaceId, ws.id),
          eq(auditEvent.action, "integration.notion_connected"),
        ),
      );
    expect(audits).toHaveLength(2);
  });

  it("disconnect removes the token and only Notion sources", async () => {
    const ws = await workspace("disconnect");
    const other = await workspace("other");
    await connectNotion({
      workspaceId: ws.id,
      userId: ws.userId,
      token: TOKEN,
    });
    await connectNotion({
      workspaceId: other.id,
      userId: other.userId,
      token: TOKEN,
    });
    const notionSource = await addSource(ws, {
      integration: "notion",
      externalId: "page-1",
    });
    const pastedSource = await addSource(ws, { inline: true });
    const otherNotionSource = await addSource(other, { integration: "notion" });

    await expect(
      disconnectNotion({ workspaceId: ws.id, userId: ws.userId }),
    ).resolves.toEqual({ sources: 1 });

    expect(await readNotionAccessToken(ws.id)).toBeNull();
    const left = await db
      .select({ id: dataSource.id })
      .from(dataSource)
      .where(
        inArray(dataSource.id, [notionSource, pastedSource, otherNotionSource]),
      );
    expect(left.map((r) => r.id).sort()).toEqual(
      [pastedSource, otherNotionSource].sort(),
    );
    expect(await readNotionAccessToken(other.id)).toBe(TOKEN.accessToken);

    // Nothing left: a second disconnect finds nothing.
    await expect(
      disconnectNotion({ workspaceId: ws.id, userId: ws.userId }),
    ).resolves.toBeNull();
  });

  it("answers 404 on every route while the flag is off", async () => {
    const app = new Hono<{ Variables: { locale: string } }>()
      .route("/organizations/:id/integrations/notion", notionRouter)
      .route("/integrations/notion", notionCallbackRouter)
      .onError(onError);
    const paths = [
      "/organizations/ws_1/integrations/notion/pages",
      "/integrations/notion/callback?code=c&state=s",
    ];
    setNotionKnowledgeForTest({ enabled: false });
    for (const path of paths) {
      const res = await app.request(`http://localhost:3000${path}`);
      expect(res.status).toBe(404);
    }
    setNotionKnowledgeForTest({ enabled: true });
    for (const path of paths) {
      const res = await app.request(`http://localhost:3000${path}`);
      // On: the route exists and asks for a session.
      expect(res.status).not.toBe(404);
    }
  });
});
