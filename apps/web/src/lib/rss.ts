/** Pure RSS 2.0 builder (no env, no I/O) so it is unit-testable. */

export interface RssItem {
  readonly title: string;
  readonly description: string;
  /** Absolute URL; also the item's permalink `guid`. */
  readonly link: string;
  readonly publishedAt: Date;
}

export interface RssFeed {
  readonly title: string;
  readonly description: string;
  /** Absolute URL of the HTML page the feed mirrors. */
  readonly link: string;
  /** Absolute URL of the feed itself (`atom:link rel="self"`). */
  readonly feedUrl: string;
  readonly language: string;
  readonly items: readonly RssItem[];
}

const XML_ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

const escapeXml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => XML_ENTITIES[char] ?? char);

const tag = (name: string, value: string) =>
  `<${name}>${escapeXml(value)}</${name}>`;

const buildItem = (item: RssItem) =>
  [
    "<item>",
    tag("title", item.title),
    tag("description", item.description),
    tag("link", item.link),
    `<guid isPermaLink="true">${escapeXml(item.link)}</guid>`,
    tag("pubDate", item.publishedAt.toUTCString()),
    "</item>",
  ].join("");

export const buildRssFeed = (feed: RssFeed) =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "<channel>",
    tag("title", feed.title),
    tag("description", feed.description),
    tag("link", feed.link),
    `<atom:link href="${escapeXml(feed.feedUrl)}" rel="self" type="application/rss+xml"/>`,
    tag("language", feed.language),
    ...feed.items.map(buildItem),
    "</channel>",
    "</rss>",
  ].join("\n");
