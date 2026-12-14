import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import {
  GATE,
  evaluateGate,
  expectationFailures,
  isG11Run,
  mergeReports,
  parseOptions,
  percentile,
  probeModel,
  readChatStream,
  routeRates,
  runLoad,
} from "./load-test.mjs";

const REQUIRED = [
  "--base-url",
  "http://localhost:3000",
  "--agent-id",
  "agent_1",
  "--origin",
  "https://shop.example",
];

const frame = (/** @type {object} */ f) => `data: ${JSON.stringify(f)}\n\n`;
const sseBody = (...frames) =>
  new Response(frames.map((f) => `data: ${f}\n\n`).join("")).body;

/** A route summary that passes every gate at its target rate. */
const route = (targetRps, overrides = {}) => ({
  targetRps,
  sent: targetRps * 600,
  ok: targetRps * 600,
  okRps: targetRps,
  rateLimited: 0,
  failed: 0,
  latencyMs: { p50: 40, p95: 120, p99: 200 },
  ttftMs: null,
  ...overrides,
});
const passingReport = (overrides = {}) => ({
  model: "offline",
  durationS: 600,
  dropped: 0,
  routes: {
    chat: route(5, {
      latencyMs: { p50: 300, p95: 900, p99: 1200 },
      ttftMs: { p50: 100, p95: 300, p99: 400 },
    }),
    config: route(30),
    messages: route(10),
    health: route(5),
  },
  ...overrides,
});

await test("the default mix is the go-live recipe: 5 chat, 30 config, 10 messages, 5 health", () => {
  assert.deepEqual(routeRates(50), {
    chat: 5,
    config: 30,
    messages: 10,
    health: 5,
  });
  assert.deepEqual(routeRates(10), {
    chat: 1,
    config: 6,
    messages: 2,
    health: 1,
  });
});

await test("percentile uses nearest rank and is null without samples", () => {
  const sorted = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(percentile(sorted, 50), 50);
  assert.equal(percentile(sorted, 95), 95);
  assert.equal(percentile(sorted, 99), 99);
  assert.equal(percentile([7], 95), 7);
  assert.equal(percentile([], 95), null);
});

await test("options need the target, agent and an allowed origin", () => {
  assert.throws(() => parseOptions([]), /--base-url/);
  assert.throws(
    () => parseOptions(["--base-url", "http://localhost:3000"]),
    /--agent-id/,
  );
  const options = parseOptions(REQUIRED);
  assert.equal(options.rps, 50);
  assert.equal(options.durationS, 600);
  assert.equal(options.model, "offline");
  assert.equal(options.origin, "https://shop.example");
});

await test("a non-local target needs --confirm-host with its exact host", () => {
  const remote = [
    "--base-url",
    "https://staging.example.com",
    "--agent-id",
    "a",
    "--origin",
    "https://shop.example",
  ];
  assert.throws(() => parseOptions(remote), /--confirm-host/);
  assert.throws(
    () => parseOptions([...remote, "--confirm-host", "prod.example.com"]),
    /--confirm-host/,
  );
  assert.equal(
    parseOptions([...remote, "--confirm-host", "staging.example.com"]).baseUrl,
    "https://staging.example.com",
  );
});

await test("bad numbers and unknown model modes are refused", () => {
  assert.throws(() => parseOptions([...REQUIRED, "--rps", "0"]), /--rps/);
  assert.throws(
    () => parseOptions([...REQUIRED, "--duration", "abc"]),
    /--duration/,
  );
  assert.throws(() => parseOptions([...REQUIRED, "--model", "gpt"]), /--model/);
});

await test("the chat probe times the first non-empty text delta", async () => {
  let clock = 0;
  const now = () => (clock += 10);
  const result = await readChatStream(
    sseBody(
      JSON.stringify({ type: "start" }),
      JSON.stringify({ type: "text-start", id: "t" }),
      JSON.stringify({ type: "text-delta", id: "t", delta: "" }),
      JSON.stringify({ type: "text-delta", id: "t", delta: "Hi" }),
      JSON.stringify({ type: "finish" }),
      "[DONE]",
    ),
    0,
    now,
  );
  assert.equal(result.ttftMs, 10);
  assert.equal(result.streamError, null);
});

await test("the chat probe joins frames split across chunks", async () => {
  const frame = `data: ${JSON.stringify({ type: "text-delta", delta: "مرحبا" })}\n\ndata: [DONE]\n\n`;
  const bytes = new TextEncoder().encode(frame);
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, 7));
      controller.enqueue(bytes.slice(7, 30));
      controller.enqueue(bytes.slice(30));
      controller.close();
    },
  });
  const result = await readChatStream(body, 0, () => 5);
  assert.equal(result.ttftMs, 5);
  assert.equal(result.streamError, null);
});

await test("an error frame or a stream without its end marker is a failure", async () => {
  const errored = await readChatStream(
    sseBody(JSON.stringify({ type: "error", errorText: "boom" }), "[DONE]"),
    0,
    () => 1,
  );
  assert.equal(errored.streamError, "boom");
  const cut = await readChatStream(
    sseBody(JSON.stringify({ type: "text-delta", delta: "x" })),
    0,
    () => 1,
  );
  assert.match(cut.streamError, /ended/);
});

await test("a full offline run at target passes the gate", () => {
  const gate = evaluateGate(passingReport());
  assert.deepEqual(gate.failures, []);
  assert.equal(gate.pass, true);
});

await test("429s at or above 1% fail the gate", () => {
  const report = passingReport();
  report.routes.config = route(30, { rateLimited: 180 });
  assert.match(evaluateGate(report).failures.join("\n"), /429/);
});

await test("server errors at or above 0.1% fail the gate", () => {
  const report = passingReport();
  report.routes.messages = route(10, { failed: 6 });
  assert.match(evaluateGate(report).failures.join("\n"), /5xx/);
});

await test("a route below 98% of its target 2xx RPS fails the gate", () => {
  const report = passingReport();
  report.routes.config = route(30, { okRps: 29 });
  assert.match(evaluateGate(report).failures.join("\n"), /config/);
});

await test("non-chat p95 at or above 500 ms fails the gate", () => {
  const report = passingReport();
  report.routes.health = route(5, {
    latencyMs: { p50: 1, p95: 500, p99: 900 },
  });
  assert.match(evaluateGate(report).failures.join("\n"), /health p95/);
});

await test("chat latency is gated on the real model only", () => {
  const slowChat = route(5, {
    latencyMs: { p50: 2000, p95: 4000, p99: 5000 },
    ttftMs: { p50: 600, p95: 900, p99: 1000 },
  });
  const offline = passingReport();
  offline.routes.chat = slowChat;
  assert.equal(evaluateGate(offline).pass, true);

  const real = passingReport({ model: "real", durationS: 120 });
  real.routes.chat = slowChat;
  const failures = evaluateGate(real).failures.join("\n");
  assert.match(failures, /first text p95/);
  assert.match(failures, /complete turn p95/);
});

await test("chat turns answered without the model fail the gate", () => {
  const report = passingReport();
  report.routes.chat = route(5, { degraded: { quota: 3 } });
  assert.match(evaluateGate(report).failures.join("\n"), /without the model/);
});

await test("a run where most turns are refusals is not evidence of the answer path", () => {
  const report = passingReport();
  report.routes.chat = route(5, { refusals: 1600 });
  assert.match(evaluateGate(report).failures.join("\n"), /refusals/);
  report.routes.chat = route(5, { refusals: 100 });
  assert.equal(evaluateGate(report).pass, true);
});

await test("a quota-exceeded or refused turn is told apart from a real answer", async () => {
  let chats = 0;
  const fetchImpl = async (url) => {
    if (!new URL(url).pathname.endsWith("/chat/stream")) {
      return new Response("{}", { status: 200 });
    }
    chats += 1;
    return new Response(
      `data: ${JSON.stringify({ type: "text-delta", delta: "notice" })}\n\ndata: [DONE]\n\n`,
      {
        headers: {
          "content-type": "text/event-stream",
          "x-ai-offline": "true",
          "x-conversation-id": `c${chats}`,
          "x-visitor-token": "t",
          ...(chats === 1
            ? { "x-quota-exceeded": "true" }
            : { "x-refusal": "true" }),
        },
      },
    );
  };
  const options = parseOptions([...REQUIRED, "--rps", "20", "--duration", "1"]);
  const report = await runLoad(options, { fetchImpl, tickMs: 5 });
  assert.equal(report.routes.chat.sent, 2);
  assert.equal(report.routes.chat.ok, 1);
  assert.deepEqual(report.routes.chat.degraded, { quota: 1 });
  assert.equal(report.routes.chat.refusals, 1);
});

await test("refused and broken turns stay out of the chat latency and first-text samples", async () => {
  let chats = 0;
  const fetchImpl = async (url) => {
    if (!new URL(url).pathname.endsWith("/chat/stream")) {
      return new Response("{}", { status: 200 });
    }
    chats += 1;
    const kind = ["refusal", "broken", "answer"][chats - 1];
    const body =
      kind === "broken"
        ? frame({ type: "text-delta", delta: "half" }) +
          frame({ type: "error", errorText: "boom" })
        : `${frame({ type: "text-delta", delta: kind })}data: [DONE]\n\n`;
    return new Response(body, {
      headers: {
        "content-type": "text/event-stream",
        "x-ai-offline": "true",
        "x-conversation-id": `c${chats}`,
        "x-visitor-token": "t",
        ...(kind === "refusal" ? { "x-refusal": "true" } : {}),
      },
    });
  };
  const options = parseOptions([...REQUIRED, "--rps", "30", "--duration", "1"]);
  const report = await runLoad(options, { fetchImpl, tickMs: 5 });
  assert.equal(report.routes.chat.sent, 3);
  assert.equal(report.routes.chat.ok, 2, "a refusal is still a 2xx turn");
  assert.equal(report.routes.chat.refusals, 1);
  assert.equal(report.routes.chat.streamErrors, 1);
  assert.equal(report.samples.chat.ok.length, 1, "only the answered turn");
  assert.equal(report.samples.chat.ttft.length, 1, "only the answered turn");
});

await test("a short offline run or a saturated generator is not gate evidence", () => {
  assert.match(
    evaluateGate(passingReport({ durationS: 30 })).failures.join("\n"),
    /600 s/,
  );
  assert.match(
    evaluateGate(passingReport({ dropped: 3 })).failures.join("\n"),
    /dropped/,
  );
});

await test("a run sends the mix, threads the visitor session and summarises it", async () => {
  /** @type {{ url: string, init: RequestInit }[]} */
  const calls = [];
  let conv = 0;
  let configCalls = 0;
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const path = new URL(url).pathname;
    if (path.endsWith("/chat/stream")) {
      const body = JSON.parse(String(init.body));
      const id = body.conversationId ?? `c${++conv}`;
      return new Response(
        `data: ${JSON.stringify({ type: "text-delta", delta: "ok" })}\n\ndata: [DONE]\n\n`,
        {
          headers: {
            "content-type": "text/event-stream",
            "x-ai-offline": "true",
            "x-conversation-id": id,
            "x-visitor-token": `tok-${id}`,
          },
        },
      );
    }
    if (path.endsWith("/config")) {
      configCalls += 1;
      return new Response("{}", { status: configCalls % 2 ? 200 : 429 });
    }
    return new Response("{}", { status: 200 });
  };
  const options = parseOptions([
    ...REQUIRED,
    "--rps",
    "20",
    "--duration",
    "1",
    "--turns",
    "2",
    "--turn-gap",
    "0",
  ]);
  const report = await runLoad(options, { fetchImpl, tickMs: 5 });

  const sent = (suffix) =>
    calls.filter((c) => new URL(c.url).pathname.endsWith(suffix));
  assert.equal(sent("/chat/stream").length, 2);
  assert.equal(sent("/config").length, 12);
  assert.equal(sent("/api/health").length, 2);
  assert.equal(
    sent("/messages").length + report.skipped,
    4,
    "message reads are sent, or skipped before any conversation exists",
  );

  for (const call of calls) {
    if (new URL(call.url).pathname.startsWith("/api/widget/")) {
      assert.equal(call.init.headers.origin, "https://shop.example");
    }
  }
  const [first, second] = sent("/chat/stream").map((c) =>
    JSON.parse(/** @type {string} */ (c.init.body)),
  );
  assert.equal(first.conversationId, undefined);
  assert.equal(
    second.conversationId,
    "c1",
    "a later turn reuses the conversation",
  );
  assert.equal(
    sent("/chat/stream")[1].init.headers["x-visitor-token"],
    "tok-c1",
  );
  for (const call of sent("/messages")) {
    assert.match(call.url, /\/conversations\/c1\/messages$/);
    assert.equal(call.init.headers["x-visitor-token"], "tok-c1");
  }

  assert.equal(report.routes.chat.ok, 2);
  assert.equal(report.routes.config.rateLimited, 6);
  assert.equal(report.routes.chat.ttftMs.p95 >= 0, true);
  assert.equal(report.gate.pass, false, "a 1 s run is never gate evidence");
});

const T0 = "2026-12-08T10:00:00.000Z";
let runnerCount = 0;
/** One runner's half of a 50 RPS run; `ok` is its config 2xx count. */
const runner = (ok = 9000, overrides = {}) => ({
  ...passingReport(),
  runId: `run-${++runnerCount}`,
  startedAt: T0,
  baseUrl: "https://staging.example.com",
  agentId: "agent_1",
  origin: "https://shop.example",
  rps: 25,
  routes: {
    chat: { ...route(2.5), sent: 1500, ok: 1500 },
    config: { ...route(15), sent: 9000, ok },
    messages: { ...route(5), sent: 3000, ok: 3000 },
    health: { ...route(2.5), sent: 1500, ok: 1500 },
  },
  samples: {
    chat: { ok: [100, 200], ttft: [50] },
    config: { ok: [10, 20, 30], ttft: [] },
    messages: { ok: [5], ttft: [] },
    health: { ok: [1], ttft: [] },
  },
  ...overrides,
});
/** Seconds after T0, as an ISO timestamp. */
const at = (/** @type {number} */ s) =>
  new Date(Date.parse(T0) + s * 1000).toISOString();

await test("reports from several runners merge into one gate result", () => {
  const merged = mergeReports([runner(9000), runner(8000)]);
  assert.equal(merged.routes.config.targetRps, 30);
  assert.equal(merged.routes.config.sent, 18000);
  assert.equal(merged.routes.config.ok, 17000);
  assert.equal(merged.routes.config.latencyMs.p50, 20);
  assert.equal(merged.routes.chat.ttftMs.p95, 50);
  assert.match(merged.gate.failures.join("\n"), /config/);
});

await test("concurrent runners against one target merge to a pass, with an audit trail", () => {
  const a = runner();
  const b = runner(9000, { startedAt: at(20) });
  const merged = mergeReports([a, b]);
  assert.deepEqual(merged.gate.failures, []);
  assert.equal(merged.gate.pass, true);
  assert.equal(merged.agentId, "agent_1");
  assert.equal(merged.origin, "https://shop.example");
  assert.deepEqual(
    merged.runs.map((r) => [r.runId, r.startedAt, r.durationS, r.rps]),
    [
      [a.runId, T0, 600, 25],
      [b.runId, at(20), 600, 25],
    ],
  );
  assert.deepEqual(merged.samples.config.ok, [10, 20, 30, 10, 20, 30]);
  assert.deepEqual(merged.samples.chat.ttft, [50, 50]);
});

await test("runs one after another are not a concurrent load", () => {
  const sequential = Array.from({ length: 10 }, (_, i) =>
    runner(9000, { rps: 5, startedAt: at(i * 600) }),
  );
  const merged = mergeReports(sequential);
  assert.equal(merged.gate.pass, false);
  assert.match(merged.gate.failures.join("\n"), /not run at the same time/);
  // Started 2 minutes apart, 600 s runs overlap for 480 s: under 90 %.
  const staggered = mergeReports([
    runner(),
    runner(9000, { startedAt: at(120) }),
  ]);
  assert.match(staggered.gate.failures.join("\n"), /not run at the same time/);
});

await test("the same report twice, or a report without a run id, is refused", () => {
  const one = runner();
  const copied = mergeReports([one, structuredClone(one)]);
  assert.equal(copied.gate.pass, false);
  assert.match(copied.gate.failures.join("\n"), /more than once/);
  const { runId: _runId, ...anonymous } = runner();
  const unknown = mergeReports([runner(), anonymous]);
  assert.match(unknown.gate.failures.join("\n"), /no runId/);
});

await test("reports against different targets do not merge into a pass", () => {
  for (const [key, value] of [
    ["baseUrl", "http://localhost:3000"],
    ["agentId", "agent_2"],
    ["origin", "https://other.example"],
  ]) {
    const merged = mergeReports([runner(), runner(9000, { [key]: value })]);
    assert.equal(merged.gate.pass, false, key);
    assert.match(merged.gate.failures.join("\n"), new RegExp(key));
  }
});

await test("merge expectations fail a run where a runner never reported (#708)", () => {
  // 2 of 4 runners at 25 RPS each: the merged targets alone would pass.
  const merged = mergeReports([runner(9000), runner(9000)]);
  assert.equal(merged.rps, 50);
  assert.deepEqual(expectationFailures(merged, { runners: 2, rps: 50 }), []);
  assert.deepEqual(expectationFailures(merged, { runners: 4, rps: 100 }), [
    "2 of 4 runner reports merged: every runner must report",
    "merged target 50 RPS is not the requested 100 RPS",
  ]);
  // 50 / 15 per runner, rounded: within tolerance of 50.
  assert.deepEqual(
    expectationFailures(
      { mergedFrom: 15, rps: 3.333333 * 15 },
      { runners: 15, rps: 50 },
    ),
    [],
  );
  assert.deepEqual(expectationFailures(merged, {}), []);
});

await test("below 50 RPS or the minimum duration a run is a smoke run, not G11 (#708)", () => {
  assert.equal(isG11Run({ model: "offline", rps: 50, durationS: 600 }), true);
  assert.equal(
    isG11Run({ model: "offline", rps: 3.333333 * 15, durationS: 600 }),
    true,
  );
  assert.equal(isG11Run({ model: "offline", rps: 10, durationS: 600 }), false);
  assert.equal(isG11Run({ model: "offline", rps: 50, durationS: 60 }), false);
  assert.equal(isG11Run({ model: "real", rps: 50, durationS: 60 }), true);
});

/** @param {string | URL | Request} url */
const urlOf = (url) => (url instanceof Request ? url.url : url.toString());

await test("the model probe reads X-Ai-Offline from widget config, never a chat turn (#741)", async () => {
  const options = parseOptions([...REQUIRED, "--model", "offline"]);
  /** @type {{ url: string, init: RequestInit }[]} */
  const sent = [];
  const reply =
    (
      /** @type {number} */ status,
      /** @type {Record<string, string>} */ headers,
    ) =>
    /** @type {typeof fetch} */
    async (url, init) => {
      sent.push({ url: urlOf(url), init: init ?? {} });
      return new Response("{}", { status, headers });
    };
  const offline = await probeModel(options, {
    fetchImpl: reply(200, { "x-ai-offline": "true" }),
  });
  assert.equal(offline.pass, true);
  assert.equal(
    new URL(sent[0]?.url ?? "").pathname,
    "/api/widget/agent_1/config",
  );
  assert.equal(sent[0]?.init.method ?? "GET", "GET");
  assert.equal(sent[0]?.init.body, undefined);
  assert.equal(
    new Headers(sent[0]?.init.headers).get("origin"),
    "https://shop.example",
  );

  const live = await probeModel(options, { fetchImpl: reply(200, {}) });
  assert.equal(live.pass, false);
  assert.match(live.message, /AI_CHAT_PROVIDER=offline/);
  assert.ok(sent.every((s) => !s.url.includes("/chat/")));

  const broken = await probeModel(options, {
    fetchImpl: reply(403, { "x-ai-offline": "true" }),
  });
  assert.equal(broken.pass, false);

  const real = parseOptions([...REQUIRED, "--model", "real"]);
  assert.equal(
    (await probeModel(real, { fetchImpl: reply(200, {}) })).pass,
    true,
  );
  assert.equal(
    (
      await probeModel(real, {
        fetchImpl: reply(200, { "x-ai-offline": "true" }),
      })
    ).pass,
    false,
  );
});

/**
 * A chat mock whose turns answer with or without `X-Ai-Offline`.
 * @param {(turn: number) => boolean} isOffline
 */
const offlineChat = (isOffline) => {
  let chats = 0;
  return /** @type {typeof fetch} */ (
    async (url) => {
      if (!new URL(urlOf(url)).pathname.endsWith("/chat/stream")) {
        return new Response("{}", { status: 200 });
      }
      chats += 1;
      return new Response(
        `${frame({ type: "text-delta", delta: "hi" })}data: [DONE]\n\n`,
        {
          headers: {
            "content-type": "text/event-stream",
            "x-conversation-id": `c${chats}`,
            "x-visitor-token": "t",
            ...(isOffline(chats) ? { "x-ai-offline": "true" } : {}),
          },
        },
      );
    }
  );
};

await test("an offline runner fails the gate and stops on a chat 2xx without X-Ai-Offline (#741)", async () => {
  const options = parseOptions([...REQUIRED, "--rps", "50", "--duration", "1"]);
  const report = await runLoad(options, {
    fetchImpl: offlineChat((turn) => turn !== 2),
    tickMs: 5,
  });
  assert.equal(report.routes.chat.liveTurns, 1);
  assert.equal(report.gate.pass, false);
  assert.match(report.gate.failures.join("\n"), /X-Ai-Offline/);
  // It stopped early: a full second at 50 RPS sends 50 requests.
  const sent = Object.values(report.routes).reduce((n, r) => n + r.sent, 0);
  assert.ok(sent < 50, `sent ${sent} after a live turn`);
});

await test("a live turn cancels its stream and aborts requests in flight (#741)", async () => {
  let cancelled = false;
  let aborted = 0;
  /** @type {typeof fetch} */
  const fetchImpl = async (url, init) => {
    const path = new URL(urlOf(url)).pathname;
    if (path.endsWith("/chat/stream")) {
      const body = new ReadableStream({
        cancel: () => {
          cancelled = true;
        },
      });
      return new Response(body, {
        headers: { "content-type": "text/event-stream" },
      });
    }
    // Other routes hang until the stop aborts them.
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        aborted += 1;
        reject(init.signal?.reason);
      });
    });
  };
  const options = parseOptions([...REQUIRED, "--rps", "50", "--duration", "5"]);
  const started = Date.now();
  const report = await runLoad(options, { fetchImpl, tickMs: 5 });
  assert.ok(Date.now() - started < 2000, "the run did not stop early");
  assert.equal(cancelled, true);
  assert.ok(aborted > 0);
  assert.equal(report.routes.chat.liveTurns, 1);
  assert.equal(report.routes.config.failed, 0);
});

await test("a real-model runner does not need X-Ai-Offline (#741)", async () => {
  const options = parseOptions([
    ...REQUIRED,
    "--rps",
    "20",
    "--duration",
    "1",
    "--model",
    "real",
  ]);
  const report = await runLoad(options, {
    fetchImpl: offlineChat(() => false),
    tickMs: 5,
  });
  assert.equal(report.routes.chat.liveTurns, 0);
  assert.equal(report.routes.chat.ok, 2);
});

await test("merge sums live turns and fails on them (#741)", () => {
  const part = passingReport();
  part.routes.chat = route(5, { liveTurns: 2 });
  const merged = mergeReports([
    { ...part, rps: 25, runId: "a", startedAt: "2026-01-01T00:00:00.000Z" },
    {
      ...passingReport(),
      rps: 25,
      runId: "b",
      startedAt: "2026-01-01T00:00:00.000Z",
    },
  ]);
  assert.equal(merged.routes.chat.liveTurns, 2);
  assert.match(merged.gate.failures.join("\n"), /X-Ai-Offline/);
});

await test("the workflow plan and isG11Run share the G11 thresholds (#741)", async () => {
  const workflow = await readFile(
    new URL(
      "../../../.github/workflows/load-test-staging.yml",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(workflow, new RegExp(`r >= ${GATE.targetRps}\\b`));
  assert.match(
    workflow,
    new RegExp(`min_duration=${GATE.minDurationS.offline}\\b`),
  );
  assert.match(
    workflow,
    new RegExp(`min_duration=${GATE.minDurationS.real}\\b`),
  );
  // Inputs have two decimals: 49.99 is a smoke run in both places.
  assert.equal(
    isG11Run({ model: "offline", rps: 49.99, durationS: 600 }),
    false,
  );
  assert.equal(isG11Run({ model: "offline", rps: 50, durationS: 600 }), true);
});
