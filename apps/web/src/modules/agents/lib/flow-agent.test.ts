import { describe, expect, it } from "vitest";

import { isUpToDate } from "./flow-agent";

const latestVersion = { id: "v2", versionNumber: 2, systemPrompt: "" };

describe("isUpToDate", () => {
  it("is true only when customers get the newest version", () => {
    expect(isUpToDate({ latestVersion, publishedVersionNumber: 2 })).toBe(true);
    expect(isUpToDate({ latestVersion, publishedVersionNumber: 1 })).toBe(
      false,
    );
  });

  it("is false before the first release, and when it is not known", () => {
    expect(isUpToDate({ latestVersion, publishedVersionNumber: null })).toBe(
      false,
    );
    expect(isUpToDate({ latestVersion })).toBe(false);
    expect(
      isUpToDate({ latestVersion: null, publishedVersionNumber: null }),
    ).toBe(false);
  });
});
