import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as z from "zod";

/**
 * drizzle's migrator applies a migration only when its journal `when` is
 * newer than the newest one the database has applied, so an entry merged
 * with an older `when` (two PRs generated in parallel) is skipped silently
 * on every existing database; a fresh CI database still applies it. A
 * migration that lost the merge race is regenerated on top of main, never
 * renamed or renumbered by hand.
 */

const MIGRATIONS = new URL("../../../db/migrations/", import.meta.url);

const journalSchema = z.object({
  entries: z.array(
    z.object({
      idx: z.number().int(),
      when: z.number().int(),
      tag: z.string(),
    }),
  ),
});
const snapshotSchema = z.object({ id: z.string(), prevId: z.string() });

const { entries } = journalSchema.parse(
  JSON.parse(readFileSync(new URL("meta/_journal.json", MIGRATIONS), "utf8")),
);

function number(idx: number): string {
  return String(idx).padStart(4, "0");
}

describe("migration journal", () => {
  it("numbers migrations from 0000 with no gap", () => {
    expect(entries.map((e) => e.idx)).toEqual(entries.map((_, i) => i));
    expect(
      entries.filter((e) => !e.tag.startsWith(`${number(e.idx)}_`)),
    ).toEqual([]);
  });

  it("gives every migration a later `when` than the one before it", () => {
    const outOfOrder = entries.flatMap((entry, i) => {
      const previous = entries[i - 1];
      return previous && entry.when <= previous.when
        ? [`${entry.tag} is not newer than ${previous.tag}`]
        : [];
    });
    expect(outOfOrder).toEqual([]);
  });

  it("has one SQL file per entry, and snapshots that chain in order", () => {
    const sqlFiles = readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    expect(sqlFiles).toEqual(entries.map((e) => `${e.tag}.sql`));

    let prevId = "00000000-0000-0000-0000-000000000000";
    const broken: string[] = [];
    for (const entry of entries) {
      const name = `meta/${number(entry.idx)}_snapshot.json`;
      const snapshot = snapshotSchema.parse(
        JSON.parse(readFileSync(new URL(name, MIGRATIONS), "utf8")),
      );
      if (snapshot.prevId !== prevId) broken.push(name);
      prevId = snapshot.id;
    }
    expect(broken).toEqual([]);
  });
});
