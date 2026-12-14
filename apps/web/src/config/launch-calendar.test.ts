import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { CLAIM_PATTERNS, claims } from "./claims";

import type { ClaimFlag } from "./claims";

/**
 * The launch social calendar (#507) read against the social rules in
 * `docs/BRAND.md` §8 and the claims registry. The hooks are what gets posted,
 * so the copy rules apply to them; the whole file keeps the name placeholder
 * until #369 decides the name.
 */
const calendar = readFileSync(
  new URL("../../../../docs/marketing/launch-calendar.md", import.meta.url),
  "utf8",
);

type Row = Partial<Record<string, string>>;

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((cell) => cell.trim());

/** The markdown table whose first header cell is `first`, one record a row. */
const table = (first: string) => {
  const lines = calendar.split("\n");
  const start = lines.findIndex((line) => cells(line)[0] === first);
  if (start === -1) return { head: [], rows: [] };
  const head = cells(lines[start] ?? "");
  const body = lines.slice(start + 2);
  const end = body.findIndex((line) => !line.trim().startsWith("|"));
  const rows = body.slice(0, end === -1 ? undefined : end).map(cells);
  return { head, rows };
};

const record = (head: string[], row: string[]): Row =>
  Object.fromEntries(head.map((name, index) => [name, row[index] ?? ""]));

const calendarTable = table("#");
const posts = calendarTable.rows.map((row) => record(calendarTable.head, row));
const topicTable = table("ID");
const topics = topicTable.rows.map((row) => record(topicTable.head, row));

const FORMATS: Partial<Record<string, readonly string[]>> = {
  X: ["X post", "X thread", "Quote card", "Short video"],
  Instagram: ["Carousel", "Quote card", "Short video", "Story"],
  TikTok: ["Short video"],
  Snapchat: ["Story"],
  LinkedIn: ["LinkedIn post", "Carousel", "Quote card"],
};

/** Every topic is reused as each of these (#507). */
const REUSED_AS = ["Carousel", "Short video", "X post", "Quote card"];

const START = "2027-01-05";
const END = "2027-02-04";
const LAUNCH = "2027-01-26";

/**
 * How the calendar names the product: `{{BRAND}}` until #369 decides the name.
 * The commit that replaces the placeholder lists the decided English and
 * Arabic names here instead.
 */
const PRODUCT_NAMES: readonly string[] = ["{{BRAND}}"];

/** "Wasil", or "واصل" with an attached و/ب/ل (not تواصل or مواصلة). */
const NAMES_WASIL = /\bWasil\b|(?<!\p{L})[وبل]?واصل(?!\p{L})/u;

/**
 * What breaks the naming rule in `text`: a `{{…}}` placeholder that is not one
 * of `names`, and the working name Wasil before it is decided.
 */
const nameIssues = (text: string, names: readonly string[]) => [
  ...(text.match(/\{\{[^}]*\}\}/g) ?? []).filter(
    (placeholder) => !names.includes(placeholder),
  ),
  ...(!names.includes("Wasil") && NAMES_WASIL.test(text) ? ["Wasil"] : []),
];

/** §3 "Do not say", §7.5 banned buzzwords and the §8.3 superlatives. */
const BANNED =
  /\bmagic(?:al)?\b|revolutionary|100\s?%|guarantee|never (?:wrong|invents)|seamless|full (?:autonomy|isolation)|native Arabic AI|\b(?:best|first|only)\b|سحري|ثوري|مضمون|يضمن|لا يخطئ|ما يغلط|لا يخترع|سلس|استقلالية كاملة|عزل كامل|ذكاء عربي أصلي|أفضل|الأول|الوحيد/i;

/** Not approved in #121 (§8.3): reply speed, uptime, dialect support. */
const UNAPPROVED =
  /24\/7|around the clock|instant|in seconds|على مدار الساعة|فوري|بثواني|understands? (?:Saudi )?dialects?|supports? (?:Saudi )?dialects?|يفهم (?:اللهج|لهجت)|يدعم (?:اللهج|لهجت)/i;

/** The agent never hands a conversation over by itself (see claims.test.ts). */
const AUTO_HANDOFF =
  /سأحوّ?لك|يحوّ?ل(?:ك| لك| المحادثة)|I'll connect you|hands? (?:it |the conversation |the chat )?(?:over|off)\b/i;

/** Glossary (§6): وكيل / agent, never بوت or bot in a post; never دردشة. */
const OFF_GLOSSARY = /بوت|دردشة|\b(?:chat)?bots?\b/i;

const NAMES_WHATSAPP = /WhatsApp|واتساب/i;

/** Visuals from the challenge agent (A3): screenshots, recordings, frames. */
const CHALLENGE_VISUAL = /\bA3\b.*(?:screenshot|recording|frames|\bA7\b)/i;

const OFF_FLAGS = (Object.keys(claims) as ClaimFlag[]).filter(
  (flag) => !claims[flag],
);

const hooks = posts.flatMap((post) => [
  post["Hook (AR)"] ?? "",
  post["Hook (EN)"] ?? "",
]);

const offending = (pattern: RegExp) =>
  hooks.filter((hook) => pattern.test(hook));

describe("launch social calendar", () => {
  it("lists posts with every column filled", () => {
    expect(posts.length).toBeGreaterThan(30);
    expect(
      calendarTable.rows.filter(
        (row) =>
          row.length !== calendarTable.head.length || row.some((cell) => !cell),
      ),
    ).toEqual([]);
  });

  it("numbers the posts in date order inside the 30-day window", () => {
    expect(posts.map((post) => post["#"])).toEqual(
      posts.map((_, index) => String(index + 1)),
    );
    const dates = posts.map((post) => post.Date ?? "");
    expect(dates).toEqual(dates.toSorted());
    expect(dates[0]).toBe(START);
    expect(dates.filter((date) => !/^\d{4}-\d{2}-\d{2}$/.test(date))).toEqual(
      [],
    );
    expect(dates.filter((date) => date < START || date > END)).toEqual([]);
  });

  it("uses a known channel, a format it takes and a yes/no approval", () => {
    const wrong = posts.filter(
      (post) =>
        !FORMATS[post.Channel ?? ""]?.includes(post.Format ?? "") ||
        !/^(?:yes|no)\b/.test(post["Approval needed"] ?? ""),
    );
    expect(wrong).toEqual([]);
  });

  it("reuses every topic as a carousel, short video, X post and quote card", () => {
    const ids = topics.map((topic) => topic.ID);
    expect(ids.length).toBeGreaterThan(0);
    expect(posts.filter((post) => !ids.includes(post.Topic))).toEqual([]);
    const columns = [...REUSED_AS, "Other"];
    /** The calendar rows of a topic in a reuse column, as the table lists them. */
    const rowsOf = (id: string | undefined, column: string) =>
      posts
        .filter(
          ({ Topic, Format = "" }) =>
            Topic === id &&
            (column === "Other"
              ? !REUSED_AS.includes(Format)
              : Format === column),
        )
        .map((post) => post["#"])
        .join(", ") || "-";
    const byTopic = (
      cell: (topic: Row, column: string) => string | undefined,
    ) =>
      Object.fromEntries(
        topics.map((topic) => [
          topic.ID,
          Object.fromEntries(
            columns.map((column) => [column, cell(topic, column)]),
          ),
        ]),
      );
    expect(byTopic((topic, column) => topic[column])).toEqual(
      byTopic((topic, column) => rowsOf(topic.ID, column)),
    );
    expect(
      topics.flatMap((topic) =>
        REUSED_AS.filter((format) => rowsOf(topic.ID, format) === "-").map(
          (format) => `${topic.ID}: ${format}`,
        ),
      ),
    ).toEqual([]);
  });

  it("announces the launch in Arabic on X and LinkedIn on T-0", () => {
    const launch = posts.filter(
      (post) => post.Date === LAUNCH && post.Topic === "L",
    );
    for (const channel of ["X", "LinkedIn"]) {
      const hook =
        launch.find((post) => post.Channel === channel)?.["Hook (AR)"] ?? "";
      expect(PRODUCT_NAMES.filter((name) => hook.includes(name))).not.toEqual(
        [],
      );
    }
  });

  it("names the product only as {{BRAND}} until #369 is decided", () => {
    expect(nameIssues(calendar, PRODUCT_NAMES)).toEqual([]);
  });

  it("keeps the name check passing once #369's name replaces {{BRAND}}", () => {
    const decided = ["Baynun", "بَيْنُون"];
    expect(
      nameIssues(calendar.replaceAll("{{BRAND}}", "بَيْنُون"), decided),
    ).toEqual([]);
    expect(
      nameIssues(calendar.replace("{{BRAND}}", "بَيْنُون"), decided),
    ).not.toEqual([]);
  });

  it("shows no challenge participant's conversation (BRAND §8.4, §8.6)", () => {
    const visuals = posts.filter((post) =>
      CHALLENGE_VISUAL.test(post["Asset needed"] ?? ""),
    );
    expect(visuals.length).toBeGreaterThan(0);
    expect(
      visuals
        .filter((post) => !/the team asks/.test(post["Asset needed"] ?? ""))
        .map((post) => post["#"]),
    ).toEqual([]);
  });

  it("writes the Arabic hooks all in Arabic, with Latin digits", () => {
    const mixed = posts
      .map((post) => (post["Hook (AR)"] ?? "").replaceAll("{{BRAND}}", ""))
      .filter((hook) => /[A-Za-z٠-٩]/.test(hook));
    expect(mixed).toEqual([]);
  });

  it.each(OFF_FLAGS)("states no %s claim in a hook", (flag) => {
    expect(offending(CLAIM_PATTERNS[flag])).toEqual([]);
  });

  it.runIf(!claims.whatsappLive)("never names WhatsApp in a hook", () => {
    expect(offending(NAMES_WHATSAPP)).toEqual([]);
  });

  it("uses no banned words, superlatives or unapproved promises", () => {
    expect(offending(BANNED)).toEqual([]);
    expect(offending(UNAPPROVED)).toEqual([]);
  });

  it("never has the agent hand a conversation over by itself", () => {
    expect(offending(AUTO_HANDOFF)).toEqual([]);
  });

  it("follows the glossary and uses no exclamation marks", () => {
    expect(offending(OFF_GLOSSARY)).toEqual([]);
    expect(calendar).not.toMatch(/دردشة/);
    expect(offending(/!/)).toEqual([]);
  });
});
