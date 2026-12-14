/**
 * Issue #513, slice 3: a re-sync of a connector source runs through the real
 * indexer. The connector read is faked (no request reaches Notion or
 * Google). The new reading's size is what storage counts, the owner's name
 * stays, and a help center article shows the new text.
 */
import { afterAll, describe, expect, it, vi } from "vitest";

import { eq, inArray } from "@workspace/db";
import { agent, dataSource, organization } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import { processSourceIngestion } from "../modules/knowledge/indexer";

const read = vi.hoisted(() => ({
  text: "",
  error: null as Error | null,
}));

vi.mock("../modules/integrations/knowledge-sync", async (original) => ({
  ...(await original<
    typeof import("../modules/integrations/knowledge-sync")
  >()),
  readConnectorSource: async () => {
    if (read.error) throw read.error;
    return { buffer: Buffer.from(read.text, "utf8"), name: "Remote title" };
  },
}));

const orgIds: string[] = [];

async function connectorSource(articleBody: string | null) {
  const id = generateId();
  await db.insert(organization).values({
    id,
    name: "I513 resync",
    slug: `i513-resync-${id.toLowerCase()}`,
    createdAt: new Date(),
  });
  orgIds.push(id);
  const [created] = await db
    .insert(agent)
    .values({ workspaceId: id, name: "Bot", slug: "bot", status: "active" })
    .returning({ id: agent.id });
  const [source] = await db
    .insert(dataSource)
    .values({
      workspaceId: id,
      agentId: created!.id,
      type: "text",
      name: "My renamed page",
      status: "ready",
      contentHash: generateId(),
      articleBody,
      metadata: {
        integration: "notion",
        externalId: "1a2b3c4d-0000-4000-8000-000000000001",
        contentType: "text/markdown",
        sizeBytes: 5,
        inline: true,
      },
    })
    .returning({ id: dataSource.id });
  return { workspaceId: id, sourceId: source!.id };
}

const reload = async (sourceId: string) => {
  const [row] = await db
    .select()
    .from(dataSource)
    .where(eq(dataSource.id, sourceId));
  return row!;
};

afterAll(async () => {
  if (orgIds.length) {
    await db.delete(organization).where(inArray(organization.id, orgIds));
  }
});

describe("Issue #513: re-sync of a connector source", () => {
  it("indexes the new text, counts its size, keeps the name, refreshes the article", async () => {
    const { workspaceId, sourceId } = await connectorSource("Old text");
    read.error = null;
    read.text =
      "# Returns\nItems can be returned within 30 days with the receipt.";
    const outcome = await processSourceIngestion({ workspaceId, sourceId });
    expect(outcome.status).toBe("ready");
    const row = await reload(sourceId);
    expect(row.name).toBe("My renamed page");
    expect(row.metadata?.sizeBytes).toBe(Buffer.byteLength(read.text, "utf8"));
    expect(row.articleBody).toBe(read.text);
    expect(row.totalChunks).toBeGreaterThan(0);
  });

  it("leaves sources without an article body without one", async () => {
    const { workspaceId, sourceId } = await connectorSource(null);
    read.error = null;
    read.text = "Opening hours: 9 to 5, Sunday to Thursday.";
    await processSourceIngestion({ workspaceId, sourceId });
    expect((await reload(sourceId)).articleBody).toBeNull();
  });

  it("fails final (no retry) when the connector is disconnected", async () => {
    const { workspaceId, sourceId } = await connectorSource(null);
    read.error = new Error("Knowledge connector is not connected");
    const outcome = await processSourceIngestion({
      workspaceId,
      sourceId,
      retryOnFailure: true,
    });
    expect(outcome.status).toBe("failed");
    expect(outcome.errorMessage).toBe("Knowledge connector is not connected");
    expect((await reload(sourceId)).status).not.toBe("pending");
  });
});
