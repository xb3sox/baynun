import { expect, it, vi } from "vitest";

import { captureException, flush } from "@workspace/monitoring-web/server";

// A background report once landed in another test's fake `fetch` (#969).
it("tests send no error reports to PostHog", async () => {
  const fetchSpy = vi.fn<typeof fetch>(async () => new Response("{}"));
  vi.stubGlobal("fetch", fetchSpy);
  try {
    captureException(new Error("test only"), {});
    await flush(2000);
    expect(fetchSpy).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
