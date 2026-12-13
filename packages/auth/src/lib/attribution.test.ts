import { describe, expect, it } from "vitest";

import {
  decodeFirstTouch,
  encodeFirstTouch,
  readFirstTouch,
  readSignupAnswer,
} from "./attribution";

describe("readFirstTouch (issue #564)", () => {
  it("reads the partner code and UTM source and campaign", () => {
    const params = new URLSearchParams(
      "ref=Agency-1&utm_source=Instagram&utm_campaign=ramadan_48h&utm_medium=x",
    );
    expect(readFirstTouch(params)).toEqual({
      partnerCode: "agency-1",
      utmSource: "instagram",
      utmCampaign: "ramadan_48h",
    });
  });

  it("returns null without attribution parameters", () => {
    expect(readFirstTouch(new URLSearchParams("q=1"))).toBeNull();
  });

  it("drops values that are not plain labels", () => {
    const params = new URLSearchParams({
      ref: "a b<script>",
      utm_source: "x".repeat(101),
      utm_campaign: "launch",
    });
    expect(readFirstTouch(params)).toEqual({ utmCampaign: "launch" });
  });
});

describe("decodeFirstTouch", () => {
  it("round-trips an encoded value", () => {
    const touch = { partnerCode: "p1", utmSource: "x" };
    expect(decodeFirstTouch(encodeFirstTouch(touch))).toEqual(touch);
  });

  it("ignores missing, malformed and empty values", () => {
    expect(decodeFirstTouch(undefined)).toBeNull();
    expect(decodeFirstTouch("not-json")).toBeNull();
    expect(decodeFirstTouch("{}")).toBeNull();
    expect(decodeFirstTouch('{"utmSource":"a b"}')).toBeNull();
  });
});

describe("readSignupAnswer", () => {
  it("keeps a known answer", () => {
    expect(readSignupAnswer({ heardFrom: "salla_app_store" })).toEqual({
      heardFrom: "salla_app_store",
    });
  });

  it("keeps the Other text only with Other", () => {
    expect(
      readSignupAnswer({ heardFrom: "other", heardFromOther: " A podcast " }),
    ).toEqual({ heardFrom: "other", heardFromOther: "A podcast" });
    expect(
      readSignupAnswer({ heardFrom: "x", heardFromOther: "ignored" }),
    ).toEqual({ heardFrom: "x" });
  });

  it("returns null for no or unknown answers", () => {
    expect(readSignupAnswer(undefined)).toBeNull();
    expect(readSignupAnswer({})).toBeNull();
    expect(readSignupAnswer({ heardFrom: "billboard" })).toBeNull();
    expect(
      readSignupAnswer({ heardFrom: "other", heardFromOther: "x".repeat(101) }),
    ).toEqual({ heardFrom: "other" });
  });
});
