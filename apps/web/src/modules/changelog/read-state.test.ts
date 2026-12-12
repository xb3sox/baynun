import { describe, expect, it } from "vitest";

import { changelogSeenKey, hasUnreadChangelog } from "./read-state";

describe("changelogSeenKey", () => {
  it("is scoped to the user", () => {
    expect(changelogSeenKey("u1")).not.toBe(changelogSeenKey("u2"));
    expect(changelogSeenKey("u1")).toContain("u1");
  });
});

describe("hasUnreadChangelog", () => {
  const latest = "2026-12-09T00:00:00.000Z";

  it("is false when there are no entries", () => {
    expect(hasUnreadChangelog(null, null)).toBe(false);
  });

  it("is true when the user never opened the changelog", () => {
    expect(hasUnreadChangelog(latest, null)).toBe(true);
  });

  it("is true when an entry is newer than the last visit", () => {
    expect(hasUnreadChangelog(latest, "2026-12-01T00:00:00.000Z")).toBe(true);
  });

  it("is false once the latest entry was seen", () => {
    expect(hasUnreadChangelog(latest, latest)).toBe(false);
    expect(hasUnreadChangelog(latest, "2026-12-10T00:00:00.000Z")).toBe(false);
  });

  it("treats an unreadable stored value as never seen", () => {
    expect(hasUnreadChangelog(latest, "garbage")).toBe(true);
  });
});
