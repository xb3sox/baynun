import type { Frame, Page, Request } from "@playwright/test";

/**
 * Console errors that mean React or the app broke. Plain network failures
 * (an unreachable third party, a failed asset load) are not app faults.
 */
const APP_FAULT =
  /hydrat|did(?: not|n't) match|Minified React error|Switched to client rendering|Uncaught/i;

/**
 * Anything the page's own CSP blocked, whatever the directive (connect-src,
 * img-src, frame-src, script-src, ...): the app loads or talks to something
 * its policy does not allow. Chromium/WebKit "… violates the following
 * Content Security Policy directive: "img-src …"" or "Refused to connect …",
 * Firefox "Content-Security-Policy: … (img-src)".
 */
export const isCspViolation = (text: string) =>
  /Content[- ]Security[- ]Policy|Refused to (?:connect|load|frame|execute|apply)/i.test(
    text,
  );

/**
 * `request.failure().errorText` when the browser itself cancelled the
 * request (navigation away, page close). These are the values Playwright's
 * own network managers treat as "canceled":
 * - Chromium: `net::ERR_ABORTED`.
 * - Firefox: `NS_BINDING_ABORTED`.
 * - WebKit: any error text containing "cancelled" (seen in CI: "Load
 *   request cancelled").
 */
export const isAbortFailure = (errorText: string) =>
  errorText === "net::ERR_ABORTED" ||
  errorText === "NS_BINDING_ABORTED" ||
  errorText.toLowerCase().includes("cancelled");

/**
 * WebKit's load-failure diagnostic, as the guard records it: "Fetch API
 * cannot load http://host/path due to access control checks." arrives as a
 * page error that Playwright splits at the first ":" (name "Fetch API cannot
 * load http", message "/host/path …"). WebKit uses the wording both for a
 * real CORS or credential failure and for a request it cancelled or refused
 * because the page navigated. Only WebKit's exact shape matches: an uncaught
 * Error with this text is recorded as "pageerror: Error: …" and never does.
 */
const WEBKIT_LOAD_FAILURE =
  /^pageerror: (?:Fetch API|XMLHttpRequest) cannot load https?:\s?\/{1,2}\S+ due to access control checks\.(?: \(at |$)/;

/** Browser events arrive out of order; allow this much around an event. */
const NAVIGATION_SLACK_MS = 2_000;

/** How long before a refused fetch's error its navigation may have started. */
const REFUSED_WINDOW_MS = 5_000;

/**
 * Every recorded event carries `at` (wall clock, for time windows) and `seq`
 * (the order the test process received it in, for before/after questions
 * that a shared millisecond cannot answer).
 */
export interface RecordedEvent {
  readonly at: number;
  readonly seq: number;
}

export interface RecordedError extends RecordedEvent {
  readonly text: string;
}

export interface RecordedRequest {
  readonly url: string;
  readonly frameId: string;
  readonly startedAt: number;
  readonly startSeq: number;
  /**
   * "pending": nothing after the request was sent; "responded": response
   * headers arrived, body not yet finished.
   */
  outcome: "pending" | "responded" | "finished" | "failed";
  /** Response headers arrived at some point, whatever the outcome. */
  responded: boolean;
  endedAt: number | null;
  /** Arrival of `requestfinished` / `requestfailed`. */
  endSeq: number | null;
  errorText: string;
}

/** A document (navigation) request of a frame. */
export interface RecordedNavigation extends RecordedEvent {
  readonly frameId: string;
  /** Arrival of this document request's `requestfailed`, if it failed. */
  failedSeq: number | null;
}

export interface NavigationLog {
  readonly starts: readonly RecordedNavigation[];
  /** `framenavigated` events of the main frame (commits). */
  readonly mainFrameCommits: readonly RecordedEvent[];
  readonly mainFrameId: string;
}

const withoutScheme = (url: string) =>
  url.replace(/^[a-z][a-z0-9+.-]*:\/*/i, "");

/**
 * The main frame was navigating away when the error was logged: a document
 * request started before the error (after `afterSeq`, at most a few seconds
 * earlier), and before the error it had not failed and no new document had
 * committed. Only document requests count as navigations: `framenavigated`
 * also fires for same-document (history API) changes, which cancel nothing.
 */
const leavingDocumentAt = (
  error: RecordedError,
  afterSeq: number,
  navigation: NavigationLog,
) =>
  navigation.starts.some(
    (start) =>
      start.frameId === navigation.mainFrameId &&
      start.seq < error.seq &&
      start.seq > afterSeq &&
      start.at >= error.at - REFUSED_WINDOW_MS &&
      !(start.failedSeq !== null && start.failedSeq < error.seq) &&
      !navigation.mainFrameCommits.some(
        (commit) => commit.seq > start.seq && commit.seq < error.seq,
      ),
  );

/**
 * Cancellation evidence for this error: the request failed with a
 * cancellation error text around the time of the error, and the error was
 * logged by the outgoing document, while a navigation that started after the
 * request was still in flight.
 */
export const wasAbortedByNavigation = (
  request: RecordedRequest,
  error: RecordedError,
  navigation: NavigationLog,
) =>
  request.outcome === "failed" &&
  isAbortFailure(request.errorText) &&
  request.endedAt !== null &&
  Math.abs(request.endedAt - error.at) <= NAVIGATION_SLACK_MS &&
  leavingDocumentAt(error, request.startSeq, navigation);

/**
 * The requests a load-failure error can be about: same URL, started by the
 * document that logged it (after the last main-frame commit before the
 * error) and before the error, not ended well before it, and not completed
 * successfully before it arrived (a finished request cannot fail afterwards;
 * WebKit reports a CORS block as a failure, not a finish).
 */
const candidatesFor = (
  error: RecordedError,
  requests: readonly RecordedRequest[],
  navigation: NavigationLog,
) => {
  const documentSince = Math.max(
    -1,
    ...navigation.mainFrameCommits
      .filter((commit) => commit.seq < error.seq)
      .map((commit) => commit.seq),
  );
  return requests.filter((request) => {
    const target = withoutScheme(request.url);
    const named =
      error.text.includes(`${target} due to`) ||
      error.text.includes(`${target}. `) ||
      error.text.endsWith(target);
    const endedBefore =
      request.endedAt !== null &&
      request.endedAt < error.at - NAVIGATION_SLACK_MS;
    const finishedBefore =
      request.outcome === "finished" &&
      request.endSeq !== null &&
      request.endSeq < error.seq;
    return (
      named &&
      request.startSeq > documentSince &&
      request.startSeq < error.seq &&
      !endedBefore &&
      !finishedBefore
    );
  });
};

/** It reached the server: a response, or a failure that is not a cancel. */
const reachedServer = (request: RecordedRequest) =>
  request.responded ||
  request.outcome === "responded" ||
  request.outcome === "finished" ||
  (request.outcome === "failed" && !isAbortFailure(request.errorText));

const latestStartSeq = (candidates: readonly RecordedRequest[]) =>
  Math.max(-1, ...candidates.map((request) => request.startSeq));

const describe = (
  candidates: readonly RecordedRequest[],
  error: RecordedError,
  navigation: NavigationLog,
) => {
  const requests =
    candidates.length === 0
      ? "no request recorded"
      : candidates
          .map(
            (request) =>
              `${request.outcome}${request.errorText ? `: ${request.errorText}` : ""}; cancelled by navigation: ${
                wasAbortedByNavigation(request, error, navigation)
                  ? "yes"
                  : "no"
              }`,
          )
          .join(" | ");
  const leaving = leavingDocumentAt(
    error,
    latestStartSeq(candidates),
    navigation,
  );
  return `${requests}; page navigating away: ${leaving ? "yes" : "no"}`;
};

/**
 * Splits recorded errors into those that fail the test and those that are a
 * side effect of the test's own navigation. Only WebKit's load-failure
 * diagnostic can be ignored, and only when no request it names reached the
 * server (no response, no failure other than a cancel) and either
 * - one of them failed with a cancellation error around the error's time
 *   while a navigation of its frame was starting, or
 * - none of them got anywhere (no request at all: WebKit refuses a fetch a
 *   document starts while it is being navigated away, with no network event;
 *   seen in Safari CI run 46340678551) and the main frame was navigating away
 *   and had not committed when the error was logged.
 * A CORS or credential failure (a response, or another error text), or a
 * load failure with no navigation in flight, is reported with the context.
 */
export const classifyErrors = (
  errors: readonly RecordedError[],
  requests: readonly RecordedRequest[],
  navigation: NavigationLog,
  browserName: string,
) => {
  const reported: string[] = [];
  const ignored: string[] = [];

  for (const error of errors) {
    if (browserName !== "webkit" || !WEBKIT_LOAD_FAILURE.test(error.text)) {
      reported.push(error.text);
      continue;
    }
    const candidates = candidatesFor(error, requests, navigation);
    const entry = `${error.text} [${describe(candidates, error, navigation)}]`;
    const cancelled = candidates.some((request) =>
      wasAbortedByNavigation(request, error, navigation),
    );
    const refused =
      candidates.every((request) => request.outcome === "pending") &&
      leavingDocumentAt(error, latestStartSeq(candidates), navigation);
    const explained = !candidates.some(reachedServer) && (cancelled || refused);
    (explained ? ignored : reported).push(entry);
  }

  return { reported, ignored };
};

export interface PageHealth {
  /** Page errors and React/app console errors that fail the test, in order. */
  readonly errors: string[];
  /** Load failures explained by the test's own navigation, with context. */
  readonly ignored: string[];
  /** Full document loads of the main frame since the last reset. */
  documentLoads: () => number;
  resetDocumentLoads: () => void;
}

/**
 * Collects page errors and React/app console errors (hydration mismatches
 * are logged as errors in development and thrown as page errors in
 * production) and counts full document loads of the main frame, so a reload
 * loop shows up as a count. Requests and navigations are recorded so a
 * request the browser cancelled because the test navigated away is not
 * mistaken for an app fault.
 */
export const watchPageHealth = (page: Page): PageHealth => {
  const recorded: RecordedError[] = [];
  const requests: RecordedRequest[] = [];
  const starts: RecordedNavigation[] = [];
  const mainFrameCommits: RecordedEvent[] = [];
  const startOf = new WeakMap<Request, RecordedNavigation>();
  const byRequest = new WeakMap<Request, RecordedRequest>();
  const frameIds = new WeakMap<Frame, string>();
  let frameCount = 0;
  let loads = 0;
  let seq = 0;
  const stamp = (): RecordedEvent => ({ at: Date.now(), seq: (seq += 1) });

  const frameId = (frame: Frame) => {
    let id = frameIds.get(frame);
    if (!id) {
      frameCount += 1;
      id = `frame-${frameCount}`;
      frameIds.set(frame, id);
    }
    return id;
  };
  const requestFrameId = (request: Request) => {
    try {
      return frameId(request.frame());
    } catch {
      // Service-worker requests have no frame.
      return "no-frame";
    }
  };
  const mainFrameId = frameId(page.mainFrame());
  const browserName = page.context().browser()?.browserType().name() ?? "";

  page.on("pageerror", (error) => {
    const text = error.name ? `${error.name}: ${error.message}` : error.message;
    recorded.push({
      text: `pageerror: ${text} (at ${page.url()})`,
      ...stamp(),
    });
  });
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      (APP_FAULT.test(message.text()) || isCspViolation(message.text()))
    ) {
      recorded.push({ text: `console: ${message.text()}`, ...stamp() });
    }
  });
  page.on("request", (request) => {
    const now = stamp();
    const entry: RecordedRequest = {
      url: request.url(),
      frameId: requestFrameId(request),
      startedAt: now.at,
      startSeq: now.seq,
      outcome: "pending",
      responded: false,
      endedAt: null,
      endSeq: null,
      errorText: "",
    };
    byRequest.set(request, entry);
    requests.push(entry);
    if (request.isNavigationRequest()) {
      const start: RecordedNavigation = {
        frameId: entry.frameId,
        ...now,
        failedSeq: null,
      };
      starts.push(start);
      startOf.set(request, start);
      if (request.frame() === page.mainFrame()) loads += 1;
    }
  });
  page.on("response", (response) => {
    const entry = byRequest.get(response.request());
    if (!entry) return;
    entry.responded = true;
    if (entry.outcome === "pending") entry.outcome = "responded";
  });
  page.on("requestfinished", (request) => {
    const entry = byRequest.get(request);
    if (entry) {
      entry.outcome = "finished";
      const end = stamp();
      entry.endedAt = end.at;
      entry.endSeq = end.seq;
    }
  });
  page.on("requestfailed", (request) => {
    const entry = byRequest.get(request);
    if (entry) {
      entry.outcome = "failed";
      const end = stamp();
      entry.endedAt = end.at;
      entry.endSeq = end.seq;
      entry.errorText = request.failure()?.errorText ?? "";
    }
    const start = startOf.get(request);
    if (start) start.failedSeq = stamp().seq;
  });
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) mainFrameCommits.push(stamp());
  });

  const classify = () =>
    classifyErrors(
      recorded,
      requests,
      { starts, mainFrameCommits, mainFrameId },
      browserName,
    );

  return {
    get errors() {
      return classify().reported;
    },
    get ignored() {
      return classify().ignored;
    },
    documentLoads: () => loads,
    resetDocumentLoads: () => {
      loads = 0;
    },
  };
};
