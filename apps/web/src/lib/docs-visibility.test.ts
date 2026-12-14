import { connection } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { setZapierEnabledForTest } from "@workspace/api/zapier-flag";

import { generateStaticParams } from "~/app/[locale]/(marketing)/docs/[slug]/page";
import sitemap, { dynamic as sitemapDynamic } from "~/app/sitemap";

import {
  isDocPublished,
  isDocPublishedAtRequest,
  isFlaggedDoc,
} from "./docs-visibility";

// The sitemap and the flag read the env; these tests need neither validated.
vi.hoisted(() => {
  process.env.SKIP_ENV_VALIDATION = "1";
  process.env.URL ??= "http://localhost:3000";
  process.env.NEXT_PUBLIC_URL ??= "http://localhost:3000";
});

vi.mock("next/root-params", () => ({ locale: () => Promise.resolve("en") }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: vi.fn<() => Promise<void>>(() => Promise.resolve()),
}));

const isZapierInSitemap = () =>
  sitemap().some(({ url }) => url.endsWith("/docs/connect-zapier"));

describe("docs behind a feature flag (issue #771)", () => {
  afterEach(() => setZapierEnabledForTest(null));

  it("hides the Zapier help page while ZAPIER_ENABLED is off", () => {
    setZapierEnabledForTest(false);
    expect(isDocPublished("connect-zapier")).toBe(false);
    expect(isZapierInSitemap()).toBe(false);
  });

  it("shows it once the flag is on", () => {
    setZapierEnabledForTest(true);
    expect(isDocPublished("connect-zapier")).toBe(true);
    expect(isZapierInSitemap()).toBe(true);
  });

  it("leaves unflagged articles alone", () => {
    setZapierEnabledForTest(false);
    expect(isDocPublished("embed-widget")).toBe(true);
  });

  it("never prerenders the flagged article, so a build cannot freeze the flag", async () => {
    setZapierEnabledForTest(true);
    const slugs = generateStaticParams().map(({ slug }) => slug);
    expect(slugs).not.toContain("connect-zapier");
    expect(slugs).toContain("embed-widget");
    expect(isFlaggedDoc("connect-zapier")).toBe(true);
    // The sitemap is rebuilt per request too.
    expect(sitemapDynamic).toBe("force-dynamic");
  });

  it("checks the flag at request time when rendering the article", async () => {
    setZapierEnabledForTest(false);
    await expect(isDocPublishedAtRequest("connect-zapier")).resolves.toBe(
      false,
    );
    expect(connection).toHaveBeenCalled();
  });
});
