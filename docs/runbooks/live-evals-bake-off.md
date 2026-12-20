# Live evals: provider bake-off (#136)

Compare chat providers on the Arabic dialect set and the scenario evals, then pick on cost among those that pass. Owner-run only: every run spends money.

## Before you start

- Repo Actions secrets exist, each with a spend cap at the provider: `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `ANTHROPIC_API_KEY`.
- Never paste a key in chat, an issue or code.

## Run one provider

GitHub → Actions → **CI / Ragas Benchmark** → **Run workflow** on `main`:

| Input           | Value                                                                                                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `live_evals`    | on                                                                                                                                                                                   |
| `provider`      | `openai` (baseline), `google` or `anthropic`                                                                                                                                         |
| `chat_model`    | empty for the provider's cheapest built-in model (`gpt-4o-mini`, `google:gemini-3.5-flash-lite`, `anthropic:claude-haiku-5-5`), or a model id of that provider with a built-in price |
| `cascade_model` | empty: `gpt-5.6-luna` for `openai`, skipped otherwise; or a cheaper model of the same provider                                                                                       |
| `max_cases`     | same in every run (default 5)                                                                                                                                                        |
| `max_tokens`    | same in every run (default 1500000)                                                                                                                                                  |
| `repeat`        | same in every run (default 5)                                                                                                                                                        |

A model id of another provider than `provider`, or one without a built-in price in `packages/api/src/modules/ai/pricing.ts` (it would be metered at $0), fails the run before any call. A bare id gets the provider's prefix (`claude-sonnet-5-5` → `anthropic:claude-sonnet-5-5`).

## What each run uses

- **Chat, utility (query rewrite, simulated customer) and claim judge:** the chosen model.
- **Embeddings:** OpenAI `text-embedding-3-small` in every run, so retrieval is identical and only chat differs. That is why `OPENAI_API_KEY` is passed to every run (embeddings only); the other chat key is passed only for its own provider.
- The job summary lists the provider, chat model, cascade model and embedding model.

## Record results

Download the `live-eval-reports` artifact. Post one table on #136 per provider: faithfulness (RAGAS and Arabic claim judge, Arabizi row), scenario pass-all-k, cost per reply, latency, with the run link and the models from the job summary. Compare runs only with the same caps and embedding model.
