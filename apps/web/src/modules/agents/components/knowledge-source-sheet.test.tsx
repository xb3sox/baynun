// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getTranslation } from "@workspace/i18n/server";

import { describeSource } from "../lib/knowledge-state";
import { KnowledgeSourceSheet } from "./knowledge-source-sheet";

import type { KnowledgeSource } from "../lib/knowledge-api";
import type { SourceSheetProps } from "./knowledge-source-sheet";
import type { Root } from "react-dom/client";

/** One source's sheet: its schedule, its facts and what it offers. */

const state = vi.hoisted((): { t?: unknown } => ({}));

// Opening sheets and menus in jsdom runs past the defaults on a busy runner.
vi.setConfig({ testTimeout: 20_000 });

vi.mock("@workspace/i18n", async (original) => ({
  ...(await original<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({ t: state.t, i18n: { language: "en" } }),
}));

const NOW = Date.parse("2026-12-07T12:00:00Z");
const RIGHTS = { canAdd: true, canSync: true, canDelete: true };

const website = (
  overrides: Partial<KnowledgeSource> = {},
): KnowledgeSource => ({
  id: "src-1",
  name: "https://example.com",
  type: "url",
  status: "ready",
  totalChunks: 4,
  totalTokens: 100,
  createdAt: "2026-11-01T12:00:00Z",
  updatedAt: "2026-12-07T11:59:00Z",
  lastSyncedAt: "2026-12-01T12:00:00Z",
  metadata: { seedUrl: "https://example.com", pagesCount: 3 },
  storagePath: null,
  syncSchedule: "daily",
  nextSyncAt: "2026-12-08T12:00:00Z",
  ...overrides,
});

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  const { t } = await getTranslation({
    locale: "en",
    ns: ["dashboard", "common"],
  });
  state.t = t;
  vi.useFakeTimers({ now: NOW });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
});

const show = (
  source: KnowledgeSource,
  props: Partial<
    Pick<SourceSheetProps, "canSchedule" | "rights" | "onAdd" | "onEdit">
  > & { flag?: "unreadable" | "duplicate" } = {},
) => {
  const { rights = RIGHTS, flag } = props;
  const description = describeSource(source, {
    now: NOW,
    isRetrying: false,
    health: {
      flags: new Map(
        flag ? [[source.id, [{ kind: flag, reason: "x", fix: "y" }]]] : [],
      ),
      isChecking: false,
    },
    rights,
  });
  return act(async () =>
    root.render(
      <KnowledgeSourceSheet
        row={{ source, description }}
        rights={rights}
        canSchedule={"canSchedule" in props ? props.canSchedule : true}
        billingHref="/dashboard/acme/settings/billing"
        workspaceSlug="acme"
        isSavingSchedule={false}
        isPublishing={false}
        onScheduleChange={() => undefined}
        onPublishChange={() => undefined}
        onRetry={() => undefined}
        onEdit={props.onEdit ?? (() => undefined)}
        onDelete={() => undefined}
        onAdd={props.onAdd ?? (() => undefined)}
        onOpenOther={() => undefined}
        onClose={() => undefined}
        finalFocus={() => null}
      />,
    ),
  );
};

const sheet = () => document.querySelector('[role="dialog"]');
const text = () => sheet()?.textContent ?? "";
const schedule = () =>
  sheet()?.querySelector<HTMLButtonElement>("[data-slot=select-trigger]");
const picked = () =>
  schedule()?.querySelector("[data-slot=select-value]")?.textContent;
/** The value beside a label in the list of facts; undefined without one. */
const fact = (label: string) =>
  [...(sheet()?.querySelectorAll("dt") ?? [])].find(
    (term) => term.textContent === label,
  )?.nextElementSibling?.textContent;
const button = (name: string) =>
  [...(sheet()?.querySelectorAll("button") ?? [])].find(
    (item) => item.textContent === name,
  );

describe("the refresh schedule", () => {
  it("lets an entitled plan pick a schedule, with no upgrade hint", async () => {
    await show(website());
    expect(schedule()?.disabled).toBe(false);
    expect(picked()).toBe("Every day");
    expect(text()).not.toContain("Upgrade");
    expect(fact("Next refresh")).toContain("Dec 8, 2026");
  });

  it("disables the control with an upgrade hint on a plan without it", async () => {
    await show(website({ syncSchedule: null, nextSyncAt: null }), {
      canSchedule: false,
    });
    expect(schedule()?.disabled).toBe(true);
    expect(picked()).toBe("Manually");
    // The hint is read out with the control, and leads to the plans.
    const hint = document.getElementById(
      schedule()?.getAttribute("aria-describedby") ?? "",
    );
    expect(hint?.textContent).toContain(
      "Upgrade to Starter to refresh this website automatically.",
    );
    expect(hint?.querySelector("a")?.getAttribute("href")).toBe(
      "/dashboard/acme/settings/billing",
    );
    expect(fact("Next refresh")).toBeUndefined();
  });

  it("shows no upgrade hint while the plan is unknown", async () => {
    await show(website(), { canSchedule: undefined });
    expect(schedule()?.disabled).toBe(true);
    expect(text()).not.toContain("Upgrade");
  });

  it("shows waiting, never a past time, when the refresh is overdue", async () => {
    await show(website({ nextSyncAt: "2026-12-07T09:00:00Z" }));
    expect(fact("Next refresh")).toBe("Waiting to start");
  });

  it("turns a passed refresh time into waiting without new data", async () => {
    await show(website({ nextSyncAt: "2026-12-07T12:01:00Z" }));
    expect(fact("Next refresh")).toContain("Dec 7, 2026");
    await act(async () => vi.advanceTimersByTime(2 * 60_000));
    expect(fact("Next refresh")).toBe("Waiting to start");
  });

  it("tells somebody who may only read, without a control", async () => {
    await show(website(), {
      rights: { canAdd: false, canSync: false, canDelete: false },
    });
    expect(text()).toContain("Refresh frequencyEvery day");
    expect(schedule()).toBeNull();
    expect(text()).not.toContain("Upgrade");
  });

  it("is not there for sources that are never read again", async () => {
    await show(website({ type: "text", metadata: null, syncSchedule: null }));
    expect(schedule()).toBeNull();
  });
});

describe("the facts", () => {
  it("are the pages and when a website was last read", async () => {
    await show(website());
    expect(fact("Pages")).toBe("3");
    // Our own unit: it tells the owner nothing.
    expect(fact("Sections")).toBeUndefined();
    expect(fact("Added")).toContain("Nov 1, 2026");
    // Not `updatedAt`: that moves on any edit.
    expect(fact("Last refresh")).toContain("Dec 1, 2026");
  });

  it("leave out the last refresh of a website never read", async () => {
    await show(website({ lastSyncedAt: null }));
    expect(fact("Last refresh")).toBeUndefined();
  });

  it("leave out the last refresh of a website still being read", async () => {
    await show(website({ status: "indexing" }));
    expect(fact("Last refresh")).toBeUndefined();
    expect(fact("Sections")).toBeUndefined();
  });

  it("show the size of a file, and no pages", async () => {
    await show(
      website({
        type: "file",
        name: "menu.pdf",
        storagePath: "x/menu.pdf",
        metadata: { sizeBytes: 2_000 },
      }),
    );
    expect(fact("Size")).toBe("2 kB");
    expect(fact("Pages")).toBeUndefined();
    expect(fact("Last refresh")).toBeUndefined();
  });
});

describe("one problem, with advice that fits the kind of source", () => {
  it.each([
    [
      "file",
      "Probably a scan. Upload a text version, or paste the text.",
      "Upload another file",
      "files",
    ],
    [
      "url",
      "Text in pictures can't be read. Paste it as text.",
      "Paste the text",
      "text",
    ],
    [
      "text",
      "Too short to answer from. Replace it with a longer text.",
      "Add a longer text",
      "text",
    ],
  ])("sends a %s that cannot be read to the right tab", async (...row) => {
    const [type, advice, action, tab] = row;
    const onAdd = vi.fn<SourceSheetProps["onAdd"]>();
    await show(website({ type }), { flag: "unreadable", onAdd });
    expect(text()).toContain("Almost no readable text was found.");
    expect(text()).toContain(advice);
    await act(async () => button(action)?.click());
    expect(onAdd).toHaveBeenCalledExactlyOnceWith(tab);
  });

  it("opens the answers of a Q&A set that are too short", async () => {
    const onEdit = vi.fn<SourceSheetProps["onEdit"]>();
    const source = website({ type: "qa", metadata: null });
    await show(source, { flag: "unreadable", onEdit });
    expect(text()).toContain("The answers are too short to help.");
    // Offered once: where the problem is, not at the bottom as well.
    expect(button("Edit")).toBeUndefined();
    await act(async () => button("Edit the answers")?.click());
    expect(onEdit).toHaveBeenCalledExactlyOnceWith(source);
  });

  it("offers both ways out for a scan: another file, or its text", async () => {
    const onAdd = vi.fn<SourceSheetProps["onAdd"]>();
    await show(website({ type: "file" }), { flag: "unreadable", onAdd });
    expect(button("Upload another file")).toBeDefined();
    await act(async () => button("Paste the text")?.click());
    expect(onAdd).toHaveBeenCalledExactlyOnceWith("text");
  });

  it("tells a member whom to ask, and offers no fix", async () => {
    await show(website(), {
      flag: "unreadable",
      rights: { canAdd: false, canSync: false, canDelete: false },
    });
    expect(text()).toContain("Ask an admin to fix this.");
    expect(button("Paste the text")).toBeUndefined();
  });

  it("offers to read a failed file again, and text to be added again", async () => {
    const failed = { status: "failed", lastError: "No readable text" };
    await show(website({ ...failed, type: "file", metadata: null }));
    expect(button("Process again")).toBeDefined();
    expect(text()).not.toContain("Delete this source and add it again.");

    await show(website({ ...failed, type: "text", metadata: null }));
    expect(button("Process again")).toBeUndefined();
    expect(text()).toContain("Delete this source and add it again.");
  });

  it("sends a scan that failed to the text tab, since reading it again finds no text", async () => {
    const onAdd = vi.fn<SourceSheetProps["onAdd"]>();
    const lastError = "No extractable text found in document";
    await show(
      website({ status: "failed", lastError, type: "file", metadata: null }),
      { onAdd },
    );
    expect(text()).toContain("If it's a scan, paste the text.");
    // Still there for who wants it, but it is not the way out.
    expect(button("Process again")).toBeDefined();
    await act(async () => button("Paste the text")?.click());
    expect(onAdd).toHaveBeenCalledExactlyOnceWith("text");
  });

  it("keeps saying that the previous version answers when a refresh fails", async () => {
    await show(website({ refreshFailed: true }));
    expect(text()).toContain("Needs attention");
    expect(text()).toContain(
      "The last refresh failed. Your agent still answers from the previous version.",
    );
    expect(button("Refresh now")).toBeDefined();
  });
});
