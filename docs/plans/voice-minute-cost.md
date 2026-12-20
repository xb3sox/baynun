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

Founding-50 = 50% off (#350), on monthly and annual variants alike. List: Starter **$39** / SAR 149, Growth **$119** / SAR 449 (#902), pre-VAT; annual = 10 × monthly. The lowest revenue per month is the **annual USD** price: $390 / 12 = $32.50 (Starter), $1,190 / 12 = $99.17 (Growth); SAR at the 3.75 peg is slightly higher. 50% margin ⇒ cost at full use ≤ 50% of that founding price.

Full-use cost = `defaultMonthlySpendCapUsd` (all metered AI spend) + `maxMonthlyVoiceMinutes` × $0.38.

| Plan    | Founding / month (annual, monthly) | Cost budget (50%, annual) | Spend cap: now → proposed | Voice min: now → proposed | Full-use cost | Margin (annual / monthly) |
| ------- | ---------------------------------- | ------------------------- | ------------------------- | ------------------------- | ------------- | ------------------------- |
| Starter | $16.25 / $19.50                    | $8.13                     | $100 → **$5**             | 100 → **8**               | $8.04         | 50.5% / 58.8%             |
| Growth  | $49.58 / $59.50                    | $24.79                    | $1000 → **$12**           | 1,000 → **30**            | $23.40        | 52.8% / 60.7%             |

Chat headroom: measured ~$0.0001 per reply (#903), so 5,000 / 100,000 monthly messages need ~$0.50 / ~$10, under the $5 / $12 caps. The Starter cap stays at $5 (equal to Free) because the budget leaves no room above it.

The test derives the budget from every catalog variant plus the #902 USD prices, so a price change re-checks these limits.

**Product effect:** each call reserves up to `MAX_CALL_MINUTES` (30) of the quota while it runs (`packages/api/src/modules/voice/service.ts`). With 8 / 30 minutes, a workspace takes **one call at a time**, a Starter call ends at 8 minutes, and a campaign dials one contact at a time. The voice API tests pin their own quota (1,000 min) because they test call logic, not plan numbers.

## Alternatives for the owner

- **Voice as a paid add-on** (issue option): keep 8 / 30 minutes included, sell more at ≥ $0.76/min (2 × cost) or bundles.
- **Web and inbound only, no outbound to mobiles**: at ~$0.06/min (+ inbound carrier fee) the same budget allows roughly 50 / 200 minutes.
- A KSA carrier rate below Twilio's raises the minutes proportionally; `VOICE_COST_PER_MINUTE_USD` and the test in `packages/billing/shared/src/utils/test/entitlements.test.ts` enforce the margin.

## Out of scope

- The 14-day trial grants Growth limits with no revenue; its cost is a marketing expense.
- The pricing page and plan features list neither voice minutes nor spend caps, so they still match.
