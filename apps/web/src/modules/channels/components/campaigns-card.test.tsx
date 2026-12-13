// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CampaignsCard } from "./campaigns-card";

import type { Connection } from "../lib/api";
import type { Root } from "react-dom/client";

// The API client reads the app env at import; CI sets no NEXT_PUBLIC_* values.
vi.mock("../../../../env.client", () => ({ default: {} }));
vi.mock("@workspace/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("@workspace/ui-web/toast", () => ({
  toast: { add: vi.fn<() => void>() },
}));
vi.mock("~/lib/auth/client", () => ({
  authClient: { useSession: () => ({ data: null }) },
}));

const fetchMock = vi.fn<typeof fetch>();

const STATS = {
  recipients: 120,
  pending: 20,
  skipped: 3,
  optedOut: 3,
  queued: 97,
  sent: 90,
  delivered: 80,
  read: 41,
  failed: 7,
  replied: 12,
};

function campaign(overrides: Record<string, unknown>) {
  return {
    id: "camp-1",
    name: "Spring offer",
    connectionId: "conn-1",
    templateId: "tpl-1",
    templateName: "spring_offer",
    templateLanguage: "ar",
    parameters: ["20%"],
    segmentId: "seg-1",
    segmentName: "VIP",
    status: "running",
    statusReason: null,
    scheduledAt: "2026-12-09T08:00:00.000Z",
    startedAt: "2026-12-09T08:00:05.000Z",
    completedAt: null,
    createdAt: "2026-12-09T07:00:00.000Z",
    stats: STATS,
    ...overrides,
  };
}

/** Issue #531: delivery, read and reply counts per campaign. */
describe("CampaignsCard", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    // The cancel confirmation picks a dialog or a drawer by viewport.
    vi.stubGlobal(
      "matchMedia",
      (
        query: string,
      ): Pick<MediaQueryList, "matches" | "media"> &
        Record<"addEventListener" | "removeEventListener", () => void> => ({
        matches: true,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    );
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const render = async (campaigns: unknown[]) => {
    fetchMock.mockResolvedValue(Response.json({ campaigns }));
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <CampaignsCard
            organizationId="org-1"
            connections={[] as Connection[]}
          />
        </QueryClientProvider>,
      ),
    );
    await vi.waitFor(() =>
      expect(host.textContent).not.toContain("channels.campaigns.loadError"),
    );
  };

  it("shows each campaign's delivery, read and reply counts", async () => {
    await render([
      campaign({ statusReason: "messaging_limit" }),
      campaign({
        id: "camp-2",
        name: "Eid greeting",
        status: "scheduled",
        startedAt: null,
        stats: { ...STATS, recipients: 0 },
      }),
      campaign({
        id: "camp-3",
        name: "Old promo",
        status: "failed",
        statusReason: "template_unavailable",
      }),
    ]);
    await vi.waitFor(() => expect(host.textContent).toContain("Spring offer"));

    const rows = [...host.querySelectorAll("li")];
    expect(rows).toHaveLength(3);
    const [running, scheduled, failed] = rows;
    const counts = Object.fromEntries(
      [...running!.querySelectorAll("dl > div")].map((item) => [
        item.querySelector("dt")?.textContent,
        item.querySelector("dd")?.textContent,
      ]),
    );
    expect(counts).toEqual({
      "channels.campaigns.stats.recipients": "120",
      "channels.campaigns.stats.sent": "90",
      "channels.campaigns.stats.delivered": "80",
      "channels.campaigns.stats.read": "41",
      "channels.campaigns.stats.replied": "12",
      "channels.campaigns.stats.failed": "7",
      "channels.campaigns.stats.optedOut": "3",
    });
    expect(running!.textContent).toContain(
      "channels.campaigns.reasons.messagingLimit",
    );
    expect(running!.textContent).toContain("channels.campaigns.cancel");

    // Not started yet: no counts, still cancellable.
    expect(scheduled!.querySelector("dl")).toBeNull();
    expect(scheduled!.textContent).toContain("channels.campaigns.sendsAt");
    expect(scheduled!.textContent).toContain("channels.campaigns.cancel");

    expect(failed!.textContent).toContain(
      "channels.campaigns.reasons.templateUnavailable",
    );
    expect(failed!.textContent).not.toContain("channels.campaigns.cancel");
  });

  it("says so when there are no campaigns yet", async () => {
    await render([]);
    await vi.waitFor(() =>
      expect(host.textContent).toContain("channels.campaigns.empty"),
    );
    expect(host.textContent).toContain("channels.campaigns.new");
  });
});
