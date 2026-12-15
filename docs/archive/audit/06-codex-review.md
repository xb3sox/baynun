> **Archived 2026-12-15 (#843).** Historical record of the 2026-11-29 pre-launch audit. Replaced by: open findings as GitHub issues, the security register [docs/audit/07-security-register.md](../../audit/07-security-register.md) and the decisions log [docs/DECISIONS.md](../../DECISIONS.md).

## 1. VERDICT — approve-with-changes

Use the audit as a backlog draft. Before importing the 114 issues, consolidate overlapping work, add the missing launch gates, and repair dependencies. The current plan can pass its P0 journey without proving live WhatsApp, paid checkout, invoice issuance, or appointment completion. This was a read-only source and issue review. Runtime behavior and provider accounts were unverified.

## 2. P0 fact-checks

`R` is relluma. `W` is legacy wasil.

| Finding                                                       | Result                                                                                                                                                                     | Evidence                                                                                                                                         |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| BASE-01 · Missing AI credentials silently degrade production  | **Confirmed, with narrower wording.** The AI key is optional and provider selection can fall back. The claim should target validation of required production integrations. | `R/packages/api/src/env.ts:18`, `R/packages/api/src/modules/chat/model-gateway.ts:304`, `R/packages/api/src/modules/knowledge/embeddings.ts:178` |
| BASE-02 · Public client history reaches the model             | **Confirmed.** The widget forwards the message array, new conversations initialize history from it, and the gateway receives that history.                                 | `R/packages/api/src/modules/widget/router.ts:494`, `R/packages/api/src/modules/chat/service.ts:597,1052`                                         |
| BASE-03 · API rate limits are process-local                   | **Confirmed.** API counters use in-memory maps and unresolved production client IPs skip the global IP limit.                                                              | `R/packages/api/src/modules/abuse/rate-limiter.ts:49,349`                                                                                        |
| UX-01 / PORT-03 · Arabic and RTL missing from base            | **Confirmed.** Locale config lists `en` and `es`. The root layout sets `lang`, omits `dir`, and configures Latin font subsets.                                             | `R/packages/i18n/src/config.ts:8`, `R/apps/web/src/modules/common/layout/base.tsx:7,34`                                                          |
| UX-02 · Starter-kit sales dialog reaches customers            | **Confirmed.** Mounted at locale layout level. The minimum delay is 15 seconds and repeat timing backs off.                                                                | `R/apps/web/src/app/[locale]/layout.tsx:39`, `R/apps/web/src/modules/marketing/layout/buy-cta-dialog.tsx:17,38,89`                               |
| UX-03 · Primary button colors fail normal-text contrast       | **Confirmed.** Recomputed the cited pair at 3.51:1. The brand doc specifies iris.                                                                                          | `R/packages/ui/shared/src/styles/themes/variables.css:18`, `R/docs/BRAND.md:68`                                                                  |
| UX-04 · Arabic-only names can produce an empty slug           | **Confirmed.** The client slug formatter retains ASCII letters and digits.                                                                                                 | `R/apps/web/src/modules/agents/components/agents-view.tsx:46`                                                                                    |
| UX-04 · Knowledge is PDF-only                                 | **Wrong as a base-capability claim.** The API already exposes inline and website ingestion. The ticket should specify the missing UI paths and reuse these APIs.           | `R/packages/api/src/modules/knowledge/router.ts:195,264`                                                                                         |
| PORT-01 · No native staff inbox                               | **Confirmed.** The existing handoff path uses Chatwoot and the API has no native inbox module.                                                                             | `R/packages/api/src/modules/chat/service.ts:806,816`                                                                                             |
| PORT-02 · Legacy WhatsApp lacks outbound staff delivery       | **Confirmed.** Staff reply is persisted, with an email-specific delivery branch. WhatsApp thread resolution covers inbound continuity.                                     | `W/src/app/api/conversations/[id]/messages/route.ts:117,150`, `W/src/lib/server/whatsapp-thread.ts:22`                                           |
| PORT-04 · Moyasar absent from the base                        | **Confirmed.** The active web package exports Stripe and the API registers the active provider’s webhook.                                                                  | `R/packages/billing/web/src/providers/index.ts:1`, `R/packages/api/src/modules/billing/router.ts:143`                                            |
| PORT-05 · Legacy ZATCA issuance is missing                    | **Confirmed.** The QR encoder is implemented. Both Fatoora client methods throw.                                                                                           | `W/src/lib/server/zatca.ts:140,256,261`                                                                                                          |
| MKT-01 · Legacy Arabic lacks a distinct indexable landing URL | **Confirmed.** The page selects language by cookie and both variants share canonical `/`.                                                                                  | `W/src/app/page.tsx:25`, `W/src/app/layout.tsx:44,51`                                                                                            |

## 3. Missing launch issues

- **P0 · Production WhatsApp acceptance.** #35 verifies simulator delivery and #37 covers account setup. Add a real-number test for inbound → AI reply → staff takeover → staff reply → resume AI, with delivery receipts and a template send. Require approved app review where applicable, and define how each customer connects and revokes their own number.
- **P0 · WhatsApp delivery recovery and consent.** Add operator replay and reconciliation for ambiguous sends, per-number routing and thread isolation, and recorded opt-in and opt-out enforcement for business-initiated messages. #34 and #35 cover inbound deduplication and delivery updates.
- **P0 · Payment reconciliation and refund lifecycle.** Reconcile provider payments and refunds to orders, subscriptions, entitlements and tax documents when events are delayed, missed or arrive out of order. #38 mentions refunds in its goal and #40 calls for a smoke refund. Neither defines those state transitions or partial refunds.
- **P0 · Close the invoicing scope.** Add credit notes and decide whether standard B2B invoices are in scope. If #42 finds Phase 2 applies at launch, add implementation and acceptance for the applicable Fatoora flows before enabling live billing. #41 explicitly ships a stub.
- **P0 · Appointment fulfillment.** #31 and #32 cover requests, status and staff CRUD. Add customer confirmation, rescheduling and cancellation with timezone-safe notifications. If the bot offers real slots, add availability and concurrent-booking protection. Otherwise label the flow as a request until staff confirms.
- **P0 if legacy customers or live embeds exist · Cutover and rollback.** Decide whether v1 data must move. If so, add a dry run, ID mapping, reconciliation, and continuity for widget URLs, WhatsApp routing and billing history. #112 changes the default branch and #113 deletes assets. Neither proves customer continuity.

## 4. Duplicates and conflicts

| Both titles                                                                                                                                                                              | Fix                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| #25 **feat(i18n): add Arabic locale and RTL support to relluma foundation** / #47 **feat(ui): design-system foundation - wasil tokens, Arabic fonts, RTL direction, component baseline** | Put locale, direction and font wiring in #25. Leave tokens and component defaults in #47.                           |
| #45 **feat(agents): agent creation wizard, industry templates and onboarding checklist** / #53 **feat(web): URL-first agent creation with live preview**                                 | Ship one URL-first creation flow. Extract templates and the checklist as follow-ups.                                |
| #62 **feat(web): unanswered-questions queue for knowledge upkeep** / #78 **feat(analytics): resolution rate, sentiment, topics and unresolved-question queue**                           | Give #62 the queue and Q&A write path. Keep reporting in #78.                                                       |
| #65 **feat(web): landing page v2 - product-first, Arabic-first, real demo hero** / #86 **feat(web): replace template marketing home with Wasil landing (AR+EN)**                         | One landing owner and acceptance set. Limit #48 to demo cleanup outside that page and its shared layout.            |
| #40 **decision(billing): owner to obtain Moyasar live keys and confirm pricing in SAR** / #79 **decision(billing): approve pricing tiers and overage policy**                            | Give #79 pricing ownership. Split #40 into early merchant onboarding and a later live-payment check.                |
| #54 **feat(web): agent Deploy tab - embed snippet, platform guides, live-on-site status** / #77 **feat(widget): branding, white-label, positioning and install snippets**                | #54 owns install instructions and status. #77 owns appearance and entitlements. #36 links to the canonical snippet. |

## 5. Priority, dependencies and sizing

- **#17 Arabic-aware hybrid search / #73 Saudi dialect benchmark** — P0 for Arabic launch quality. Define the dataset and pass thresholds first. Split #17 into Arabic normalization/search and vector index tuning. Split provider selection in #111 from the later provider quality sign-off.
- **#28 inbox module with human takeover, resume-AI, assign and resolve / #29 AI pauses while a human handles the conversation** — Define transitions and race handling in #29, then expose them in #28. **#59 shared inbox UI port** depends on both. Split #59 into list/thread/reply, then saved views, shortcuts and assistive features.
- **#35 WhatsApp outbound send, delivery statuses and 24h-window templates** — Split send/outbox, status reconciliation, and templates/simulator. **#36 channels page and agent channels tab** is P0 if this is the customer onboarding path. Depend on the outbound contract as well as inbound.
- **#38 Moyasar payment provider** — Split checkout, payment event processing, and renewal/refund lifecycle. **#39 SAR plans, entitlements and trial** should depend on the pricing decision. **#41 ZATCA simplified tax invoice generation** should depend on #42 and the finalized payment event contract.
- **#56 knowledge sources sheet / #62 unanswered-questions queue** — Require the Q&A slice of #72 before offering a working Q&A tab or queue-to-knowledge action. Move the queue to M2 if #78 ships in M2. Separate CSV/XLSX from Q&A.
- **#94 legal collection with ar content / #96 verify and approve every privacy, compliance and pricing claim** — Publish only after #93 counsel sign-off and #105 company facts. Make #96 depend on actual launch evidence from the features and controls whose claims it approves.
- **#108 launch journey gate** — Add dependencies on CI, onboarding, widget deploy, native inbox/handoff and lead capture. Add independent launch gates for live WhatsApp, payment-to-invoice/refund, and appointment completion. **#109 staging environment and deploy pipeline** belongs in M1. **#114 go-live checklist** is P0 and should depend on all launch gates.
- **#112 make v2 the default branch and archive the old app / #113 retire relluma** — Gate cutover on release approval and a rollback drill. Keep source and project history available through the rollback window. Treat deletion as a later owner decision.

## 6. First 15 issues in the revised order

Numbers refer to the 1-based positions in `final.json`. Start owner decisions and account applications in parallel. Production sign-offs come later.

1. **#110** Choose hosting, region and domain.
2. **#111** Select production AI and embedding providers and provision staging credentials.
3. **#37** Start Meta business verification, number registration and review preparation.
4. **#40** Start Moyasar merchant verification and obtain sandbox credentials.
5. **#42** Confirm seller facts, invoice types and Phase 2 applicability.
6. **#79** Decide pricing, trial, VAT presentation and overage policy.
7. **#1** Establish the v2 baseline and validate the proposed upstream merge.
8. **#4** Remove mobile coupling from launch build and CI.
9. **#6** Stand up local pgvector, mail and object storage. Move cosmetic renaming to #2 so infrastructure can proceed independently.
10. **#7** Put lint, typecheck, tests and build in CI.
11. **#5** Enforce the selected production configuration at startup.
12. **#8** Make public chat history server-authoritative.
13. **#9** Add shared API and auth rate limits.
14. **#25** Land the Arabic locale, RTL and font foundation ahead of UI ports.
15. **#27** Land the data-preserving inbox, contact and channel schema ahead of handoff and WhatsApp.
