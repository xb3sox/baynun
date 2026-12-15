# Wasil production audit — 2026-11-29

> **Archived 2026-12-15 (#843).** Historical record of the 2026-11-29 pre-launch audit. Replaced by: open findings as GitHub issues, the security register [docs/audit/07-security-register.md](../audit/07-security-register.md) and the decisions log [docs/DECISIONS.md](../DECISIONS.md).

Scope: old wasil app (`main`) and the new base (this branch, from relluma on TurboStarter Core).
Method: five read-only audits by separate agents, then an independent review by Codex.
Nothing was run in a browser and no builds or tests were executed for this audit; findings come from reading code.

## Verdict

- The new base is sound on tenant isolation and has real RAG, a worker, a widget and evals.
- It is not production-ready: 3 blockers in the base, and the launch scope (Arabic, inbox, WhatsApp, Saudi payments, leads) is not in it yet.
- Old wasil holds the product: Arabic copy, design tokens, inbox, leads, appointments, Moyasar adapter, ZATCA encoder. It gets ported, not kept.

## Top findings

| ID              | Sev | Finding                                                                                       | Checked by Codex                                                                    |
| --------------- | --- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| BASE-01         | P0  | Production boots without an AI key and silently serves fake embeddings and canned answers     | confirmed                                                                           |
| BASE-02         | P0  | Public chat accepts client-supplied history (up to 49 forged turns, ~100k tokens per request) | confirmed                                                                           |
| BASE-03         | P0  | Rate limits live in process memory: per instance, reset on deploy                             | confirmed                                                                           |
| UX-01 / PORT-03 | P0  | No Arabic, no RTL, Latin-only fonts, ~110 physical-direction classes                          | confirmed                                                                           |
| UX-02           | P0  | TurboStarter sales dialog and demo content reach customers                                    | confirmed                                                                           |
| UX-03           | P0  | Template orange theme; primary button contrast 3.51:1 (AA needs 4.5:1)                        | confirmed                                                                           |
| UX-04           | P0  | No embed snippet in the UI; Arabic agent names produce an empty slug                          | confirmed (knowledge UI is PDF-only, but the API already supports text and website) |
| PORT-01         | P0  | No built-in staff inbox; handoff only through one global Chatwoot account                     | confirmed                                                                           |
| PORT-02         | P0  | Old wasil WhatsApp is inbound-only; the send leg must be built                                | confirmed                                                                           |
| PORT-04         | P0  | No Moyasar provider in the billing package                                                    | confirmed                                                                           |
| PORT-05         | P0  | ZATCA is a QR encoder plus stubs; no invoice entity or numbering                              | confirmed                                                                           |
| MKT-01          | P0  | Arabic has no own URL, no hreflang; one canonical for both languages                          | confirmed                                                                           |
| MKT-03          | P0  | Privacy and terms are one draft paragraph; no refund, DPA, sub-processor or security page     | not re-checked                                                                      |

Also important (P1): anonymous sign-in always on server-side, no CSP or security headers, type errors ignored in the build, full-text search hard-coded to English, aborted streams never billed, crawl and PDF parsing inside API requests, worker can loop under memory pressure.

## Sections

1. [Base code, architecture, security](audit/01-base-code.md)
2. [Feature port map: wasil → new base](audit/02-port-map.md)
3. [UX, UI, design, accessibility, speed](audit/03-ux-design.md)
4. [Competitors, parity, pricing](audit/04-competitors.md)
5. [Copy, marketing, SEO, trust](audit/05-copy-marketing.md)
6. [Codex review of this audit and the issue plan](audit/06-codex-review.md)
7. [Security findings register, pre-staging (G12)](../audit/07-security-register.md)

## From findings to work

Every finding maps to a GitHub issue on the [Wasil board](https://github.com/users/xb3sox/projects/16): 9 epics, 120 issues.
Codex's review was applied before the issues were created: six missing launch issues added, dependencies fixed, overlapping issues given scope notes. Large issues were not split; they carry a note to ship as stacked PRs.

## Not verified

- No live UI check (Arabic/English, light/dark, mobile), no measured Core Web Vitals, no screen-reader run.
- Competitor facts come from public pages on 2026-11-29; Arabic quality of rivals was not tested.
- Pricing numbers are proposals; unit costs are unchecked.
- Library recommendations in the design section are marked unverified where they were not checked against docs.
