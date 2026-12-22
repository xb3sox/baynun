# ADR-017: Demo bots live in one shared demo workspace

## Status

Proposed (2026-12-10), issue #580. The number may change at merge if another ADR takes it.

## Context

A visitor (or our sales team) pastes a store URL and gets a working Arabic demo agent without signing up; "Claim this agent" later moves it into the claimer's workspace. Agents, knowledge sources, chunks and chats are all workspace-scoped (`workspace_id NOT NULL`), and plan limits, the monthly spend cap and rate limits are per workspace.

## Decision

- Unclaimed demo agents live in one system workspace (`organization.id = 'baynun_demo'`, slug `baynun-demo-bots`, no members), reserved by migration 0092 (renamed by 0114, #945) (its slug cannot be taken by a signup) and re-created on first use if missing. The existing ingestion queue, worker crawl, retrieval, public widget chat and hosted chat page serve it unchanged.
- The demo workspace gets fixed limits instead of a plan (`DEMO_WORKSPACE_ENTITLEMENTS`): 3,000 messages and a $30 AI spend cap a month across all demos (the cost ceiling of anonymous use), 10 crawled pages, no tools or web lookups.
- Each demo is a `demo_bot` row: share-link token (chat only), the hash of a separate claim secret, an optional invited email (sales), agent, store URL, 14-day expiry and funnel times (created, first chat, claimed). The row outlives the agent, so the funnel (#352) keeps counting.
- Abuse limits: the public form is limited per client IP (an IPv6 client per /64), per registrable store domain (demos created in the last day) and in total; demo chat turns per bot, per client IP and in total; the URL passes the crawler's SSRF guard before anything is stored.
- Claim moves the agent row and its sources, chunks and jobs to the target workspace (owner or admin only, its agent quota applies) in one transaction, only once no reading job is queued or running (the jobs are locked in that transaction). Claiming needs a verified email and the claim secret (an httpOnly cookie in the creator's browser, or the sales claim link), or for a sales demo bound to an email, that account. AI cost records stay with the demo workspace, without the agent. Strangers' chats, leads, contacts and unanswered questions from the demo are deleted, not moved.
- The worker's retention sweep deletes unclaimed agents after expiry (cascade: knowledge and chats) and keeps their cost records, without the agent, for the spend cap. It also deletes demo-workspace visitor data whose agent was claimed meanwhile (a chat in flight during the claim).

## Consequences

- One `organization` row exists that is not a customer: the launch funnel and the health score skip it; the admin organizations list shows it.
- If a customer workspace already holds the slug `baynun-demo-bots`, demo creation answers 503 until it is renamed.
- Demo chats count against one shared monthly cap: heavy sales use can exhaust it for everyone until the next month (raise `DEMO_WORKSPACE_ENTITLEMENTS`).
