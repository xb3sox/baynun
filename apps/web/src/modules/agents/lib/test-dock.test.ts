import { describe, expect, it } from "vitest";

import { AGENT_TABS, agentTabOf } from "./playground";
import {
  readTestDock,
  TEST_DOCK,
  testDockCookie,
  testDockCookieString,
} from "./test-dock";

describe("agentTabOf", () => {
  it.each([
    ["/en/dashboard/acme/agents/a1", "test"],
    ["/dashboard/acme/agents/a1/", "test"],
    ["/ar/dashboard/acme/agents/a1/behaviour", "behaviour"],
    ["/en/dashboard/acme/agents/a1/knowledge/unanswered", "knowledge"],
    ["/en/dashboard/acme/agents/a1/no-such-page", "test"],
  ])("reads the page from %s", (pathname, tab) => {
    expect(agentTabOf(pathname, "a1")).toBe(tab);
  });
});

describe("the remembered test chat", () => {
  it("reads back what it wrote", () => {
    const name = testDockCookie("user_1");
    for (const isOpen of [true, false]) {
      const [pair = ""] = testDockCookieString(name, isOpen).split(";");
      const [key, value] = pair.split("=");
      expect(key).toBe(name);
      expect(readTestDock(value)).toBe(isOpen);
    }
  });

  it("lets the page decide when nothing usable is stored", () => {
    expect(readTestDock(undefined)).toBeNull();
    expect(readTestDock("yes")).toBeNull();
  });

  it("keeps cookie separators out of the name", () => {
    expect(testDockCookie("a; path=/evil=1")).toMatch(/^[\w-]+$/);
  });

  it("offers no chat beside a chat or the page's own tests", () => {
    const without = AGENT_TABS.filter((tab) => TEST_DOCK[tab] === "none");
    expect(without).toEqual(["test", "evals", "deploy", "releases"]);
  });
});
