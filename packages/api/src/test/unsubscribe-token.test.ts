import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  createUnsubscribeToken,
  LEGACY_UNSUBSCRIBE_KEY_ACCEPTED_UNTIL,
  verifyUnsubscribeToken,
} from "../modules/escalation/webhook";

const CONV_ID = "conv_unsubscribe_token_test";
const LEGACY_KEY = "legacy-webhook-secret";
const legacyToken = createHmac("sha256", LEGACY_KEY)
  .update(`unsub:${CONV_ID}`)
  .digest("hex");
const beforeCutoff = new Date(
  LEGACY_UNSUBSCRIBE_KEY_ACCEPTED_UNTIL.getTime() - 1,
);

describe("unsubscribe tokens (#47)", () => {
  it("accepts tokens signed with the derived key", () => {
    expect(
      verifyUnsubscribeToken(CONV_ID, createUnsubscribeToken(CONV_ID)),
    ).toBe(true);
  });

  it("never signs with the legacy key", () => {
    expect(createUnsubscribeToken(CONV_ID)).not.toBe(legacyToken);
  });

  it("accepts pre-#47 links until the legacy cutoff", () => {
    expect(
      verifyUnsubscribeToken(CONV_ID, legacyToken, {
        legacyKey: LEGACY_KEY,
        now: beforeCutoff,
      }),
    ).toBe(true);
  });

  it("rejects pre-#47 links from the cutoff on", () => {
    expect(
      verifyUnsubscribeToken(CONV_ID, legacyToken, {
        legacyKey: LEGACY_KEY,
        now: LEGACY_UNSUBSCRIBE_KEY_ACCEPTED_UNTIL,
      }),
    ).toBe(false);
  });

  it("rejects legacy-format tokens when no legacy key is given", () => {
    expect(verifyUnsubscribeToken(CONV_ID, legacyToken)).toBe(false);
  });

  it("rejects tokens for another conversation", () => {
    expect(
      verifyUnsubscribeToken("conv_other", legacyToken, {
        legacyKey: LEGACY_KEY,
        now: beforeCutoff,
      }),
    ).toBe(false);
  });
});
