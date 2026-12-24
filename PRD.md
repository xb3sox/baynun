# Baynun — Product Requirements Document (PRD)

**Version:** 1.0.0-draft  
**Date:** 2026-11-05  
**Status:** Approved for Phase 0 Review  
**Product category:** AI customer agent for your website · وكيل ذكي لخدمة العملاء  
**Headline:** Your AI agent replies to customers. You see what needs you.  
**Positioning updated:** 2026-12-24 (#1055). The message and look are in [docs/BRAND.md](./docs/BRAND.md).

---

## 1. Executive Summary & Vision

Baynun gives a business an AI agent for its website. The agent answers from the information the business adds. It can save a mobile number, take an appointment request and follow steps the business wrote. The dashboard shows the team what needs a person.

**Who it is for:** owners of Saudi businesses with 1 to 20 people whose customers use their website. Online stores come first, then salons and other service businesses. Clinics wait for legal advice. Stores that depend on Salla or WhatsApp join when those work.

**At launch:** by invitation only. Appointment requests are part of every plan (#1032). Starter offers higher limits: 500 conversations a month and 5 members. It does not include Salla order status.

Unlike generic chatbots or brittle API wrappers, Baynun treats customer AI as a governed operational discipline. It bridges raw corporate knowledge (documents, web pages, Q&A) and business systems (APIs, customer support desks) with grounded AI execution, strict human-in-the-loop controls, live conversation supervision, and empirical evaluation metrics.

Baynun is built on the verified foundations of TurboStarter Core, natively leveraging its multi-tenant organization boundaries, authentication, authorization, multi-provider subscription billing, S3 storage, and accessible UI system.

---

## 2. Core Problem & Market Opportunity

Customer support and operations teams face critical challenges when adopting generative AI:

1. **Hallucination & Brand Risk:** Ungrounded models fabricate answers, leading to customer churn, reputational damage, and legal liability.
2. **Knowledge Drift & Stale Answers:** Static documentation changes constantly; updating chatbot rules is cumbersome and error-prone.
3. **Black Box Execution:** Teams lack visibility into why an agent gave an answer, which documents were cited, or when a customer became frustrated.
4. **Disjointed Escalation:** When an agent fails, the customer is dumped into an empty queue without context, forcing them to repeat themselves.
5. **Governance & Isolation Deficits:** Enterprise teams cannot adopt tools lacking strict multi-tenant data isolation, verifiable audit logs, and compliance-ready data handling.

Baynun solves these problems through governed grounding, automated citation validation, polite refusal protocols, bidirectional helpdesk escalation (Chatwoot), and continuous RAG evaluation loops.

---

## 3. Product Principles & Voice

### Brand Principles

1. **Clarity:** Every response, source link, and configuration setting must be self-evident.
2. **Control:** Humans define policies, review releases, approve critical actions, and set boundaries.
3. **Resolution:** The sole metric that matters is whether the customer's intent was safely and accurately resolved.
4. **Trust:** Zero silent hallucination. When knowledge is missing, the agent says so and logs the question; the customer can ask for a person.
5. **Learning:** Unresolved questions and negative feedback become actionable signals to improve knowledge.

### Voice & Terminology

- **Voice:** [docs/BRAND.md](./docs/BRAND.md#3-voice).
- **Product Terminology** (internal; user-facing words are in the [glossary](./docs/BRAND.md#6-glossary)):
  - _Workspace:_ Multi-tenant organization boundary (maps 1:1 to TurboStarter `organization`).
  - _Agent:_ Customer-facing AI persona configured with instructions, model, and guardrails.
  - _Knowledge:_ The collection of approved, retrievable information sources.
  - _Source:_ An individual file, URL crawl, text snippet, or structured Q&A pair.
  - _Action:_ A validated, controlled external operation (API call, webhook).
  - _Playground:_ Pre-publication sandbox for testing agent behavior and inspecting retrieved chunks.
  - _Release:_ A frozen, versioned snapshot of agent instructions and knowledge ready for publishing.
  - _Conversation:_ A live or historical visitor-agent interaction thread.
  - _Contact:_ An identified or anonymous customer profile.
  - _Escalation:_ Transfer of an active conversation to a human support agent.
  - _Insight:_ Empirical analytical finding derived from conversation patterns.

---

## 4. MVP Functional Scope

The MVP encompasses complete vertical capabilities across 6 functional pillars:

```mermaid
flowchart TD
    Build["1. Build (Knowledge & Agents)"] --> Test["2. Test (Playground & Evals)"]
    Test --> Deploy["3. Deploy (Widget & Hosted Chat)"]
    Deploy --> Operate["4. Operate (Conversations & Escalation)"]
    Operate --> Improve["5. Improve (Analytics & Unresolved)"]
    Improve --> Manage["6. Manage (Billing, Quotas & Audit)"]
```

### 4.1 Pillar 1: Workspace & Agent Lifecycle

- Create, configure, update, archive, and delete AI agents within a workspace.
- Versioning: Agent configurations (instructions, tone, temperature, model selection, citation rules) versioned with immutable releases.
- Guardrails: Strict refusal prompt templates when context does not contain the answer (_"I could not verify that from the available sources."_).
- Allowed domains configuration to restrict embed execution.

### 4.2 Pillar 2: Knowledge Ingestion & Retrieval

- **Supported Formats:** PDF (Phase 1), plain text, Markdown, structured Q&A pairs (Phase 2), and website URLs with single-domain crawling (Phase 2).
- **Ingestion Pipeline:** File signature validation, S3 storage under workspace prefixes, semantic chunking (500 tokens with overlap), embedding generation, and metadata indexing.
- **Hybrid Retrieval:** Dense vector similarity combined with keyword matching, reciprocal rank fusion (RRF), relevance threshold filtering, and token-budgeted prompt assembly.
- **Source Citations:** Inline citation anchors linked directly to verified source chunk metadata.

### 4.3 Pillar 3: Playground & Pre-Publication Testing

- Interactive testing sandbox in the agent dashboard.
- Real-time side-by-side inspection: inspect query tokens, retrieved chunks, similarity scores, prompt tokens, and completion latency.
- Grounding evaluation toggle: verify refusal behavior against unanswerable test prompts.

### 4.4 Pillar 4: Channels & Customer Experience

- **Embeddable Website Widget:** Lightweight, non-blocking asynchronous script snippet rendering in an isolated shadow DOM or sandboxed iframe.
- **Hosted Standalone Chat Page:** Clean, responsive public URL (`/chat/[agent_slug]`) for direct customer links.
- **Streaming UI:** Real-time token streaming with Markdown formatting, code highlighting, and interactive source citation drawers.
- **Lead Capture & Feedback:** In-chat contact collection forms and thumbs up/down message feedback with comment input.

### 4.5 Pillar 5: Human Support Escalation (Chatwoot)

- Bidirectional integration with Chatwoot Community Edition via REST API and inbound webhooks.
- Handoff starts when the customer asks for a person, when a flow the workspace built reaches a handoff step, or on negative sentiment if the workspace turns that setting on (off by default). A missing answer alone does not start it.
- Full conversation history transferred to Chatwoot inbox as private notes.
- Human support replies streamed seamlessly into the visitor's active widget session.

### 4.6 Pillar 6: Operational Analytics & Governance

- **Metrics Dashboard:** Total conversations, resolution rate, human escalation rate, average response latency, positive/negative feedback ratio.
- **Cost & Quota Tracking:** Real-time tracking of prompt/completion tokens and estimated USD model spend per agent and workspace.
- **Unresolved Inquiries Queue:** Dedicated dashboard triage view surfacing unanswered questions for one-click knowledge base addition.
- **Audit Logging:** Tamper-evident records for all privileged operations (agent release publication, member role changes, API key issuance, document deletions).

---

## 5. Explicit MVP Exclusions

> **Scope update (2026-12-08, owner decision):** voice and telephony, email, social channels (WhatsApp, Messenger, Instagram) and outbound campaigns are now in scope. Tracked in #21 (Channels & Inbox), #482 (Voice) and #483 (Outbound).

The following capabilities are deferred to post-MVP phases (Phase 2–4):

- Slack bot channel.
- Native mobile applications (Expo mobile app deferred; focus on web and responsive widget).
- Autonomous commerce transactions (automatic refunds, order placement without confirmation).
- Fine-tuning and custom model weight training.
- Enterprise SSO / SCIM provisioning (SAML/Okta).
- Regulated healthcare (HIPAA) production environments.

---

## 6. Success Metrics & Quality Targets

| Metric Category                | Target Value                                                | Verification Method                         |
| :----------------------------- | :---------------------------------------------------------- | :------------------------------------------ |
| **Grounding Precision**        | >= 95% of factual statements backed by cited chunks         | Automated RAG evaluation benchmark          |
| **Hallucination Rate**         | < 2% unsupported assertions                                 | Adversarial test suite                      |
| **Refusal Accuracy**           | 100% polite refusal on out-of-domain / ungrounded queries   | Synthetic test fixtures                     |
| **Widget Loader Size**         | < 20 KB gzipped                                             | Production bundle size check                |
| **Time to First Token (TTFT)** | < 800ms (p95), warm connection (aligned with QUALITY_GATES) | Synthetic benchmark test                    |
| **Accessibility Standard**     | WCAG 2.2 AA conformance                                     | Automated axe scan + keyboard audit         |
| **Tenant Isolation**           | 0 cross-workspace leakage incidents                         | Automated negative authorization test suite |
