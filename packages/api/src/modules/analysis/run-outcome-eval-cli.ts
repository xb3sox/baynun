import { aiConfig, isChatLive, resolveLanguageModel } from "../ai/provider";
import {
  formatOutcomeScore,
  loadOutcomeDataset,
  OUTCOME_ACCURACY_TARGET,
  runOutcomeEval,
  scoreOutcomes,
} from "./outcome-eval";

/**
 * Conversation outcome eval against the live utility model (issue #607):
 *
 *   pnpm with-env pnpm --filter @workspace/api eval:outcome [-- --dataset <file>]
 *
 * Calls the configured provider once per hand-labelled case (paid), prints
 * the accuracy per language and label plus the misses, and exits 1 below
 * the target. Without a live provider it stops: the offline score lives in
 * `outcome-eval.test.ts` (fake model).
 */
async function main() {
  if (!isChatLive()) {
    console.error(
      "eval:outcome needs a live AI provider (set OPENAI_API_KEY or the gateway key).",
    );
    process.exit(2);
  }
  const index = process.argv.indexOf("--dataset");
  const cases = loadOutcomeDataset(
    index >= 0 ? process.argv[index + 1] : undefined,
  );
  console.log(
    `Running ${cases.length} cases on ${aiConfig.utilityModel} (live, paid)...`,
  );
  const score = scoreOutcomes(
    await runOutcomeEval(cases, resolveLanguageModel(aiConfig.utilityModel)),
  );
  console.log(formatOutcomeScore(score));
  process.exit(score.accuracy >= OUTCOME_ACCURACY_TARGET ? 0 : 1);
}

void main();
