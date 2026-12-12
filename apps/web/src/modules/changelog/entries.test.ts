import { describe, expect, it } from "vitest";

import { getChangelogEntries, getLatestChangelogAt } from "./entries";

describe("getLatestChangelogAt", () => {
  it("is the newest entry date in the given language", () => {
    const newest = getChangelogEntries("en")[0]?.publishedAt.toISOString();
    expect(newest).toBeDefined();
    expect(getLatestChangelogAt("en")).toBe(newest);
  });

  it("is null for a language without entries", () => {
    expect(getLatestChangelogAt("fr")).toBeNull();
  });
});
