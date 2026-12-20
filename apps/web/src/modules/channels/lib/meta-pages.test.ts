import { describe, expect, it } from "vitest";

import {
  initiallyTicked,
  metaPageLinks,
  metaSignInOutcomeOf,
  needsReconnect,
  withoutMetaOutcome,
} from "./meta-pages";
import { channelsErrorKey } from "./state";

describe("meta pages helpers", () => {
  it("reads the sign-in outcome the callback put in the URL", () => {
    expect(
      metaSignInOutcomeOf(new URLSearchParams("meta=select&selection=abc_12")),
    ).toEqual({ status: "select", selectionId: "abc_12" });
    expect(metaSignInOutcomeOf(new URLSearchParams("meta=denied"))).toEqual({
      status: "denied",
    });
    expect(metaSignInOutcomeOf(new URLSearchParams("meta=none"))).toEqual({
      status: "none",
    });
    // No selection, or one that is not an id: nothing to show.
    expect(metaSignInOutcomeOf(new URLSearchParams("meta=select"))).toBeNull();
    expect(
      metaSignInOutcomeOf(new URLSearchParams("meta=select&selection=../x")),
    ).toBeNull();
    expect(metaSignInOutcomeOf(new URLSearchParams("meta=pwned"))).toBeNull();
    expect(metaSignInOutcomeOf(new URLSearchParams("connect=1"))).toBeNull();
  });

  it("drops only the outcome params from the query", () => {
    expect(withoutMetaOutcome("connect=abc&meta=select&selection=s1")).toBe(
      "connect=abc",
    );
  });

  it("ticks only the Pages connected here, so a disconnect sticks", () => {
    expect(
      initiallyTicked([
        { pageId: "1", connected: true },
        { pageId: "2", connected: false },
      ]),
    ).toEqual(["1"]);
  });

  it("asks for a reconnect only when Meta refused the Page's access", () => {
    expect(
      needsReconnect({ status: "disabled", disabledReason: "token_revoked" }),
    ).toBe(true);
    expect(needsReconnect({ status: "connected", disabledReason: null })).toBe(
      false,
    );
    expect(needsReconnect({ status: "disabled", disabledReason: null })).toBe(
      false,
    );
  });

  it("links real Pages to Facebook and Instagram, never test Pages", () => {
    expect(
      metaPageLinks({
        pageId: "104830228123456",
        instagramUsername: "baynun.cafe",
        sandbox: false,
      }),
    ).toEqual({
      facebook: "https://www.facebook.com/104830228123456",
      instagram: "https://www.instagram.com/baynun.cafe/",
    });
    expect(
      metaPageLinks({ pageId: "9", instagramUsername: "x", sandbox: true }),
    ).toEqual({ facebook: null, instagram: null });
  });

  it("maps the Meta API errors to channel error keys", () => {
    expect(channelsErrorKey({ status: 503, code: "meta.not_configured" })).toBe(
      "metaNotConfigured",
    );
    expect(channelsErrorKey({ status: 400, code: "meta.invalid_state" })).toBe(
      "metaInvalidState",
    );
  });
});
