# Competitor benchmark and feature parity (COMP)

> **Archived 2026-12-15 (#843).** Historical record of the 2026-11-29 pre-launch audit. Replaced by: open findings as GitHub issues, the security register [docs/audit/07-security-register.md](../../audit/07-security-register.md) and the decisions log [docs/DECISIONS.md](../../DECISIONS.md).

Research date: 2026-11-29. Public pages only (WebFetch/WebSearch). Prices are as shown on the page that day; "$" pages that did not name a currency are marked "$ (currency not stated, presumed USD)". Anything not on a fetched page is "unverified".

**Summary**

- Chatbase has no free plan (7-day trial only) and its pricing page does not mention Arabic, RTL, Salla or Zid at all. WhatsApp and Shopify are on every plan; Zapier, API, helpdesk inbox and handoff start at the ~$84-120 Basic tier. This is the opening.
- Local Saudi players split in two: enterprise Arabic NLP vendors (Unifonic, Arabot, Labiba, WideBot, Maqsam: demo-only pricing) and cheap WhatsApp-for-Salla/Zid apps (LetsBot SAR 56-263/mo, ChatMaxima from $19/mo, many Salla apps). Nobody in the middle offers self-serve, Chatbase-grade RAG with Arabic quality, SAR pricing and a real inbox.
- Update 2026-12-08: the port is done. Wasil now has RAG, crawler with scheduled re-sync, Q&A, HTTP actions, evals, native inbox, leads, appointments, Arabic/RTL, SAR plans, Moyasar, ZATCA, email and WhatsApp (production blocked by #68, #140). Open gaps: Salla/Zid (#99, #100), PDPL (#76), sentiment (#477), Zapier (#495); new gaps from Chatwoot, Chatbase and Nabrah are in #476-#483 and #494-#496.
- Biggest launch gaps vs table stakes: two-way WhatsApp, native inbox with handback, Salla/Zid apps, scheduled re-crawl, Q&A/CSV sources, widget branding, Zapier/API keys, analytics with unresolved queue, SAR plan metering.
- Recommended price band: Free SAR 0 / Starter SAR 149 / Growth SAR 449 / Business SAR 999 (matches wasil's existing plans.ts), with AI-message credits as the metered unit.

## 1. Global competitors

### COMP-G1 Chatbase (primary target)

- Positioning: "AI agents for customer support" style product; pricing page title is just "Pricing." https://www.chatbase.co/pricing (seen 2026-11-29). Landing: https://www.chatbase.co (pricing/landing pages fetched via summarizer; exact hero wording unverified).
- **Superseded (re-read 2026-12-13, #124):** chatbase.co/pricing now shows Hobby US$40, Basic US$150, Business US$500 a month billed monthly, or US$32, US$120, US$400 a month billed yearly (20% off); the promo below has ended. The public compare page uses only the 2026-12-13 reading (`packages/cms/src/collections/compare/index.ts`).
- Pricing (page shows "$", presumed USD, monthly rate billed yearly; promo 30% off for 12 months): Hobby $22 (list $28), 700 credits/mo, 1 agent, 2 seats; Basic $84 (list $105), 4,000 credits, unlimited seats; Business $280 (list $350), 15,000 credits; Enterprise custom. The comparison table on the same page shows different figures (Hobby $32, Basic $120, Business $400) - inconsistent, unexplained.
- Free plan: none. 7-day trial; test credits 200/500/1,000 per month by tier.
- Add-ons: auto-recharge $40 per 1,000 credits; remove branding $99/mo; extra agent $25/mo; extra storage $25 per 10 MB/mo. Storage is only 40 MB per agent (very small).
- Features: models (frontier models from Basic), actions + procedures, widgets, MCP, helpdesk inbox, API (Basic+); analytics advanced and source suggestions (Business); SSO, audit logs, HIPAA, white-label (Enterprise).
- Channels: WhatsApp and Shopify on all plans; Zapier Basic+ (same pricing page). Landing page (https://www.chatbase.co): chat, email, voice, WhatsApp, Slack; actions e.g. get invoices/slots/products; analytics (topics, sentiment, resolution); handoff passes full conversation; "95+ languages".
- Arabic/RTL: not mentioned on pricing page; landing says "95+ languages" only. Quality unverified.
- Salla/Zid: not mentioned.

### COMP-G2 Intercom Fin

- Landing: "Intercom helpdesk plans with Fin AI Agent built in". https://www.intercom.com/pricing
- Fin: $0.99 per outcome (resolution), not charged if Fin cannot answer or customer asks for human. Seats: Essential $19, Advanced $85, Expert $132 per seat/mo (annual; "$" presumed USD). 14-day trial, no card.
- Channels: chat, email, voice, WhatsApp, Slack (https://www.chatbase.co is not the source; Intercom's own page not fully listing - channel list unverified). Arabic quality unverified.

### COMP-G3 Botpress

- https://botpress.com/pricing (USD, annual). Free $0: 100 conversations/mo, 3 seats, 3 AI agents, 100 MB vector storage, no overage. Plus $150/mo: 250 convos, extra $0.65 each, $25 AI spend included, whitelabel webchat. Team $750/mo: 1,500 convos, $0.50 extra, RBAC, routing. Enterprise custom (voice, SLA).
- Channels: webchat, WhatsApp, Slack, voice (Enterprise). Metering unit = conversation (each includes $0.10 AI). Arabic unverified.

### COMP-G4 Tidio / Lyro

- https://www.tidio.com/pricing/ ("$", currency not stated). Free: 50 human conversations/mo + 50 Lyro AI conversations one-time. Starter $33/mo (annual), Growth from $63/mo, Plus from $300/mo, Premium custom (guaranteed 50% Lyro resolution by agreement).
- Channels: live chat, email, Messenger, Instagram, WhatsApp; voice add-on $16/mo. Languages list unverified.

### COMP-G5 Crisp

- https://crisp.chat/en/pricing/ ("$"). Free: 2 seats, 100 profiles, no AI credits. Mini $45, Essentials $95, Plus $295/mo; AI credits $5/$25/$75; extra seats $10. WhatsApp, Instagram, SMS, Line, Viber from Essentials (per page text).

### COMP-G6 SiteGPT

- https://sitegpt.ai/pricing (USD). Starter $39/mo yearly ($59 monthly): 1 bot, 4,000 msgs (mini model); Growth $79 ($129): 10,000; Scale $259 ($429): 40,000 + Zendesk, webhooks, insights. No free plan; 7-day trial with card. WhatsApp add-on $39/mo per number; remove branding $39/mo; AI email add-on $39.

### COMP-G7 DocsBot

- https://docsbot.ai/pricing (USD). Free: 100 credits, 1 bot, 50 pages, no card. Personal $49, Standard $149, Business $499/mo (5k/15k/60k credits). Actions per bot 3/8/12; Zapier, Slack, lead forms from Personal; PII redaction Business.

### COMP-G8 CustomGPT

- https://customgpt.ai/pricing/ (USD). Standard $99/mo ($89 yearly): 10 agents, 1,000 queries, 3 seats; Premium $499 ($449): 5,000 queries, auto-sync websites, white-label. 7-day trial with card. Extra 2,500 queries $375/mo (expensive metering).

### COMP-G9 Voiceflow

- https://www.voiceflow.com/pricing: no prices shown; Agencies (multi-client, white-label, usage-based, free trial no card) and Businesses (demo). Voice + chat. Pricing otherwise unverified.

### COMP-G10 Zendesk AI agents

- https://www.zendesk.com/service/ai/ai-agents/: priced by automated resolution, allowance per Suite/Support plan; per-resolution price not shown (unverified). Messaging, email, voice, web, social. 10 languages listed in the site selector; Arabic not among them (page evidence).

## 2. Local MENA / Saudi players (all verified to exist by a fetched page unless stated)

| Player                                                                                                                                                                                                      | Type                                   | What the page says                                                                                                                                                                                                                                                     | Price (page)                                                                                                     | Arabic / dialect                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Unifonic https://www.unifonic.com                                                                                                                                                                           | Enterprise CX/CPaaS                    | "AI-native platform for end-to-end customer experiences"; chatbot, flow studio, campaigns, agent console; WhatsApp, SMS, voice, Messenger, IG, web chat                                                                                                                | none (demo)                                                                                                      | "Arabic-first", claims 95%+ dialect recognition (vendor claim)                             |
| Arabot https://www.arabot.io/en/                                                                                                                                                                            | Enterprise Arabic AI                   | "Arabic-first AI products that connect customer journeys to back-office operations"; agents, live handover, approvals, on-prem; WhatsApp, web; since 2016                                                                                                              | none (contact)                                                                                                   | Arabic-first; dialects not stated                                                          |
| Labiba https://www.labiba.ai                                                                                                                                                                                | Enterprise chatbot                     | Chatbots, livechat, omnichannel, Customer 360, knowledge bank; clients in Jordan, KSA, UAE                                                                                                                                                                             | none (demo)                                                                                                      | Arabic site; dialects not stated                                                           |
| WideBot https://wideBot.ai                                                                                                                                                                                  | Enterprise Arabic AI-as-a-service      | "MENA leading Arabic-first AI-as-a-Service platform for governments and enterprises"; AQL Arabic LLM, WhatsApp Business API, omnichannel inbox, 50+ integrations; channels WhatsApp/Messenger/IG/live chat/SMS/email                                                   | none (meeting)                                                                                                   | Arabic-first; dialects not on page (an Entrepreneur ME headline says it picks up dialects) |
| Maqsam https://maqsam.com                                                                                                                                                                                   | Saudi contact center + AI agent        | Contact center software + Arabic AI Agent, handoff, calls/chat; CRM/helpdesk integrations (Zendesk, Intercom, Zoho)                                                                                                                                                    | free 7-day trial; no figures                                                                                     | handles Arabic dialects (vendor claim); phone-first                                        |
| Respond.io https://respond.io/pricing                                                                                                                                                                       | Global, strong MENA WhatsApp use       | USD: Starter $79/mo yearly ($99 monthly) 5 users; Growth $159 ($199) 10 users, AI Agents; Advanced $279 ($349); billed per monthly active contact, overage $12-15/100 MAC; AI credits 5k/10k/20k, $15 per extra 1,000; 7-day trial no card; WhatsApp fees pass-through | as listed                                                                                                        | Arabic support on page unverified                                                          |
| LetsBot https://letsbot.net/en/zid.html                                                                                                                                                                     | Saudi WhatsApp app for Zid + Salla     | Official Zid partner; order notifications, cart recovery, AI bot for product/order/shipping questions; live chat; bulk                                                                                                                                                 | SAR incl. VAT/mo: Zid 56.35, Zid Plus 136.85, Team 148.35, Business 263.35; add-ons 93-262; 14-day trial no card | Arabic/EN/ES/PT UI; replies in customer language; dialects unverified                      |
| ChatMaxima https://chatmaxima.com/integrations/zid-whatsapp-integration/                                                                                                                                    | WhatsApp for Zid stores                | Cart recovery, COD confirmation, order tracking, AI shopping assistant, handoff, shared inbox, bot builder                                                                                                                                                             | from $19/mo (USD), 7-day trial no card; Meta fees extra                                                          | Arabic UI, templates and AI replies                                                        |
| Salla app store WhatsApp bots (Wasl, Trigz, Whats Store, Javna, Invobot, Rasi, Nerachat, Social Bot, Abqari, 4jawaly) https://help.salla.sa/en/subcategory/messaging-%26-chat-apps/v555mk3b5xr08urdb682b8j2 | Salla-store apps                       | AI answers from store catalog/files over WhatsApp; Trigz "replies automatically in Arabic" (https://help.salla.sa/en/article/trigz-ai-whatsapp-assistant/hgfdsoiobrklmoahyv2sr6g7); Trigz requires a booking session with their team to connect                        | SAR prices not on help pages (per-app, unverified)                                                               | mostly Arabic; handoff unclear                                                             |
| Mottasl                                                                                                                                                                                                     | WhatsApp Business API provider for KSA | Only a search snippet says it exists; its own site did not resolve (mottasl.ai)                                                                                                                                                                                        | contact sales                                                                                                    | unverified; excluded from matrix                                                           |

Dropped / not confirmed: Widebot.net (domain not resolving; wideBot.ai used instead), Mottasl (site unreachable), Nataq AI, BotSense (single press-style mentions only, not fetched).

Zid's own WhatsApp (https://zid.sa/en/solutions/zid-whatsapp/) is notification/campaign focused, built on 360dialog (search snippet); no first-party AI chatbot found. Salla ships its own "WhatsApp Bot AI" app (help article above).

Meta WhatsApp Saudi rates (third-party guides, conflicting; verify at Meta): utility/authentication about SAR 0.04, marketing about SAR 0.19-0.22 per message (https://chatmaxima.com/whatsapp-api-pricing/saudi-arabia/ via search).

## 3. Feature-parity matrix

Y = confirmed on a fetched page; P = partial/plan-gated; N = not on page; ? = unverified. Wasil column refreshed 2026-12-08 from the code and open issues; rival columns are unchanged from 2026-11-29.

| Feature                           | Chatbase               | Intercom Fin | Botpress | Tidio   | Respond.io | LetsBot           | WideBot/Unifonic | **Wasil (2026-12-08)**               |
| --------------------------------- | ---------------------- | ------------ | -------- | ------- | ---------- | ----------------- | ---------------- | ------------------------------------ |
| Train on files/URL/text           | Y                      | Y            | Y        | Y       | ?          | P                 | Y                | Y (parser, crawler)                  |
| Q&A pairs / CSV                   | ?                      | ?            | Y tables | ?       | N          | N                 | ?                | Y (Q&A tab, CSV parser)              |
| Scheduled website re-sync         | Y (src suggestions)    | ?            | ?        | ?       | N          | N                 | ?                | Y (#406)                             |
| Model choice                      | Y                      | ?            | Y        | N       | ?          | N                 | Own LLM          | P (model picker #416)                |
| Actions / tools                   | Y                      | Y            | Y        | ?       | Y (HTTP)   | order status only | Y                | Y (HTTP actions, approval gate #440) |
| WhatsApp two-way                  | Y                      | Y            | Y        | Y       | Y          | Y                 | Y                | P (built; prod blocked by #68, #140) |
| Web widget                        | Y                      | Y            | Y        | Y       | Y (widget) | N                 | Y                | Y                                    |
| Human handoff + inbox             | P (Basic+)             | Y            | P        | Y       | Y          | Y live chat       | Y                | Y (native inbox #55, Chatwoot)       |
| Leads / appointments              | ?                      | ?            | ?        | Y flows | Y          | N                 | Y                | Y                                    |
| Analytics (resolution, sentiment) | Y Business             | Y            | Y Team   | Y       | Y          | N                 | Y                | P (resolution Y; sentiment #477)     |
| Unresolved-question queue         | P (source suggestions) | Y            | ?        | ?       | ?          | N                 | ?                | Y (overview)                         |
| Evaluations / regression          | N                      | P            | P        | N       | N          | N                 | N                | Y (Ragas, Arabic golden sets)        |
| Salla / Zid apps                  | N                      | N            | N        | N       | N          | Y                 | ?                | P (Salla #99; Zid #100)              |
| Shopify                           | Y                      | Y            | ?        | Y       | Y          | N                 | ?                | Y (#109)                             |
| Zapier / API                      | Y Basic+               | Y            | Y        | Y       | Y Growth+  | N                 | API              | P (API keys, webhooks; Zapier #495)  |
| Widget white-label                | $99 add-on             | Y            | Plus+    | ?       | ?          | n/a               | ?                | Y (remove branding)                  |
| Arabic UI + RTL                   | N shown                | ?            | ?        | ?       | ?          | Y                 | Y                | Y                                    |
| Arabic dialect handling           | N shown                | ?            | ?        | ?       | ?          | ?                 | Y claim          | P (dialect tone #101)                |
| SAR pricing                       | N                      | N            | N        | N       | N          | Y                 | quote            | Y (#350)                             |
| Moyasar/Mada, ZATCA, PDPL         | N                      | N            | N        | N       | N          | via Zid           | ?                | P (Moyasar, ZATCA Y; PDPL #76)       |
| Free plan                         | N                      | trial        | Y        | Y       | trial      | trial             | N                | Y                                    |
| Audit log                         | Ent                    | ?            | ?        | ?       | ?          | N                 | ?                | Y                                    |
| Retention / PII purge             | HIPAA Ent              | ?            | ?        | ?       | ?          | N                 | ?                | P (#76)                              |

## 4. Table stakes vs differentiators

Table stakes (every serious rival has them; M2 Parity):

1. Train from files, URLs (with re-crawl), text, Q&A, CSV. 2. Citations + refusal. 3. Actions/HTTP tools with no-code builder. 4. WhatsApp two-way. 5. Website widget with branding + install snippets. 6. Inbox + handoff with handback. 7. Analytics incl. resolution and unresolved queue. 8. Zapier/webhooks/API keys. 9. Model choice. 10. Lead capture. 11. Quota enforcement + metered billing. 12. Free tier or trial.

Differentiators wasil can own (nobody covers more than one):

- Arabic dialect quality (Najdi/Hijazi/Gulf) with a published benchmark - only enterprise vendors claim it, with no proof.
- WhatsApp-first self-serve with a real inbox and Meta fee transparency in SAR.
- Salla + Zid native apps with RAG over catalog and order lookup (today: thin bots).
- SAR pricing, Mada/Moyasar, ZATCA e-invoices, PDPL pack (nobody global has it).
- Simplicity: live in 5 minutes; Chatbase 40 MB-per-agent storage limit and credit confusion is the contrast.
- Evaluations/regression runner exposed to customers (rare).

## 5. Pricing recommendation (SAR fixed peg 3.75 SAR/USD)

Basis: Chatbase Basic $84-120 for 4,000 credits; Business $280-400 for 15,000; Botpress $150 for 250 conversations; DocsBot $49 for 5k credits; SiteGPT $39-59 for 4,000; Respond $79-159 plus MAC; LetsBot SAR 56-263 (WhatsApp notifications only).

| Tier       | SAR/mo | approx USD/mo | AI messages | Agents | Sources/storage    | Seats     | Notes                                                      |
| ---------- | ------ | ------------- | ----------- | ------ | ------------------ | --------- | ---------------------------------------------------------- |
| Free       | 0      | 0             | 100         | 1      | 5 sources, 20 MB   | 1         | web widget only, branded, no card                          |
| Starter    | 149    | ~40           | 1,500       | 2      | 25 sources, 200 MB | 3         | widget + WhatsApp (1 number), inbox, leads                 |
| Growth     | 449    | ~120          | 6,000       | 5      | 100 sources, 1 GB  | 8         | actions, Salla/Zid, Zapier/API, analytics, remove branding |
| Business   | 999    | ~266          | 20,000      | 15     | 500 sources, 5 GB  | unlimited | evals, audit log, roles, priority                          |
| Enterprise | quote  | quote         | custom      | custom | custom             | custom    | SLA, SSO, DPA, on-prem option                              |

- Annual: 2 months free (DocsBot, LetsBot pattern). Trial: 14-day Growth trial on signup, no card.
- Meter: AI messages (one per AI reply; reasoning/large models count 2-5x). Humans and inbox traffic are not metered; seats not charged above tier cap. WhatsApp: pass Meta conversation fees through at cost in SAR (Respond/SiteGPT model), shown in-app.
- Overage: opt-in auto top-up, SAR 60 per 1,000 messages (Chatbase $40 per 1,000 = SAR 150; Respond $15 per 1,000 credits). Hard cap with graceful widget notice when off.
- Show USD on the global page; charge in SAR through Moyasar, USD via Stripe (existing relluma billing providers; payment provider config unverified).
- Prices are proposals; need owner decision and unit-cost check (token costs per tier unverified).

## 6. Positioning

- Sentence: "Wasil is the Arabic-first AI agent that answers your customers on WhatsApp and your website in their own dialect, hands hard cases to your team, and bills in riyals."
- Proof points: (1) Dialect benchmark published (Najdi/Hijazi/Gulf/MSA) vs Chatbase on same questions. (2) Live on WhatsApp + Salla/Zid in under 10 minutes with order lookups. (3) SAR invoices with ZATCA, Mada checkout, PDPL controls with data stored per policy.
- First 100 customers: Saudi small/mid online stores on Salla/Zid (they already pay SAR 56-263 for WhatsApp bots, answer repetitive questions overnight) plus Saudi clinics/salons/real-estate agencies needing bookings. Why switch: current Salla bots are notification tools with weak Q&A and no handoff/eval; Chatbase has no Arabic story, no SAR, no ZATCA; enterprise vendors need demos and contracts.

## Findings

- COMP-01 P0: No WhatsApp two-way, native inbox/handback in relluma; both are launch scope. Evidence: relluma modules list (no whatsapp, inbox); old `wasil/src/lib/server/whatsapp-thread.ts`, `components/app/inbox`. Fix: port.
- COMP-02 P0: No Arabic/RTL or dialect-quality measurement; the main differentiator is unproven. Fix: Arabic retrieval + dialect eval set.
- COMP-03 P0: No SAR plans/metering tied to Moyasar in relluma (billing/entitlements.ts is message/agent/storage counts only). Fix: port plans.ts.
- COMP-04 P1: Missing Salla/Zid integration (rivals LetsBot, Salla apps sell this).
- COMP-05 P1: Knowledge parity: Q&A, CSV, scheduled re-crawl (gap analysis section 2).
- COMP-06 P1: Widget branding/white-label, starter prompts, business hours (gap analysis sections 4-5).
- COMP-07 P1: Zapier/API keys/webhooks absent; Chatbase gates at Basic.
- COMP-08 P1: Analytics lacks resolution rate, sentiment, unresolved queue (gap analysis section 7).
- COMP-09 P1: No free plan/trial design; Chatbase has none, Botpress/Tidio/DocsBot/Crisp do - free tier is a growth lever.
- COMP-10 P1: ZATCA/PDPL packs not in relluma (retention cron flagged in gap analysis section 8). Port `wasil/src/lib/server/zatca.ts`, `retention.ts`.
- COMP-11 P2: Instagram/Messenger (#107); email shipped. Voice (#482) and campaigns (#483) moved into scope on 2026-12-08; mobile apps stay out of scope.

## Not verified

Intercom/Chatbase hero text and channel lists came through a summarizer; Arabic quality of every global rival; Salla/Zid app prices; Mottasl; Chatbase Arabic reply quality (needs hands-on test, no sign-up allowed).
