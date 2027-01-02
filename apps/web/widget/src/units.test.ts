import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { contrastRatio, textOn, toTheme } from "./color";
import { createWriteClock, handlingOf } from "./handoff";
import { dirOf, resolveLang, STRINGS, toLang } from "./i18n";
import { isCountryBlocked } from "./region";
import {
  clearSession,
  getVisitorId,
  readSession,
  SESSION_TTL_MS,
  writeSession,
} from "./session";
import { createSseParser } from "./sse";
import { findAnswer, storedRetry } from "./turn";

import type { KeyValueStore } from "./session";
import type { StreamEvent } from "./sse";

const memoryStore = (): KeyValueStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
};

describe("language and direction", () => {
  it("prefers the embed config, then the host page, then the browser", () => {
    expect(resolveLang({ configured: "en", hostLang: "ar" })).toBe("en");
    expect(resolveLang({ configured: "fr", hostLang: "en-US" })).toBe("en");
    expect(resolveLang({ hostLang: "", browser: ["fr-FR", "ar-SA"] })).toBe(
      "ar",
    );
    expect(resolveLang({ hostLang: "de", browser: ["en-GB"] })).toBe("en");
  });

  it("defaults to Arabic", () => {
    expect(resolveLang({})).toBe("ar");
    expect(resolveLang({ hostLang: "fr", browser: ["de"] })).toBe("ar");
  });

  it("normalises region tags and maps direction", () => {
    expect(toLang(" AR_eg ")).toBe("ar");
    expect(toLang("english")).toBeNull();
    expect(dirOf("ar")).toBe("rtl");
    expect(dirOf("en")).toBe("ltr");
  });

  it("ships the same keys in both languages", () => {
    expect(Object.keys(STRINGS.ar).toSorted()).toEqual(
      Object.keys(STRINGS.en).toSorted(),
    );
  });
});

describe("theme and contrast", () => {
  it("accepts only light, dark or auto; anything else is light", () => {
    expect(toTheme("dark")).toBe("dark");
    expect(toTheme("auto")).toBe("auto");
    expect(toTheme("DARK")).toBe("light");
    expect(toTheme(undefined)).toBe("light");
  });

  it("takes the embed code's theme before the saved one", () => {
    expect(toTheme("auto", "dark")).toBe("auto");
    expect(toTheme(undefined, "auto")).toBe("auto");
    expect(toTheme("purple", "dark")).toBe("dark");
    expect(toTheme(undefined, 7)).toBe("light");
  });

  const css = readFileSync(new URL("styles.css", import.meta.url), "utf8");
  /** The colour tokens of one block of styles.css: `--fg` → `#17171c`. */
  const tokens = (block: string): Record<string, string> => {
    const start = css.indexOf(`${block} {`);
    if (start === -1) throw new Error(`styles.css has no "${block}" block`);
    const rule = css.slice(start, css.indexOf("}", start));
    return Object.fromEntries(
      [...rule.matchAll(/--(\w+):\s*(#[0-9a-f]{6});/g)].map((m) => [
        m[1] ?? "",
        m[2] ?? "",
      ]),
    );
  };
  const themes = {
    light: tokens(".w"),
    dark: tokens('.w[data-t="dark"]'),
  };

  it("meets AA for every default text pair in both themes", () => {
    // Text on the surface and on bubbles (`--ai` is also hover and the tag).
    const pairs: [string, string, number][] = [
      ["fg", "bg", 4.5],
      ["fg", "ai", 4.5],
      ["mfg", "bg", 4.5],
      ["mfg", "ai", 4.5],
      ["op", "p", 4.5],
      ["warn", "bg", 4.5],
      ["err", "bg", 4.5],
      // The number on the unread mark.
      ["bg", "err", 4.5],
      // Field borders and the focus ring are parts, not text: 3 to 1.
      ["in", "bg", 3],
      ["ring", "bg", 3],
    ];
    const read = Object.entries(themes).flatMap(([name, theme]) =>
      pairs.map(([fg, bg, least]) => ({
        pair: `${name}: ${fg} on ${bg}`,
        isEnough: contrastRatio(theme[fg] ?? "", theme[bg] ?? "") >= least,
      })),
    );
    expect(read).toHaveLength(20);
    expect(read.filter((item) => !item.isEnough)).toEqual([]);
  });

  it("keeps the default chat colour, the same dark theme twice", () => {
    expect(themes.light).toMatchObject({ p: "#2b2788", op: "#ffffff" });
    expect(themes.dark).toMatchObject({ p: "#a3a2ff", op: "#0d006a" });
    expect(Object.keys(themes.light)).toHaveLength(12);
    expect(Object.keys(themes.dark)).toEqual(Object.keys(themes.light));
    expect(tokens('.w[data-t="auto"]')).toEqual(themes.dark);
  });

  it("picks a readable text colour for a custom brand", () => {
    for (const brand of ["#2563eb", "#facc15", "#000000", "#ffffff"]) {
      expect(contrastRatio(textOn(brand), brand)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("styles", () => {
  const css = readFileSync(
    new URL("styles.css", import.meta.url),
    "utf8",
  ).replaceAll(/\/\*[\s\S]*?\*\//g, "");

  it("uses logical properties only and px, never rem", () => {
    expect(css).not.toMatch(
      /(?:^|[\s;{])(?:left|right|margin-(?:left|right)|padding-(?:left|right)|border-(?:left|right)[\w-]*)\s*:/,
    );
    expect(css).not.toMatch(/text-align:\s*(?:left|right)|float:/);
    expect(css).not.toMatch(/\d+(?:\.\d+)?rem\b/);
  });

  it("draws no text under 13px, and fields at 16px (iOS would zoom in)", () => {
    const sizes = [...css.matchAll(/font-size:\s*(\d+)px/g)].map((m) =>
      Number(m[1]),
    );
    expect(sizes.length).toBeGreaterThan(5);
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(13);
    for (const field of [".field", ".input"]) {
      const rule = css.slice(css.indexOf(`\n${field} {`));
      expect(rule.slice(0, rule.indexOf("}"))).toContain("font-size: 16px");
    }
  });
});

describe("session storage", () => {
  const now = 1_700_000_000_000;

  it("round-trips a session", () => {
    const store = memoryStore();
    writeSession(store, "agt", { conversationId: "c1", token: "v:sig" }, now);
    expect(readSession(store, "agt", now + 1000)).toEqual({
      conversationId: "c1",
      token: "v:sig",
      savedAt: now,
    });
    expect(readSession(store, "other", now)).toBeNull();
  });

  it("expires idle sessions and clears them", () => {
    const store = memoryStore();
    writeSession(store, "agt", { conversationId: "c1", token: "t" }, now);
    expect(readSession(store, "agt", now + SESSION_TTL_MS)).toBeNull();
    expect(store.data.size).toBe(0);
  });

  it("clears malformed or future-dated entries", () => {
    const store = memoryStore();
    store.setItem("baynun_session_agt", "{not json");
    expect(readSession(store, "agt", now)).toBeNull();
    store.setItem(
      "baynun_session_agt",
      JSON.stringify({ conversationId: "c", token: "t", savedAt: now + 5 }),
    );
    expect(readSession(store, "agt", now)).toBeNull();
    expect(store.data.size).toBe(0);
  });

  it("clears on server rejection and survives blocked storage", () => {
    const store = memoryStore();
    writeSession(store, "agt", { conversationId: "c1", token: "t" }, now);
    clearSession(store, "agt");
    expect(readSession(store, "agt", now)).toBeNull();

    const blocked: KeyValueStore = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readSession(blocked, "agt", now)).toBeNull();
    expect(
      writeSession(blocked, "agt", { conversationId: "c", token: "t" }, now),
    ).toMatchObject({ conversationId: "c" });
    expect(readSession(null, "agt", now)).toBeNull();
  });

  it("refuses ids the server would reject", () => {
    expect(
      writeSession(
        memoryStore(),
        "agt",
        { conversationId: "", token: "t" },
        now,
      ),
    ).toBeNull();
  });

  it("keeps a stable visitor id per agent", () => {
    const store = memoryStore();
    const id = getVisitorId(store, "agt", () => "abcdef0123456789");
    expect(id).toBe("vis_abcdef0123456789");
    expect(getVisitorId(store, "agt", () => "ffffffffffffffff")).toBe(id);
  });
});

const collect = () => {
  const events: StreamEvent[] = [];
  return { events, parse: createSseParser((e) => events.push(e)) };
};
describe("stream parser", () => {
  it("parses AI SDK UI message stream events split across chunks", () => {
    const { events, parse } = collect();
    parse('data: {"type":"start"}\n\ndata: {"type":"text-de');
    parse('lta","id":"t","delta":"مرحبا "}\n\n');
    parse('data: {"type":"text-delta","id":"t","delta":"world"}\r\n\r\n');
    parse("data: [DONE]\n\n", true);
    expect(events.map((e) => e.type)).toEqual([
      "start",
      "text-delta",
      "text-delta",
      "done",
    ]);
    expect(
      events.map((e) => (typeof e.delta === "string" ? e.delta : "")).join(""),
    ).toBe("مرحبا world");
  });

  it("skips keepalives, comments and garbage", () => {
    const { events, parse } = collect();
    parse(
      ': ping\n\ndata:\n\ndata: not-json\n\ndata: 42\n\ndata: {"no":"type"}\n\n',
    );
    expect(events).toEqual([]);
  });

  it("flushes a final line without a trailing newline", () => {
    const { events, parse } = collect();
    parse('data: {"type":"error","errorText":"boom"}');
    expect(events).toEqual([]);
    parse("", true);
    expect(events).toEqual([{ type: "error", errorText: "boom" }]);
  });
});

// Round-6 case: tab A (a2) and tab B (b3) each sent a turn; A's stream broke,
// and only B's reply was stored, after both visitor messages.
const twoTabs = () => [
  { id: "v1", role: "user" as const },
  { id: "r1", role: "assistant" as const, replyTo: "v1" },
  { id: "a2", role: "user" as const },
  { id: "b3", role: "user" as const },
  { id: "rb", role: "assistant" as const, replyTo: "b3" },
];

describe("turn recovery", () => {
  it("does not treat another tab's reply as this turn's answer", () => {
    expect(findAnswer(twoTabs(), "a2")).toBeUndefined();
    expect(findAnswer(twoTabs(), "b3")?.id).toBe("rb");
  });

  it("matches by replyTo even when replies are stored out of order", () => {
    const transcript = [
      ...twoTabs(),
      { id: "ra", role: "assistant" as const, replyTo: "a2" },
    ];
    expect(findAnswer(transcript, "a2")?.id).toBe("ra");
  });

  it("accepts a legacy reply only when it directly follows this turn", () => {
    const legacy = [
      { id: "a2", role: "user" as const },
      { role: "assistant" as const },
      { id: "h4", role: "human" as const, replyTo: null },
    ];
    expect(findAnswer(legacy, "a2")?.id).toBe("h4");
    const interleaved = [
      { id: "a2", role: "user" as const },
      { id: "b3", role: "user" as const },
      { id: "r5", role: "assistant" as const, replyTo: null },
    ];
    expect(findAnswer(interleaved, "a2")).toBeUndefined();
  });

  it("offers Retry when the turn is unnamed, unknown or not a visitor turn", () => {
    expect(findAnswer(twoTabs(), null)).toBeUndefined();
    expect(findAnswer(twoTabs(), undefined)).toBeUndefined();
    expect(findAnswer(twoTabs(), "missing")).toBeUndefined();
    expect(findAnswer(twoTabs(), "r1")).toBeUndefined();
  });

  it("retries a stored turn by id, shown by its stored copy (#180)", () => {
    const retry = storedRetry(twoTabs(), "a2", true);
    expect(retry.id).toBe("a2");
    expect(retry.copy?.id).toBe("a2");
    // Not read back yet: still retried by id; the local copy stays.
    expect(storedRetry(twoTabs(), "x9", true)).toEqual({ id: "x9" });
  });

  it("sends the turn afresh when it was never stored or the session is gone", () => {
    expect(storedRetry(twoTabs(), undefined, true)).toEqual({});
    expect(storedRetry(twoTabs(), "a2", false)).toEqual({});
    // Only a visitor turn stands for the retried turn on screen.
    expect(storedRetry(twoTabs(), "r1", true).copy).toBeUndefined();
  });
});

describe("handoff state", () => {
  it("shows a built-in handoff while it waits for a teammate", () => {
    expect(handlingOf("waiting")).toBe("waiting");
  });

  it("treats a takeover and the external inbox as a human answering", () => {
    expect(handlingOf("human_handling")).toBe("human");
    expect(handlingOf("escalated")).toBe("human");
  });

  it("maps closed to resolved and anything else to the AI", () => {
    expect(handlingOf("closed")).toBe("resolved");
    expect(handlingOf("active")).toBe("ai");
    expect(handlingOf(undefined)).toBe("ai");
    expect(handlingOf("future_state")).toBe("ai");
  });

  it("drops a rating read that started before the last rating write", () => {
    const clock = createWriteClock();
    let shown: string | null = null;
    const stale = clock.readStarted(); // poll in flight, server still says null
    shown = "up"; // the visitor's rating is saved
    clock.wrote();
    if (clock.isCurrent(stale)) shown = null; // the held poll lands late
    expect(shown).toBe("up");
    const fresh = clock.readStarted();
    expect(clock.isCurrent(fresh)).toBe(true);
  });
});

describe("country refusal", () => {
  it("recognises only the server's country refusal", () => {
    expect(isCountryBlocked({ code: "common:error.countryBlocked" })).toBe(
      true,
    );
    expect(isCountryBlocked({ code: "widget.origin_not_allowed" })).toBe(false);
    expect(isCountryBlocked(null)).toBe(false);
    expect(isCountryBlocked("common:error.countryBlocked")).toBe(false);
  });

  it("says so in both languages", () => {
    expect(STRINGS.en.region).toBe("Chat is not available in your region.");
    expect(STRINGS.ar.region).toBe("المحادثة غير متاحة في منطقتك.");
  });
});
