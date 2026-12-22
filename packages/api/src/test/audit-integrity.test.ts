import { createHash } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";

import { eq, sql } from "@workspace/db";
import { auditEvent, organization, user } from "@workspace/db/schema";
import { db } from "@workspace/db/server";
import { generateId } from "@workspace/shared/utils";
import { getDeleteUrl, getSignedUrl } from "@workspace/storage/server";

import {
  computeAuditEntryHash,
  purgeWorkspaceAuditEvents,
  recordAuditEvent,
  verifyAuditExport,
  verifyWorkspaceAuditChain,
} from "../modules/audit/service";

import type { AuditExport } from "../modules/audit/service";

/**
 * #48: keyed (HMAC) audit chain, append-only trigger, retention-safe export.
 * Audit rows are append-only and outlive their workspace, so this suite
 * leaves its own rows behind except where the purge test removes them.
 */

const RUN_ID = crypto.randomUUID().slice(0, 8);
const orgIds: string[] = [];
const userIds: string[] = [];

async function createWorkspace(label: string): Promise<string> {
  const id = generateId();
  await db.insert(organization).values({
    id,
    name: `Audit ${label} ${RUN_ID}`,
    slug: `audit-${label}-${RUN_ID}`,
    createdAt: new Date(),
  });
  orgIds.push(id);
  return id;
}

async function seedChain(workspaceId: string, count: number) {
  for (let i = 1; i <= count; i += 1) {
    await recordAuditEvent({
      workspaceId,
      actorType: "system",
      action: `test.event_${i}`,
      resourceType: "test",
      resourceId: `res_${i}`,
      diff: { n: i, nested: { b: true, a: [1, "x", null] } },
    });
  }
}

/** The trigger's error, wherever the driver puts it (message or cause). */
const appendOnlyError = (query: Promise<unknown>) =>
  query.then(
    () => "no error",
    (error: unknown) => {
      for (
        let e: unknown = error;
        e && typeof e === "object";
        e = (e as { cause?: unknown }).cause
      ) {
        const { message, code } = e as { message?: string; code?: string };
        if (message?.includes("append-only")) return `${code}: append-only`;
      }
      return String(error);
    },
  );

const noUpload = async () => {};

function deferred() {
  const box: { resolve?: () => void } = {};
  const promise = new Promise<void>((done) => {
    box.resolve = done;
  });
  return { promise, resolve: () => box.resolve?.() };
}

const REFUSED = "23001: append-only"; // restrict_violation

afterAll(async () => {
  for (const id of orgIds) {
    await db.delete(organization).where(eq(organization.id, id));
  }
  for (const id of userIds) {
    await db.delete(user).where(eq(user.id, id));
  }
});

describe("keyed hash chain", () => {
  it("rejects a row forged with the old unkeyed SHA-256 (no server key)", async () => {
    const workspaceId = await createWorkspace("forge");
    await seedChain(workspaceId, 2);

    const [head] = await db
      .select()
      .from(auditEvent)
      .where(eq(auditEvent.workspaceId, workspaceId))
      .orderBy(sql`${auditEvent.sequenceNumber} desc`)
      .limit(1);
    expect(head?.sequenceNumber).toBe(2);
    if (!head) return;

    // An attacker with INSERT access appends a perfectly chained row, hashed
    // the way the chain used to be hashed (public algorithm, no key).
    const forged = {
      id: generateId(),
      workspaceId,
      sequenceNumber: 3,
      prevHash: head.entryHash,
      actorType: "system" as const,
      actorId: null,
      action: "billing.refund_issued",
      resourceType: "payment",
      resourceId: "pay_forged",
      ipAddress: null,
      userAgent: null,
      diff: null,
      createdAt: new Date(),
    };
    const unkeyed = createHash("sha256")
      .update(
        `baynun-audit-v1:${JSON.stringify({
          ...forged,
          createdAt: forged.createdAt.toISOString(),
        })}`,
      )
      .digest("hex");
    expect(computeAuditEntryHash(forged)).not.toBe(unkeyed);

    await db.insert(auditEvent).values({ ...forged, entryHash: unkeyed });

    const result = await verifyWorkspaceAuditChain(workspaceId);
    expect(result.valid).toBe(false);
    expect(result.firstFailure).toEqual({
      eventId: forged.id,
      sequenceNumber: 3,
      reason: "entry_hash_mismatch",
    });
  });
});

describe("append-only trigger", () => {
  it("rejects UPDATE and DELETE, and the chain still verifies", async () => {
    const workspaceId = await createWorkspace("trigger");
    await seedChain(workspaceId, 3);
    const where = eq(auditEvent.workspaceId, workspaceId);

    expect(
      await appendOnlyError(
        db.update(auditEvent).set({ action: "tampered" }).where(where),
      ),
    ).toBe(REFUSED);
    expect(await appendOnlyError(db.delete(auditEvent).where(where))).toBe(
      REFUSED,
    );
    // The purge flag never opens UPDATE, nor DELETE while the workspace lives.
    const withPurgeFlag = (
      fn: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => unknown,
    ) =>
      appendOnlyError(
        db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT set_config('baynun.audit_purge', 'on', true)`,
          );
          await fn(tx);
        }),
      );
    expect(
      await withPurgeFlag((tx) =>
        tx.update(auditEvent).set({ action: "tampered" }).where(where),
      ),
    ).toBe(REFUSED);
    expect(
      await withPurgeFlag((tx) => tx.delete(auditEvent).where(where)),
    ).toBe(REFUSED);

    const result = await verifyWorkspaceAuditChain(workspaceId);
    expect(result.valid).toBe(true);
    expect(result.totalEvents).toBe(3);
  });

  it("keeps audit rows when the workspace and the acting user are deleted", async () => {
    const workspaceId = await createWorkspace("cascade");
    const actorId = generateId();
    await db.insert(user).values({
      id: actorId,
      name: "Audit actor",
      email: `audit-actor-${RUN_ID}@example.test`,
    });
    userIds.push(actorId);
    await recordAuditEvent({
      workspaceId,
      actorType: "user",
      actorId,
      action: "agent.created",
      resourceType: "agent",
      resourceId: "agt_1",
    });

    await db.delete(user).where(eq(user.id, actorId));
    await db.delete(organization).where(eq(organization.id, workspaceId));

    const rows = await db
      .select()
      .from(auditEvent)
      .where(eq(auditEvent.workspaceId, workspaceId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.actorId).toBe(actorId);
    expect((await verifyWorkspaceAuditChain(workspaceId)).valid).toBe(true);
  });
});

describe("retention purge", () => {
  it("refuses while the workspace exists", async () => {
    const workspaceId = await createWorkspace("live");
    await seedChain(workspaceId, 1);
    await expect(
      purgeWorkspaceAuditEvents(workspaceId, noUpload),
    ).rejects.toMatchObject({ code: "audit.purge_workspace_exists" });
    expect((await verifyWorkspaceAuditChain(workspaceId)).totalEvents).toBe(1);
  });

  it("exports an append that races the workspace delete instead of orphaning it", async () => {
    const workspaceId = await createWorkspace("race");
    await seedChain(workspaceId, 1);

    const gate = deferred();
    const appended = deferred();
    let writerPid = 0;
    const writer = db.transaction(async (tx) => {
      await recordAuditEvent(
        {
          workspaceId,
          actorType: "system",
          action: "test.late_event",
          resourceType: "test",
          resourceId: "late",
        },
        tx,
      );
      const [row] = await tx.execute<{ pid: number }>(
        sql`SELECT pg_backend_pid() AS pid`,
      );
      writerPid = row?.pid ?? 0;
      appended.resolve();
      await gate.promise;
    });
    let deleting: Promise<unknown> = Promise.resolve();
    try {
      // A writer failure surfaces here instead of hanging the test.
      await Promise.race([appended.promise, writer]);

      // The delete is blocked by the open append until it commits.
      // execute() starts it now (a query builder is lazy until awaited).
      deleting = db
        .delete(organization)
        .where(eq(organization.id, workspaceId))
        .execute();
      let blocked = 0;
      for (let i = 0; i < 50 && blocked === 0; i += 1) {
        const [row] = await db.execute<{ n: number }>(
          sql`SELECT COUNT(*)::int AS n FROM pg_stat_activity
              WHERE ${writerPid}::int = ANY(pg_blocking_pids(pid))`,
        );
        blocked = row?.n ?? 0;
        if (blocked === 0) await new Promise((r) => setTimeout(r, 100));
      }
      expect(blocked).toBe(1);
    } finally {
      gate.resolve();
      await writer;
      await deleting;
    }

    // After the delete, no new event can start an orphan chain.
    await expect(
      recordAuditEvent({
        workspaceId,
        actorType: "system",
        action: "test.too_late",
        resourceType: "test",
        resourceId: "late",
      }),
    ).rejects.toMatchObject({ code: "audit.workspace_not_found" });

    const result = await purgeWorkspaceAuditEvents(workspaceId, noUpload);
    expect(result.eventCount).toBe(2);
  });

  it("keeps the rows when the export upload fails", async () => {
    const workspaceId = await createWorkspace("upload-fail");
    await seedChain(workspaceId, 2);
    await db.delete(organization).where(eq(organization.id, workspaceId));

    await expect(
      purgeWorkspaceAuditEvents(workspaceId, async () => {
        throw new Error("storage down");
      }),
    ).rejects.toThrow("storage down");
    expect((await verifyWorkspaceAuditChain(workspaceId)).totalEvents).toBe(2);
  });

  it("exports then deletes, and the export verifies after the rows are gone", async () => {
    const workspaceId = await createWorkspace("purge");
    await seedChain(workspaceId, 3);
    // A "__proto__" diff key must survive the export round trip.
    await recordAuditEvent({
      workspaceId,
      actorType: "system",
      action: "test.proto_key",
      resourceType: "test",
      resourceId: "res_4",
      diff: JSON.parse('{"__proto__":{"admin":true},"a":1}') as Record<
        string,
        unknown
      >,
    });
    await db.delete(organization).where(eq(organization.id, workspaceId));

    const uploads: { path: string; body: string }[] = [];
    const result = await purgeWorkspaceAuditEvents(
      workspaceId,
      async (path, body) => {
        uploads.push({ path, body });
      },
    );

    expect(result.eventCount).toBe(4);
    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.path).toBe(result.exportPath);
    expect(result.exportPath).toMatch(
      new RegExp(`^audit-exports/${workspaceId}/[\\w-]+\\.json$`),
    );
    expect((await verifyWorkspaceAuditChain(workspaceId)).totalEvents).toBe(0);

    // Verify from the stored bytes, as an auditor would.
    const file = JSON.parse(uploads[0]?.body ?? "") as AuditExport;
    expect(verifyAuditExport(file)).toEqual({
      valid: true,
      reason: null,
      firstFailure: null,
    });

    // Tampering with an exported row is detected.
    const edited = structuredClone(file);
    edited.events[1]!.action = "tampered";
    expect(verifyAuditExport(edited)).toMatchObject({
      valid: false,
      reason: "entry_hash_mismatch",
    });
    // A corrupted file is reported, not thrown.
    const badDate = structuredClone(file);
    badDate.events[0]!.createdAt = "not a date";
    expect(verifyAuditExport(badDate).reason).toBe("malformed");
    expect(verifyAuditExport({} as AuditExport).reason).toBe("malformed");
    const dropped = structuredClone(file);
    delete (dropped.events[0] as { actorId?: unknown }).actorId;
    expect(verifyAuditExport(dropped).reason).toBe("malformed");
    // A number that parses to Infinity (canonicalized to null) is rejected.
    const overflow = JSON.parse(
      uploads[0]!.body.replace('"n":1,', '"n":1e999,'),
    );
    expect(verifyAuditExport(overflow).reason).toBe("malformed");
    const deep = JSON.parse(
      uploads[0]!.body.replace(
        '"n":1,',
        `"n":${"[".repeat(20_000)}${"]".repeat(20_000)},`,
      ),
    );
    expect(verifyAuditExport(deep).reason).toBe("malformed");
    const deepObject = JSON.parse(
      uploads[0]!.body.replace(
        '"n":1,',
        `"n":${'{"a":'.repeat(20_000)}1${"}".repeat(20_000)},`,
      ),
    );
    expect(verifyAuditExport(deepObject).reason).toBe("malformed");

    // Values the MAC would coerce to the same date are rejected too.
    for (const createdAt of [
      [file.events[0]!.createdAt],
      // The same instant written without milliseconds.
      String(file.events[0]!.createdAt).replace(/\.\d{3}Z$/, "Z"),
    ]) {
      const coerced = structuredClone(file) as unknown as {
        events: { createdAt: unknown }[];
      };
      coerced.events[0]!.createdAt = createdAt;
      expect(verifyAuditExport(coerced).reason).toBe("malformed");
    }

    const moved = structuredClone(file);
    moved.events[0]!.workspaceId = "another_workspace";
    expect(verifyAuditExport(moved).valid).toBe(false);

    // Cutting the tail is detected (the manifest MAC pins count and head).
    const truncated = structuredClone(file);
    truncated.events.pop();
    expect(verifyAuditExport(truncated).valid).toBe(false);
    truncated.eventCount = 3;
    truncated.headSequenceNumber = 3;
    truncated.headHash = truncated.events[2]!.entryHash;
    expect(verifyAuditExport(truncated)).toMatchObject({
      valid: false,
      reason: "manifest_mismatch",
    });
  });

  it("stores the export in object storage before deleting (real S3 upload)", async () => {
    const workspaceId = await createWorkspace("purge-s3");
    await seedChain(workspaceId, 2);
    await db.delete(organization).where(eq(organization.id, workspaceId));

    const result = await purgeWorkspaceAuditEvents(workspaceId);
    expect(result.eventCount).toBe(2);
    const path = result.exportPath ?? "";
    try {
      const { url } = await getSignedUrl({ path });
      const stored = await fetch(url);
      expect(stored.ok).toBe(true);
      const file = (await stored.json()) as AuditExport;
      expect(file.eventCount).toBe(2);
      expect(verifyAuditExport(file).valid).toBe(true);
    } finally {
      const { url } = await getDeleteUrl({ path });
      await fetch(url, { method: "DELETE" });
    }
  });
});

describe("canonical form", () => {
  it("keeps a __proto__ key in the hashed diff", () => {
    const entry = {
      id: "evt_1",
      workspaceId: "ws_1",
      sequenceNumber: 1,
      prevHash: "0".repeat(64),
      actorType: "system" as const,
      action: "test",
      resourceType: "test",
      resourceId: "r",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    };
    const withProto = JSON.parse(
      '{"__proto__":{"admin":true},"a":1}',
    ) as Record<string, unknown>;
    const without = { a: 1 };
    expect(computeAuditEntryHash({ ...entry, diff: withProto })).not.toBe(
      computeAuditEntryHash({ ...entry, diff: without }),
    );
  });
});
