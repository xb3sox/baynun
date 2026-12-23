# Baynun — UX/UI Specification & Screen Inventory

> **Archived 2026-12-22 (#976).** Phase 0/1 planning of screens and UX rules. Replaced by [PRD.md](../../PRD.md), [DESIGN.md](../DESIGN.md) and the GitHub Project board (priority and status).

Purpose: screen inventory and UX rules. Last reviewed: 2026-12-15.

**Status:** Approved for Phase 1 (2026-11-17)  
**Route Root:** `apps/web/src/app/[locale]/dashboard/[organization]/`

## 1. Information Architecture

```
dashboard/[organization]/
├── agents/                     # Agent list, create, status (draft/active/paused/archived)
│   └── [agentId]/
│       ├── page.tsx            # Overview & quick actions
│       ├── knowledge/          # Sources list, upload, status (pending/indexing/ready/failed)
│       ├── playground/         # Pre-publication chat + chunk/score inspector
│       ├── publish/            # Release history, publish vN, embed snippet, allowed domains
│       ├── conversations/      # Live & historical threads, escalation status
│       └── unresolved/         # Refusal triage queue + one-click Q&A
├── analytics/                  # Resolution rate, latency, token spend
├── members/                    # Existing TurboStarter org members
└── settings/                   # Existing TurboStarter org settings + billing
```

## 2. Core Flows & Required States

Every screen must implement four explicit states:

1. **Empty:** Clear explanation + primary CTA (e.g., "Upload your first PDF" in Knowledge; "Create your first agent" in Agents).
2. **Loading:** Skeleton matching layout; streaming token indicator in Playground/Widget.
3. **Error:** Actionable message + retry (e.g., ingestion failure reason on `data_source`; 429 rate-limit notice in Widget).
4. **Quota-Hit:** Graceful notice when workspace monthly message/storage cap is reached.

## 3. Embeddable Widget (`widget.js`)

- **Container:** Isolated Shadow DOM or sandboxed iframe; zero host CSS leakage.
- **Responsive:** Floating panel (380×560px) on desktop (`>= 640px`); full-screen sheet on mobile (`< 640px`).
- **Accessibility:** Keyboard-reachable launcher, focus trap when open, `aria-live="polite"` for streamed tokens, WCAG 2.2 AA contrast.
- **Citations:** Inline `[1]` anchors open a collapsible excerpt drawer showing source name, page number, and quoted text.
