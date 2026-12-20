# Voice minute cost and plan limits (#903)

Status: **proposal, owner to confirm** (2026-12-20). Stack from #481: LiveKit + SIP trunk to KSA + Arabic STT/TTS + LLM. No paid API was called; every number is a public list price.

## Cost per voice minute (USD, list price)

| Part                              | Assumption                                                                                         | $/min      | Source                                                                                                                            |
| --------------------------------- | -------------------------------------------------------------------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------- |
| LiveKit agent session             | Ship plan overage                                                                                  | 0.0100     | [livekit.com/pricing](https://livekit.com/pricing)                                                                                |
| LiveKit third-party SIP           | Ship plan overage ($0.003 on Scale)                                                                | 0.0040     | [livekit.com/pricing](https://livekit.com/pricing)                                                                                |
| SIP trunk to KSA                  | Worst case: termination to a Saudi mobile                                                          | 0.3082     | [Twilio SIP Trunking, Saudi Arabia](https://www.twilio.com/en-us/sip-trunking/pricing/sa) (landline $0.1698; page dated Aug 2026) |
| Arabic STT                        | Google Speech-to-Text V2 standard, 0–500k min tier, whole call                                     | 0.0160     | [cloud.google.com/speech-to-text/pricing](https://cloud.google.com/speech-to-text/pricing)                                        |
| Arabic TTS                        | Google Chirp 3 HD, $30 / 1M chars; 900 chars per call minute (≈ 100% agent talk time, upper bound) | 0.0270     | [cloud.google.com/text-to-speech/pricing](https://cloud.google.com/text-to-speech/pricing)                                        |
| LLM                               | Gemini 3.5 Flash-Lite ($0.30 in / $2.50 out per 1M); 6 turns × 3,000 in + 100 out tokens           | 0.0069     | [ai.google.dev/gemini-api/docs/pricing](https://ai.google.dev/gemini-api/docs/pricing)                                            |
| **Total, outbound to KSA mobile** |                                                                                                    | **0.3721** | rounded up to **$0.38** = `VOICE_COST_PER_MINUTE_USD`                                                                             |
| Total, web call (no trunk)        | LiveKit agent + STT + TTS + LLM                                                                    | 0.0599     |                                                                                                                                   |

Notes:

- The trunk dominates. Twilio has **no voice-enabled Saudi numbers**; inbound KSA origination price is not published there (same Twilio page). A local KSA carrier quote is needed before inbound pricing is final.
- The voice meter counts all minutes alike (web, inbound, campaigns), so the limit is priced at the worst case.
- Not checked against a live page (blocked from this session): Azure Speech ($1/h STT, per-char TTS) as an alternative; Google's Arabic (ar-XA) voice list. Prices change; re-check before launch.
- Payment fees and infrastructure are outside this figure.

## Budget at the Founding-50 price

Founding-50 = 50% off (#350). Monthly list: Starter **$39** / SAR 149, Growth **$119** / SAR 449 (#902); USD is the lower one (SAR 149 / 3.75 = $39.73). 50% margin ⇒ cost at full use ≤ 50% of the founding price.

Full-use cost = `defaultMonthlySpendCapUsd` (all metered AI spend) + `maxMonthlyVoiceMinutes` × $0.38.

| Plan    | Founding price | Cost budget (50%) | Spend cap: now → proposed | Voice min: now → proposed | Full-use cost | Gross margin |
| ------- | -------------- | ----------------- | ------------------------- | ------------------------- | ------------- | ------------ |
| Starter | $19.50         | $9.75             | $100 → **$5**             | 100 → **10**              | $8.80         | 54.9%        |
| Growth  | $59.50         | $29.75            | $1000 → **$15**           | 1,000 → **30**            | $26.40        | 55.6%        |

Chat headroom: measured ~$0.0001 per reply (#903), so 5,000 / 100,000 monthly messages need ~$0.50 / ~$10, under the $5 / $15 caps.

## Alternatives for the owner

- **Voice as a paid add-on** (issue option): keep 10 / 30 minutes included, sell more at ≥ $0.76/min (2 × cost) or bundles.
- **Web and inbound only, no outbound to mobiles**: at ~$0.06/min (+ inbound carrier fee) the same budget allows roughly 60 / 200 minutes.
- A KSA carrier rate below Twilio's raises the minutes proportionally; `VOICE_COST_PER_MINUTE_USD` and the test in `packages/billing/shared/src/utils/test/entitlements.test.ts` enforce the margin.

## Out of scope

- The 14-day trial grants Growth limits with no revenue; its cost is a marketing expense.
- The pricing page and plan features list neither voice minutes nor spend caps, so they still match.
