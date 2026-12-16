import { appendFileSync } from "node:fs";

import { resolveLiveEvalModels } from "./live-eval-provider";

/**
 * Resolves the `live_evals` workflow's provider inputs (issue #136). Reads
 * LIVE_EVAL_PROVIDER, LIVE_EVAL_CHAT_MODEL and LIVE_EVAL_CASCADE_MODEL,
 * writes `provider`, `chat_model`, `cascade_model` and `embedding_model` to
 * GITHUB_OUTPUT (stdout without it) and the models to the job summary.
 * Exits 1 on an invalid input. Makes no model call.
 *
 *   eval:provider
 */
function main(): number {
  const result = resolveLiveEvalModels({
    provider: process.env.LIVE_EVAL_PROVIDER,
    chatModel: process.env.LIVE_EVAL_CHAT_MODEL,
    cascadeModel: process.env.LIVE_EVAL_CASCADE_MODEL,
  });
  if (!result.ok) {
    process.stderr.write(`::error::${result.error}\n`);
    return 1;
  }
  const { models } = result;
  const outputs = [
    `provider=${models.provider}`,
    `chat_model=${models.chatModel}`,
    `cascade_model=${models.cascadeModel}`,
    `embedding_model=${models.embeddingModel}`,
  ].join("\n");
  const outputPath = process.env.GITHUB_OUTPUT?.trim();
  if (outputPath) appendFileSync(outputPath, `${outputs}\n`, "utf8");
  else process.stdout.write(`${outputs}\n`);
  const summary = [
    `- Chat provider: ${models.provider} (key: \`${models.keyEnv}\`)`,
    `- Chat, utility and judge model: \`${models.chatModel}\``,
    `- Cascade cheap model: ${models.cascadeModel ? `\`${models.cascadeModel}\`` : "none (cascade skipped)"}`,
    `- Embedding model (same in every run): OpenAI \`${models.embeddingModel}\``,
    "",
  ].join("\n");
  const summaryPath = process.env.GITHUB_STEP_SUMMARY?.trim();
  if (summaryPath) appendFileSync(summaryPath, `${summary}\n`, "utf8");
  return 0;
}

process.exit(main());
