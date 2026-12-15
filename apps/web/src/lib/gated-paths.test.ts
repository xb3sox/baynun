import { afterEach, describe, expect, it, vi } from "vitest";

import { gatedRewritePath, isGatedPath } from "./gated-paths";

const LOCALES = ["ar", "en"];
const FLAG = "NEXT_PUBLIC_FLAG_COMPETITOR_PAGES";

/** Issue #849: the proxy 404s competitor pages while their flag is off. */
describe("isGatedPath", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("gates compare and alternatives pages while the flag is off", () => {
    vi.stubEnv(FLAG, undefined);
    expect(isGatedPath("/en/compare/chatbase", LOCALES)).toBe(true);
    expect(isGatedPath("/ar/alternatives/chatbase", LOCALES)).toBe(true);
    expect(gatedRewritePath("/ar/compare/chatbase")).toBe("/ar/__gated");
  });

  it("leaves other pages and unknown locales alone", () => {
    vi.stubEnv(FLAG, undefined);
    expect(isGatedPath("/en/pricing", LOCALES)).toBe(false);
    expect(isGatedPath("/en/blog/compare", LOCALES)).toBe(false);
    expect(isGatedPath("/fr/compare/chatbase", LOCALES)).toBe(false);
  });

  it("lets the pages through once the flag is on", () => {
    vi.stubEnv(FLAG, "true");
    expect(isGatedPath("/en/compare/chatbase", LOCALES)).toBe(false);
  });
});
