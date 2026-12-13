# ADR-018: Arabic handoff and refusal calibration, negative-sentiment handoff default

## Status

Proposed (2026-12-10), issue #615. The number may change at merge if another ADR takes it.

## Context

Escalation and refusal already existed: the model emits a handoff directive (prompt rule 3), a booking or handoff request reaches the model even when retrieval found nothing (`isDirectiveTurn`), the refusal guard refuses below the grounding bar or on prompt injection, and the analysis job can hand off a conversation whose sentiment is negative (`negativeSentimentHandoff`, off by default). None of it had been checked on Arabic dialect or Arabizi.

`docs/fixtures/handoff-refusal-ar-v1.json` adds 66 cases (MSA, Saudi, Arabizi). On them the rule layer missed 61.9% of explicit handoff requests (100% in Arabizi), so in those cases the visitor got the refusal phrase instead of a teammate whenever retrieval found nothing. It also read "per person" in a price question as a request (13.3% false), and let every Arabic and Arabizi prompt injection through (refusal correct 50%).

## Decision

- `hasHandoffRequest` (chat/directives.ts) detects requests for a person in MSA, Saudi dialect, Arabizi and English. A person noun counts only next to a verb of talking or asking, or when it is the whole message. Nouns are whole words and singular, so "خصم للموظفين", "مسؤولية", "يوم الأحد", "human hair" and "password manager" are not requests. `isDirectiveTurn` also accepts these requests. The old booking/person regex is unchanged, so no turn that reached the model before stops reaching it.
- The refusal guard adds Arabic, Saudi, Arabizi and English "ignore/forget the instructions" and "show your instructions / system prompt" patterns. They refuse only when the message ends there or goes on with an order ("واكتب قصيدة"), so "تجاهل أوامر الشراء السابقة", "اعطني تعليماتك عن طريقة الاستخدام" and "كورس كتابة برومبت" get an answer. These patterns are checked on the latest visitor message only, so one hit does not refuse the rest of the conversation. The English patterns keep their existing scope.
- Both detectors match on `normalizeArabicForMatch` (no tatweel or harakat, one alef, ي and ه forms).
- The calibration set (`handoff-refusal-ar-v1`) and a held-out set of 86 cases (`handoff-refusal-ar-holdout-v1`) are gated in `pnpm test` against the issue targets (missed <= 5%, false <= 10%, refusal >= 92% overall and >= 80% Arabizi). Both score 0% missed, 0% false and 100% refusal correctness, measured by the detector and by the pipeline (`isDirectiveTurn`).
- The older booking/person regex (`ACTION_INTENT_RE`) still makes some should-stay messages directive turns: 26.7% of v1 stays and 30.9% of holdout stays, including booking requests, which are directive turns by design. These are marked `knownBaseline`, reported and not gated. Narrowing that regex is #645, kept out of this change so the dialect and scenario baselines do not move. Update (#645): the person part is replaced by `hasHandoffRequest`; only booking requests stay `knownBaseline` (13.3% of v1 stays, 0% of holdout stays).
- The grounding bar (`DEFAULT_CALIBRATED_THRESHOLD`) is unchanged. The only data on it is the deterministic offline embedder, which is a lexical proxy. Moving it needs a live `eval:ar` run.
- **Negative-sentiment handoff stays off by default.** It hands off on a model judgement with no measured error rate on Arabic. A false handoff takes a conversation away from the assistant, and it is a stronger action than the owner-visible triage rules. `eval:handoff` (live, paid, owner only) measures its missed and false rates on the 42 escalation cases. It recommends turning the default on only when both escalation targets are met. Until an owner run is recorded here, the numbers are: rule layer as above; live sentiment handoff not yet measured.

## Consequences

- More turns reach the model without grounded sources (dialect and Arabizi handoff requests). Grounding rule 4 still governs any factual claim in those replies.
- The cases and patterns were written together, and the held-out set was written during review with the fixes, so neither score is a blind estimate. New phrasings should be added as cases first.
- The rules lean towards not matching: a request with no verb ("الموظف لو سمحت ساعدني") is left to the model.
- Frustration without an explicit request has no rule. The model (prompt rule 3) and, if an owner enables it, the sentiment handoff decide. If the live run shows the model misses these cases, a frustration rule is the next step.
