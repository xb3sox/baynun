import { describe, expect, it } from "vitest";

import { apiKeyScopeOptions } from "./api-key-scopes";

/** Issue #771: no Zapier-only scope to pick while the app is off. */
describe("apiKeyScopeOptions", () => {
  it("leaves out webhooks:manage while ZAPIER_ENABLED is off", () => {
    expect(apiKeyScopeOptions(false)).not.toContain("webhooks:manage");
    expect(apiKeyScopeOptions(false)).toContain("messages:send");
  });

  it("offers it once ZAPIER_ENABLED is on", () => {
    expect(apiKeyScopeOptions(true)).toContain("webhooks:manage");
  });
});
