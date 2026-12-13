/**
 * Issue #44: cursor conversation reads page in SQL by a (created_at, id)
 * cursor with a LIMIT (reads without a cursor keep the full history), served
 * by the message(conversation_id, created_at, id) index, and embedding
 * upserts write one UPDATE … FROM (VALUES …).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { and, asc, eq, inArray, sql } from "@workspace/db";
import {
  agent,
  conversation,
  dataSource,
  documentChunk,
  message,
  organization,
} from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";

import {
  CONVERSATION_PAGE_LIMIT,
  getEnrichedConversationMessages,
  VISITOR_VISIBLE_SENDER_TYPES,
} from "../modules/chat/service";
import { createPgVectorStore } from "../modules/knowledge/vector-store";

const RUN_ID = generateId().slice(0, 8).toLowerCase();
const ORG_A = `i44-org-a-${RUN_ID}`;
const ORG_B = `i44-org-b-${RUN_ID}`;
const DIMS = 1536;

async function seedWorkspace(orgId: string) {
  await db.insert(organization).values({
    id: orgId,
    name: `I44 ${orgId}`,
    slug: orgId,
    createdAt: new Date(),
  });
  const [created] = await db
    .insert(agent)
    .values({ workspaceId: orgId, name: "Pager", slug: "pager" })
    .returning();
  return created!.id;
}

function vec(value: number): number[] {
  return Array.from({ length: DIMS }, () => value);
}

let agentA = "";
let agentB = "";

beforeAll(async () => {
  agentA = await seedWorkspace(ORG_A);
  agentB = await seedWorkspace(ORG_B);
});

afterAll(async () => {
  await db.delete(organization).where(inArray(organization.id, [ORG_A, ORG_B]));
});

describe("Issue #44: cursor-paginated conversation reads", () => {
  let conversationId = "";
  let ids: string[] = [];

  beforeAll(async () => {
    const [conv] = await db
      .insert(conversation)
      .values({ workspaceId: ORG_A, agentId: agentA, visitorId: "v-44" })
      .returning();
    conversationId = conv!.id;

    // Two rows share a timestamp: the id breaks the tie, as in the ORDER BY.
    const base = Date.UTC(2026, 0, 1);
    const rows: (typeof message.$inferInsert & { id: string })[] = [
      0, 1, 1, 2, 3,
    ].map((offset, i) => ({
      id: `i44-msg-${RUN_ID}-${i}`,
      conversationId,
      senderType: i % 2 === 0 ? ("visitor" as const) : ("agent" as const),
      content: `message ${i}`,
      createdAt: new Date(base + offset * 1000),
    }));
    // A staff note in the middle stays off visitor reads.
    rows.push({
      id: `i44-msg-${RUN_ID}-note`,
      conversationId,
      senderType: "note",
      content: "internal",
      createdAt: new Date(base + 2500),
    });
    await db.insert(message).values(rows);
    ids = rows.slice(0, 5).map((r) => r.id);
  });

  it("returns messages after the cursor, ties broken by id", async () => {
    const after = await getEnrichedConversationMessages({
      conversationId,
      afterMessageId: ids[1],
    });
    expect(after.map((m) => m.id)).toEqual(ids.slice(2));
  });

  it("pages forward from a cursor and returns the newest rows without one", async () => {
    const latest = await getEnrichedConversationMessages({
      conversationId,
      limit: 2,
    });
    expect(latest.map((m) => m.id)).toEqual(ids.slice(3));

    const first = await getEnrichedConversationMessages({
      conversationId,
      afterMessageId: ids[0],
      limit: 2,
    });
    expect(first.map((m) => m.id)).toEqual(ids.slice(1, 3));

    const next = await getEnrichedConversationMessages({
      conversationId,
      afterMessageId: first.at(-1)!.id,
      limit: 2,
    });
    expect(next.map((m) => m.id)).toEqual(ids.slice(3, 5));
  });

  it("ignores an unknown or foreign cursor and reads from the start", async () => {
    const unknown = await getEnrichedConversationMessages({
      conversationId,
      afterMessageId: "does-not-exist",
    });
    expect(unknown.map((m) => m.id)).toEqual(ids);
  });

  it("includes internal rows only for staff reads", async () => {
    const staff = await getEnrichedConversationMessages({
      conversationId,
      afterMessageId: ids[3],
      includeInternal: true,
    });
    expect(staff.map((m) => m.senderType)).toEqual(["note", "visitor"]);
    const staffFromMiddle = await getEnrichedConversationMessages({
      conversationId,
      afterMessageId: ids[2],
      includeInternal: true,
    });
    expect(staffFromMiddle.map((m) => m.senderType)).toEqual([
      "agent",
      "note",
      "visitor",
    ]);
    const visitorView = await getEnrichedConversationMessages({
      conversationId,
      afterMessageId: ids[2],
    });
    expect(visitorView.map((m) => m.senderType)).toEqual(["agent", "visitor"]);
  });
});

describe("Issue #44: full history without a cursor", () => {
  it("returns every row past the page limit, while a cursor read stays capped", async () => {
    const [conv] = await db
      .insert(conversation)
      .values({ workspaceId: ORG_A, agentId: agentA, visitorId: "v-44-long" })
      .returning();
    const total = CONVERSATION_PAGE_LIMIT + 5;
    const base = Date.UTC(2026, 1, 1);
    const rows = Array.from({ length: total }, (_, i) => ({
      id: `i44-long-${RUN_ID}-${String(i).padStart(4, "0")}`,
      conversationId: conv!.id,
      senderType: "visitor" as const,
      content: `long ${i}`,
      createdAt: new Date(base + i * 1000),
    }));
    await db.insert(message).values(rows);

    const all = await getEnrichedConversationMessages({
      conversationId: conv!.id,
    });
    expect(all.map((m) => m.id)).toEqual(rows.map((r) => r.id));

    const page = await getEnrichedConversationMessages({
      conversationId: conv!.id,
      afterMessageId: rows[0]!.id,
    });
    expect(page).toHaveLength(CONVERSATION_PAGE_LIMIT);
    expect(page[0]!.id).toBe(rows[1]!.id);
  });
});

describe("Issue #44: message(conversation_id, created_at, id) index", () => {
  it("serves a cursor page in order from the index, cursor included", async () => {
    // Fresh statistics, so the plan does not depend on when autovacuum last
    // looked at the shared test table.
    await db.execute(sql`analyze message`);
    const plan = await db.transaction(async (tx) => {
      // Test tables are tiny, so a sequential or bitmap scan can win on cost,
      // and with a one-row estimate `message_conversation_idx` plus a Sort
      // costs about the same as reading this index in order. Turn those off:
      // the only plan left without a disabled node reads the page in order
      // from an index on (conversation_id, created_at, id).
      await tx.execute(sql`set local enable_seqscan = off`);
      await tx.execute(sql`set local enable_bitmapscan = off`);
      await tx.execute(sql`set local enable_sort = off`);
      await tx.execute(sql`set local enable_incremental_sort = off`);
      // The same read as a cursor page of getEnrichedConversationMessages.
      const page = tx
        .select()
        .from(message)
        .where(
          and(
            eq(message.conversationId, "i44-explain"),
            inArray(message.senderType, [...VISITOR_VISIBLE_SENDER_TYPES]),
            sql`(${message.createdAt}, ${message.id}) > (select c.created_at, c.id from message c where c.id = ${"i44-explain-cursor"})`,
          ),
        )
        .orderBy(asc(message.createdAt), asc(message.id))
        .limit(CONVERSATION_PAGE_LIMIT);
      return tx.execute<{ "QUERY PLAN": unknown }>(
        sql`explain (format json) ${page}`,
      );
    });

    const nodes = planNodes(plan[0]?.["QUERY PLAN"]);
    // Every index scan in the plan, so a failure names the index it chose.
    const scans = nodes
      .filter((node) => node["Index Name"] !== undefined)
      .map(
        (node) =>
          `${String(node["Node Type"])} using ${String(node["Index Name"])}`,
      );
    // A bitmap scan loses the index order, so only these serve the page.
    expect(scans).toContainEqual(
      expect.stringMatching(
        /^Index (Only )?Scan using message_conversation_created_id_idx$/,
      ),
    );
    const scan = nodes.find(
      (node) => node["Index Name"] === "message_conversation_created_id_idx",
    );
    expect(String(scan?.["Index Cond"])).toMatch(
      /conversation_id = .*ROW\(created_at, id\) >/,
    );
    const nodeTypes = nodes.map((node) => node["Node Type"]);
    expect(nodeTypes).not.toContain("Sort");
    expect(nodeTypes).not.toContain("Incremental Sort");
  });
});

/** Every node of an `EXPLAIN (FORMAT JSON)` plan, depth first. */
function planNodes(explained: unknown): Record<string, unknown>[] {
  const [root] = explained as [{ Plan: Record<string, unknown> }];
  const nodes: Record<string, unknown>[] = [];
  const visit = (node: Record<string, unknown>) => {
    nodes.push(node);
    const children = (node.Plans ?? []) as Record<string, unknown>[];
    children.forEach(visit);
  };
  visit(root.Plan);
  return nodes;
}

describe("Issue #44: batched embedding upsert", () => {
  const sourceA = `i44-src-a-${RUN_ID}`;
  const sourceB = `i44-src-b-${RUN_ID}`;
  const chunkIds = [0, 1, 2].map((i) => `i44-chunk-${RUN_ID}-${i}`);
  const foreignChunk = `i44-chunk-${RUN_ID}-b`;

  beforeAll(async () => {
    await db.insert(dataSource).values([
      {
        id: sourceA,
        workspaceId: ORG_A,
        agentId: agentA,
        type: "text",
        name: "a.md",
        status: "ready",
        contentHash: sourceA,
      },
      {
        id: sourceB,
        workspaceId: ORG_B,
        agentId: agentB,
        type: "text",
        name: "b.md",
        status: "ready",
        contentHash: sourceB,
      },
    ]);
    await db.insert(documentChunk).values([
      ...chunkIds.map((id, i) => ({
        id,
        sourceId: sourceA,
        workspaceId: ORG_A,
        agentId: agentA,
        chunkIndex: i,
        content: `chunk ${i}`,
        tokenCount: 2,
        embedding: vec(0),
      })),
      {
        id: foreignChunk,
        sourceId: sourceB,
        workspaceId: ORG_B,
        agentId: agentB,
        chunkIndex: 0,
        content: "foreign",
        tokenCount: 1,
        embedding: vec(0),
      },
    ]);
  });

  it("writes every point in one statement, scoped to the workspace", async () => {
    const realTransaction = db.transaction.bind(db);
    const statements = { execute: 0, update: 0 };
    const spy = vi.spyOn(db, "transaction").mockImplementation((fn, config) =>
      realTransaction((tx) => {
        const execute = tx.execute.bind(tx);
        const update = tx.update.bind(tx);
        tx.execute = ((query) => {
          statements.execute += 1;
          return execute(query);
        }) as typeof tx.execute;
        tx.update = ((table) => {
          statements.update += 1;
          return update(table);
        }) as typeof tx.update;
        return fn(tx);
      }, config),
    );

    const store = createPgVectorStore();
    const points = [...chunkIds, foreignChunk].map((chunkId, i) => ({
      id: chunkId,
      vector: vec((i + 1) / 10),
      payload: {
        workspaceId: ORG_A,
        agentId: "ignored",
        sourceId: sourceA,
        chunkId,
        content: "x",
        createdAt: new Date().toISOString(),
      },
    }));
    try {
      await store.upsert(ORG_A, points);
    } finally {
      spy.mockRestore();
    }

    expect(statements).toEqual({ execute: 1, update: 0 });
    const rows = await db
      .select({ id: documentChunk.id, embedding: documentChunk.embedding })
      .from(documentChunk)
      .where(inArray(documentChunk.id, [...chunkIds, foreignChunk]));
    const firstValue = new Map(rows.map((r) => [r.id, r.embedding[0]]));
    expect(chunkIds.map((id) => firstValue.get(id))).toEqual([0.1, 0.2, 0.3]);
    // Another workspace's chunk id in the batch is left untouched.
    expect(firstValue.get(foreignChunk)).toBe(0);
  });
});
