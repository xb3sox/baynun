// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KnowledgeSourceList } from "./knowledge-source-list";

import type { KnowledgeSource } from "../lib/knowledge-api";
import type { Root } from "react-dom/client";

vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { time?: string }) =>
      options?.time ? `${key}:${options.time}` : key,
    i18n: { language: "en" },
  }),
}));
vi.mock("~/lib/auth/client", () => ({
  authClient: {
    organization: { checkRolePermission: () => true },
  },
}));
vi.mock("~/modules/organization/hooks/use-active-organization", () => ({
  useActiveOrganization: () => ({ activeMember: { role: "owner" } }),
}));
vi.mock("../hooks/use-reason-text", () => ({
  useReasonText: () => (reason: string | null | undefined) => reason ?? "",
}));

const NOW = Date.parse("2026-12-07T12:00:00Z");

const website = (
  overrides: Partial<KnowledgeSource> = {},
): KnowledgeSource => ({
  id: "src-1",
  name: "https://example.com",
  type: "url",
  status: "ready",
  totalChunks: 4,
  totalTokens: 100,
  createdAt: "2026-12-01T12:00:00Z",
  updatedAt: "2026-12-01T12:00:00Z",
  lastSyncedAt: "2026-12-01T12:00:00Z",
  metadata: { seedUrl: "https://example.com", pagesCount: 3 },
  storagePath: null,
  syncSchedule: "daily",
  nextSyncAt: "2026-12-08T12:00:00Z",
  ...overrides,
});

describe("KnowledgeSourceList schedule", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
  });

  const render = async (
    source: KnowledgeSource,
    canSchedule: boolean | undefined,
  ) => {
    await act(async () =>
      root.render(
        <KnowledgeSourceList
          sources={[source]}
          now={NOW}
          retryingIds={new Set()}
          canSchedule={canSchedule}
          savingScheduleIds={new Set()}
          onScheduleChange={() => undefined}
          publishingIds={new Set()}
          onPublishChange={() => undefined}
          onRetry={() => undefined}
          onEdit={() => undefined}
          onDelete={() => undefined}
        />,
      ),
    );
  };

  const trigger = () =>
    host.querySelector<HTMLButtonElement>("[data-slot=select-trigger]");

  it("lets an entitled plan pick a schedule, with no upgrade hint", async () => {
    await render(website(), true);
    expect(trigger()).not.toBeNull();
    expect(trigger()?.disabled).toBe(false);
    expect(host.textContent).toContain("agents.sources.schedule.daily");
    expect(host.textContent).not.toContain(
      "agents.sources.schedule.upgradeHint",
    );
    expect(host.textContent).toContain("agents.sources.list.nextSync:");
  });

  it("disables the control with an upgrade hint on a plan without it", async () => {
    await render(website({ syncSchedule: null, nextSyncAt: null }), false);
    expect(trigger()?.disabled).toBe(true);
    expect(host.textContent).toContain("agents.sources.schedule.manual");
    expect(host.textContent).toContain("agents.sources.schedule.upgradeHint");
    expect(host.textContent).not.toContain("agents.sources.list.nextSync");
  });

  it("shows pending, never a past time, when the refresh is overdue", async () => {
    await render(website({ nextSyncAt: "2026-12-07T09:00:00Z" }), true);
    expect(host.textContent).toContain("agents.sources.list.nextSyncPending");
    expect(host.textContent).not.toContain("agents.sources.list.nextSync:");
  });

  it("turns a passed refresh time into pending without new data", async () => {
    await render(website({ nextSyncAt: "2026-12-07T12:01:00Z" }), true);
    expect(host.textContent).toContain("agents.sources.list.nextSync:");
    await act(async () => vi.advanceTimersByTime(2 * 60_000));
    expect(host.textContent).toContain("agents.sources.list.nextSyncPending");
    expect(host.textContent).not.toContain("agents.sources.list.nextSync:");
  });

  it("shows no upgrade hint while the plan is unknown", async () => {
    await render(website(), undefined);
    expect(trigger()?.disabled).toBe(true);
    expect(host.textContent).not.toContain(
      "agents.sources.schedule.upgradeHint",
    );
  });

  it("shows a ready website's page count and last sync", async () => {
    await render(website(), true);
    expect(host.textContent).toContain("agents.sources.list.pages");
    expect(host.textContent).toContain("agents.sources.list.lastSync:");
  });

  it("shows no last sync for a website never read successfully", async () => {
    await render(website({ lastSyncedAt: null }), true);
    expect(host.textContent).not.toContain("agents.sources.list.lastSync");
  });

  it("shows no last sync for a website still being read", async () => {
    await render(website({ status: "indexing" }), true);
    expect(host.textContent).not.toContain("agents.sources.list.lastSync");
  });

  it("offers no schedule for sources that are never read again", async () => {
    await render(
      website({ type: "text", metadata: null, syncSchedule: null }),
      true,
    );
    expect(trigger()).toBeNull();
  });
});
