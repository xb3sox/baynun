import { beforeEach, describe, expect, it, vi } from "vitest";

import { agents } from "./api";

const calls = vi.hoisted(() => ({
  list: vi.fn<(args: unknown) => Promise<Response>>(),
  stats: vi.fn<(args: unknown) => Promise<Response>>(),
  detail: vi.fn<(args: unknown) => Promise<Response>>(),
}));

vi.mock("~/lib/api/client", () => ({
  api: {
    organizations: {
      ":id": {
        agents: { $get: calls.list, ":agentId": { $get: calls.detail } },
        overview: { agents: { $get: calls.stats } },
      },
    },
  },
}));

const json = (body: unknown, status = 200) =>
  Promise.resolve(Response.json(body, { status }));

describe("agent queries (#97)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reads the list through the typed client", async () => {
    calls.list.mockReturnValue(json({ agents: [], nextCursor: null }));
    const query = agents.queries.list("org_1");

    expect(query.queryKey).toEqual(["agents", "org_1"]);
    await expect(query.queryFn?.({} as never)).resolves.toEqual({
      agents: [],
      nextCursor: null,
    });
    expect(calls.list).toHaveBeenCalledWith({
      param: { id: "org_1" },
      query: {},
    });
  });

  it("reads stats and detail through the typed client", async () => {
    calls.stats.mockReturnValue(json({ days: 30, agents: [] }));
    calls.detail.mockReturnValue(json({ agent: { id: "a_1" } }));

    await agents.queries.stats("org_1").queryFn?.({} as never);
    await agents.queries.detail("org_1", "a_1").queryFn?.({} as never);

    expect(calls.stats).toHaveBeenCalledWith({ param: { id: "org_1" } });
    expect(calls.detail).toHaveBeenCalledWith({
      param: { id: "org_1", agentId: "a_1" },
    });
  });

  it("keeps the HTTP status on a failed read", async () => {
    calls.list.mockReturnValue(json({ message: "nope" }, 403));

    await expect(
      agents.queries.list("org_1").queryFn?.({} as never),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("does not read a detail without both ids", () => {
    expect(agents.queries.detail("", "a_1").enabled).toBe(false);
  });
});
