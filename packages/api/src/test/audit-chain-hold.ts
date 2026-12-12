import { expect } from "vitest";

import { sql } from "@workspace/db";
import { db } from "@workspace/db/server";

export interface AuditChainHold {
  /** Lets the held transactions go on. Safe to call more than once. */
  release: () => void;
  /** Settles once the holding transaction ended. */
  done: Promise<void>;
  /** Waits until `count` backends wait on the hold, directly or not. */
  waitFor: (count: number) => Promise<void>;
  /** How many backends wait on the hold now, directly or not. */
  waiting: () => Promise<number>;
}

/**
 * Holds the audit chains of `workspaceIds` in a transaction of its own, so
 * a concurrent takeover stops at its first audit event: two that take their
 * locks in opposite orders both get that far, then wait on each other once
 * the hold is released (#686, #692). Other test files share the database,
 * so `waitFor` counts only backends blocked by the hold, or behind one.
 */
export async function holdAuditChains(
  workspaceIds: string[],
): Promise<AuditChainHold> {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let locked!: (pid: number) => void;
  const atLock = new Promise<number>((resolve) => {
    locked = resolve;
  });
  const done = db.transaction(async (tx) => {
    const [self] = await tx.execute<{ pid: number }>(
      sql`select pg_backend_pid() as pid`,
    );
    for (const id of workspaceIds) {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`audit_chain:${id}`}, 0))`,
      );
    }
    locked(self?.pid ?? 0);
    await held;
  });
  const holderPid = await atLock;
  const waiting = async () => {
    const [row] = await db.execute<{ n: number }>(
      sql`with direct as (select pid from pg_stat_activity where ${holderPid}::int = any(pg_blocking_pids(pid)))
        select count(*)::int as n from pg_stat_activity
        where pg_blocking_pids(pid) && (array[${holderPid}::int] || array(select pid from direct))`,
    );
    return row?.n ?? 0;
  };
  const waitFor = async (count: number) => {
    for (let i = 0; i < 200 && (await waiting()) < count; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(await waiting()).toBeGreaterThanOrEqual(count);
  };
  return { release, done, waitFor, waiting };
}
