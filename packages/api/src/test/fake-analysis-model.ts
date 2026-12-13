/**
 * The fake model provider of the conversation analysis tests (issue #477):
 * answers every call with the given JSON, reports fixed usage and records
 * the prompt text it was sent. No network, no paid provider.
 */
import { MockLanguageModelV4 } from "ai/test";

export const FAKE_ANALYSIS_USAGE = {
  inputTokens: {
    total: 120,
    noCache: 120,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 30, text: 30, reasoning: undefined },
};

/** A fixed answer, or one picked from the prompt text. */
type FakeAnswer = Record<string, unknown> | ((prompt: string) => unknown);

export function fakeAnalysisModel(output: FakeAnswer, prompts: string[] = []) {
  return new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      const text = prompt
        .map((m) =>
          typeof m.content === "string"
            ? m.content
            : m.content
                .map((part) => ("text" in part ? part.text : ""))
                .join(""),
        )
        .join("\n");
      prompts.push(text);
      const answer = typeof output === "function" ? output(text) : output;
      return {
        content: [{ type: "text", text: JSON.stringify(answer) }],
        finishReason: { unified: "stop", raw: undefined },
        usage: FAKE_ANALYSIS_USAGE,
        warnings: [],
      };
    },
  });
}
