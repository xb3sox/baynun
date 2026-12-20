// Go-live load test (issue #142, gate G11 in docs/runbooks/go-live.md).
// Zero dependencies: Node's own fetch. Each virtual user is one widget visitor
// conversation: a first chat turn, later turns on the same conversation with
// its visitor token, and config and message-history reads in between, at the
// recipe's mix (per 50 RPS: 5 chat turns, 30 config, 10 message reads,
// 5 health). Requests leave on an open-loop schedule, so a slow server cannot
// slow the generator down and hide its own latency.
//
//   node tooling/scripts/src/load-test.mjs --base-url <url> --agent-id <id> \
//     --origin <allowed origin> [--rps 50] [--duration 600] [--model offline]
//   node tooling/scripts/src/load-test.mjs merge <report.json>... \
//     [--out merged.json] [--expect-runners <n>] [--expect-rps <total>]
//   node tooling/scripts/src/load-test.mjs probe --base-url <url> \
//     --agent-id <id> --origin <origin> [--model offline]
//
// A run below 50 RPS (or shorter than the minimum) is a smoke run, not G11
// evidence, and says so in its verdict line.
//
// Exit code: 0 when the G11 gate passes, 1 when it fails, 2 on bad usage.
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

/** Requests per second of each route in a 50 RPS run (the G11 recipe). */
export const ROUTE_MIX = { chat: 5, config: 30, messages: 10, health: 5 };
const MIX_TOTAL = 50;
const ROUTES = /** @type {const} */ (["chat", "config", "messages", "health"]);

/** G11 pass criteria (docs/runbooks/go-live.md). */
export const GATE = {
  /** Total RPS of a G11 run; below it a run is a smoke run. */
  targetRps: 50,
  minOkShareOfTarget: 0.98,
  max429Share: 0.01,
  maxErrorShare: 0.001,
  nonChatP95Ms: 500,
  chatFirstTextP95Ms: 800,
  chatTurnP95Ms: 3500,
  /** Above this share of refused turns the answer path was not measured. */
  maxRefusalShare: 0.5,
  minDurationS: { offline: 600, real: 60 },
  /** Merged runners must all be running for this share of the merged duration. */
  minRunnerOverlapShare: 0.9,
};

/**
 * Chat replies that skip retrieval and the model (a static notice or a
 * hand-off) answer fast and would flatter the run: header → reason.
 */
const DEGRADED_HEADERS = {
  "x-quota-exceeded": "quota",
  "x-out-of-hours": "outOfHours",
  "x-escalated": "escalated",
};

const DEFAULT_MESSAGES = [
  "What are your opening hours?",
  "ما هي ساعات العمل لديكم؟",
  "Do you deliver to Riyadh?",
  "هل يوجد توصيل إلى جدة؟",
];
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** @param {number} totalRps */
export function routeRates(totalRps) {
  return Object.fromEntries(
    ROUTES.map((name) => [name, (ROUTE_MIX[name] * totalRps) / MIX_TOTAL]),
  );
}

/**
 * Nearest-rank percentile of an ascending array; null when it is empty.
 * @param {readonly number[]} sorted
 * @param {number} p
 */
export function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

/**
 * @param {string | undefined} raw
 * @param {string} flag
 * @param {number} fallback
 * @param {{ allowZero?: boolean }} [opts]
 */
function positiveNumber(raw, flag, fallback, opts = {}) {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  const min = opts.allowZero ? value >= 0 : value > 0;
  if (raw.trim() === "" || !Number.isFinite(value) || !min) {
    throw new Error(`${flag} must be a positive number, got "${raw}"`);
  }
  return value;
}

/** @param {string[]} argv */
export function parseOptions(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      "base-url": { type: "string" },
      "agent-id": { type: "string" },
      origin: { type: "string" },
      rps: { type: "string" },
      duration: { type: "string" },
      model: { type: "string" },
      turns: { type: "string" },
      "turn-gap": { type: "string" },
      message: { type: "string", multiple: true },
      prechat: { type: "string" },
      "max-in-flight": { type: "string" },
      timeout: { type: "string" },
      "confirm-host": { type: "string" },
      out: { type: "string" },
    },
    strict: true,
  });
  for (const flag of ["base-url", "agent-id", "origin"]) {
    if (!values[flag]) throw new Error(`--${flag} is required`);
  }

  const baseUrl = new URL(String(values["base-url"]));
  if (!LOCAL_HOSTS.has(baseUrl.hostname)) {
    // A typo must not point 50 RPS at production.
    if (values["confirm-host"] !== baseUrl.host) {
      throw new Error(
        `${baseUrl.host} is not local: pass --confirm-host ${baseUrl.host} to load-test it (never a production workspace)`,
      );
    }
  }
  const origin = new URL(String(values.origin));
  if (origin.protocol !== "https:" && origin.protocol !== "http:") {
    throw new Error("--origin must be an http(s) origin");
  }
  const model = values.model ?? "offline";
  if (model !== "offline" && model !== "real") {
    throw new Error(`--model must be "offline" or "real", got "${model}"`);
  }
  let prechat;
  if (values.prechat !== undefined) {
    try {
      prechat = JSON.parse(values.prechat);
    } catch {
      throw new Error('--prechat must be JSON, e.g. \'{"name":"Load"}\'');
    }
  }

  return {
    baseUrl: baseUrl.origin + baseUrl.pathname.replace(/\/+$/, ""),
    agentId: String(values["agent-id"]),
    origin: origin.origin,
    rps: positiveNumber(values.rps, "--rps", 50),
    durationS: positiveNumber(values.duration, "--duration", 600),
    model,
    turns: Math.ceil(positiveNumber(values.turns, "--turns", 5)),
    // A visitor's next turn waits this long after the last one ended, so one
    // conversation stays under the per-session limit (20/min by default).
    turnGapMs:
      positiveNumber(values["turn-gap"], "--turn-gap", 30, {
        allowZero: true,
      }) * 1000,
    messages: values.message?.length ? values.message : DEFAULT_MESSAGES,
    prechat,
    maxInFlight: Math.ceil(
      positiveNumber(values["max-in-flight"], "--max-in-flight", 1000),
    ),
    timeoutMs: positiveNumber(values.timeout, "--timeout", 60) * 1000,
    out: values.out,
  };
}

/**
 * Reads a public chat SSE body to its end. `ttftMs` is the time to the first
 * non-empty text delta; `streamError` is an `error` frame's text, or a note
 * when the stream ends without `finish` or `[DONE]`.
 * @param {ReadableStream<Uint8Array>} body
 * @param {number} startedAt
 * @param {() => number} now
 */
export async function readChatStream(body, startedAt, now) {
  const decoder = new TextDecoder();
  let buffer = "";
  /** @type {number | null} */
  let ttftMs = null;
  /** @type {string | null} */
  let streamError = null;
  let ended = false;
  const onEvent = (/** @type {string} */ event) => {
    const data = event
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(line.startsWith("data: ") ? 6 : 5))
      .join("\n");
    if (!data) return;
    if (data === "[DONE]") {
      ended = true;
      return;
    }
    let frame;
    try {
      frame = JSON.parse(data);
    } catch {
      return;
    }
    if (frame?.type === "text-delta" && frame.delta && ttftMs === null) {
      ttftMs = now() - startedAt;
    } else if (frame?.type === "error") {
      streamError ??= String(frame.errorText ?? "error frame");
    } else if (frame?.type === "finish") {
      ended = true;
    }
  };
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true }).replaceAll("\r\n", "\n");
    const events = buffer.split("\n\n");
    buffer = events.pop() ?? "";
    events.forEach(onEvent);
  }
  buffer += decoder.decode();
  if (buffer.trim()) onEvent(buffer);
  if (!streamError && !ended) streamError = "stream ended without finish";
  return { ttftMs, streamError };
}

const emptyRoute = () => ({
  sent: 0,
  ok: 0,
  rateLimited: 0,
  failed: 0,
  timeouts: 0,
  networkErrors: 0,
  streamErrors: 0,
  refusals: 0,
  /** Offline-model chat 2xx without `X-Ai-Offline: true`: a live model answered. */
  liveTurns: 0,
  /** @type {Record<string, number>} */
  degraded: {},
  /** @type {Record<string, number>} */
  statuses: {},
  samples: {
    ok: /** @type {number[]} */ ([]),
    ttft: /** @type {number[]} */ ([]),
  },
});

/** @param {number | null} value */
const roundMs = (value) => (value === null ? null : Math.round(value));

/** @param {number} share */
const asPercent = (share) => `${(share * 100).toFixed(2)} %`;

/** @param {number[]} values */
const spread = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  return {
    p50: roundMs(percentile(sorted, 50)),
    p95: roundMs(percentile(sorted, 95)),
    p99: roundMs(percentile(sorted, 99)),
  };
};

/**
 * @param {ReturnType<typeof emptyRoute>} stats
 * @param {number} targetRps
 * @param {number} durationS
 */
function summarizeRoute(stats, targetRps, durationS) {
  return {
    targetRps,
    sent: stats.sent,
    ok: stats.ok,
    okRps: Math.round((stats.ok / durationS) * 100) / 100,
    rateLimited: stats.rateLimited,
    failed: stats.failed,
    timeouts: stats.timeouts,
    networkErrors: stats.networkErrors,
    streamErrors: stats.streamErrors,
    refusals: stats.refusals,
    liveTurns: stats.liveTurns,
    degraded: stats.degraded,
    statuses: stats.statuses,
    // Chat: answered turns only. A refusal or a broken stream never shows how
    // fast the model answers, so neither is a sample.
    latencyMs: spread(stats.samples.ok),
    ttftMs: spread(stats.samples.ttft),
  };
}

/**
 * The G11 verdict for a report. Rates are per route: 2xx RPS against its
 * target, 429 share, and errors (5xx, other 4xx, timeouts, broken streams).
 * @param {{ model: string, durationS: number, dropped: number, routes: Record<string, any> }} report
 */
export function evaluateGate(report) {
  const failures = [];
  const minDuration =
    GATE.minDurationS[/** @type {"offline" | "real"} */ (report.model)];
  if (report.durationS < minDuration) {
    failures.push(
      `duration ${report.durationS} s is below the ${minDuration} s minimum for a G11 run on the ${report.model} model (dry run only)`,
    );
  }
  if (report.dropped > 0) {
    failures.push(
      `${report.dropped} requests dropped at --max-in-flight: the generator could not hold the rate, add runners`,
    );
  }
  for (const [name, route] of Object.entries(report.routes)) {
    if (route.okRps < route.targetRps * GATE.minOkShareOfTarget) {
      failures.push(
        `${name}: ${route.okRps} 2xx RPS is below 98 % of its ${route.targetRps} RPS target`,
      );
    }
    const sent = Math.max(1, route.sent);
    if (route.rateLimited / sent >= GATE.max429Share) {
      failures.push(
        `${name}: 429 share ${asPercent(route.rateLimited / sent)} (limit < 1 %)`,
      );
    }
    if (route.failed / sent >= GATE.maxErrorShare) {
      failures.push(
        `${name}: errors ${asPercent(route.failed / sent)} (5xx, other 4xx, timeouts, broken streams; limit < 0.1 %)`,
      );
    }
    /** @type {[string, number][]} */
    const degraded = Object.entries(route.degraded ?? {});
    if (degraded.length > 0) {
      const total = degraded.reduce((n, [, v]) => n + v, 0);
      const reasons = degraded.map(([k, v]) => `${k} ${v}`).join(", ");
      failures.push(
        `${name}: ${total} turns answered without the model (${reasons}): fix the test workspace's quota, hours or hand-off`,
      );
    }
    if ((route.liveTurns ?? 0) > 0) {
      failures.push(
        `${name}: ${route.liveTurns} turns answered without X-Ai-Offline: true on an offline run: staging switched to a live model, the run stopped`,
      );
    }
    if ((route.refusals ?? 0) > route.ok * GATE.maxRefusalShare) {
      failures.push(
        `${name}: ${route.refusals} of ${route.ok} turns were refusals: give the test agent knowledge that answers the --message questions`,
      );
    }
    const p95 = route.latencyMs?.p95 ?? null;
    if (name !== "chat" && (p95 === null || p95 >= GATE.nonChatP95Ms)) {
      failures.push(`${name} p95 ${p95 ?? "n/a"} ms (limit < 500 ms)`);
    }
  }
  if (report.model === "real") {
    const chat = report.routes.chat;
    const first = chat?.ttftMs?.p95 ?? null;
    const turn = chat?.latencyMs?.p95 ?? null;
    if (first === null || first >= GATE.chatFirstTextP95Ms) {
      failures.push(
        `chat first text p95 ${first ?? "n/a"} ms (limit < 800 ms)`,
      );
    }
    if (turn === null || turn >= GATE.chatTurnP95Ms) {
      failures.push(
        `chat complete turn p95 ${turn ?? "n/a"} ms (limit < 3500 ms)`,
      );
    }
  }
  return { pass: failures.length === 0, failures };
}

/**
 * @typedef {{ visitorId: string, conversationId?: string, token?: string, turns: number, busy: boolean, idleSince: number }} Visitor
 */

/** @param {Visitor[]} pool */
const pickReadable = (pool) => {
  const ready = pool.filter((c) => c.conversationId && c.token);
  return ready.length === 0
    ? null
    : ready[Math.floor(Math.random() * ready.length)];
};

/**
 * Runs the load and returns the report (with raw samples for `merge`).
 * @param {ReturnType<typeof parseOptions>} options
 * @param {{ fetchImpl?: typeof fetch, tickMs?: number, onProgress?: (line: string) => void }} [deps]
 */
export async function runLoad(options, deps = {}) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const tickMs = deps.tickMs ?? 10;
  const rates = routeRates(options.rps);
  // Random, so two runners never share visitor ids and `merge` can spot a
  // report listed twice.
  const runId = randomUUID();
  const widget = `${options.baseUrl}/api/widget/${encodeURIComponent(options.agentId)}`;
  const stats = Object.fromEntries(ROUTES.map((name) => [name, emptyRoute()]));
  const dispatched = Object.fromEntries(ROUTES.map((name) => [name, 0]));
  /** @type {Visitor[]} */
  let pool = [];
  /** @type {Set<Promise<void>>} */
  const inFlight = new Set();
  let visitors = 0;
  let dropped = 0;
  let skipped = 0;
  let turnIndex = 0;
  // Set on the first offline-run turn a live model answered: stop spending.
  let liveModelSeen = false;
  // Aborts every request in flight once a live model is seen.
  const stop = new AbortController();
  const stopRun = () => {
    liveModelSeen = true;
    stop.abort();
  };

  /**
   * @param {string} name
   * @param {string} url
   * @param {RequestInit} init
   * @param {(res: Response, start: number) => Promise<string>} [readOk] reads a 2xx: "ok", "refusal", "error", "live", or the reason it was degraded
   */
  const send = (name, url, init, readOk) => {
    if (inFlight.size >= options.maxInFlight) {
      dropped += 1;
      return Promise.resolve(/** @type {Response | null} */ (null));
    }
    const route = stats[name];
    route.sent += 1;
    const start = performance.now();
    const work = (async () => {
      try {
        const res = await fetchImpl(url, {
          ...init,
          signal: AbortSignal.any([
            stop.signal,
            AbortSignal.timeout(options.timeoutMs),
          ]),
        });
        route.statuses[res.status] = (route.statuses[res.status] ?? 0) + 1;
        if (res.ok) {
          const outcome = readOk
            ? await readOk(res, start)
            : (await res.arrayBuffer(), "ok");
          if (outcome === "ok") {
            route.ok += 1;
            route.samples.ok.push(performance.now() - start);
          } else if (outcome === "refusal") {
            // A 2xx that counts toward the rate, but it was answered before
            // the model was called: its latency would flatter the p95.
            route.ok += 1;
            route.refusals += 1;
          } else if (outcome === "live") {
            route.liveTurns += 1;
          } else if (outcome === "error") {
            route.failed += 1;
            route.streamErrors += 1;
          } else {
            route.degraded[outcome] = (route.degraded[outcome] ?? 0) + 1;
          }
        } else {
          await res.arrayBuffer().catch(() => undefined);
          if (res.status === 429) route.rateLimited += 1;
          else route.failed += 1;
        }
        return res;
      } catch (error) {
        // Cut off by the live-model stop: the gate already fails on it.
        if (stop.signal.aborted) return null;
        route.failed += 1;
        if (error instanceof Error && error.name === "TimeoutError") {
          route.timeouts += 1;
        } else {
          route.networkErrors += 1;
        }
        return null;
      }
    })();
    const tracked = work.then(() => undefined);
    inFlight.add(tracked);
    void tracked.finally(() => inFlight.delete(tracked));
    return work;
  };

  const widgetHeaders = (/** @type {string | undefined} */ token) => ({
    origin: options.origin,
    ...(token ? { "x-visitor-token": token } : {}),
  });

  const dispatchChat = () => {
    const now = performance.now();
    let conv = pool.find(
      (c) =>
        !c.busy &&
        c.conversationId &&
        c.turns < options.turns &&
        now - c.idleSince >= options.turnGapMs,
    );
    if (!conv) {
      visitors += 1;
      conv = {
        visitorId: `lt-${runId}-${visitors}`,
        turns: 0,
        busy: false,
        idleSince: now,
      };
      pool.push(conv);
    }
    const current = conv;
    const isFirst = !current.conversationId;
    current.busy = true;
    current.turns += 1;
    const content = options.messages[turnIndex++ % options.messages.length];
    const body = {
      messages: [{ role: "user", content }],
      visitorId: current.visitorId,
      channel: "widget",
      ...(current.conversationId
        ? { conversationId: current.conversationId }
        : {}),
      ...(isFirst && options.prechat ? { visitor: options.prechat } : {}),
    };
    void send(
      "chat",
      `${widget}/chat/stream`,
      {
        method: "POST",
        headers: {
          ...widgetHeaders(current.token),
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        body: JSON.stringify(body),
      },
      async (res, start) => {
        current.conversationId ??=
          res.headers.get("x-conversation-id") ?? undefined;
        current.token = res.headers.get("x-visitor-token") ?? current.token;
        if (
          options.model === "offline" &&
          res.headers.get("x-ai-offline") !== "true"
        ) {
          // Stop first, then cancel: the server aborts the live turn.
          stopRun();
          await res.body?.cancel().catch(() => undefined);
          return "live";
        }
        const degraded = Object.entries(DEGRADED_HEADERS).find(
          ([header]) => res.headers.get(header) === "true",
        );
        if (degraded) {
          await res.arrayBuffer();
          return degraded[1];
        }
        const answered =
          res.headers.get("x-refusal") === "true" ? "refusal" : "ok";
        if (
          !(res.headers.get("content-type") ?? "").includes(
            "text/event-stream",
          ) ||
          !res.body
        ) {
          await res.arrayBuffer();
          return answered;
        }
        const probe = await readChatStream(res.body, start, () =>
          performance.now(),
        );
        if (probe.streamError !== null) return "error";
        if (answered === "ok" && probe.ttftMs !== null) {
          stats.chat.samples.ttft.push(probe.ttftMs);
        }
        return answered;
      },
    ).then(() => {
      current.busy = false;
      current.idleSince = performance.now();
      if (!current.conversationId || current.turns >= options.turns) {
        pool = pool.filter((c) => c !== current);
      }
      return undefined;
    });
  };

  const dispatchMessages = () => {
    const conv = pickReadable(pool);
    if (!conv) {
      skipped += 1;
      return;
    }
    void send(
      "messages",
      `${widget}/conversations/${encodeURIComponent(String(conv.conversationId))}/messages`,
      { headers: widgetHeaders(conv.token) },
    );
  };

  const dispatch = {
    chat: dispatchChat,
    config: () =>
      void send("config", `${widget}/config`, { headers: widgetHeaders() }),
    messages: dispatchMessages,
    health: () => void send("health", `${options.baseUrl}/api/health`, {}),
  };

  const durationMs = options.durationS * 1000;
  const dispatchDue = (/** @type {number} */ elapsedMs) => {
    for (const name of ROUTES) {
      const due = Math.floor((rates[name] * elapsedMs) / 1000 + 1e-9);
      while (dispatched[name] < due) {
        dispatched[name] += 1;
        dispatch[name]();
      }
    }
  };

  const startedAt = new Date();
  const t0 = performance.now();
  let lastProgress = 0;
  for (;;) {
    const elapsed = performance.now() - t0;
    if (elapsed >= durationMs || liveModelSeen) break;
    dispatchDue(elapsed);
    if (deps.onProgress && elapsed - lastProgress >= 10_000) {
      lastProgress = elapsed;
      const sent = ROUTES.reduce((n, name) => n + stats[name].sent, 0);
      const ok = ROUTES.reduce((n, name) => n + stats[name].ok, 0);
      deps.onProgress(
        `${Math.round(elapsed / 1000)} s: sent ${sent}, 2xx ${ok}, in flight ${inFlight.size}, dropped ${dropped}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, tickMs));
  }
  if (!liveModelSeen) dispatchDue(durationMs);
  while (inFlight.size > 0) await Promise.allSettled(inFlight);

  const routes = Object.fromEntries(
    ROUTES.map((name) => [
      name,
      summarizeRoute(stats[name], rates[name], options.durationS),
    ]),
  );
  const report = {
    tool: "baynun-load-test",
    version: 1,
    runId,
    startedAt: startedAt.toISOString(),
    baseUrl: options.baseUrl,
    agentId: options.agentId,
    origin: options.origin,
    model: options.model,
    rps: options.rps,
    durationS: options.durationS,
    turnsPerConversation: options.turns,
    turnGapS: options.turnGapMs / 1000,
    conversations: visitors,
    dropped,
    skipped,
    routes,
  };
  return {
    ...report,
    gate: evaluateGate(report),
    samples: Object.fromEntries(
      ROUTES.map((name) => [name, stats[name].samples]),
    ),
  };
}

/**
 * Adds up count maps such as `{ "200": 3, "429": 1 }`.
 * @param {(Record<string, number> | undefined)[]} maps
 */
function addCounts(maps) {
  /** @type {Record<string, number>} */
  const total = {};
  for (const map of maps) {
    for (const [key, n] of Object.entries(map ?? {})) {
      total[key] = (total[key] ?? 0) + n;
    }
  }
  return total;
}

/**
 * Why `reports` are not one concurrent load on one target: they hit different
 * targets, list one run twice, or were not all running for most of the
 * merged duration (runs one after another add up to a rate nobody sent).
 * @param {any[]} reports
 * @param {number} durationS the merged duration
 */
function concurrencyFailures(reports, durationS) {
  const failures = [];
  for (const key of ["baseUrl", "agentId", "origin"]) {
    const values = [...new Set(reports.map((r) => String(r[key])))];
    if (values.length > 1) {
      failures.push(
        `reports hit different targets (${key}: ${values.join(", ")}): merge runs against one target only`,
      );
    }
  }
  const runIds = reports.map((r) => r.runId);
  if (runIds.some((id) => typeof id !== "string" || id === "")) {
    failures.push(
      "a report has no runId: merge only reports a runner wrote, not merged or edited ones",
    );
  } else if (new Set(runIds).size < runIds.length) {
    failures.push(
      "the same run is listed more than once: merge one report per runner",
    );
  }
  const windows = reports.map((r) => {
    const start = Date.parse(String(r.startedAt));
    return { start, end: start + Number(r.durationS) * 1000 };
  });
  if (windows.some((w) => !Number.isFinite(w.end))) {
    failures.push(
      "a report has no valid startedAt or durationS: cannot show the runs overlapped",
    );
    return failures;
  }
  const overlapMs =
    Math.min(...windows.map((w) => w.end)) -
    Math.max(...windows.map((w) => w.start));
  const overlapS = Math.max(0, Math.round(overlapMs / 1000));
  if (overlapMs < durationS * 1000 * GATE.minRunnerOverlapShare) {
    failures.push(
      `runners did not run at the same time: all of them were running for ${overlapS} s of ${durationS} s (need ${GATE.minRunnerOverlapShare * 100} %); start them together with the same --duration`,
    );
  }
  return failures;
}

/**
 * Combines reports from runners that ran at the same time (one per source
 * IP) against one target: counts and targets add up, percentiles are
 * recomputed from samples. Reports that were not one concurrent load fail.
 * @param {any[]} reports
 */
export function mergeReports(reports) {
  if (reports.length === 0) throw new Error("merge needs report files");
  const durationS = Math.max(...reports.map((r) => r.durationS));
  const samples = Object.fromEntries(
    ROUTES.map((name) => [
      name,
      {
        ok: reports.flatMap((r) => r.samples?.[name]?.ok ?? []),
        ttft: reports.flatMap((r) => r.samples?.[name]?.ttft ?? []),
      },
    ]),
  );
  const routes = Object.fromEntries(
    ROUTES.map((name) => {
      const parts = reports.map((r) => r.routes[name]);
      const sum = (/** @type {string} */ key) =>
        parts.reduce((n, part) => n + (part?.[key] ?? 0), 0);
      const statuses = addCounts(parts.map((part) => part?.statuses));
      const ok = sum("ok");
      return [
        name,
        {
          targetRps: sum("targetRps"),
          sent: sum("sent"),
          ok,
          okRps: Math.round((ok / durationS) * 100) / 100,
          rateLimited: sum("rateLimited"),
          failed: sum("failed"),
          timeouts: sum("timeouts"),
          networkErrors: sum("networkErrors"),
          streamErrors: sum("streamErrors"),
          refusals: sum("refusals"),
          liveTurns: sum("liveTurns"),
          degraded: addCounts(parts.map((part) => part?.degraded)),
          statuses,
          latencyMs: spread(samples[name].ok),
          ttftMs: spread(samples[name].ttft),
        },
      ];
    }),
  );
  const models = new Set(reports.map((r) => r.model));
  const merged = {
    tool: "baynun-load-test",
    version: 1,
    mergedFrom: reports.length,
    startedAt: reports
      .map((r) => String(r.startedAt))
      .sort((a, b) => a.localeCompare(b))[0],
    baseUrl: reports[0].baseUrl,
    agentId: reports[0].agentId,
    origin: reports[0].origin,
    model: models.size === 1 ? reports[0].model : "mixed",
    rps: reports.reduce((n, r) => n + (r.rps ?? 0), 0),
    durationS,
    dropped: reports.reduce((n, r) => n + (r.dropped ?? 0), 0),
    skipped: reports.reduce((n, r) => n + (r.skipped ?? 0), 0),
    // Each runner's window, so the merged verdict can be audited.
    runs: reports.map((r) => ({
      runId: r.runId ?? null,
      startedAt: r.startedAt ?? null,
      durationS: r.durationS ?? null,
      rps: r.rps ?? null,
      baseUrl: r.baseUrl ?? null,
    })),
    routes,
  };
  const gate = evaluateGate(merged);
  const blockers = concurrencyFailures(reports, durationS);
  if (models.size > 1)
    blockers.unshift("reports mix offline and real model runs");
  if (blockers.length > 0) {
    gate.failures.unshift(...blockers);
    gate.pass = false;
  }
  return { ...merged, gate, samples };
}

/** Per-runner rates are rounded: a total this close to a target meets it. */
const RPS_TOLERANCE = 0.01;

/**
 * Whether a report is G11 evidence: the full rate for at least the minimum
 * duration. Anything else is a smoke run, whatever its verdict.
 * @param {{ rps: number, durationS: number, model: string }} report
 */
export function isG11Run(report) {
  const minDuration =
    GATE.minDurationS[/** @type {"offline" | "real"} */ (report.model)];
  return (
    // Same cut as the workflow plan (`r >= 50` on a two-decimal input); the
    // rounding absorbs the per-runner %.6f split.
    Math.round(report.rps * 100) / 100 >= GATE.targetRps &&
    minDuration !== undefined &&
    report.durationS >= minDuration
  );
}

/**
 * Checks a merged report against what the run was asked for, so a run where
 * some runners never reported cannot pass on the others' share.
 * @param {{ mergedFrom: number, rps: number }} report
 * @param {{ runners?: number, rps?: number }} expected
 */
export function expectationFailures(report, expected) {
  const failures = [];
  if (
    expected.runners !== undefined &&
    report.mergedFrom !== expected.runners
  ) {
    failures.push(
      `${report.mergedFrom} of ${expected.runners} runner reports merged: every runner must report`,
    );
  }
  if (
    expected.rps !== undefined &&
    Math.abs(report.rps - expected.rps) > RPS_TOLERANCE
  ) {
    failures.push(
      `merged target ${report.rps} RPS is not the requested ${expected.rps} RPS`,
    );
  }
  return failures;
}

/**
 * Reads `X-Ai-Offline` from widget config, which never calls a model; staging
 * sets it only while chat and embeddings both run offline. An offline run
 * must see it (no turn can reach a paid model); a real run must not (it
 * would measure the offline path).
 * @param {ReturnType<typeof parseOptions>} options
 * @param {{ fetchImpl?: typeof fetch }} [deps]
 */
export async function probeModel(options, deps = {}) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const url = `${options.baseUrl}/api/widget/${encodeURIComponent(options.agentId)}/config`;
  const res = await fetchImpl(url, {
    method: "GET",
    headers: { origin: options.origin },
    signal: AbortSignal.timeout(options.timeoutMs),
  });
  await res.arrayBuffer().catch(() => undefined);
  const offline = res.headers.get("x-ai-offline") === "true";
  if (!res.ok) {
    return {
      pass: false,
      offline,
      message: `widget config answered ${res.status}: fix the test agent before loading it`,
    };
  }
  if (options.model === "offline" && !offline) {
    return {
      pass: false,
      offline,
      message:
        "staging did not answer X-Ai-Offline: true: set AI_CHAT_PROVIDER=offline and AI_EMBEDDING_PROVIDER=offline on staging (or deploy a build that sends the header) before an offline run",
    };
  }
  if (options.model === "real" && offline) {
    return {
      pass: false,
      offline,
      message:
        "staging runs the offline model: a real-model run would not measure the model",
    };
  }
  return {
    pass: true,
    offline,
    message: `widget config ${res.status}, staging model ${offline ? "offline" : "live"}`,
  };
}

/** @param {any} report */
function printReport(report) {
  const rows = Object.entries(report.routes).map(([name, r]) => {
    const lat = r.latencyMs ?? {};
    const first = r.ttftMs ? ` first text p95 ${r.ttftMs.p95} ms` : "";
    /** @type {[string, number][]} */
    const degradedCounts = Object.entries(r.degraded ?? {});
    const degraded = degradedCounts
      .map(([reason, count]) => `${reason} ${count}`)
      .join(", ");
    const chatOnly =
      name === "chat"
        ? ` | refusals ${r.refusals ?? 0} | without model ${degraded || "0"}`
        : "";
    return `${name.padEnd(8)} target ${r.targetRps} RPS | 2xx ${r.ok}/${r.sent} (${r.okRps} RPS) | 429 ${r.rateLimited} | errors ${r.failed} | p50/p95/p99 ${lat.p50 ?? "-"}/${lat.p95 ?? "-"}/${lat.p99 ?? "-"} ms${first}${chatOnly} | statuses ${JSON.stringify(r.statuses)}`;
  });
  console.log(
    [
      `Baynun load test: ${report.baseUrl}, model ${report.model}, ${report.rps} RPS for ${report.durationS} s`,
      ...rows,
      `dropped ${report.dropped}, message reads skipped before a conversation existed ${report.skipped}`,
      report.gate.pass
        ? `${verdictLabel(report)}: PASS`
        : `${verdictLabel(report)}: FAIL\n- ${report.gate.failures.join("\n- ")}`,
    ].join("\n"),
  );
}

/** @param {any} report */
const verdictLabel = (report) =>
  isG11Run(report) ? "G11 gate" : "Smoke run, not G11 evidence";

/** Bad flags, an unreadable report or a bad URL: print it and exit 2. */
function failUsage(/** @type {unknown} */ error) {
  console.error(
    `load-test: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(2);
}

async function main() {
  const argv = process.argv.slice(2);
  let report;
  let out;
  if (argv[0] === "probe") {
    /** @type {ReturnType<typeof parseOptions>} */
    let options;
    try {
      options = parseOptions(argv.slice(1));
    } catch (error) {
      return failUsage(error);
    }
    const result = await probeModel(options).catch((error) => ({
      pass: false,
      offline: false,
      message: `probe failed: ${error instanceof Error ? error.message : String(error)}`,
    }));
    console.log(
      `Model probe: ${result.pass ? "PASS" : "FAIL"}, ${result.message}`,
    );
    process.exit(result.pass ? 0 : 1);
  }
  if (argv[0] === "merge") {
    try {
      const { values, positionals } = parseArgs({
        args: argv.slice(1),
        options: {
          out: { type: "string" },
          "expect-runners": { type: "string" },
          "expect-rps": { type: "string" },
        },
        allowPositionals: true,
        strict: true,
      });
      out = values.out;
      report = mergeReports(
        positionals.map((file) => JSON.parse(readFileSync(file, "utf8"))),
      );
      const blockers = expectationFailures(report, {
        runners:
          values["expect-runners"] === undefined
            ? undefined
            : positiveNumber(values["expect-runners"], "--expect-runners", 1),
        rps:
          values["expect-rps"] === undefined
            ? undefined
            : positiveNumber(values["expect-rps"], "--expect-rps", 1),
      });
      if (blockers.length > 0) {
        report.gate.failures.unshift(...blockers);
        report.gate.pass = false;
      }
    } catch (error) {
      failUsage(error);
    }
  } else {
    /** @type {ReturnType<typeof parseOptions>} */
    let options;
    try {
      options = parseOptions(argv);
    } catch (error) {
      return failUsage(error);
    }
    out = options.out;
    console.error(
      `Load testing ${options.baseUrl} at ${options.rps} RPS for ${options.durationS} s (model ${options.model})`,
    );
    report = await runLoad(options, {
      onProgress: (line) => console.error(line),
    });
  }
  if (!report) return;
  // Labels the file too, so a smoke report is never filed as G11 evidence.
  report.evidence = isG11Run(report) ? "g11" : "smoke";
  if (out) writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  printReport(report);
  process.exit(report.gate.pass ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main();
}
