import { describe, expect, it } from "vitest";

import {
  channelStatus,
  connectionState,
  helpdeskState,
  signedInState,
  voiceItemState,
} from "./channel-status";

describe("channelStatus", () => {
  it("says the worst thing among what is connected", () => {
    expect(channelStatus(["connected", "attention", "waiting"], true)).toBe(
      "attention",
    );
    expect(channelStatus(["connected", "waiting"], true)).toBe("waiting");
    expect(channelStatus(["paused", "connected"], true)).toBe("connected");
    expect(channelStatus(["paused"], true)).toBe("paused");
  });

  it("offers to connect only where that can work", () => {
    expect(channelStatus([], true)).toBe("connect");
    expect(channelStatus([], false)).toBe("unavailable");
    // Something connected never moves to "not available".
    expect(channelStatus(["connected"], false)).toBe("connected");
  });
});

describe("item states", () => {
  it("reads a connection's status", () => {
    expect(connectionState("connected")).toBe("connected");
    expect(connectionState("pending")).toBe("waiting");
    expect(connectionState("disabled")).toBe("paused");
  });

  it("asks for attention when access was revoked", () => {
    expect(
      signedInState({ status: "disabled", disabledReason: "token_revoked" }),
    ).toBe("attention");
    expect(signedInState({ status: "disabled", disabledReason: null })).toBe(
      "paused",
    );
  });

  it("reads a phone number's claim", () => {
    const now = Date.parse("2026-12-31T12:00:00Z");
    const claim = { status: "pending", verifiedAt: null };
    expect(
      voiceItemState(
        { ...claim, verificationExpiresAt: "2026-12-31T12:05:00Z" },
        now,
      ),
    ).toBe("waiting");
    expect(
      voiceItemState(
        { ...claim, verificationExpiresAt: "2026-12-31T11:55:00Z" },
        now,
      ),
    ).toBe("attention");
    expect(
      voiceItemState(
        {
          status: "connected",
          verifiedAt: "2026-12-01T00:00:00Z",
          verificationExpiresAt: null,
        },
        now,
      ),
    ).toBe("connected");
  });

  it("flags a helpdesk whose saved credentials cannot be read", () => {
    const ready = {
      enabled: true,
      credentialsReadable: true,
      hasWebhookSecret: true,
    };
    expect(helpdeskState(ready)).toBe("connected");
    expect(helpdeskState({ ...ready, credentialsReadable: false })).toBe(
      "attention",
    );
    expect(helpdeskState({ ...ready, enabled: false })).toBe("paused");
    // Nothing comes back from it yet: not green.
    expect(helpdeskState({ ...ready, hasWebhookSecret: false })).toBe(
      "waiting",
    );
  });
});
