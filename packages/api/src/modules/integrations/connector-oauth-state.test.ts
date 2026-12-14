import { describe, expect, it } from "vitest";

import {
  connectorReturnPathSchema,
  connectorReturnUrl,
  createConnectorState,
  verifyConnectorState,
} from "./connector-oauth-state";

const SECRET = "connector-state-secret-for-tests";

describe("connector OAuth return path", () => {
  it("accepts dashboard paths of this app only", () => {
    expect(
      connectorReturnPathSchema.safeParse(
        "/dashboard/acme/agents/ag_1/knowledge",
      ).success,
    ).toBe(true);
    for (const path of [
      "https://evil.example/dashboard",
      "//evil.example/dashboard",
      "/dashboard//evil.example",
      "/dashboard/../admin",
      "/dashboard/a?next=https://evil.example",
      "/admin",
    ]) {
      expect(connectorReturnPathSchema.safeParse(path).success).toBe(false);
    }
  });

  it("carries the path in the signed state to the redirect", () => {
    const state = verifyConnectorState(
      createConnectorState(
        {
          workspaceId: "ws_1",
          userId: "user_1",
          returnPath: "/dashboard/acme/agents/ag_1/knowledge",
        },
        SECRET,
      ),
      SECRET,
      "notion",
    );
    expect(connectorReturnUrl("https://app.example.com", state, "notion")).toBe(
      "https://app.example.com/dashboard/acme/agents/ag_1/knowledge?notion=connected",
    );
    expect(
      connectorReturnUrl(
        "https://app.example.com",
        { ...state, returnPath: undefined },
        "notion",
      ),
    ).toBe("https://app.example.com/dashboard?notion=connected");
  });
});
