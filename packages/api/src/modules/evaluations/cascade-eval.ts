import type {
  CascadeEscalationReason,
  IModelGateway,
  StreamGenerationOutput,
} from "../core/contracts";

/**
 * Model cascade eval (issue #610): plays the same capped sets with the
 * agent's model alone ("strong") and with the cascade on ("cascade"), and
 * reports the quality delta, the escalation rate, cost and latency. The
 * cascade's confidence signal is the cheap model's own [[ESCALATE]] marker
 * (model-cascade.ts), so there is no numeric threshold to sweep: this
 * measures that signal against always-strong.
 */

export type CascadeArm = "strong" | "cascade";

export interface CascadeArmStats {
  arm: CascadeArm;
  generations: number;
  /** Turns the cheap model answered (cascade arm only). */
  cheapAnswered: number;
  escalations: number;
  escalationReasons: Partial<Record<CascadeEscalationReason, number>>;
  /** Answering calls plus escalated cheap attempts. */
  costUsd: number;
  latencyMsTotal: number;
  /** Cheap-model call failures (API error, timeout): the run fails on one. */
  modelErrors: string[];
}

const CASCADE_MODEL_ERROR = "CascadeModelError";

/** The cheap model failed: the run stops instead of measuring a fallback. */
export function isCascadeModelError(error: unknown): boolean {
  return error instanceof Error && error.name === CASCADE_MODEL_ERROR;
}

function cascadeModelError(model: string | undefined, message: string): Error {
  const error = new Error(`The cascade model \`${model}\` failed: ${message}`);
  error.name = CASCADE_MODEL_ERROR;
  return error;
}

export interface CascadeQuality {
  /** Metric name to value, higher is better (e.g. faithfulness). */
  metrics: Record<string, number>;
  cases: number;
}

export interface CascadeSetResult {
  set: string;
  strong: { stats: CascadeArmStats; quality: CascadeQuality };
  cascade: { stats: CascadeArmStats; quality: CascadeQuality };
}

/** Why a cascade comparison cannot run, or null when it can. */
export interface CascadeRunCheck {
  /** Exit 0: nothing to measure here. Exit 1: a misconfigured live run. */
  kind: "skip" | "invalid";
  reason: string;
}

/**
 * The cheap model must differ from the agent's (by canonical id), be
 * callable and be priced, and the chat must be live: the offline gateway
 * ignores the cascade, so it would report a fake strong-vs-strong result.
 */
export function checkCascadeRun(input: {
  cascadeModel: string | undefined;
  strongModel: string;
  isLive: boolean;
  isProviderConfigured: (model: string) => boolean;
  hasPrice: (model: string) => boolean;
  canonical: (model: string) => string;
}): CascadeRunCheck | null {
  const { cascadeModel } = input;
  if (!cascadeModel) {
    return {
      kind: "skip",
      reason: "no cascade model (set `--cascade-model` or `AI_CASCADE_MODEL`)",
    };
  }
  if (input.canonical(cascadeModel) === input.canonical(input.strongModel)) {
    return {
      kind: "skip",
      reason: `the cascade model \`${cascadeModel}\` is the chat model`,
    };
  }
  if (!input.isLive) {
    return {
      kind: "skip",
      reason: "offline: the deterministic gateway does not run the cascade",
    };
  }
  if (!input.isProviderConfigured(cascadeModel)) {
    return {
      kind: "invalid",
      reason: `\`${cascadeModel}\`: its provider is not configured`,
    };
  }
  if (!input.hasPrice(cascadeModel)) {
    return {
      kind: "invalid",
      reason: `\`${cascadeModel}\` has no price (add it to AI_MODEL_PRICES): its cost would read as $0`,
    };
  }
  return null;
}

export function createCascadeArmStats(arm: CascadeArm): CascadeArmStats {
  return {
    arm,
    generations: 0,
    cheapAnswered: 0,
    escalations: 0,
    escalationReasons: {},
    costUsd: 0,
    latencyMsTotal: 0,
    modelErrors: [],
  };
}

/**
 * Plays every generation of `gateway` as one arm: the cascade arm sets
 * `cascadeModel` on each call, the strong arm clears it. Counts escalations
 * and which model answered, and adds each generation's cost and latency
 * once its text stream has been read. A cheap-model call that fails
 * (API error, timeout) is recorded, and the arm's next generation throws
 * (isCascadeModelError): a run must not quietly measure the fallback.
 */
export function withCascadeArm(
  gateway: IModelGateway,
  input: { cascadeModel?: string; stats: CascadeArmStats },
): IModelGateway {
  const { stats, cascadeModel } = input;
  return {
    calculateCost: (model, prompt, completion) =>
      gateway.calculateCost(model, prompt, completion),
    ...(gateway.generateText && {
      generateText: gateway.generateText.bind(gateway),
    }),
    async streamText(call) {
      const [firstError] = stats.modelErrors;
      if (firstError !== undefined) {
        throw cascadeModelError(cascadeModel, firstError);
      }
      const output = await gateway.streamText({
        ...call,
        cascadeModel,
        onCascadeEscalation: async (attempt) => {
          stats.escalations += 1;
          if (attempt.reason === "error") {
            stats.modelErrors.push(attempt.errorMessage ?? "unknown error");
          }
          stats.escalationReasons[attempt.reason] =
            (stats.escalationReasons[attempt.reason] ?? 0) + 1;
          stats.costUsd += gateway.calculateCost(
            attempt.model,
            attempt.promptTokens,
            attempt.completionTokens,
          );
          // Latency: the turn's own metrics already include the cheap call.
          await call.onCascadeEscalation?.(attempt);
        },
        onFinish: async (finish) => {
          if (cascadeModel && finish.model === cascadeModel) {
            stats.cheapAnswered += 1;
          }
          await call.onFinish?.(finish);
        },
      });
      return measured(output, stats);
    },
  };
}

/** Adds the generation's metrics once its text stream is fully read. */
function measured(
  output: StreamGenerationOutput,
  stats: CascadeArmStats,
): StreamGenerationOutput {
  const source = output.textStream;
  return {
    ...output,
    textStream: (async function* () {
      yield* source;
      const metrics = await output.getMetrics();
      stats.generations += 1;
      stats.costUsd += metrics.estimatedCostUsd;
      stats.latencyMsTotal += metrics.latencyMs;
    })(),
  };
}

/** The failed report: the cascade model errored, so nothing was measured. */
export function formatCascadeModelFailure(
  cascadeModel: string,
  errors: readonly string[],
): string {
  const distinct = [...new Set(errors)].slice(0, 5);
  return [
    "## Model cascade vs always-strong (#610)",
    "",
    `❌ **Failed:** the cascade model \`${cascadeModel}\` errored on ${errors.length} call(s); the run stopped instead of measuring the agent's-model fallback.`,
    "",
    ...distinct.map((message) => `- ${message.replaceAll("\n", " ")}`),
    "",
  ].join("\n");
}

/** Cascade minus strong for each metric both arms report. */
export function qualityDelta(result: CascadeSetResult): Record<string, number> {
  const delta: Record<string, number> = {};
  for (const [name, value] of Object.entries(result.cascade.quality.metrics)) {
    const strong = result.strong.quality.metrics[name];
    if (strong !== undefined) delta[name] = round4(value - strong);
  }
  return delta;
}

export function formatCascadeReport(
  results: CascadeSetResult[],
  cascadeModel: string,
  strongModel: string,
): string {
  const lines = [
    "## Model cascade vs always-strong (#610)",
    "",
    `- **Strong (agent) model:** \`${strongModel}\``,
    `- **Cascade (cheap) model:** \`${cascadeModel}\``,
    "- **Signal:** the cheap model's own `[[ESCALATE]]` marker, or an unfinished/empty answer (no numeric threshold).",
    "",
  ];
  for (const result of results) {
    const { strong, cascade } = result;
    const delta = qualityDelta(result);
    lines.push(
      `### ${result.set}`,
      "",
      "| Metric | Strong | Cascade | Δ |",
      "| --- | --- | --- | --- |",
      ...Object.keys(delta).map(
        (name) =>
          `| ${name} | ${fmt(strong.quality.metrics[name])} | ${fmt(cascade.quality.metrics[name])} | ${signed(delta[name])} |`,
      ),
      `| cases | ${strong.quality.cases} | ${cascade.quality.cases} | |`,
      `| generations | ${strong.stats.generations} | ${cascade.stats.generations} | |`,
      `| escalation rate | — | ${pct(cascade.stats.escalations, cascade.stats.generations)} | |`,
      `| cheap answered | — | ${pct(cascade.stats.cheapAnswered, cascade.stats.generations)} | |`,
      `| cost (USD) | ${usd(strong.stats.costUsd)} | ${usd(cascade.stats.costUsd)} | ${saving(strong.stats.costUsd, cascade.stats.costUsd)} |`,
      `| avg latency (ms) | ${avg(strong.stats)} | ${avg(cascade.stats)} | ${saving(avg(strong.stats), avg(cascade.stats))} |`,
      "",
    );
    const reasons = Object.entries(cascade.stats.escalationReasons)
      .map(([reason, count]) => `${reason} ${count}`)
      .join(", ");
    if (reasons) lines.push(`Escalations by reason: ${reasons}.`, "");
    if (strong.quality.cases !== cascade.quality.cases) {
      lines.push(
        "⚠️ The arms ran a different number of cases (token cap): not a like-for-like comparison.",
        "",
      );
    }
  }
  return lines.join("\n");
}

function avg(stats: CascadeArmStats): number {
  return stats.generations === 0
    ? 0
    : Math.round(stats.latencyMsTotal / stats.generations);
}

function saving(strong: number, cascade: number): string {
  if (strong === 0) return "";
  return `${signed(round4((cascade - strong) / strong) * 100, 1)}%`;
}

function pct(part: number, whole: number): string {
  return whole === 0 ? "0%" : `${((part / whole) * 100).toFixed(1)}%`;
}

function usd(value: number): string {
  return `$${value.toFixed(4)}`;
}

function fmt(value: number | undefined): string {
  return value === undefined ? "—" : value.toFixed(4);
}

function signed(value: number | undefined, digits = 4): string {
  if (value === undefined) return "—";
  return `${value >= 0 ? "+" : ""}${value.toFixed(digits)}`;
}

function round4(value: number): number {
  return Number(value.toFixed(4));
}
