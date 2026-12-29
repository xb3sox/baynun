import { describe, expect, it, vi } from "vitest";

import { CollectionType, getContentItems } from "@workspace/cms";

import {
  generateMetadata,
  generateStaticParams,
} from "~/app/[locale]/(marketing)/legal/[slug]/page";

// The route's rules only: rendering needs the app's environment.
vi.mock("~/lib/content-locales", () => ({ getContentLocales: () => [] }));
vi.mock("~/lib/metadata", () => ({ getMetadata: () => () => ({}) }));
vi.mock("~/lib/i18n", () => ({ getTranslation: vi.fn<() => void>() }));
vi.mock("~/modules/common/mdx", () => ({ Mdx: () => null }));
vi.mock("~/modules/marketing/layout/section", () => ({}));

const published = getContentItems({ collection: CollectionType.LEGAL }).items;
const slugs = [...new Set(published.map(({ slug }) => slug))];

describe("legal page route", () => {
  it("builds the published pages only", () => {
    expect(slugs).toContain("beta-agreement");
    expect(generateStaticParams().map(({ slug }) => slug)).toEqual(slugs);
  });

  it.each(["ar", "en"])("answers 404 for a draft page (%s)", async (locale) => {
    await expect(
      generateMetadata({
        params: Promise.resolve({ slug: "privacy-policy", locale }),
      }),
    ).rejects.toThrow(/NEXT_HTTP_ERROR_FALLBACK;404/);
  });
});
