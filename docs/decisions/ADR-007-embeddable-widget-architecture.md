# ADR-007: Embeddable Website Widget Architecture

## Status

Accepted (Subject to Phase 0 Human Review)

## Context & Purpose

Baynun agents must be deployable to customer websites via an embeddable script snippet (e.g. `<script src="https://cdn.baynun.ai/widget.js" data-agent-id="..."></script>`). The widget must load asynchronously without impacting host-page performance or Core Web Vitals, maintain complete CSS isolation, support both anonymous and securely identified visitors, stream answers smoothly, and defend against clickjacking, XSS, and domain spoofing.

## Current Repository Capability

TurboStarter Core includes `apps/web`, which renders the dashboard and marketing pages. It does not provide an embeddable third-party client script or standalone widget embed.

## Options Considered

1. **Option A: Pure DOM Injection (Global CSS & React bundle on host page).**
   - _Pros:_ Simpler host communication.
   - _Cons:_ Severe style leakage (host page styles bleed into widget, or widget styles break host page); high risk of DOM-based XSS; version conflicts with host-page libraries.
2. **Option B: Full iFrame Embed (`iframe` pointing to hosted chat page).**
   - _Pros:_ Total style and script isolation; maximum security boundary.
   - _Cons:_ Rigid bubble sizing; difficult to trigger animated modal popovers or custom tooltips smoothly; slower initial cold boot.
3. **Option C: Hybrid Lightweight Loader + Shadow DOM or Sandboxed iFrame (Recommended).**
   - **Loader Script (`widget.js`):** Tiny (<15KB gzipped), asynchronous, non-blocking vanilla TypeScript loader script.
   - **Render Container:** Injects a contained launcher bubble and an isolated iframe or Shadow DOM container for the interactive chat interface.
   - **Build Target:** Built using Vite or lightweight bundler under `apps/web/public/embed` or a dedicated package `@workspace/widget`.
   - **Host Communication:** Strictly typed `postMessage` protocol with origin verification.

## Security & Domain Protection

1. **Domain Allowlisting:**
   - Every agent release configures `allowed_domains` (e.g., `["*.clientdomain.com", "localhost"]`).
   - The widget API (`/api/widget/session`) validates the `Origin` and `Referer` headers against the agent's allowlist.
   - Requests from unverified domains are rejected with HTTP 403.
2. **Visitor Identity Verification (HMAC):**
   - **Anonymous Visitors:** Assigned an ephemeral, signed visitor cookie (`visitor_id`).
   - **Identified Visitors:** Host server signs visitor attributes (email, user ID) using the workspace agent secret: `HMAC_SHA256(userId + email, agentSecret)`.
   - Prevents malicious actors from impersonating other users to inspect conversation histories.
3. **No Secret Exposure:**
   - Client widget only receives a public `agent_id` or public `publishable_key`.
   - Model API keys, internal organization IDs, system prompts, and source chunks are never sent to the browser.

## Performance & Accessibility Budget

- Total initial loader size: < 20 KB.
- Zero layout shift (CLS: 0) on the host page.
- Full keyboard focus trapping when chat window is opened.
- Target WCAG 2.2 AA for contrast, screen-reader announcements, and mobile touch targets.

## Evaluation

- **Compatibility:** Excellent. Can be served directly from Next.js public assets or CDN.
- **Maintenance Status:** Vanilla TypeScript + lightweight React runtime.
- **License:** MIT.
- **Replacement Path:** Public API protocol remains constant, allowing internal widget framework rewrites without breaking embed scripts.

## Decision & Recommendation

Adopt **Option C**: Implement a lightweight asynchronous loader script with Shadow DOM/sandboxed iframe, domain allowlist enforcement, and HMAC identity verification.

## Required Approval

Human review required prior to Phase 1 implementation.
