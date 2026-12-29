import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as z from "zod";

const migrations = new URL("../../migrations/", import.meta.url);

const { entries } = z
  .object({
    entries: z.array(
      z.object({ idx: z.number(), when: z.number(), tag: z.string() }),
    ),
  })
  .parse(
    JSON.parse(readFileSync(new URL("meta/_journal.json", migrations), "utf8")),
  );

const numbered = (index: number) => String(index).padStart(4, "0");

/**
 * `drizzle-kit migrate` runs an entry only when its `when` is newer than the
 * last applied one, and skips it silently otherwise. Two branches that each
 * add a migration break this when the one generated first merges last:
 * regenerate it (never edit an entry that was applied).
 */
describe("migration journal", () => {
  it("lists each migration with a later time than the one before", () => {
    const skipped = entries
      .filter((entry, i) => i > 0 && entry.when <= entries[i - 1]!.when)
      .map((entry) => entry.tag);
    expect(skipped).toEqual([]);
  });

  it("numbers every entry like its file", () => {
    expect(entries.map((entry) => entry.idx)).toEqual(entries.map((_, i) => i));
    expect(entries.map((entry) => entry.tag.slice(0, 5))).toEqual(
      entries.map((_, i) => `${numbered(i)}_`),
    );
    const files = readdirSync(migrations).filter((name) =>
      name.endsWith(".sql"),
    );
    expect(files.sort()).toEqual(entries.map((entry) => `${entry.tag}.sql`));
  });

  it("has a snapshot for the latest migration", () => {
    expect(readdirSync(new URL("meta/", migrations))).toContain(
      `${numbered(entries.length - 1)}_snapshot.json`,
    );
  });
});
