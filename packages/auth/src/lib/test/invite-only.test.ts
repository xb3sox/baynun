import { describe, expect, it } from "vitest";

import { resolveInviteOnly } from "../invite-only";

describe("resolveInviteOnly (issue #1030)", () => {
  it.each([
    [undefined, "production", true],
    [undefined, "development", false],
    [undefined, "test", false],
    ["true", "development", true],
    ["false", "production", false],
    // Anything unexpected stays closed.
    ["off", "production", true],
  ])("%s in %s is %s", (value, nodeEnv, expected) => {
    expect(resolveInviteOnly(value, nodeEnv)).toBe(expected);
  });
});
