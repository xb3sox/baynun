import { beforeEach, describe, expect, it, vi } from "vitest";

import { CollectionType } from "@workspace/cms";

import { getContentLocales } from "./content-locales";
import { isContentHidden } from "./flagged-content";

const mocks = vi.hoisted(() => ({
  env: {} as { ZAPIER_ENABLED?: boolean },
}));

vi.mock("../../env.config", () => ({ default: mocks.env }));

/** Issue #771: the Zapier guide ships dark with the app it documents. */
describe("flagged content", () => {
  beforeEach(() => {
    delete mocks.env.ZAPIER_ENABLED;
  });

  it("hides the Zapier help page while ZAPIER_ENABLED is off", () => {
    expect(isContentHidden(CollectionType.DOCS, "connect-zapier")).toBe(true);
    // Its locales are empty, so no page, hreflang or sitemap entry.
    expect(getContentLocales(CollectionType.DOCS, "connect-zapier")).toEqual(
      [],
    );
    // Other articles are unaffected.
    expect(isContentHidden(CollectionType.DOCS, "mcp-server")).toBe(false);
    expect(getContentLocales(CollectionType.DOCS, "mcp-server")).not.toEqual(
      [],
    );
  });

  it("shows it once ZAPIER_ENABLED is on", () => {
    mocks.env.ZAPIER_ENABLED = true;
    expect(isContentHidden(CollectionType.DOCS, "connect-zapier")).toBe(false);
    expect(getContentLocales(CollectionType.DOCS, "connect-zapier")).toEqual([
      "ar",
      "en",
    ]);
  });
});
