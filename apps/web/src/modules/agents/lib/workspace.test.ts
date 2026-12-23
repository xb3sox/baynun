import { describe, expect, it } from "vitest";

import { DEPLOY_CHANNELS, deployChannelFromHash } from "./deploy";
import { filterSources, knowledgeFreshness } from "./knowledge";

const source = (
  overrides: Partial<{
    name: string;
    type: string;
    status: string;
    createdAt: string;
    lastSyncedAt: string | null;
  }> = {},
) => ({
  name: "Prices",
  type: "text",
  status: "ready",
  createdAt: "2026-10-01T12:00:00Z",
  lastSyncedAt: "2026-12-01T12:00:00Z" as string | null,
  ...overrides,
});

describe("filterSources", () => {
  it("finds a source despite Arabic spelling variants without changing the displayed name", () => {
    const policy = source({ name: "سِيَاسَة الإسْـتِبْدَال", type: "text" });
    expect(
      filterSources([policy], { query: "سياسه الاستبدال", kind: "all" }),
    ).toEqual([policy]);
  });
  const sources = [
    source({ name: "https://Example.com", type: "url" }),
    source({ name: "menu.pdf", type: "file" }),
    source({ name: "Opening hours" }),
    source({ name: "FAQ", type: "qa" }),
  ];

  it("keeps everything with no search and every type", () => {
    expect(filterSources(sources, { query: "  ", kind: "all" })).toEqual(
      sources,
    );
  });

  it("matches the name case-insensitively", () => {
    expect(
      filterSources(sources, { query: "example", kind: "all" }).map(
        (item) => item.name,
      ),
    ).toEqual(["https://Example.com"]);
  });

  it("filters by kind, treating unknown types as text", () => {
    expect(
      filterSources([...sources, source({ name: "x", type: "inline" })], {
        query: "",
        kind: "text",
      }).map((item) => item.name),
    ).toEqual(["Opening hours", "x"]);
  });

  it("combines search and kind", () => {
    expect(filterSources(sources, { query: "menu", kind: "qa" })).toEqual([]);
  });
});

describe("knowledgeFreshness", () => {
  it("is empty with no sources", () => {
    expect(knowledgeFreshness([])).toEqual({ kind: "empty" });
  });

  it("is pending while nothing is ready", () => {
    expect(knowledgeFreshness([source({ status: "indexing" })])).toEqual({
      kind: "pending",
    });
  });

  it("is pending while one source is still read and the others failed", () => {
    expect(
      knowledgeFreshness([
        source({ status: "failed" }),
        source({ status: "pending" }),
      ]),
    ).toEqual({ kind: "pending" });
  });

  it("is failed when every source failed", () => {
    expect(
      knowledgeFreshness([
        source({ status: "failed" }),
        source({ status: "failed" }),
      ]),
    ).toEqual({ kind: "failed" });
  });

  it("reports the newest ready source's last reading", () => {
    expect(
      knowledgeFreshness([
        source({ lastSyncedAt: "2026-11-01T00:00:00Z" }),
        source({ lastSyncedAt: "2026-12-03T00:00:00Z" }),
        source({ status: "failed", lastSyncedAt: "2026-12-06T00:00:00Z" }),
      ]),
    ).toEqual({ kind: "synced", at: "2026-12-03T00:00:00Z" });
  });

  it("ignores edits that are not a reading", () => {
    const edited = {
      ...source({ lastSyncedAt: "2026-11-01T00:00:00Z" }),
      updatedAt: "2026-12-06T00:00:00Z",
    };
    expect(knowledgeFreshness([edited])).toEqual({
      kind: "synced",
      at: "2026-11-01T00:00:00Z",
    });
  });

  it("falls back to when a ready source was added if it has no reading time", () => {
    expect(knowledgeFreshness([source({ lastSyncedAt: null })])).toEqual({
      kind: "synced",
      at: "2026-10-01T12:00:00Z",
    });
  });
});

describe("deployChannelFromHash", () => {
  it("lists the website widget first", () => {
    expect(DEPLOY_CHANNELS[0]).toBe("website");
  });

  it("opens WhatsApp for the old channels link", () => {
    expect(deployChannelFromHash("#channels")).toBe("whatsapp");
  });

  it("defaults to the website widget", () => {
    expect(deployChannelFromHash("")).toBe("website");
    expect(deployChannelFromHash("#other")).toBe("website");
  });
});
