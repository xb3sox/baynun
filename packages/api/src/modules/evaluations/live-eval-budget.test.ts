import { describe, expect, it } from "vitest";

import { loadArabicDialectSet } from "./golden-arabic";
import {
  capCases,
  capCasesAcrossSlices,
  createEvalBudget,
  formatBudgetLine,
  formatClaimJudgeReport,
  isCappedRun,
  isEvalBudgetError,
  parseEvalCaps,
  judgeTurnsThinkingOff,
  parseJudgeVerdict,
  reserveEstimate,
  withEvalModels,
  runClaimJudge,
  withTokenBudget,
} from "./live-eval-budget";

import type {
  IModelGateway,
  StreamGenerationInput,
  TextGenerationInput,
} from "../core/contracts";

/** Fake gateway: never calls a provider. `verdict` answers the claim judge. */
function fakeGateway(
  verdict?: (prompt: string) => string | null,
): IModelGateway & { calls: number } {
  const gateway = {
    calls: 0,
    calculateCost: () => 0,
    async streamText(_input: StreamGenerationInput) {
      gateway.calls += 1;
      return {
        toUIMessageStreamResponse: () => new Response(""),
        textStream: (async function* () {
          yield "ok";
        })(),
        getMetrics: async () => ({}) as never,
      };
    },
    ...(verdict && {
      async generateText(input: TextGenerationInput) {
        gateway.calls += 1;
        return {
          text: verdict(input.prompt),
          usage: {
            model: input.model,
            status: "completed" as const,
            promptTokens: 1,
            completionTokens: 1,
            estimatedCostUsd: 0,
          },
        };
      },
    }),
  };
  return gateway;
}

const streamInput = (maxTokens: number): StreamGenerationInput => ({
  workspaceId: "ws",
  agentId: "agt",
  model: "m",
  temperature: 0,
  maxTokens,
  systemInstructions: "abcd",
  messages: [{ role: "user", content: "abcd" }],
});

describe("eval budget", () => {
  it("reserves prompt plus full output allowance and refuses past the cap", async () => {
    // Each call: 8 prompt bytes + 256 base + 2 × 16 framing + 100 output = 396.
    const budget = createEvalBudget(800);
    const gateway = fakeGateway();
    const capped = withTokenBudget(gateway, budget);

    await capped.streamText(streamInput(100));
    await capped.streamText(streamInput(100));
    expect(budget.reserved()).toBe(792);

    const third = capped.streamText(streamInput(100));
    await expect(third).rejects.toSatisfy(isEvalBudgetError);
    expect(gateway.calls).toBe(2);
    expect(budget.isExhausted()).toBe(true);
    expect(budget.reserved()).toBe(792);
  });

  it("reserves twice per generation when the cascade can call two models", async () => {
    const budget = createEvalBudget();
    await withTokenBudget(fakeGateway(), budget, 2).streamText(
      streamInput(100),
    );
    expect(budget.reserved()).toBe(792);
  });

  it("bounds the prompt by UTF-8 bytes for any script", () => {
    const framing = 256 + 16;
    expect(reserveEstimate(["abc"])).toBe(3 + framing);
    // Arabic letters are 2 bytes, an emoji 4, combining diacritics 2 each.
    expect(reserveEstimate(["مرحبا"])).toBe(10 + framing);
    expect(reserveEstimate(["😀"])).toBe(4 + framing);
    expect(reserveEstimate(["مَ"])).toBe(4 + framing);
  });

  it("has no cap without max tokens", async () => {
    const budget = createEvalBudget();
    const capped = withTokenBudget(fakeGateway(), budget);
    for (let i = 0; i < 5; i += 1) await capped.streamText(streamInput(1000));
    expect(budget.isExhausted()).toBe(false);
  });

  it("marks the budget exhausted once charged usage reaches the cap", () => {
    const budget = createEvalBudget(10);
    budget.charge(9);
    expect(budget.isExhausted()).toBe(false);
    budget.charge(1);
    expect(budget.isExhausted()).toBe(true);
  });

  it("keeps generateText absent on an offline gateway", () => {
    const capped = withTokenBudget(fakeGateway(), createEvalBudget(10));
    expect("generateText" in capped).toBe(false);
  });

  it("caps cases and parses the CLI flags", () => {
    expect(capCases([1, 2, 3], 2)).toEqual([1, 2]);
    expect(capCases([1, 2, 3])).toEqual([1, 2, 3]);
    expect(
      capCasesAcrossSlices(["a1", "a2", "b1"], 2, (x) => x[0] ?? ""),
    ).toEqual(["a1", "b1"]);
    expect(capCasesAcrossSlices([1, 2], undefined, String)).toEqual([1, 2]);
    expect(capCasesAcrossSlices([1, 2], 5, String)).toEqual([1, 2]);
    expect(
      parseEvalCaps([
        "--max-cases",
        "4",
        "--max-tokens",
        "900",
        "--claim-judge",
      ]),
    ).toEqual({ maxCases: 4, maxTokens: 900, claimJudge: true });
    expect(parseEvalCaps([])).toEqual({ claimJudge: false });
    expect(() => parseEvalCaps(["--max-cases", "0"])).toThrow(
      "--max-cases must be an integer from 1 to 1000",
    );
    expect(() => parseEvalCaps(["--max-tokens", "abc"])).toThrow(
      "--max-tokens must be an integer from 1 to 10000000",
    );
  });

  it("makes any cap or the claim judge report only", () => {
    const budget = createEvalBudget();
    expect(isCappedRun({ claimJudge: false }, budget)).toBe(false);
    expect(isCappedRun({ claimJudge: false, maxCases: 50 }, budget)).toBe(true);
    expect(isCappedRun({ claimJudge: false, maxTokens: 9 }, budget)).toBe(true);
    expect(isCappedRun({ claimJudge: true }, budget)).toBe(true);
    const spent = createEvalBudget(1);
    spent.charge(1);
    expect(isCappedRun({ claimJudge: false }, spent)).toBe(true);
  });

  it("formats the spend line", () => {
    const budget = createEvalBudget(100);
    budget.charge(100);
    const line = formatBudgetLine(budget, { run: 2, total: 5 });
    expect(line).toContain("2 of 5 cases");
    expect(line).toContain("stopped on the token cap");
  });
});

describe("claim judge run", () => {
  const answers = [
    { answer: "Refunds take 5 days [1].", contexts: ["Refunds take 5 days."] },
    { answer: "Shipping is free [1].", contexts: ["Shipping costs 10 SAR."] },
  ];

  it("parses the judge's one-word verdict", () => {
    expect(parseJudgeVerdict("SUPPORTED")).toBe(true);
    expect(parseJudgeVerdict(" unsupported.")).toBe(false);
    expect(parseJudgeVerdict("maybe")).toBeNull();
    expect(parseJudgeVerdict("**SUPPORTED**")).toBe(true);
    expect(parseJudgeVerdict("_UNSUPPORTED_")).toBe(false);
    expect(parseJudgeVerdict("The claim is not fully supported.")).toBe(false);
    expect(parseJudgeVerdict("Partially supported.")).toBe(false);
    expect(parseJudgeVerdict("NOT\nSUPPORTED")).toBe(false);
    expect(
      parseJudgeVerdict(
        "It is not possible to conclude that the claim is supported.",
      ),
    ).toBe(false);
    expect(parseJudgeVerdict("Supported, though perhaps loosely.")).toBe(false);
    expect(parseJudgeVerdict("Verdict:\n\nSUPPORTED")).toBe(true);
    expect(parseJudgeVerdict("SUPPORTED or UNSUPPORTED? UNSUPPORTED")).toBe(
      false,
    );
    expect(judgeTurnsThinkingOff("anthropic:claude-haiku-5-5")).toBe(true);
    expect(judgeTurnsThinkingOff("google:gemini-3.5-flash-lite")).toBe(true);
    expect(judgeTurnsThinkingOff("google:gemini-2.5-pro")).toBe(false);
    expect(judgeTurnsThinkingOff("gpt-5-mini")).toBe(false);
    expect(parseJudgeVerdict(null)).toBeNull();
  });

  it("uses the LLM judge on a live gateway", async () => {
    const gateway = fakeGateway((prompt) =>
      prompt.includes("Shipping is free") ? "UNSUPPORTED" : "SUPPORTED",
    );
    const report = await runClaimJudge({
      answers,
      gateway,
      model: "m",
      budget: createEvalBudget(),
    });
    expect(report.judgeMode).toBe("llm");
    expect(report.summary.claims).toBe(2);
    expect(report.summary.unsupportedClaims).toBe(1);
    expect(report.skipped).toBe(0);
  });

  it("falls back to the lexical judge offline", async () => {
    const report = await runClaimJudge({
      answers,
      gateway: fakeGateway(),
      model: "m",
      budget: createEvalBudget(),
    });
    expect(report.judgeMode).toBe("lexical");
    expect(report.summary.answers).toBe(2);
  });

  it("lists the claims the judge found no source for", async () => {
    const report = await runClaimJudge({
      answers: answers.slice(0, 1),
      gateway: fakeGateway(() => "UNSUPPORTED"),
      model: "m",
      budget: createEvalBudget(),
    });
    const claim = report.judged[0]?.claims[0]?.text;
    expect(claim).toBeTruthy();
    expect(formatClaimJudgeReport("t", report)).toContain(
      `Unsupported: ${claim}`,
    );
  });

  it("shows the judge the whole answer, apart from the sources (#1175)", async () => {
    const prompts: string[] = [];
    await runClaimJudge({
      answers: [
        {
          answer: "نوصل لباقي المدن، ورسوم الشحن 35 ريال [1].",
          contexts: ["وإلى باقي المدن برسوم 35 ريالاً."],
        },
      ],
      gateway: fakeGateway((prompt) => {
        prompts.push(prompt);
        return "SUPPORTED";
      }),
      model: "m",
      budget: createEvalBudget(),
    });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toBe(
      [
        "Sources:\n[1] وإلى باقي المدن برسوم 35 ريالاً.",
        "Full answer (context, not evidence): نوصل لباقي المدن، ورسوم الشحن 35 ريال [1].",
        "Claim: ورسوم الشحن 35 ريال",
      ].join("\n\n"),
    );
  });

  it("skips an answer without a verdict and stops on the token cap", async () => {
    const noVerdict = await runClaimJudge({
      answers,
      gateway: fakeGateway(() => null),
      model: "m",
      budget: createEvalBudget(),
    });
    expect(noVerdict.summary.answers).toBe(0);
    expect(noVerdict.skipped).toBe(2);
    expect(formatClaimJudgeReport("t", noVerdict)).toContain(
      "No answer was judged",
    );

    const gateway = fakeGateway(() => "SUPPORTED");
    const budget = createEvalBudget(1);
    const capped = await runClaimJudge({
      answers,
      gateway: withTokenBudget(gateway, budget),
      model: "m",
      budget,
    });
    expect(gateway.calls).toBe(0);
    expect(capped.skipped).toBe(2);
    expect(budget.isExhausted()).toBe(true);
  });
});

describe("capped dialect sample (issue #872)", () => {
  it("takes at least 2 Arabizi cases with --max-cases 20", () => {
    const { cases } = loadArabicDialectSet().dataset;
    const sample = capCasesAcrossSlices(cases, 20, (c) => c.dialect);
    expect(sample).toHaveLength(20);
    expect(
      sample.filter((c) => c.dialect === "arabizi").length,
    ).toBeGreaterThanOrEqual(2);
    expect(capCases(cases, 20).some((c) => c.dialect === "arabizi")).toBe(
      false,
    );
  });
});

describe("report header models (issue #872)", () => {
  const models = {
    provider: "anthropic",
    chatModel: "anthropic:claude-haiku-5-5",
    judgeModel: "anthropic:claude-haiku-5-5",
    embeddingModel: "text-embedding-3-small",
  };
  const lines = [
    "- **Provider:** `anthropic`",
    "- **Chat model:** `anthropic:claude-haiku-5-5`",
    "- **Judge model:** `anthropic:claude-haiku-5-5`",
    "- **Embedding model:** `text-embedding-3-small`",
  ];

  it("prints the models after the generation-mode line", () => {
    const report = "# R\n\n- **Generation mode:** `live-openai`\n- **At:** t\n";
    expect(withEvalModels(report, models)).toBe(
      [
        "# R",
        "",
        "- **Generation mode:** `live-openai`",
        ...lines,
        "- **At:** t",
        "",
      ].join("\n"),
    );
  });

  it("prints them under the first heading otherwise", () => {
    expect(withEvalModels("## C\n\n- a", models)).toBe(
      ["## C", "", ...lines, "", "- a"].join("\n"),
    );
  });
});
