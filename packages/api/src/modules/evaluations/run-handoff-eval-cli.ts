import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { aiConfig, isChatLive, resolveLanguageModel } from "../ai/provider";
import {
  ESCALATION_TARGETS,
  formatRuleLayerScore,
  formatSentimentHandoffScore,
  HOLDOUT_DATASET_PATH,
  loadHandoffRefusalSet,
  REFUSAL_TARGETS,
  runSentimentHandoffEval,
  scoreRuleLayer,
  scoreSentimentHandoff,
} from "./handoff-refusal";

/**
 * Handoff and refusal calibration on Arabic (issue #615):
 *
 *   pnpm with-env pnpm --filter @workspace/api eval:handoff [-- --dataset <file>] [--report-out <file>]
 *
 * Always scores the rule layer (free, no model) on the calibration and
 * held-out sets. With a live provider it
 * also runs the analysis extraction on every escalation case (paid: one
 * utility-model call per case) and prints the negative-sentiment handoff's
 * missed and false escalation rates with the recommended default. Exits 1
 * when the rule layer misses a target. Default report:
 * reports/handoff-refusal-report.md (relative to the repo root).
 */
function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main(): Promise<number> {
  const repoRoot = resolve(import.meta.dirname, "../../../../..");
  const datasetArg = argValue("--dataset");
  // The calibration set and the held-out set, or the one given.
  const sets = datasetArg
    ? [loadHandoffRefusalSet(resolve(repoRoot, datasetArg))]
    : [loadHandoffRefusalSet(), loadHandoffRefusalSet(HOLDOUT_DATASET_PATH)];
  const [set] = sets;
  if (!set) throw new Error("No dataset");
  let markdown = "";
  let rulesPass = true;
  for (const item of sets) {
    const rules = scoreRuleLayer(item);
    markdown += `${formatRuleLayerScore(rules)}\n`;
    const arabizi = rules.byDialect.find((s) => s.slice === "arabizi");
    rulesPass &&=
      rules.overall.missedEscalation <= ESCALATION_TARGETS.missed &&
      rules.overall.falseEscalation <= ESCALATION_TARGETS.false &&
      rules.overall.refusalCorrect >= REFUSAL_TARGETS.overall &&
      (arabizi?.refusalCorrect ?? 1) >= REFUSAL_TARGETS.arabizi;
  }

  if (isChatLive()) {
    process.stdout.write(
      `Running ${set.escalation.length} cases on ${aiConfig.utilityModel} (live, paid)...\n`,
    );
    const rows = await runSentimentHandoffEval(
      set.escalation,
      resolveLanguageModel(aiConfig.utilityModel),
    );
    markdown += `\n${formatSentimentHandoffScore(scoreSentimentHandoff(rows))}`;
  } else {
    markdown +=
      "\nNegative-sentiment handoff: skipped (no live AI provider; set OPENAI_API_KEY or the gateway key).\n";
  }

  const reportOut = resolve(
    repoRoot,
    argValue("--report-out") ?? "reports/handoff-refusal-report.md",
  );
  mkdirSync(dirname(reportOut), { recursive: true });
  writeFileSync(reportOut, markdown, "utf8");
  process.stdout.write(markdown);
  return rulesPass ? 0 : 1;
}

main()
  .then((exitCode) => process.exit(exitCode))
  .catch((error: unknown) => {
    const message =
      error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`Handoff eval crashed: ${message}\n`);
    process.exit(1);
  });
