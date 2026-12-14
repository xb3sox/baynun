import { describe, expect, it } from "vitest";

import { getApiKeyScopeOptions } from "./api-key-scopes";

describe("API key scope options (issue #771)", () => {
  it("hides webhooks:manage while ZAPIER_ENABLED is off", () => {
    const options = getApiKeyScopeOptions(false);
    expect(options).not.toContain("webhooks:manage");
    expect(options).toContain("messages:send");
  });

  it("offers webhooks:manage once the flag is on", () => {
    expect(getApiKeyScopeOptions(true)).toContain("webhooks:manage");
  });
});
