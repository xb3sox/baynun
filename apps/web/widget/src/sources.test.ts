import { describe, expect, it } from "vitest";

import { sourceRefs } from "./sources";

const BASE = "https://app.example/ar";

describe("cited sources", () => {
  it("lists each name once and links published ones to the help center", () => {
    expect(
      sourceRefs(
        [
          { sourceName: "FAQ", articlePath: null },
          { sourceName: "Returns", articlePath: "/help/acme/returns" },
          { sourceName: "FAQ", articlePath: "/help/acme/faq" },
          { sourceName: "" },
          { pageNumber: 2 },
          null,
        ],
        BASE,
      ),
    ).toEqual([
      { name: "FAQ", url: `${BASE}/help/acme/faq` },
      { name: "Returns", url: `${BASE}/help/acme/returns` },
    ]);
  });

  it("never links anything but a help center item path", () => {
    for (const articlePath of [
      "javascript:alert(1)",
      "//evil.example/help/a/b",
      "/help/acme",
      "/help/acme/a/b",
      "/dashboard/acme",
      "/help/acme/a?x=1",
      "/help/acme\\..\\x/y",
      42,
    ]) {
      expect(sourceRefs([{ sourceName: "S", articlePath }], BASE)).toEqual([
        { name: "S", url: null },
      ]);
    }
  });

  it("reads anything that is not a list as no sources", () => {
    expect(sourceRefs(undefined, BASE)).toEqual([]);
    expect(sourceRefs({ sourceName: "S" }, BASE)).toEqual([]);
  });
});
