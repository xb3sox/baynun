import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "./api-error";
import { fetchSources, sourcesKey } from "./knowledge-api";

const list = vi.hoisted(() => vi.fn<(args: unknown) => Promise<Response>>());

vi.mock("~/lib/api/client", () => ({
  api: {
    organizations: {
      ":id": { agents: { ":agentId": { sources: { $get: list } } } },
    },
  },
}));

const json = (body: unknown, status = 200) =>
  Promise.resolve(Response.json(body, { status }));

describe("fetchSources (#97)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reads the list through the typed client", async () => {
    const source = { id: "src-1", name: "Acme", status: "ready" };
    list.mockReturnValue(json({ sources: [source] }));

    await expect(fetchSources("org_1", "agent_1")).resolves.toEqual([source]);
    expect(list).toHaveBeenCalledWith({
      param: { id: "org_1", agentId: "agent_1" },
    });
    expect(sourcesKey("org_1", "agent_1")).toEqual([
      "sources",
      "org_1",
      "agent_1",
    ]);
  });

  it("throws an ApiError with the status and code", async () => {
    list.mockReturnValue(
      json({ code: "error.forbidden", message: "No access" }, 403),
    );

    const error = await fetchSources("org_1", "agent_1").catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 403,
      code: "error.forbidden",
      message: "No access",
    });
  });
});
