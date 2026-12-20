import { describe, expect, it } from "vitest";

import {
  displayHostname,
  formatReactionCount,
  isValidEmoji,
  sanitizeFileName,
  sanitizeSenderName,
  sanitizeUrl,
  stripBidiOverrides,
  truncateMessage,
  validateFile,
} from "../sanitize";

/**
 * Ported from the legacy app (`tests/unit/sanitize.test.ts`, issue #78).
 * Trojan-Source bidi controls must die on ingest; Arabic content (incl. ALM
 * U+061C) must survive verbatim.
 */

// Every codepoint of the Arabic block U+0600–U+06FF in one string (includes
// ALM U+061C) — the whole block must pass through byte-identical.
const ARABIC_BLOCK = String.fromCodePoint(
  ...Array.from({ length: 0x06ff - 0x0600 + 1 }, (_, i) => 0x0600 + i),
);

// The 9 Trojan-Source override/isolation controls (LRE RLE PDF LRO RLO
// LRI RLI FSI PDI) as a [name, codepoint] table for per-char pinning.
const BIDI_OVERRIDES: [string, number][] = [
  ["LRE", 0x202a],
  ["RLE", 0x202b],
  ["PDF", 0x202c],
  ["LRO", 0x202d],
  ["RLO", 0x202e],
  ["LRI", 0x2066],
  ["RLI", 0x2067],
  ["FSI", 0x2068],
  ["PDI", 0x2069],
];

describe("stripBidiOverrides (ISSUE-127 C1)", () => {
  it("removes all 9 override/isolation codepoints (U+202A-E, U+2066-9)", () => {
    for (const [name, cp] of BIDI_OVERRIDES) {
      const poisoned = `a${String.fromCodePoint(cp)}b`;
      expect({ name, result: stripBidiOverrides(poisoned) }).toEqual({
        name,
        result: "ab",
      });
    }
    // All nine at once, anywhere in the string.
    const all = BIDI_OVERRIDES.map(([, cp]) => String.fromCodePoint(cp)).join(
      "",
    );
    expect(stripBidiOverrides(`x${all}y`)).toBe("xy");
  });

  it("removes overrides embedded INSIDE Arabic text while keeping the Arabic", () => {
    const poisoned = `السلام${String.fromCodePoint(0x202e)}عليكم${String.fromCodePoint(0x2066)}`;
    expect(stripBidiOverrides(poisoned)).toBe("السلامعليكم");
  });

  it("preserves the Arabic block U+0600-06FF verbatim (all 256 codepoints)", () => {
    expect(stripBidiOverrides(ARABIC_BLOCK)).toBe(ARABIC_BLOCK);
  });

  it("preserves ALM U+061C (legitimate Arabic number-adjacency punctuation)", () => {
    const alm = "١٢٣\u061C!";
    expect(stripBidiOverrides(alm)).toBe(alm);
    expect(ARABIC_BLOCK).toContain("\u061C"); // sanity: it really is in the block above
  });

  it("mixed AR+EN sentence with embedded RLO comes out clean", () => {
    const rlo = String.fromCodePoint(0x202e);
    const mixed = `Hello ${rlo}world السلام عليكم${rlo} goodbye مرحبا`;
    expect(stripBidiOverrides(mixed)).toBe(
      "Hello world السلام عليكم goodbye مرحبا",
    );
  });
});

describe("sanitizeUrl (ISSUE-127 C1)", () => {
  it("allows http, https and mailto through verbatim", () => {
    expect(sanitizeUrl("http://example.com")).toBe("http://example.com");
    expect(sanitizeUrl("https://example.com/path?q=1#frag")).toBe(
      "https://example.com/path?q=1#frag",
    );
    expect(sanitizeUrl("mailto:support@baynun.example")).toBe(
      "mailto:support@baynun.example",
    );
  });

  it("collapses dangerous schemes to '#'", () => {
    expect(sanitizeUrl("javascript:alert(1)")).toBe("#");
    expect(sanitizeUrl("JAVASCRIPT:alert(1)")).toBe("#");
    expect(sanitizeUrl("data:text/html;base64,PHNjcmlwdD4=")).toBe("#");
    expect(sanitizeUrl("vbscript:msgbox(1)")).toBe("#");
  });

  it("collapses control-char-smuggled scheme tricks to '#'", () => {
    expect(sanitizeUrl("ja\tvascript:alert(1)")).toBe("#"); // tab inside the scheme
    expect(sanitizeUrl("ja\nvascript:alert(1)")).toBe("#"); // newline inside the scheme
    expect(sanitizeUrl(" javascript:alert(1)")).toBe("#"); // leading space
  });

  it("collapses relative paths to '#'", () => {
    expect(sanitizeUrl("/admin/users")).toBe("#");
    expect(sanitizeUrl("docs/handbook.pdf")).toBe("#");
    expect(sanitizeUrl("//evil.example/x")).toBe("#");
  });

  it("maps empty, null and undefined to '#'", () => {
    expect(sanitizeUrl("")).toBe("#");
    expect(sanitizeUrl(null)).toBe("#");
    expect(sanitizeUrl(undefined)).toBe("#");
  });

  it("control-char-stripped https still passes (defense targets the scheme test, not https)", () => {
    expect(sanitizeUrl("ht\ntps://example.com")).toBe("https://example.com");
    expect(sanitizeUrl("https://example.com\u0000")).toBe(
      "https://example.com",
    );
  });
});

describe("displayHostname (ISSUE-127 C1)", () => {
  it("returns the hostname of a valid URL", () => {
    expect(displayHostname("https://chat.baynun.ai/en/docs?x=1")).toBe(
      "chat.baynun.ai",
    );
  });

  it("defeats userinfo deception — https://user@evil.com reads as the true host", () => {
    expect(displayHostname("https://user@evil.com")).toBe("evil.com");
  });

  it("returns '' for garbage input", () => {
    expect(displayHostname("not a url")).toBe("");
    expect(displayHostname("")).toBe("");
  });
});

describe("truncateMessage (ISSUE-127 C1)", () => {
  it("leaves short text untouched and flags truncated=false", () => {
    const r = truncateMessage("مرحبا hello", 100);
    expect(r).toEqual({ text: "مرحبا hello", truncated: false });
  });

  it("caps long text at maxLength, appends the ellipsis and flags truncated=true", () => {
    const r = truncateMessage("abcdef", 3);
    expect(r).toEqual({ text: "abc…", truncated: true });
    expect(r.text.length).toBe(4);
  });

  it("defaults to the 10 000-char abuse cap", () => {
    const r = truncateMessage("x".repeat(10_001));
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBe(10_001); // 10 000 chars + ellipsis
    expect(r.text.endsWith("…")).toBe(true);
    expect(truncateMessage("x".repeat(10_000)).truncated).toBe(false);
  });
});

describe("sanitizeSenderName (ISSUE-127 C1)", () => {
  it("strips bidi overrides and caps the name at 100 chars", () => {
    const rlo = String.fromCodePoint(0x202e);
    expect(sanitizeSenderName(`Ah${rlo}med`)).toBe("Ahmed");
    expect(sanitizeSenderName(`${rlo}${"ن".repeat(150)}`).length).toBe(100);
    expect(sanitizeSenderName(`${rlo}${"ن".repeat(150)}`)).toBe(
      "ن".repeat(100),
    );
  });

  it("leaves a plain name under the cap untouched (Arabic included)", () => {
    expect(sanitizeSenderName("محمد العتيبي")).toBe("محمد العتيبي");
    expect(sanitizeSenderName("Staff User")).toBe("Staff User");
  });
});

describe("validateFile (ISSUE-127 C1)", () => {
  it("blocks executable/script/active-content extensions", () => {
    expect(validateFile({ name: "payload.exe", size: 10 })).toEqual({
      valid: false,
      code: "blockedType",
      ext: ".exe",
    });
    expect(validateFile({ name: "icon.svg", size: 10 })).toEqual({
      valid: false,
      code: "blockedType",
      ext: ".svg",
    });
  });

  it("blocks extensions case-insensitively (.HTML)", () => {
    expect(validateFile({ name: "page.HTML", size: 10 })).toEqual({
      valid: false,
      code: "blockedType",
      ext: ".html",
    });
  });

  it("blocks double-extension tricks (evil.pdf.exe)", () => {
    expect(validateFile({ name: "evil.pdf.exe", size: 10 })).toEqual({
      valid: false,
      code: "blockedType",
      ext: ".exe",
    });
  });

  it("allows a legit .pdf within the size limit", () => {
    expect(validateFile({ name: "contract.pdf", size: 1024 })).toEqual({
      valid: true,
    });
  });

  it("reports oversize with code 'tooLarge' and the interpolated maxMb", () => {
    const r = validateFile(
      { name: "big.pdf", size: 2 * 1024 * 1024 },
      { maxSize: 1024 * 1024 },
    );
    expect(r.valid).toBe(false);
    expect(r.code).toBe("tooLarge");
    expect(r.maxMb).toBe(1);
  });

  it("returns i18n-safe machine codes, never English prose", () => {
    const blocked = validateFile({ name: "x.exe", size: 1 });
    const large = validateFile({ name: "x.pdf", size: 99 * 1024 * 1024 });
    // Codes are the closed union ("blockedType" | "tooLarge") — call sites map
    // them to localized copy; they must never be user-facing EN strings.
    expect(blocked.code).toMatch(/^(blockedType|tooLarge)$/);
    expect(large.code).toMatch(/^(blockedType|tooLarge)$/);
    expect(blocked.code).not.toContain(" ");
    expect(large.code).not.toContain(" ");
  });
});

describe("sanitizeFileName (ISSUE-127 C1)", () => {
  it("neutralizes path traversal with underscores (../etc/passwd)", () => {
    expect(sanitizeFileName("../etc/passwd")).toBe(".._etc_passwd");
    expect(sanitizeFileName("C:\\Windows\\evil")).toBe("C:_Windows_evil");
  });

  it("strips null bytes and CR/LF (no log injection downstream)", () => {
    expect(sanitizeFileName("a\u0000b\rc\nd")).toBe("abcd");
  });

  it("strips bidi override controls", () => {
    expect(sanitizeFileName(`re${String.fromCodePoint(0x202e)}port.pdf`)).toBe(
      "report.pdf",
    );
  });

  it("caps runaway names at 100 chars (97 + ellipsis)", () => {
    const r = sanitizeFileName("x".repeat(150));
    expect(r.length).toBe(100);
    expect(r.endsWith("...")).toBe(true);
    expect(sanitizeFileName("short.pdf")).toBe("short.pdf");
  });
});

describe("isValidEmoji (ISSUE-127 C1)", () => {
  it("accepts a single presentation emoji", () => {
    expect(isValidEmoji("👍")).toBe(true);
  });

  it("accepts a ZWJ sequence", () => {
    expect(isValidEmoji("👨‍👩‍👧")).toBe(true);
  });

  // BUG-1 fixed in-lib (orchestrator follow-up): skin-tone modifiers now
  // accepted; flag pairs (regional indicators) covered by the RI clause.
  it('accepts skin-tone sequence "👍🏽" and flag pair "🇸🇦"', () => {
    expect(isValidEmoji("👍🏽")).toBe(true);
    expect(isValidEmoji("🇸🇦")).toBe(true);
  });

  it("rejects arbitrary text", () => {
    expect(isValidEmoji("abc")).toBe(false);
  });

  it("rejects bare digits", () => {
    expect(isValidEmoji("1")).toBe(false);
  });

  it("rejects the empty string", () => {
    expect(isValidEmoji("")).toBe(false);
  });
});

describe("formatReactionCount (ISSUE-127 C1)", () => {
  it("floors zero and negatives to '0'", () => {
    expect(formatReactionCount(0)).toBe("0");
    expect(formatReactionCount(-5)).toBe("0");
  });

  it("renders NaN as '0' (never the literal string 'NaN')", () => {
    expect(formatReactionCount(NaN)).toBe("0");
  });

  it("caps above 999 at '999+', keeps 999 and 42 exact", () => {
    expect(formatReactionCount(1000)).toBe("999+");
    expect(formatReactionCount(999)).toBe("999");
    expect(formatReactionCount(42)).toBe("42");
  });

  // BUG-2 fixed in-lib (orchestrator follow-up): guard is Number.isNaN now,
  // so Infinity reads as a huge count → "999+", while NaN stays "0".
  it('renders Infinity as "999+" (NaN guard does not collapse it)', () => {
    expect(formatReactionCount(Infinity)).toBe("999+");
    expect(formatReactionCount(-Infinity)).toBe("0");
  });
});
