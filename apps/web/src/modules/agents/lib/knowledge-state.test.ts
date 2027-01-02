import { describe, expect, it } from "vitest";

import { describeSource, filterRows } from "./knowledge-state";

import type { SourceHealthFlag } from "./knowledge-health";
import type { HealthAnswers, SourceRights } from "./knowledge-state";

const NOW = Date.parse("2026-12-07T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const file = {
  id: "s1",
  name: "menu.pdf",
  type: "file",
  status: "ready",
  updatedAt: ago(1),
  metadata: null,
  storagePath: "org/agent/menu.pdf",
};
const text = { ...file, type: "text", storagePath: null };
const qa = { ...text, type: "qa" };
const website = {
  ...text,
  name: "https://example.com",
  type: "url",
  metadata: { seedUrl: "https://example.com" },
};

const ALL: SourceRights = { canAdd: true, canSync: true, canDelete: true };
const NONE: SourceRights = { canAdd: false, canSync: false, canDelete: false };

const CONFLICT: SourceHealthFlag = {
  kind: "conflicting",
  reason: "x",
  fix: "y",
  relatedSource: { id: "s2", name: "Old menu" },
};

/** The check has answered, and has something against these sources. */
const flagged = (...ids: string[]): HealthAnswers => {
  const flags = new Map<string, readonly SourceHealthFlag[]>([["s1", []]]);
  for (const id of ids) flags.set(id, [CONFLICT]);
  return { flags, isChecking: false };
};
const HEALTHY = flagged();
const CHECKING: HealthAnswers = { flags: new Map(), isChecking: true };

const describeIt = (
  source: Parameters<typeof describeSource>[0],
  {
    rights = ALL,
    health = HEALTHY,
    isRetrying = false,
  }: {
    rights?: SourceRights;
    health?: HealthAnswers;
    isRetrying?: boolean;
  } = {},
) => describeSource(source, { now: NOW, isRetrying, health, rights });

describe("describeSource: the one word on a source", () => {
  it("is ready only once the health check has nothing against it", () => {
    expect(describeIt(file)).toMatchObject({ state: "ready", problem: null });
    expect(describeIt(file, { health: flagged("s1") })).toMatchObject({
      state: "attention",
      problem: { kind: "conflicting", other: { id: "s2", name: "Old menu" } },
    });
  });

  it("says nothing yet while the check runs, never ready first", () => {
    expect(describeIt(file, { health: CHECKING }).state).toBeNull();
    // It answered for this one before, and asks again after a change.
    expect(
      describeIt(file, { health: { ...HEALTHY, isChecking: true } }).state,
    ).toBe("ready");
    // A check that failed is let go: the list still works.
    expect(
      describeIt(file, { health: { ...CHECKING, isChecking: false } }).state,
    ).toBe("ready");
  });

  it("does not wait for the check when the source is not ready", () => {
    expect(
      describeIt({ ...file, status: "indexing" }, { health: CHECKING }).state,
    ).toBe("processing");
    expect(
      describeIt({ ...file, status: "failed" }, { health: CHECKING }).state,
    ).toBe("failed");
  });

  it("asks for attention when a refresh failed, before anything else", () => {
    const stale = {
      ...website,
      refreshFailed: true,
      latestJob: { status: "failed", error: "The website did not answer." },
    };
    expect(describeIt(stale, { health: flagged("s1") })).toMatchObject({
      state: "attention",
      problem: {
        kind: "refreshFailed",
        reason: "The website did not answer.",
      },
    });
  });

  it("calls a source slow after 30 minutes, and still processing", () => {
    const reading = { ...file, status: "indexing" };
    expect(describeIt({ ...reading, updatedAt: ago(30) }).problem).toBeNull();
    expect(describeIt({ ...reading, updatedAt: ago(31) })).toMatchObject({
      state: "processing",
      problem: { kind: "slow" },
    });
  });

  it("is processing the moment somebody asks to read it again", () => {
    expect(
      describeIt(
        { ...file, status: "failed", lastError: "x" },
        { isRetrying: true },
      ),
    ).toEqual({
      state: "processing",
      problem: null,
      actions: { retry: false, refresh: false, edit: false, remove: false },
    });
  });
});

describe("describeSource: what can be done", () => {
  const actions = (...input: Parameters<typeof describeIt>) =>
    Object.entries(describeIt(...input).actions)
      .filter(([, isOffered]) => isOffered)
      .map(([name]) => name);

  it("offers what fits the kind of source", () => {
    expect(actions(file)).toEqual(["remove"]);
    expect(actions(text)).toEqual(["remove"]);
    expect(actions(qa)).toEqual(["edit", "remove"]);
    expect(actions(website)).toEqual(["refresh", "remove"]);
  });

  it("reads a failed file or website again, but not text or Q&A", () => {
    const failed = { status: "failed", lastError: "x" };
    expect(actions({ ...file, ...failed })).toEqual(["retry", "remove"]);
    expect(actions({ ...website, ...failed })).toEqual(["retry", "remove"]);
    for (const kept of [text, qa]) {
      expect(actions({ ...kept, ...failed })).toEqual(["remove"]);
      expect(describeIt({ ...kept, ...failed }).problem).toEqual({
        kind: "failed",
        reason: "x",
        canReadAgain: false,
      });
    }
  });

  it("offers a stuck source again only when it never started", () => {
    // The API refuses to process one that claims to be indexing.
    const stuck = { ...file, updatedAt: ago(31) };
    expect(actions({ ...stuck, status: "pending" })).toEqual([
      "retry",
      "remove",
    ]);
    expect(actions({ ...stuck, status: "indexing" })).toEqual(["remove"]);
  });

  it("offers nothing to somebody who may only read", () => {
    for (const source of [file, text, qa, website]) {
      for (const status of ["ready", "failed", "pending", "indexing"]) {
        expect(actions({ ...source, status }, { rights: NONE })).toEqual([]);
      }
    }
  });
});

const row = (
  name: string,
  type: string,
  state: "ready" | "attention" | "failed",
  integration?: string,
) => ({
  source: { name, type, metadata: integration ? { integration } : null },
  description: { state },
});

describe("filterRows", () => {
  const rows = [
    row("menu.pdf", "file", "ready"),
    row("https://example.com", "url", "attention"),
    row("Shop", "url", "ready", "salla"),
    row("سياسة الاسترجاع", "text", "attention"),
  ];
  const names = (filters: Partial<Parameters<typeof filterRows>[1]>) =>
    filterRows(rows, {
      query: "",
      origin: undefined,
      states: [],
      ...filters,
    }).map(({ source }) => source.name);

  it("keeps every row while nothing is asked", () => {
    expect(names({})).toHaveLength(4);
  });

  it("narrows by type, and tells a synced store from a website", () => {
    expect(names({ origin: "url" })).toEqual(["https://example.com"]);
    expect(names({ origin: "salla" })).toEqual(["Shop"]);
  });

  it("narrows by status, search and type together", () => {
    expect(names({ states: ["attention"] })).toEqual([
      "https://example.com",
      "سياسة الاسترجاع",
    ]);
    expect(names({ states: ["attention"], query: "الاسترجاع" })).toEqual([
      "سياسة الاسترجاع",
    ]);
    expect(names({ states: ["ready"], origin: "text" })).toEqual([]);
  });

  it("keeps any of several states, and never one that is not known yet", () => {
    const list = [
      row("broken.pdf", "file", "failed"),
      row("menu.pdf", "file", "ready"),
      row("scan.pdf", "file", "attention"),
      { ...row("new.pdf", "file", "ready"), description: { state: null } },
    ];
    const left = filterRows(list, {
      query: "",
      origin: undefined,
      states: ["attention", "failed"],
    });
    expect(left.map(({ source }) => source.name)).toEqual([
      "broken.pdf",
      "scan.pdf",
    ]);
  });
});
