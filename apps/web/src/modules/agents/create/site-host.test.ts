import { describe, expect, it } from "vitest";

import { normalizeWebsiteUrl } from "../lib/create-flow";
import { siteHost } from "./site-host";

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
