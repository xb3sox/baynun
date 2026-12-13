import { describe, expect, it } from "vitest";

import {
  CollectionType,
  ContentStatus,
  getContentItems,
  getSectionHeadings,
} from "@workspace/cms";

describe("getSectionHeadings", () => {
  it("lists ## headings in order with positional ids", () => {
    const content = [
      "# Title",
      "## First **bold**",
      "text",
      "### Not listed",
      "```md",
      "## Inside code",
      "```",
      "> ## In a quote",
      "- ## In a list",
      "~~~",
      "```",
      "## Inside tildes",
      "~~~",
      "   ## [Linked](/x) `code`",
    ].join("\n");

    expect(getSectionHeadings(content)).toEqual([
      { id: "section-1", title: "First bold" },
      { id: "section-2", title: "Linked code" },
    ]);
  });

  it("keeps Arabic headings intact", () => {
    expect(getSectionHeadings("## ما نجمعه")).toEqual([
      { id: "section-1", title: "ما نجمعه" },
    ]);
  });
});

describe("legal pages", () => {
  const items = [ContentStatus.PUBLISHED, ContentStatus.DRAFT].flatMap(
    (status) =>
      getContentItems({ collection: CollectionType.LEGAL, status }).items,
  );

  it.each(items.map((item) => [`${item.slug}/${item.locale}`, item] as const))(
    "%s has a table of contents that matches its anchors",
    (_, item) => {
      expect(item.headings.length).toBeGreaterThan(0);
      expect(item.mdx.match(/id:"section-\d+"/g)).toHaveLength(
        item.headings.length,
      );
      for (const { id } of item.headings) {
        expect(item.mdx).toContain(`id:"${id}"`);
      }
    },
  );
});
