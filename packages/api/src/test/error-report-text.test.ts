import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { DrizzleQueryError } from "@workspace/db";

/**
 * No text of an error message reaches PostHog (#1029), not even through the
 * stack, which repeats the message. The real drizzle and PostHog code runs;
 * only the network is stubbed.
 */
vi.stubEnv("NEXT_PUBLIC_POSTHOG_KEY", "phc_test");
vi.stubEnv("NEXT_PUBLIC_POSTHOG_HOST", "https://posthog.test");

// Joined at runtime: the SDK also sends the source lines around a real frame,
// which here are lines of this test.
const [NAME, STREET, PRIVATE, VERB] = [
  ["Zah", "ra"],
  ["Palm", "street"],
  ["LOCAL", "LINE"],
  ["insert", " into"],
].map((parts) => parts.join(""));
/** Words from the messages; none may be in the payload. */
const TYPED = new RegExp(
  [NAME, STREET, PRIVATE, VERB, "private\\.txt"].join("|"),
);

const folder = mkdtempSync(join(tmpdir(), "error-report-"));
const file = join(folder, "private.txt").replaceAll("\\", "/");
writeFileSync(file, `${PRIVATE} of a local file\n`);

const bodies: string[] = [];

const report = async (error: unknown, via: "capture" | "request") => {
  const { captureException, flush, onRequestError } =
    await import("@workspace/monitoring-web/server");
  if (via === "capture") {
    captureException(error, { status: 500 });
  } else {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    onRequestError(error, { path: "/", method: "GET", headers: {} });
  }
  await flush(5000);
  return bodies.join("\n");
};

const failedInsert = (text: string, cause?: Error) =>
  new DrizzleQueryError(`${VERB} message values ($1)`, [text], cause);

describe("error reports from the server", () => {
  beforeEach(() => {
    bodies.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
        async (_url, init) => {
          const bytes = Buffer.from(
            await new Response(init?.body).arrayBuffer(),
          );
          bodies.push(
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
    rmSync(folder, { recursive: true });
  });

  it.each([
    ["an address", `deliver it to ${NAME} at 12 ${STREET}`],
    ["a percent sign", `${NAME} at 50% off ${STREET}`],
    ["a file path", `x\n    at ${NAME} (${file}:1:1)`],
    ["a frame-like line", `x\n    at ${NAME} (/srv/${STREET}.js:12:3)\nbye`],
  ])("carry no text of a failed query with %s", async (_name, text) => {
    for (const via of ["capture", "request"] as const) {
      bodies.length = 0;
      const error = failedInsert(text);
      const { message, stack } = error;
      const sent = await report(error, via);

      expect(sent).toContain('"type":"Error"');
      expect(sent).toContain("error-report-text.test");
      expect(sent).not.toMatch(TYPED);
      // The caller's error is untouched: the server logs still need it.
      expect(error).toMatchObject({ message, stack });
    }
  });

  it("carry the type, frames and code of a cause, not its text", async () => {
    const cause = Object.assign(
      new RangeError(
        `Key (name)=(${NAME}) exists\n at (/srv/${STREET}.js:1:2)`,
      ),
      { code: "23505", detail: `Key (name)=(${NAME})` },
    );
    const sent = await report(failedInsert("x", cause), "capture");

    expect(sent).toContain('"type":"RangeError"');
    expect(sent).toContain('"errorCode":"23505"');
    expect(sent.match(/"stacktrace"/g)).toHaveLength(2);
    expect(sent).not.toMatch(TYPED);
  });

  it("carry no text of other thrown values", async () => {
    const circular = new Error(`${NAME}`);
    circular.cause = circular;
    const reworded = new Error(`${NAME}\n    at x (/srv/${STREET}.js:1:2)`);
    reworded.message = "Something else";
    const named = new Error("x");
    named.name = `${NAME} at ${STREET}`;

    for (const thrown of [
      `${NAME}\n    at x (/srv/${STREET}.js:1:2)`,
      {
        message: `${NAME}\n    at x (/srv/${STREET}.js:1:2)`,
        stack: `${NAME}\n    at x (/srv/${STREET}.js:1:2)`,
      },
      { nested: new Error(`${NAME}`) },
      new AggregateError([new Error(`${NAME}`)], `at ${STREET}`),
      circular,
      reworded,
      named,
      undefined,
    ]) {
      bodies.length = 0;
      const sent = await report(thrown, "capture");
      expect(sent).toContain("$exception");
      expect(sent).not.toMatch(TYPED);
    }
  });

  // Next.js puts route groups, with their brackets, in server file names.
  it("keep the frame of a page inside a route group", async () => {
    const error = new Error(`Failed for ${NAME}`);
    error.stack = [
      `Error: Failed for ${NAME}`,
      "    at page (/app/chunks/src_app_[locale]_(marketing)_page_tsx.js:1:20)",
      "    at /app/chunks/src_app_(user)_settings_page_tsx.js:2:30",
    ].join("\n");
    const body = await report(error, "request");
    expect(body).toContain("(marketing)_page_tsx.js");
    expect(body).toContain("(user)_settings_page_tsx.js");
    expect(body).not.toMatch(TYPED);
  });

  it("keep the message the worker has already sanitized", async () => {
    const { captureException, flush } =
      await import("@workspace/monitoring-web/server");
    captureException(new Error("Outbox sweep failed"), { service: "worker" });
    await flush(5000);
    expect(bodies.join()).toContain("Outbox sweep failed");
  });
});
