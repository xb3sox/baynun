import { describe, expect, it } from "vitest";

import { normalizeWebsiteUrl } from "../lib/create-flow";
import { isSharedHost, ownLabels, siteHost, wwwTwin } from "./site-host";

describe("siteHost", () => {
  it.each([
    ["rosecorner.sa", "rosecorner.sa"],
    ["www.rosecorner.sa/about", "www.rosecorner.sa"],
    ["متجر-الورد.السعودية", "متجر-الورد.السعودية"],
    ["https://ورد.com", "ورد.com"],
    ["bücher.example", "bücher.example"],
  ])("shows %j as its owner writes it", (typed, shown) => {
    const site = normalizeWebsiteUrl(typed);
    if (!site.ok) throw new Error(`${typed} was refused`);
    expect(siteHost(site.url)).toBe(shown);
  });

  it("keeps a label it cannot decode", () => {
    expect(siteHost("https://example.com/xn--")).toBe("example.com");
  });
});

describe("ownLabels", () => {
  it.each([
    ["rosecorner.sa", ["rosecorner"]],
    ["www.rosecorner.com.sa", ["rosecorner"]],
    ["shop.rosecorner.sa", ["shop", "rosecorner"]],
    ["co.sa", ["co"]],
  ])("leaves %j as %j", (host, labels) => {
    expect(ownLabels(host)).toEqual(labels);
  });
});

describe("wwwTwin", () => {
  it.each([
    ["rosecorner.sa", "www.rosecorner.sa"],
    ["www.rosecorner.sa", "rosecorner.sa"],
    ["rosecorner.com.sa", "www.rosecorner.com.sa"],
    ["www.rosecorner.com.sa", "rosecorner.com.sa"],
    ["متجر-الورد.السعودية", "www.متجر-الورد.السعودية"],
  ])("goes with %j: %j", (host, twin) => {
    expect(wwwTwin(host)).toBe(twin);
  });

  // A part of a site, or a page on somebody else's site: "www." is no address.
  it.each(["shop.rosecorner.sa", "rosecorner.myshopify.com", "salla.sa"])(
    "leaves %j alone",
    (host) => {
      expect(wwwTwin(host)).toBeNull();
    },
  );
});

describe("isSharedHost", () => {
  it("is about whole names, not endings that look alike", () => {
    expect(isSharedHost("rosecorner.salla.sa")).toBe(true);
    expect(isSharedHost("mysalla.sa")).toBe(false);
  });
});
