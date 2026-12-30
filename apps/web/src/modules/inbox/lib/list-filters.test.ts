import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { appointments } from "~/modules/appointments/lib/api";

import { inbox } from "./api";

vi.mock("~/lib/api/utils", () => ({ getBaseUrl: () => "http://test.local" }));

const fetchMock = vi.fn<typeof fetch>();

const requested = () => {
  const [input] = fetchMock.mock.lastCall ?? [];
  return new URL(input instanceof Request ? input.url : String(input));
};

type ListParams = Parameters<typeof inbox.queries.conversations>[0];

const list = (params: Partial<ListParams> = {}) =>
  inbox.queries.conversations({
    organizationId: "org-1",
    view: "open",
    search: "",
    ...params,
  });

describe("reads for the inbox screens", () => {
  let client: QueryClient;

  beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    fetchMock.mockImplementation(async () =>
      Response.json({ conversations: [], appointments: [], nextCursor: null }),
    );
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    client.clear();
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it("sends every filter to the API", async () => {
    await client.fetchInfiniteQuery(
      list({
        channel: "whatsapp",
        agentId: "agent-1",
        assignee: "nora",
        unread: true,
      }),
    );
    expect(Object.fromEntries(requested().searchParams)).toEqual({
      status: "open",
      channel: "whatsapp",
      agentId: "agent-1",
      assignee: "nora",
      unread: "true",
      limit: "25",
    });
  });

  it("sends no filter that is off", async () => {
    await client.fetchInfiniteQuery(list({ unread: false }));
    expect(Object.fromEntries(requested().searchParams)).toEqual({
      status: "open",
      limit: "25",
    });
  });

  it("keeps the Mine view the reader's own, whoever is picked", async () => {
    await client.fetchInfiniteQuery(list({ view: "mine", assignee: "nora" }));
    expect(requested().searchParams.get("assignee")).toBe("me");
  });

  it("keeps a separate list for each filter", () => {
    const keys = [
      list(),
      list({ channel: "email" }),
      list({ agentId: "agent-1" }),
      list({ assignee: "nora" }),
      list({ unread: true }),
    ].map(({ queryKey }) => JSON.stringify(queryKey));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("reads one conversation's latest appointment requests", async () => {
    const query = appointments.queries.forConversation("org-1", "conv-1");
    await expect(client.fetchQuery(query)).resolves.toEqual([]);
    expect(requested().pathname).toBe("/api/organizations/org-1/appointments");
    expect(Object.fromEntries(requested().searchParams)).toEqual({
      conversationId: "conv-1",
      limit: "3",
    });
    // An update to an appointment refreshes everything under "list".
    expect(query.queryKey.slice(0, 3)).toEqual([
      ...appointments.key("org-1"),
      "list",
    ]);
  });
});
