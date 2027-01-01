import { describe, expect, it } from "vitest";

import { InvitationStatus } from "@workspace/auth";

import { invitationState } from "./invitation-state";

const NOW = Date.UTC(2026, 11, 30, 12);
const later = new Date(NOW + 1000);
const earlier = new Date(NOW - 1000);

describe("where an invitation stands", () => {
  it("is pending until its date", () => {
    expect(
      invitationState(
        { status: InvitationStatus.PENDING, expiresAt: later },
        NOW,
      ),
    ).toBe("pending");
  });

  it("is expired from its date on", () => {
    for (const expiresAt of [earlier, new Date(NOW)]) {
      expect(
        invitationState({ status: InvitationStatus.PENDING, expiresAt }, NOW),
      ).toBe("expired");
    }
  });

  it("keeps its answer whatever the date", () => {
    for (const status of [
      InvitationStatus.ACCEPTED,
      InvitationStatus.CANCELED,
      InvitationStatus.REJECTED,
    ]) {
      expect(invitationState({ status, expiresAt: earlier }, NOW)).toBe(status);
    }
  });
});
