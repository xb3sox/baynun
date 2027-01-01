// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { inbox } from "./api";
import { mount, unmountAll } from "./test-dom";
import { useListFilters } from "./use-list-filters";

import type { InboxView } from "./state";
import type { ListFilters } from "./use-list-filters";

vi.mock("~/lib/api/client", () => ({ api: {} }));
vi.mock("@workspace/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@workspace/i18n")>()),
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en" },
  }),
}));
vi.mock("~/modules/common/records/use-workspace-lookups", () => ({
  useAgents: () => ({
    agents: [
      { id: "agent-1", name: "Support" },
      { id: "agent-2", name: "Sales" },
    ],
  }),
}));

const ORG = "org-1";
const labels = [
  { id: "label-1", name: "Billing", color: "info" as const },
  { id: "label-2", name: "VIP", color: "success" as const },
];

const staffOf = (userId: string, name: string) => ({
  userId,
  name,
  email: `${userId}@example.com`,
  role: "member",
  image: null,
  online: true,
  maxOpenConversations: null,
  openConversations: 0,
});

interface Hook {
  result: { current: ListFilters };
}

const keys = ({ result }: Hook) =>
  result.current.groups.map((group) => group.key);

describe("the inbox filters", () => {
  let client: QueryClient;

  beforeEach(() => {
    client = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } },
    });
    client.setQueryData(inbox.queries.labels(ORG).queryKey, { labels });
    client.setQueryData(inbox.queries.customStatuses(ORG).queryKey, {
      customStatuses: [],
    });
    client.setQueryData(inbox.queries.teams(ORG).queryKey, {
      teams: [],
      agents: [],
      staff: [staffOf("nora", "Nora"), staffOf("omar", "")],
    });
  });
  afterEach(unmountAll);

  async function use(view: InboxView = "open"): Promise<Hook> {
    const seen: ListFilters[] = [];
    const Probe = () => {
      const filters = useListFilters(ORG, view);
      useEffect(() => {
        seen.push(filters);
      });
      return null;
    };
    await mount(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    );
    return {
      result: {
        get current() {
          const last = seen.at(-1);
          if (!last) throw new Error("Not rendered yet");
          return last;
        },
      },
    };
  }

  it("asks the server for what was picked, one chip each", async () => {
    const hook = await use();
    act(() =>
      hook.result.current.onChange({
        label: ["label-1"],
        channel: ["whatsapp"],
        assignee: ["omar"],
      }),
    );
    act(() => hook.result.current.setUnreadOnly(true));
    expect(hook.result.current.params).toMatchObject({
      labelId: "label-1",
      channel: "whatsapp",
      assignee: "omar",
      unread: true,
    });
    expect(hook.result.current.applied.map(({ label }) => label)).toEqual([
      "inbox.filter.assignee: omar@example.com",
      "inbox.filter.channel: inbox.channels.whatsapp",
      "inbox.filter.label: Billing",
      "inbox.filter.unreadChip",
    ]);
  });

  it("takes off one filter with its chip, and all of them at once", async () => {
    const hook = await use();
    act(() =>
      hook.result.current.onChange({
        label: ["label-1"],
        channel: ["whatsapp"],
      }),
    );
    act(() =>
      hook.result.current.applied
        .find(({ key }) => key === "label")
        ?.onRemove(),
    );
    expect(hook.result.current.params).toMatchObject({
      labelId: undefined,
      channel: "whatsapp",
    });
    act(() => hook.result.current.clear());
    expect(hook.result.current.applied).toEqual([]);
  });

  it("forgets a label that was deleted", async () => {
    const hook = await use();
    act(() => hook.result.current.onChange({ label: ["label-gone"] }));
    expect(hook.result.current.params.labelId).toBeUndefined();
    expect(hook.result.current.applied).toEqual([]);
  });

  it("asks for a person only where the view leaves it open", async () => {
    expect(keys(await use("open"))).toContain("assignee");
    expect(keys(await use("mine"))).not.toContain("assignee");
    expect(keys(await use("unassigned"))).not.toContain("assignee");
    // Nothing to choose from: not offered.
    expect(keys(await use("open"))).not.toContain("team");
  });
});
