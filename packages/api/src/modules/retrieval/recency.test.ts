import { describe, expect, it } from "vitest";

import { demoteOutdatedChunks, isSameTopic } from "./recency";

import type { VectorSearchResult } from "../core/contracts";

const OLD = "2025-01-01T00:00:00.000Z";
const NEW = "2026-06-01T00:00:00.000Z";

function chunk(
  chunkId: string,
  sourceId: string,
  content: string,
  sourceDate?: string,
): VectorSearchResult {
  return { chunkId, sourceId, content, score: 1, sourceDate };
}

describe("isSameTopic", () => {
  it("matches near-identical Arabic text and rejects unrelated text", () => {
    expect(
      isSameTopic(
        "سياسة الإرجاع: يمكن إرجاع المنتج خلال 14 يوما من الاستلام",
        "سياسة الإرجاع: يمكن إرجاع المنتج خلال 30 يوما من الاستلام",
      ),
    ).toBe(true);
    expect(
      isSameTopic(
        "سياسة الإرجاع: يمكن إرجاع المنتج خلال 14 يوما",
        "ساعات العمل من التاسعة صباحا حتى الخامسة مساء",
      ),
    ).toBe(false);
  });
});

describe("demoteOutdatedChunks", () => {
  it("ranks an older chunk below a newer one on the same topic", () => {
    const ranked = demoteOutdatedChunks([
      chunk(
        "old",
        "src_old",
        "Returns are accepted within 14 days of delivery",
        OLD,
      ),
      chunk(
        "hours",
        "src_hours",
        "We are open from 9am to 5pm on weekdays",
        OLD,
      ),
      chunk(
        "new",
        "src_new",
        "Returns are accepted within 30 days of delivery",
        NEW,
      ),
    ]);
    expect(ranked.map((c) => c.chunkId)).toEqual(["new", "old", "hours"]);
  });

  it("promotes a newer chunk ranked past the limit over an outdated one", () => {
    const ranked = demoteOutdatedChunks(
      [
        chunk(
          "old",
          "src_old",
          "Returns are accepted within 14 days of delivery",
          OLD,
        ),
        chunk("hours", "src_hours", "We are open from 9am to 5pm", OLD),
        chunk(
          "new",
          "src_new",
          "Returns are accepted within 30 days of delivery",
          NEW,
        ),
      ],
      2,
    );
    expect(ranked.map((c) => c.chunkId)).toEqual(["new", "old"]);
  });

  it("keeps the order when the newer chunk already ranks first", () => {
    const input = [
      chunk(
        "new",
        "src_new",
        "Returns are accepted within 30 days of delivery",
        NEW,
      ),
      chunk(
        "old",
        "src_old",
        "Returns are accepted within 14 days of delivery",
        OLD,
      ),
    ];
    expect(demoteOutdatedChunks(input).map((c) => c.chunkId)).toEqual([
      "new",
      "old",
    ]);
  });

  it("leaves unrelated, undated and same-source chunks in place", () => {
    const input = [
      chunk(
        "a",
        "src_a",
        "Returns are accepted within 14 days of delivery",
        OLD,
      ),
      chunk("b", "src_b", "Returns are accepted within 30 days of delivery"),
      chunk(
        "c",
        "src_a",
        "Returns are accepted within 30 days of delivery",
        NEW,
      ),
      chunk("d", "src_d", "We are open from 9am to 5pm on weekdays", NEW),
    ];
    expect(demoteOutdatedChunks(input).map((c) => c.chunkId)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });
});
