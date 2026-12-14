import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "./api-error";
import {
  crawlWebsite,
  fetchQaPairs,
  processSource,
  updateQaSource,
} from "./knowledge-api";

import type { AppRouter } from "@workspace/api";

// The real typed client over a stubbed global fetch (#97).
vi.mock("~/lib/api/client", async () => {
  const { hc } = await import("hono/client");
  return { api: hc<AppRouter>("http://localhost").api };
});

const source = {
  id: "src-1",
  name: "https://acme.example/",
  type: "url",
  status: "ready",
  totalChunks: 4,
  totalTokens: 40,
  createdAt: "2026-11-30T10:00:00.000Z",
  updatedAt: "2026-11-30T10:05:00.000Z",
  metadata: { pagesCount: 2, skippedCount: 1, siteTitle: "Acme B" },
  lastError: null,
};

/** The crawl API queues job-a; the status check answers with `status`. */
function stubApi(status: Record<string, unknown>) {
  const fetchMock = vi.fn<(url: string) => Promise<Response>>(async (url) => {
    const body = url.endsWith("/crawl")
      ? { jobId: "job-a", sourceId: "src-1", status: "queued" }
      : status;
    return new Response(JSON.stringify(body), {
      status: url.endsWith("/crawl") ? 202 : 200,
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("crawlWebsite", () => {
  it("reports the reading's own counts and title when its job completed", async () => {
    const fetchMock = stubApi({
      source,
      job: { id: "job-a", status: "completed", error: null },
      superseded: false,
    });
    await expect(
      crawlWebsite("org-1", "agent-1", "https://acme.example/"),
    ).resolves.toEqual({
      superseded: false,
      pagesCount: 2,
      skippedCount: 1,
      siteTitle: "Acme B",
    });
    expect(fetchMock.mock.calls[1]?.[0]).toContain("?jobId=job-a");
  });

  it("has no result to show when a newer reading took over", async () => {
    stubApi({
      source,
      job: { id: "job-a", status: "completed", error: null },
      superseded: true,
    });
    await expect(
      crawlWebsite("org-1", "agent-1", "https://acme.example/"),
    ).resolves.toEqual({ superseded: true });
  });
});

/** /process queues job-a; status answers come from `byJob` (no jobId: latest). */
function stubProcess(byJob: Record<string, Record<string, unknown>>) {
  const fetchMock = vi.fn<(url: string) => Promise<Response>>(async (url) => {
    const jobId = new URL(url, "http://x").searchParams.get("jobId");
    const body = url.endsWith("/process")
      ? { jobId: "job-a", sourceId: "src-1", status: "queued" }
      : (byJob[jobId ?? "latest"] ?? {});
    return new Response(JSON.stringify(body), {
      status: url.endsWith("/process") ? 202 : 200,
      headers: { "content-type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("processSource", () => {
  const failedA = {
    source: { ...source, type: "file", status: "failed" },
    job: { id: "job-a", status: "failed", error: "Website could not be read" },
    superseded: true,
  };

  it("follows a newer run that took over and reports its outcome", async () => {
    const fetchMock = stubProcess({
      "job-a": failedA,
      latest: {
        source,
        job: { id: "job-b", status: "completed", error: null },
      },
      "job-b": {
        source,
        job: { id: "job-b", status: "completed", error: null },
        superseded: false,
      },
    });
    await expect(
      processSource("org-1", "agent-1", "src-1"),
    ).resolves.toBeUndefined();
    expect(
      fetchMock.mock.calls.some(([url]) => url.includes("jobId=job-b")),
    ).toBe(true);
  });

  it("asks again when the lookup of the newer run fails once with a 503", async () => {
    let latestCalls = 0;
    const byJob: Record<string, Record<string, unknown>> = {
      "job-a": failedA,
      latest: {
        source,
        job: { id: "job-b", status: "completed", error: null },
      },
      "job-b": {
        source,
        job: { id: "job-b", status: "completed", error: null },
        superseded: false,
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn<(url: string) => Promise<Response>>(async (url) => {
        if (url.endsWith("/process")) {
          return Response.json(
            { jobId: "job-a", sourceId: "src-1", status: "queued" },
            { status: 202 },
          );
        }
        const jobId = new URL(url, "http://x").searchParams.get("jobId");
        if (!jobId) {
          latestCalls += 1;
          if (latestCalls === 1) {
            return Response.json({ message: "busy" }, { status: 503 });
          }
        }
        return Response.json(byJob[jobId ?? "latest"] ?? {});
      }),
    );
    await expect(
      processSource("org-1", "agent-1", "src-1"),
    ).resolves.toBeUndefined();
    expect(latestCalls).toBe(2);
  });

  it("fails with the newer run's reason when that run fails", async () => {
    stubProcess({
      "job-a": failedA,
      latest: {
        source,
        job: {
          id: "job-b",
          status: "failed",
          error: "Website could not be read",
        },
      },
      "job-b": {
        source: { ...source, status: "failed" },
        job: {
          id: "job-b",
          status: "failed",
          error: "Website could not be read",
        },
        superseded: false,
      },
    });
    const error = await processSource("org-1", "agent-1", "src-1").catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 422,
      message: "Website could not be read",
    });
  });
});

describe("editing a Q&A set", () => {
  it("reads the set's pairs and saves the new set over it", async () => {
    const pairs = [{ question: "Open?", answer: "9 to 5" }];
    const fetchMock = vi.fn<
      (url: string, init?: RequestInit) => Promise<Response>
    >(async (url) =>
      Response.json(url.endsWith("/qa") ? { pairs } : { status: "ready" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchQaPairs("org-1", "agent-1", "src-qa")).resolves.toEqual(
      pairs,
    );
    await updateQaSource("org-1", "agent-1", "src-qa", JSON.stringify(pairs));

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "http://localhost/api/organizations/org-1/agents/agent-1/sources/src-qa/qa",
    );
    const [saveUrl, saveInit] = fetchMock.mock.calls[1] ?? [];
    expect(saveUrl).toBe(
      "http://localhost/api/organizations/org-1/agents/agent-1/sources/src-qa/resync",
    );
    expect(saveInit?.method).toBe("POST");
    expect(saveInit?.body).toBe(
      JSON.stringify({ content: JSON.stringify(pairs) }),
    );
  });

  it("passes the indexing failure reason on when the save fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { errorMessage: "Invalid Q&A JSON format" },
          { status: 422 },
        ),
      ),
    );
    await expect(
      updateQaSource("org-1", "agent-1", "src-qa", "[]"),
    ).rejects.toMatchObject({
      status: 422,
      message: "Invalid Q&A JSON format",
    });
  });
});
