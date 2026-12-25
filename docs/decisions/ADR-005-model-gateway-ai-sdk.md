# ADR-005: Model Gateway & Provider Routing Architecture

## Status

Accepted (Subject to Phase 0 Human Review)

## Context & Purpose

Baynun provides customer-facing AI agents capable of answering questions, performing actions, and streaming responses with citations. The platform must support multiple LLM providers (OpenAI, Anthropic, Google Gemini, Ollama/Local), enforce token output limits, capture real-time usage for customer billing, and fail over gracefully if an upstream provider experiences an outage.

## Current Repository Capability

TurboStarter Core already installs Vercel AI SDK:

- `@workspace/api/package.json` includes `ai: "7.0.57"` and `@ai-sdk/openai: "4.0.35"`.
- `apps/web/package.json` includes `@ai-sdk/react: "4.0.60"` and `streamdown: "2.5.0"`.
- Basic streaming endpoint exists in `packages/api/src/modules/ai/router.ts`.

## Options Considered

1. **Option A: Direct provider SDKs without abstraction.**
   - _Pros:_ Minimal initial code.
   - _Cons:_ Vendor lock-in; disjointed streaming APIs; duplicated error handling and token counting.
2. **Option B: Deploy LiteLLM Proxy as a separate proxy container.**
   - _Pros:_ Centralized API key management and model aliasing across non-JS microservices.
   - _Cons:_ Adds another proxy network hop to every streaming token; extra container infrastructure to maintain; doesn't provide TypeScript UI integration for streaming React hooks.
3. **Option C: Vercel AI SDK with Internal Model Gateway Adapter (Recommended).**
   - _Pros:_ Already installed and deeply integrated in the monorepo; standardizes streaming (`streamText`, `createUIMessageStreamResponse`), UI hooks (`useChat`), and structured tool calling across OpenAI, Anthropic, and Gemini; supports custom provider configuration and fallback chaining natively; zero added infrastructure burden.
   - _Cons:_ LiteLLM can still be integrated upstream as a provider endpoint if enterprise customers require an on-premise proxy.

## Model Gateway Design

- **Interface:** `@workspace/api/src/modules/ai/gateway.ts` providing `resolveModel({ agent, workspace, fallbackLevel })`.
- **Supported Providers:**
  - OpenAI: `gpt-4o`, `gpt-4o-mini` (both replaced by `gpt-6-luna` on 2026-12-25, #136)
  - Anthropic: `claude-3-5-sonnet`, `claude-3-5-haiku`
  - Google: `gemini-1.5-pro`, `gemini-1.5-flash`
  - Local/Dev: Ollama / OpenAI-compatible endpoint
- **Cost & Quota Recording:**
  - Every completion records `promptTokens`, `completionTokens`, and calculated estimated cost in `ai_cost_events` table.
  - Rate limits and credit checks executed prior to stream initiation.
- **Resilience:**
  - Automatic retry on HTTP 429/503 with exponential backoff.
  - Secondary fallback model resolution when primary model provider is degraded.

## Evaluation

- **Compatibility:** 100% native. Exploits existing `@ai-sdk` dependencies in `@workspace/api` and `apps/web`.
- **Maintenance Status:** Vercel AI SDK is the industry-standard TypeScript AI library, actively maintained.
- **License:** Apache-2.0.
- **Cost & Operational Burden:** Zero extra servers. Direct HTTPS outbound connections with connection pooling.
- **Replacement Path:** Gateway adapter allows switching to any OpenAI-compatible proxy (including LiteLLM or Portkey) via base URL overrides.

## Decision & Recommendation

Adopt **Option C**: Use Vercel AI SDK unified behind an internal Model Gateway adapter in `@workspace/api`.

## Required Approval

Human review required prior to Phase 1 implementation.

## Implementation note: more chat providers (issue #534)

- Per-agent chat models are provider-qualified: `anthropic:…` (`@ai-sdk/anthropic`), `google:…` (`@ai-sdk/google`) and `compat:…` (`@ai-sdk/openai-compatible`, a self-hosted server such as vLLM with Jais or ALLaM). A bare name is OpenAI's, so stored agent models stay valid without a migration. `packages/api/src/modules/ai/provider.ts` stays the only place that builds provider clients.
- A provider is used only when its key or base URL is set (`ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `AI_COMPAT_BASE_URL`); the picker hides the others. The platform model stays the fallback when another provider's call fails.
- Proposed for owner approval: a non-OpenAI model enters the picker only with a recorded passing run on the Saudi dialect golden set (`packages/api/src/modules/ai/golden-gate.ts`: a live run of that provider, overall grounding ≥ 85%, refusal ≥ 90%, language match ≥ 95%).
