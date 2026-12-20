import { describe, expect, it } from "vitest";

import { buildRssFeed } from "./rss";

const feed = (items: Parameters<typeof buildRssFeed>[0]["items"] = []) =>
  buildRssFeed({
    title: "Baynun changelog",
    description: "What's new",
    link: "https://baynun.example/en/changelog",
    feedUrl: "https://baynun.example/en/changelog/rss.xml",
    language: "en",
    items,
  });

describe("buildRssFeed", () => {
  it("builds an RSS 2.0 channel with a self link and language", () => {
    const xml = feed();
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<rss version="2.0"');
    expect(xml).toContain("<title>Baynun changelog</title>");
    expect(xml).toContain("<link>https://baynun.example/en/changelog</link>");
    expect(xml).toContain("<language>en</language>");
    expect(xml).toContain(
      '<atom:link href="https://baynun.example/en/changelog/rss.xml" rel="self" type="application/rss+xml"/>',
    );
    expect(xml).not.toContain("<item>");
  });

  it("writes each item with a permalink guid and an RFC 822 date", () => {
    const xml = feed([
      {
        title: "Telegram",
        description: "Connect a bot",
        link: "https://baynun.example/en/changelog#telegram",
        publishedAt: new Date("2026-12-09T00:00:00Z"),
      },
    ]);
    expect(xml).toContain("<item>");
    expect(xml).toContain("<title>Telegram</title>");
    expect(xml).toContain(
      '<guid isPermaLink="true">https://baynun.example/en/changelog#telegram</guid>',
    );
    expect(xml).toContain("<pubDate>Wed, 09 Dec 2026 00:00:00 GMT</pubDate>");
  });

  it("escapes XML special characters", () => {
    const xml = feed([
      {
        title: `Rules & "macros" <beta>`,
        description: "it's",
        link: "https://baynun.example/en/changelog?a=1&b=2",
        publishedAt: new Date("2026-12-09T00:00:00Z"),
      },
    ]);
    expect(xml).toContain(
      "<title>Rules &amp; &quot;macros&quot; &lt;beta&gt;</title>",
    );
    expect(xml).toContain("<description>it&apos;s</description>");
    expect(xml).toContain("?a=1&amp;b=2");
    expect(xml).not.toContain("<beta>");
  });
});
