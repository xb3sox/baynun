# Baynun — Landing Page, Design & Marketing Architecture

> **Archived 2026-12-22 (#976).** Early landing page and positioning proposal. Replaced by [BRAND.md](../BRAND.md), [GO_TO_MARKET.md](../GO_TO_MARKET.md) and [MARKETING_HONESTY.md](../MARKETING_HONESTY.md).

Purpose: early landing page and positioning proposal (prices live in GO_TO_MARKET.md). Last reviewed: 2026-12-15.

**Version:** 1.0.0  
**Date:** 2026-11-05  
**Scope:** Public Marketing Site, Brand Positioning, Hero Conversion Engine, Pricing & SEO  
**Status:** PROPOSED — pricing, copy, and claims provisional pending legal, brand, and pricing review

---

## 1. Positioning, Value Proposition & Messaging Hierarchy

Baynun positions itself as a **Customer AI Operations Platform**, differentiating sharply from generic wrappers and brittle chatbots.

| Level               | Messaging Copy                                                                                                                              | Core Objective                                                |
| :------------------ | :------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------ |
| **Headline (Hero)** | **Every conversation, resolved.**                                                                                                           | Immediate statement of business outcome.                      |
| **Subheadline**     | Build, ground, test, and operate AI agents that answer from verified knowledge, cite every assertion, and escalate smoothly to human teams. | Clarifies category, grounding principle, and safety controls. |
| **Primary CTA**     | **Test in Sandbox — Free** (No credit card required)                                                                                        | Low-friction product-led activation.                          |
| **Secondary CTA**   | **Watch 2-Min Guided Tour**                                                                                                                 | Educates visual and enterprise buyers.                        |
| **Trust Subtitle**  | Grounded in your documents. Answers cite their sources. (Privacy/compliance wording only after legal review — UNVERIFIED.)                  | Alleviates enterprise compliance anxiety upfront.             |

---

## 2. Landing Page Section Architecture (Information Blueprint)

The marketing homepage (`apps/web/src/app/[locale]/(marketing)/page.tsx`) uses a conversion-focused narrative:

```
┌────────────────────────────────────────────────────────────────────────┐
│ 1. Navigation Bar (Brand, Platform, Solutions, Pricing, Docs, Sign In) │
├────────────────────────────────────────────────────────────────────────┤
│ 2. Hero Section with Interactive Sandbox Demo                          │
│    - Left: Headline, Value Prop, CTA Buttons, Trust Badges             │
│    - Right: Interactive Live Agent Preview with Real Citation Drawers  │
├────────────────────────────────────────────────────────────────────────┤
│ 3. Social Proof & Integration Ecosystem                                │
│    - "Grounds knowledge from your existing stack"                      │
│    - PDF, S3, Notion, Zendesk, Chatwoot, Stripe                        │
├────────────────────────────────────────────────────────────────────────┤
│ 4. The 5 Operations Pillars (Bento Grid)                               │
│    1. Connect & Ingest  2. Verified Citations  3. Pre-Release Testing   │
│    4. Chatwoot Escalation  5. Real-Time Token & Cost Analytics         │
├────────────────────────────────────────────────────────────────────────┤
│ 5. "Hallucination vs. Baynun" Side-by-Side Proof                       │
│    - Generic AI: Fabricates false return policy (Red / Warning)        │
│    - Baynun: Cites exact clause [1] & refuses out-of-domain queries    │
├────────────────────────────────────────────────────────────────────────┤
│ 6. Interactive ROI & Cost Calculator                                   │
│    - Slider: Monthly customer conversations (1k to 100k)               │
│    - Real-time output: Hours saved, resolution rate, token spend in $  │
├────────────────────────────────────────────────────────────────────────┤
│ 7. Transparent Pricing Matrix (Starter / Pro / Enterprise)             │
│    - Message quotas, seat limits, custom branding, Chatwoot sync       │
├────────────────────────────────────────────────────────────────────────┤
│ 8. Enterprise Trust, Security & Compliance Strip                       │
│    - Tenant isolation, PII masking (no certification claims until audited)│
├────────────────────────────────────────────────────────────────────────┤
│ 9. Frequently Asked Questions (FAQ) with Search                        │
├────────────────────────────────────────────────────────────────────────┤
│ 10. Final High-Conversion CTA Banner & Footer                          │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 3. Interactive Hero Component: The Live Grounding Sandbox

Instead of a static mockup image, the hero embeds a functional, client-side demo (`apps/web/src/modules/marketing/ai-demo.tsx`):

1. **Preset Question Buttons:**
   - _"What is your refund window?"_
   - _"How do I escalate to a live agent?"_
   - _"What is your pricing?"_
2. **Interactive Stream:**
   - Streams grounded text token-by-token.
   - Highlights clickable inline citations (`[1]`, `[2]`).
3. **Inspect Drawer (The "Aha!" Moment):**
   - Clicking a citation opens a floating inspection drawer showing the exact PDF excerpt, page number, and similarity score.
   - Demonstrates Baynun's transparent verification model in under 10 seconds.

---

## 4. Visual Design Language & Marketing Tokens

Extends `@workspace/ui-web`. Tokens, faces and surfaces are defined only in [`DESIGN.md`](../DESIGN.md)
and [`BRAND.md`](../BRAND.md): paper and ink, the indigo-ink accent, the glow
inside the night band, Albert Sans display headings over Plex Sans Arabic and
Commissioner, and the indigo and saffron colour stages behind product scenes. This
document does not restate them, so the two cannot drift apart.

---

## 5. Pricing Page & Plan Tier Strategy

Plans and prices are kept in one place: [GO_TO_MARKET.md §2](../GO_TO_MARKET.md#2-pricing) (owner decision #350; SAR and USD at launch, #839). The code source is `packages/billing/shared/src/config/index.ts`. The 2026-11-05 USD tier table that stood here is superseded.

---

## 6. Trust, Security & Compliance Marketing

B2B buyers reject generative AI unless safety is verifiable. The marketing site has a **Trust & Security** section (landing `security` block in `packages/i18n/src/translations/{en,ar}/marketing.json`); a full page is #120 and claim approval is #121. Use **only** claims marked verified below; each points to [`SECURITY.md`](../../SECURITY.md).

| Claim                                                                          | Status     | Evidence                                                                                                       |
| :----------------------------------------------------------------------------- | :--------- | :------------------------------------------------------------------------------------------------------------- |
| Separate workspaces: one workspace can't open another's data                   | Verified   | `SECURITY.md` §2 (membership checks, tenant-filtered pgvector search)                                          |
| Widget works only on the agent's allowed domains                               | Verified   | `SECURITY.md` §6 (`assertWidgetOriginAllowed`)                                                                 |
| You choose the sources the agent learns from                                   | Verified   | Knowledge sources are added and removed per agent (`SECURITY.md` §5)                                           |
| Public chat is rate-limited                                                    | Verified   | `SECURITY.md` §6                                                                                               |
| Answers come from your documents; otherwise the agent says it could not verify | Verified   | Grounded refusal at threshold 0.25 (`SECURITY.md` §5)                                                          |
| Integration secrets are encrypted at rest                                      | Verified   | `SECURITY.md` §2 (AES-256-GCM vault)                                                                           |
| PII masking / scrubbing                                                        | Do not use | Not built (#23)                                                                                                |
| Ingestion scanning for poisoned documents                                      | Do not use | Not built (#23)                                                                                                |
| Dedicated vector partition per customer                                        | Do not use | Not built; vectors share one pgvector index with a tenant filter                                               |
| Data use by model providers                                                    | Do not use | Unverified until provider DPAs are reviewed (#136, #121)                                                       |
| GDPR / PDPL / SOC 2 badges or "compliant"                                      | Do not use | Needs legal review (#118) and, for SOC 2, a completed audit. Until then: "Designed with privacy controls" only |

---

## 7. Global SEO, Metadata & Localization (English & Arabic RTL)

- **Next.js 16.4 Metadata:** Dynamic localized OpenGraph images, Twitter cards, and semantic `SoftwareApplication` JSON-LD schemas.
- **Bilingual MENA / GCC Expansion:**
  - Full RTL layout support (`dir="rtl"`) powered by TurboStarter i18n (`@workspace/i18n`).
  - Native Arabic typography via Google Fonts (`IBM Plex Sans Arabic` / `Cairo`).
  - Localized marketing copy avoiding direct word-for-word translation in favor of natural regional business tone.

---

## 8. Marketing-to-Product Activation Hook

To maximize conversion rate from visitor to active tenant:

1. Visitor types test question in landing page hero sandbox.
2. System displays grounded answer + citation.
3. Call-to-action pops inside the sandbox: _"Want this on your website? Connect your PDF and embed in 60 seconds."_
4. One-click Google / GitHub OAuth immediately opens the dashboard with the demo agent pre-staged in the user's workspace.
