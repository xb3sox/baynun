# Baynun — Essential User Journeys & Interaction Specifications

> **Archived 2026-12-22 (#976).** Phase 0/1 planning of user journeys. Replaced by [PRD.md](../../PRD.md), [DESIGN.md](../DESIGN.md) and the GitHub Project board (priority and status).

Purpose: core user journeys as sequence diagrams. Last reviewed: 2026-12-15.

**Version:** 1.0.0-draft  
**Date:** 2026-11-05  
**Status:** Approved for Phase 0 Review

---

## 1. Primary User Personas & Roles

1. **Workspace Administrator (Sarah):** Oversees team access, subscription tier, billing limits, and security policies.
2. **Knowledge Manager (Marcus):** Uploads company documentation, monitors ingestion health, fixes out-of-date sources.
3. **Agent Builder / Operator (Elena):** Configures agent instructions, tunes retrieval thresholds, tests in playground, publishes releases.
4. **Website Visitor / Customer (Alex):** Engages with the widget on customer site seeking immediate answers or escalation.
5. **Human Support Agent (Tariq):** Receives escalated conversations in Chatwoot with full conversation context.

---

## 2. Essential Journey Maps

### Journey 1: Agent Setup & Knowledge Grounding (Elena & Marcus)

```mermaid
sequenceDiagram
    autonumber
    actor Elena as Agent Builder
    actor Marcus as Knowledge Manager
    participant App as Baynun Dashboard
    participant Backend as Ingestion Engine

    Elena->>App: Creates new Agent ("Support Guide")
    Elena->>App: Configures system instructions & refusal tone
    Marcus->>App: Uploads "Refund-Policy-2026.pdf"
    App->>Backend: Triggers parsing, chunking, and vector indexing
    Backend-->>App: Source status: "Ready" (42 chunks indexed)
    Elena->>App: Navigates to Playground
    Elena->>App: Asks test question: "Can I get a refund after 45 days?"
    App-->>Elena: Answers correctly with citation [1] to Section 3.2
    Elena->>App: Asks unanswerable test question: "What is your CEO's shoe size?"
    App-->>Elena: Refuses cleanly: "I could not verify that from the available sources."
    Elena->>App: Clicks "Publish Release v1.0"
    App-->>Elena: Release v1.0 is live and locked
```

### Journey 2: Customer Website Interaction & Grounded Resolution (Alex)

```mermaid
sequenceDiagram
    autonumber
    actor Alex as Website Visitor
    participant Host as Customer Website
    participant Widget as Baynun Widget
    participant API as Baynun Public Chat API

    Alex->>Host: Browses website
    Host->>Widget: Loads widget.js asynchronously
    Widget-->>Alex: Displays discreet launcher bubble
    Alex->>Widget: Clicks launcher and types: "How do I update my billing email?"
    Widget->>API: Streams message
    API-->>Widget: Streams response with inline citation [1]
    Alex->>Widget: Clicks citation [1]
    Widget-->>Alex: Opens citation drawer showing exact policy excerpt
    Alex->>Widget: Clicks Thumbs-Up icon
    Widget->>API: Records positive feedback score
```

### Journey 3: Complex Inquiry & Human Escalation (Alex & Tariq)

```mermaid
sequenceDiagram
    autonumber
    actor Alex as Website Visitor
    participant Widget as Baynun Widget
    participant API as Baynun API
    participant Chatwoot as Chatwoot Helpdesk
    actor Tariq as Human Support Agent

    Alex->>Widget: "Your service charged me twice. I need to speak to someone right now."
    Widget->>API: Evaluates intent: Frustration + Escalation requested
    API->>Chatwoot: Creates contact & conversation with recent chat history
    API-->>Widget: "I am connecting you with a support specialist right now."
    Chatwoot-->>Tariq: Notification of new escalated conversation
    Tariq->>Chatwoot: Reads AI chat history in private notes
    Tariq->>Chatwoot: Types reply: "Hi Alex, I see the duplicate charge and am issuing a credit now."
    Chatwoot->>API: Outbound message webhook
    API->>Widget: Streams Tariq's response to Alex in real-time
    Alex->>Widget: "Thank you so much!"
```

### Journey 4: Continuous Improvement & Unresolved Inquiry Triage (Elena)

```mermaid
sequenceDiagram
    autonumber
    actor Elena as Operator
    participant App as Baynun Dashboard

    Elena->>App: Opens "Improve -> Unresolved Inquiries"
    App-->>Elena: Surfaces 14 customer queries where agent answered with refusal
    Elena->>App: Inspects top recurring question: "Do you offer SOC 2 Type II reports?"
    Elena->>App: Clicks "Add to Knowledge Base"
    Elena->>App: Enters verified Q&A pair with compliance statement
    App->>App: Indexes Q&A source instantly
    Elena->>App: Retests question in Playground
    App-->>Elena: Successfully answers using newly grounded Q&A
    Elena->>App: Publishes Release v1.1
```
