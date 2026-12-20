/**
 * Issue #872: the claim judge must give a verdict on every live-eval
 * provider. Runs the real gateway and AI SDK providers against a mocked
 * `fetch` that answers in each provider's response shape: no network, no
 * paid call.
 */
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { describe, expect, it } from "vitest";

import { createVercelModelGateway } from "../chat/model-gateway";
import { createEvalBudget } from "./eval-budget";
import { createLlmClaimVerifier, judgeAnswers } from "./live-eval-budget";

import type { LiveEvalProvider } from "./live-eval-provider";
import type { LanguageModel } from "ai";

type ReplyShape = (verdict: string) => unknown;

/** Each provider's non-streamed reply carrying `verdict` as its text. */
const REPLY_SHAPES: Record<LiveEvalProvider, ReplyShape> = {
  // OpenAI Responses API.
  openai: (verdict) => ({
    id: "resp_1",
    object: "response",
    created_at: 1,
    model: "gpt-4o-mini",
    status: "completed",
    incomplete_details: null,
    output: [
      {
        type: "message",
        id: "msg_1",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: verdict, annotations: [] }],
      },
    ],
    usage: {
      input_tokens: 40,
      output_tokens: 2,
      input_tokens_details: { cached_tokens: 0 },
      output_tokens_details: { reasoning_tokens: 0 },
    },
  }),
  // Gemini generateContent: a thought part before the answer.
  google: (verdict) => ({
    candidates: [
      {
        content: {
          role: "model",
          parts: [
            { text: "Checking the excerpts.", thought: true },
            ...(verdict ? [{ text: verdict }] : []),
          ],
        },
        finishReason: "STOP",
      },
    ],
    usageMetadata: {
      promptTokenCount: 40,
      candidatesTokenCount: 2,
      totalTokenCount: 42,
    },
  }),
  // Anthropic Messages API.
  anthropic: (verdict) => ({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-haiku-5-5",
    content: verdict ? [{ type: "text", text: verdict }] : [],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 40, output_tokens: 2 },
  }),
};

/** Replies as the provider would; `bodies` records each request body. */
function mockProvider(
  provider: LiveEvalProvider,
  replies: string[],
): { model: LanguageModel; bodies: Record<string, unknown>[] } {
  const bodies: Record<string, unknown>[] = [];
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    bodies.push(
      JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<
        string,
        unknown
      >,
    );
    const verdict = replies[(bodies.length - 1) % replies.length] ?? "";
    return new Response(JSON.stringify(REPLY_SHAPES[provider](verdict)), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const apiKey = "test-key";
  switch (provider) {
    case "openai":
      return { model: createOpenAI({ apiKey, fetch })("gpt-4o-mini"), bodies };
    case "google":
      return {
        model: createGoogleGenerativeAI({ apiKey, fetch })(
          "gemini-3.5-flash-lite",
        ),
        bodies,
      };
    case "anthropic":
      return {
        model: createAnthropic({ apiKey, fetch })("claude-haiku-5-5"),
        bodies,
      };
  }
}

const JUDGE_MODEL: Record<LiveEvalProvider, string> = {
  openai: "gpt-4o-mini",
  google: "google:gemini-3.5-flash-lite",
  anthropic: "anthropic:claude-haiku-5-5",
};

const ANSWERS = Array.from({ length: 10 }, (_, i) => ({
  answer: `Refunds take ${i + 1} days [1].`,
  contexts: [`Refunds take ${i + 1} days.`],
}));

describe.each(["openai", "google", "anthropic"] as const)(
  "claim judge on %s",
  (provider) => {
    it("reads a verdict wrapped in markdown or a sentence", async () => {
      const { model } = mockProvider(provider, [
        "**SUPPORTED**",
        "The claim is NOT SUPPORTED.",
      ]);
      const verifier = createLlmClaimVerifier({
        gateway: createVercelModelGateway(() => model),
        workspaceId: "eval_claim_judge",
        model: JUDGE_MODEL[provider],
      });
      const input = { claim: "c", sources: ["s"] };
      await expect(verifier.verify(input)).resolves.toEqual({
        supported: true,
      });
      await expect(verifier.verify(input)).resolves.toEqual({
        supported: false,
      });
    });

    it("judges at least 90% of answers when a reply has no text", async () => {
      // Every other reply is empty (the #872 failure): asked again once.
      const { model, bodies } = mockProvider(provider, ["", "SUPPORTED"]);
      const report = await judgeAnswers(
        ANSWERS,
        createLlmClaimVerifier({
          gateway: createVercelModelGateway(() => model),
          workspaceId: "eval_claim_judge",
          model: JUDGE_MODEL[provider],
        }),
        "llm",
        createEvalBudget(),
      );
      const total = report.judged.length + report.skipped;
      expect(report.judged.length / total).toBeGreaterThanOrEqual(0.9);
      if (provider === "anthropic") {
        expect(bodies[0]).toMatchObject({ thinking: { type: "disabled" } });
      }
      if (provider === "google") {
        expect(JSON.stringify(bodies[0]?.generationConfig)).toMatch(
          /"thinkingBudget":0|"thinkingLevel":"minimal"/,
        );
      }
    });
  },
);
