import { expect, test } from "@playwright/test";

import {
  classifyErrors,
  isAbortFailure,
  watchPageHealth,
  type NavigationLog,
  type RecordedEvent,
  type RecordedRequest,
} from "../helpers/page-health";

// Checks of the page-health guard's classification.

const ORIGIN = "http://localhost:3000";
const LIST = `${ORIGIN}/api/auth/organization/list`;
const MEMBERS = `${ORIGIN}/api/auth/organization/list-members?organizationId=o1&filterField=userId&filterValue=u1&filterOperator=eq`;

// Verbatim shape from Safari CI (runs 46329980457, 46340678551): WebKit logs
// "Fetch API cannot load http://… due to access control checks." and
// Playwright splits it into name "Fetch API cannot load http" and message
// "/localhost:3000/…". In these fixtures the event order (seq) follows the
// timestamps unless a test sets it.
const webkitLoadError = (url: string, at = 1_500, seq = at) => ({
  text: `pageerror: Fetch API cannot load http: /${url.slice("http://".length)} due to access control checks. (at ${ORIGIN}/en/dashboard/e2e-org)`,
  at,
  seq,
});

const request = (
  url: string,
  outcome: RecordedRequest["outcome"],
  errorText = "",
  overrides: Partial<RecordedRequest> = {},
): RecordedRequest => ({
  url,
  frameId: "frame-1",
  startedAt: 1_000,
  outcome,
  endedAt: outcome === "failed" || outcome === "finished" ? 1_400 : null,
  responded: outcome === "responded" || outcome === "finished",
  errorText,
  ...overrides,
  startSeq: overrides.startSeq ?? overrides.startedAt ?? 1_000,
  endSeq:
    overrides.endSeq ??
    (outcome === "failed" || outcome === "finished"
      ? (overrides.endedAt ?? 1_400)
      : null),
});

const event = (value: number | RecordedEvent): RecordedEvent =>
  typeof value === "number" ? { at: value, seq: value } : value;

type Start = number | (RecordedEvent & { failedSeq?: number });

const navigation = (
  starts: Start[],
  mainFrameCommits: (number | RecordedEvent)[] = [],
  frameId = "frame-1",
): NavigationLog => ({
  starts: starts.map((start) => ({
    frameId,
    failedSeq: null,
    ...event(start),
  })),
  mainFrameCommits: mainFrameCommits.map(event),
  mainFrameId: "frame-1",
});

const classify = (
  errors: Parameters<typeof classifyErrors>[0],
  requests: RecordedRequest[],
  log: NavigationLog,
  browserName = "webkit",
) => classifyErrors(errors, requests, log, browserName);

test.describe("page-health classification", () => {
  test("abort error texts: Chromium, Firefox, WebKit", () => {
    // What Playwright 1.61's network managers treat as a cancelled request.
    expect(isAbortFailure("net::ERR_ABORTED")).toBe(true);
    expect(isAbortFailure("NS_BINDING_ABORTED")).toBe(true);
    // WebKit text seen in Safari CI run 46337754075.
    expect(isAbortFailure("Load request cancelled")).toBe(true);
    // Real failures.
    expect(isAbortFailure("net::ERR_FAILED")).toBe(false);
    expect(isAbortFailure("net::ERR_CONNECTION_REFUSED")).toBe(false);
    expect(isAbortFailure("NS_ERROR_CONNECTION_REFUSED")).toBe(false);
    expect(isAbortFailure("")).toBe(false);
  });

  test("ignores a WebKit load error for a fetch cancelled by the test's navigation", () => {
    const { reported, ignored } = classify(
      [webkitLoadError(LIST)],
      [request(LIST, "failed", "Load request cancelled")],
      navigation([1_200]),
    );
    expect(reported).toEqual([]);
    expect(ignored[0]).toContain("cancelled by navigation: yes");
  });

  test("tolerates the cancellation event arriving just after the error", () => {
    const { reported } = classify(
      [webkitLoadError(MEMBERS)],
      [
        request(MEMBERS, "failed", "Load request cancelled", {
          endedAt: 1_700,
        }),
      ],
      navigation([1_200]),
    );
    expect(reported).toEqual([]);
  });

  test("a cancellation from an earlier document does not cross a commit", () => {
    // A's fetch was cancelled as B committed (1 300); B then started
    // navigating to C (1 400) and B's own request for the URL (1 450) is
    // still open when the error arrives: B's error, not A's cancellation.
    const { reported } = classify(
      [webkitLoadError(LIST)],
      [
        request(LIST, "failed", "Load request cancelled", {
          startedAt: 1_100,
          endedAt: 1_300,
        }),
        request(LIST, "pending", "", { startedAt: 1_450 }),
      ],
      navigation([1_000, 1_400], [1_300]),
    );
    expect(reported).toHaveLength(1);
  });

  test("a cancellation does not excuse an error logged after the commit", () => {
    // The old document's request was cancelled; the same URL then failed in
    // the new document right after it committed, with no request event.
    const { reported } = classify(
      [webkitLoadError(LIST, 1_600)],
      [request(LIST, "failed", "Load request cancelled", { endedAt: 1_450 })],
      navigation([1_200], [1_500]),
    );
    expect(reported).toHaveLength(1);
  });

  test("ignores a fetch WebKit refused while the page was navigating away", () => {
    // Safari CI run 46340678551: no request for the URL reached the network;
    // the main frame started navigating 535 ms before the error and had not
    // committed. Earlier completed and later requests for the URL don't count.
    const { reported, ignored } = classify(
      [webkitLoadError(MEMBERS, 10_000)],
      [
        request(MEMBERS, "finished", "", { startedAt: 1_000, endedAt: 1_200 }),
        request(MEMBERS, "failed", "net::ERR_FAILED", { startedAt: 10_700 }),
      ],
      navigation([9_465], [10_050]),
    );
    expect(reported).toEqual([]);
    expect(ignored[0]).toContain(
      "no request recorded; page navigating away: yes",
    );
  });

  test("ignores an unanswered request while the page was navigating away", () => {
    const { reported } = classify(
      [webkitLoadError(LIST)],
      [request(LIST, "pending")],
      navigation([1_200]),
    );
    expect(reported).toEqual([]);
  });

  test("reports a failure from the new document after the navigation committed", () => {
    for (const requests of [[], [request(LIST, "pending")]]) {
      const { reported } = classify(
        [webkitLoadError(LIST, 3_000)],
        requests,
        navigation([1_200], [1_800]),
      );
      expect(reported).toHaveLength(1);
      expect(reported[0]).toContain("page navigating away: no");
    }
  });

  test("reports a real CORS or credential failure with the same wording", () => {
    // A failure text that is not a cancellation, or a response, means the
    // request reached the server: report it even while navigating. (WebKit's
    // CORS error text below is an unverified example.)
    for (const real of [
      request(
        LIST,
        "failed",
        `Origin ${ORIGIN} is not allowed by Access-Control-Allow-Origin. Status code: 200`,
      ),
      request(LIST, "responded"),
      // Finished, but only after the error arrived.
      request(LIST, "finished", "", { endedAt: 1_600 }),
    ]) {
      const { reported, ignored } = classify(
        [webkitLoadError(LIST)],
        [real],
        navigation([1_200]),
      );
      expect(ignored).toEqual([]);
      expect(reported).toHaveLength(1);
    }
    // A cancelled request does not hide a real failure of the same URL.
    const both = classify(
      [webkitLoadError(LIST)],
      [
        request(LIST, "failed", "Load request cancelled"),
        request(LIST, "failed", "net::ERR_FAILED", { startedAt: 1_100 }),
      ],
      navigation([1_200]),
    );
    expect(both.reported).toHaveLength(1);
  });

  test("a request that finished before the error is not its subject", () => {
    // Safari CI run 46345205000: get-session finished, then the leaving
    // document's next get-session was refused with no network event.
    const { reported } = classify(
      [webkitLoadError(LIST)],
      [request(LIST, "finished", "", { endedAt: 1_450 })],
      navigation([1_200]),
    );
    expect(reported).toEqual([]);
  });

  test("a cancelled request does not excuse a response for the same URL", () => {
    const { reported } = classify(
      [webkitLoadError(LIST)],
      [
        request(LIST, "failed", "Load request cancelled"),
        request(LIST, "responded", "", { startedAt: 1_100 }),
      ],
      navigation([1_200]),
    );
    expect(reported).toHaveLength(1);
  });

  test("a response before the cancellation reports the error", () => {
    const { reported } = classify(
      [webkitLoadError(LIST)],
      [
        request(LIST, "failed", "Load request cancelled", {
          responded: true,
        }),
      ],
      navigation([1_200]),
    );
    expect(reported).toHaveLength(1);
  });

  test("a failed navigation is no longer in flight", () => {
    // The document request failed before the error: the old document stays,
    // so its access-control error is real.
    const failed = classify(
      [webkitLoadError(LIST)],
      [],
      navigation([{ at: 1_200, seq: 1_200, failedSeq: 1_300 }]),
    );
    expect(failed.reported).toHaveLength(1);
    // A superseded navigation's failure does not settle the one replacing it.
    const superseded = classify(
      [webkitLoadError(LIST)],
      [],
      navigation([{ at: 1_100, seq: 1_100, failedSeq: 1_300 }, 1_200]),
    );
    expect(superseded.ignored).toHaveLength(1);
  });

  test("an old cancellation does not excuse a later failure of the same URL", () => {
    // Cancelled by the first navigation (ended at 1 400); the new document
    // committed at 1 300 and fails the same URL much later.
    const { reported } = classify(
      [webkitLoadError(LIST, 9_000)],
      [request(LIST, "failed", "Load request cancelled")],
      navigation([1_200], [1_300]),
    );
    expect(reported).toHaveLength(1);
  });

  test("orders a commit and an error in the same millisecond by arrival", () => {
    const error = webkitLoadError(LIST, 1_500, 1_500);
    // The commit arrived before the error: the new document logged it.
    expect(
      classify([error], [], navigation([1_200], [{ at: 1_500, seq: 1_499 }]))
        .reported,
    ).toHaveLength(1);
    // The commit arrived after the error: the old document was leaving.
    expect(
      classify([error], [], navigation([1_200], [{ at: 1_500, seq: 1_501 }]))
        .ignored,
    ).toHaveLength(1);
  });

  test("reports a cancelled request when no navigation of its frame was starting", () => {
    const cancelled = request(LIST, "failed", "Load request cancelled");
    for (const log of [
      navigation([500], [600]), // before the request started
      navigation([1_200], [], "frame-2"), // another frame
      navigation([10_000]), // long after it failed
    ]) {
      expect(
        classify([webkitLoadError(LIST)], [cancelled], log).reported,
      ).toHaveLength(1);
    }
  });

  test("reports a load error with no request and no navigation around it", () => {
    for (const log of [
      navigation([]),
      navigation([1_200], [], "frame-2"),
      navigation([1_600]), // started after the error
      navigation([-6_000]), // too long before it
    ]) {
      const { reported } = classify(
        [webkitLoadError(LIST)],
        // A cancelled list-members request does not explain a failed list
        // request.
        [request(MEMBERS, "failed", "Load request cancelled")],
        log,
      );
      expect(reported).toHaveLength(1);
      expect(reported[0]).toContain("no request recorded");
    }
  });

  test("only WebKit's exact diagnostic can be ignored", () => {
    const cancelled = [request(LIST, "failed", "Load request cancelled")];
    for (const browserName of ["chromium", "firefox"]) {
      expect(
        classify(
          [webkitLoadError(LIST)],
          cancelled,
          navigation([1_200]),
          browserName,
        ).reported,
      ).toHaveLength(1);
    }
    // An uncaught Error with the same words is recorded with its name.
    const thrown = {
      text: `pageerror: Error: Fetch API cannot load ${LIST} due to access control checks. (at ${ORIGIN}/en/dashboard)`,
      at: 1_500,
      seq: 1_500,
    };
    expect(
      classify([thrown], cancelled, navigation([1_200])).reported,
    ).toHaveLength(1);
  });

  test("never ignores React or uncaught errors", () => {
    const hydration = {
      text: `pageerror: Error: Minified React error #418; visit https://react.dev/errors/418 (at ${ORIGIN}/en/dashboard/x/agents/new)`,
      at: 1_500,
      seq: 1_500,
    };
    const { reported } = classify(
      [hydration],
      [request(LIST, "failed", "Load request cancelled")],
      navigation([1_200]),
    );
    expect(reported).toEqual([hydration.text]);
  });
});

test("watchPageHealth reports an uncaught error that uses the WebKit wording", async ({
  page,
}) => {
  const health = watchPageHealth(page);
  await page.setContent("<p>page-health</p>");
  await page.evaluate(() => {
    setTimeout(() => {
      throw new Error(
        "Fetch API cannot load http://localhost:3000/api/x due to access control checks.",
      );
    });
  });
  await expect.poll(() => health.errors.length).toBe(1);
  expect(health.errors[0]).toContain("pageerror: Error: Fetch API");
  expect(health.ignored).toEqual([]);
});

test("watchPageHealth reports any CSP violation but not a plain network failure", async ({
  page,
  browserName,
}) => {
  test.skip(
    browserName !== "chromium",
    "The CSP console wording is checked in Chromium (the pull request run).",
  );
  await page.route("http://page-health.test/", (route) =>
    route.fulfill({
      contentType: "text/html",
      headers: {
        "content-security-policy":
          "connect-src 'self' http://unreachable.page-health.test; img-src 'self'",
      },
      // Not in img-src: every directive is checked, not only connect-src.
      body: '<p>page-health</p><img src="http://image.page-health.test/a.png" alt="">',
    }),
  );
  // Allowed by the CSP but unreachable: a network failure, not a fault.
  await page.route("http://unreachable.page-health.test/**", (route) =>
    route.abort("connectionrefused"),
  );
  const health = watchPageHealth(page);
  await page.goto("http://page-health.test/");
  await page.evaluate(async () => {
    await fetch("http://unreachable.page-health.test/x").catch(() => null);
    // Not in connect-src: blocked by the page's own policy.
    await fetch("http://blocked.page-health.test/x").catch(() => null);
  });
  // Chromium logs a blocked fetch twice (the CSP report and the fetch error).
  await expect
    .poll(() => health.errors.some((error) => error.includes("blocked.")))
    .toBe(true);
  await expect
    .poll(() => health.errors.some((error) => error.includes("image.")))
    .toBe(true);
  for (const error of health.errors) {
    expect(error).toMatch(
      /^console: .*(?:blocked|image)\.page-health\.test.*Content Security Policy/,
    );
  }
});
