import { APICallError, RetryError } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { sendEmail, sendRawEmail } from "@workspace/email/server";
import { flush } from "@workspace/monitoring-web/server";

import { reportModelFailure } from "../modules/ai/outage";
import { createVercelModelGateway } from "../modules/chat/model-gateway";
import { createOpenAIEmbeddingProvider } from "../modules/knowledge/embeddings";
import { onError } from "../utils/on-error";

/**
 * A failed model call and a failed email each reach error tracking once
 * (#1071), before the failure is handed on: a server that stops right after
 * loses nothing. The real PostHog client runs; only the network is stubbed.
 * `flush` is called only to show that nothing more follows.
 */
const { sendMail } = vi.hoisted(() => {
  // Read when the monitoring package loads, so set before the imports.
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test");
  vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", "https://posthog.test");
  return { sendMail: vi.fn<() => Promise<void>>() };
});
vi.mock("nodemailer", () => ({ createTransport: () => ({ sendMail }) }));

// Joined at runtime: a report holds the source lines around each frame, which
// here are lines of this test.
const [NAME, ADDRESS, KEY] = [
  ["Zah", "ra"],
  ["zahra", "@shop.example"],
  ["sk-", "secret"],
].map((parts) => parts.join("")) as [string, string, string];
const PRIVATE = new RegExp([NAME, ADDRESS, KEY].join("|"));

const reports: string[] = [];

/** The provider's answer to a call, quoting the customer and the key. */
const providerDown = (statusCode = 401) =>
  new APICallError({
    message: `Refused ${KEY} for ${NAME}`,
    url: `https://api.example/${KEY}`,
    requestBodyValues: { prompt: NAME },
    responseBody: NAME,
    statusCode,
    isRetryable: false,
  });

const failingModel = (failure: unknown) =>
  new MockLanguageModelV4({
    doStream: () => Promise.reject(failure),
    doGenerate: () => Promise.reject(failure),
  });

const answeringModel = () =>
  new MockLanguageModelV4({
    doStream: () =>
      Promise.resolve({
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "text-start", id: "1" });
            controller.enqueue({ type: "text-delta", id: "1", delta: "Hi" });
            controller.enqueue({ type: "text-end", id: "1" });
            controller.enqueue({
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage: {
                inputTokens: {
                  total: 1,
                  noCache: 1,
                  cacheRead: 0,
                  cacheWrite: 0,
                },
                outputTokens: { total: 1, text: 1, reasoning: 0 },
              },
            });
            controller.close();
          },
        }),
      }),
  });

/** Sends one part, then nothing until the turn is aborted. */
const stalledModel = (part?: { type: "error"; error: unknown }) =>
  new MockLanguageModelV4({
    doStream: ({ abortSignal }) =>
      Promise.resolve({
        stream: new ReadableStream({
          start(controller) {
            if (part) controller.enqueue(part);
            abortSignal?.addEventListener("abort", () =>
              controller.error(abortSignal.reason),
            );
          },
        }),
      }),
  });

const turn = {
  workspaceId: "ws_outage",
  agentId: "agent_outage",
  temperature: 0,
  maxTokens: 100,
  model: "anthropic:claude-test",
  systemInstructions: "Help.",
  messages: [{ role: "user" as const, content: `I am ${NAME}` }],
};

describe("outage reports", () => {
  beforeEach(() => {
    reports.length = 0;
    sendMail.mockReset();
    vi.stubGlobal(
      "fetch",
      vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
        async (_url, init) => {
          const bytes = Buffer.from(
            await new Response(init?.body).arrayBuffer(),
          );
          reports.push(
            (bytes[0] === 0x1f ? gunzipSync(bytes) : bytes).toString("utf8"),
          );
          return new Response("{}");
        },
      ),
    );
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  /** The one report sent so far, checked for private text. */
  const onlyReport = (): string => {
    expect(reports).toHaveLength(1);
    const [report = ""] = reports;
    expect(report.match(/"\$exception"/g)).toHaveLength(1);
    expect(report).not.toMatch(PRIVATE);
    return report;
  };

  it("sends one for a chat reply the model fails", async () => {
    const gateway = createVercelModelGateway(() =>
      failingModel(providerDown()),
    );
    const output = await gateway.streamText(turn);
    await output.toUIMessageStreamResponse().text();

    const report = onlyReport();
    expect(report).toContain('"outage":"ai"');
    expect(report).toContain('"provider":"anthropic"');
    expect(report).toContain('"statusCode":401');
  });

  it("sends one for an error in the middle of a reply", async () => {
    const gateway = createVercelModelGateway(
      () => stalledModel({ type: "error", error: providerDown(529) }),
      { idleMs: 100, totalMs: 400 },
    );
    const output = await gateway.streamText(turn);
    await output.toUIMessageStreamResponse().text();

    const report = onlyReport();
    expect(report).toContain('"outage":"ai"');
    expect(report).toContain('"statusCode":529');
  });

  it("sends one for a model that stops responding", async () => {
    const gateway = createVercelModelGateway(() => stalledModel(), {
      idleMs: 100,
      totalMs: 400,
    });
    const output = await gateway.streamText(turn);
    await output.toUIMessageStreamResponse().text();

    const report = onlyReport();
    expect(report).toContain('"outage":"ai"');
    expect(report).toContain('"type":"TimeoutError"');
  });

  it("sends one when the fallback model hides the failure", async () => {
    const gateway = createVercelModelGateway((name) =>
      name === turn.model ? failingModel(providerDown()) : answeringModel(),
    );
    const output = await gateway.streamText({
      ...turn,
      fallbackModel: "gpt-test",
    });
    await expect(output.toUIMessageStreamResponse().text()).resolves.toContain(
      "Hi",
    );

    const report = onlyReport();
    expect(report).toContain('"outage":"ai"');
    expect(report).toContain('"provider":"anthropic"');
  });

  it("sends one for each model when the fallback fails too", async () => {
    const gateway = createVercelModelGateway((name) =>
      failingModel(providerDown(name === turn.model ? 401 : 503)),
    );
    const output = await gateway.streamText({
      ...turn,
      fallbackModel: "gpt-test",
    });
    await output.toUIMessageStreamResponse().text();

    expect(reports).toHaveLength(2);
    const sent = reports.join("\n");
    expect(sent).toMatch(/"provider":"anthropic","statusCode":401/);
    expect(sent).toMatch(/"provider":"openai","statusCode":503/);
    expect(sent).not.toMatch(PRIVATE);
  });

  // Next.js aborts a request with its own error, or with the socket's.
  it.each([
    ["a plain abort", undefined],
    [
      "a closed response",
      Object.assign(new Error("closed"), { name: "ResponseAborted" }),
    ],
    ["a broken socket", new Error("ECONNRESET")],
  ])("sends none when the visitor leaves with %s", async (_name, reason) => {
    const left = new AbortController();
    const gateway = createVercelModelGateway(() => stalledModel());
    const output = await gateway.streamText({
      ...turn,
      abortSignal: left.signal,
    });
    const body = output.toUIMessageStreamResponse().text();
    left.abort(reason);
    await body;

    expect(reports).toHaveLength(0);

    // A whole-text call rejects with the reason itself.
    await reportModelFailure(reason ?? new Error("stopped"), {
      callerSignal: left.signal,
    });
    expect(reports).toHaveLength(0);
  });

  it("sends one for a call that failed after retries, thrown on", async () => {
    const failed = new RetryError({
      message: `Failed after 3 attempts for ${NAME}`,
      reason: "maxRetriesExceeded",
      errors: [providerDown(503), providerDown(503)],
    });
    await reportModelFailure(failed, { model: turn.model });
    await onError(failed);
    await flush(5000);

    expect(onlyReport()).toContain('"statusCode":503');
  });

  it("sends one for a short text the model fails", async () => {
    const gateway = createVercelModelGateway(() =>
      failingModel(providerDown()),
    );
    const { text } = await gateway.generateText!({
      workspaceId: turn.workspaceId,
      model: turn.model,
      system: "Help.",
      prompt: NAME,
      maxOutputTokens: 10,
      timeoutMs: 1000,
    });

    expect(text).toBeNull();
    const report = onlyReport();
    expect(report).toContain('"outage":"ai"');
    expect(report).toContain('"statusCode":401');
  });

  it("sends one for a failed search vector, also when the API answers 500", async () => {
    const provider = createOpenAIEmbeddingProvider(undefined, undefined, {
      embedManyFn: () => Promise.reject(providerDown(503)),
    });
    const error: unknown = await provider
      .generateEmbeddings({ workspaceId: turn.workspaceId, texts: [NAME] })
      .catch((thrown: unknown) => thrown);
    expect(reports).toHaveLength(1);
    await onError(error);
    await flush(5000);

    const report = onlyReport();
    expect(report).toContain('"outage":"ai"');
    expect(report).toContain('"statusCode":503');
  });

  it.each([
    [
      "a template",
      () =>
        sendEmail({
          to: ADDRESS,
          template: "magic-link",
          variables: { url: `https://app.example/?token=${KEY}` },
        }),
    ],
    [
      "a plain email",
      () => sendRawEmail({ to: ADDRESS, subject: NAME, text: NAME }),
    ],
  ])("sends one for %s the mail service refuses", async (_name, send) => {
    const refused = Object.assign(new Error(`535 ${KEY} ${ADDRESS}`), {
      code: "EAUTH",
      responseCode: 535,
      response: `535 ${ADDRESS}`,
    });
    sendMail.mockRejectedValue(refused);

    await expect(send()).rejects.toBe(refused);
    const report = onlyReport();
    expect(report).toContain('"outage":"email"');
    expect(report).toContain('"code":"EAUTH"');
    expect(report).toContain('"statusCode":535');

    // The API's own 500 report must not count it again.
    await onError(refused);
    await flush(5000);
    expect(reports).toHaveLength(1);
  });

  it("hands the failure on when error tracking hangs too", async () => {
    vi.stubGlobal("fetch", () => new Promise(() => undefined));
    const refused = new Error("Connection closed");
    sendMail.mockRejectedValue(refused);

    await expect(
      sendRawEmail({ to: ADDRESS, subject: NAME, text: NAME }),
    ).rejects.toBe(refused);
  });
});
