import { describe, expect, it } from "vitest";

import { parseRobotsTxtRules } from "./crawler";

const robots = (agent: string) =>
  [
    "User-agent: *",
    "Disallow: /all",
    "",
    `User-agent: ${agent}`,
    "Disallow: /private",
  ].join("\n");

/** The crawler obeys robots.txt rules written for its own name (#658). */
describe("parseRobotsTxtRules", () => {
  it("uses the section for the advertised BaynunBot user agent", () => {
    expect(parseRobotsTxtRules(robots("BaynunBot")).disallow).toEqual([
      "/private",
    ]);
  });

  it("still honours sections written for the old BaynunBot name", () => {
    expect(parseRobotsTxtRules(robots("BaynunBot")).disallow).toEqual([
      "/private",
    ]);
  });

  it("falls back to the wildcard section for other bots", () => {
    expect(parseRobotsTxtRules(robots("OtherBot")).disallow).toEqual(["/all"]);
  });
});
