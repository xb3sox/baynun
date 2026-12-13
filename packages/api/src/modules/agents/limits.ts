/**
 * Upper bounds for the agent lists (issue #44): no list read is unbounded.
 */

/**
 * Agents one `GET /agents` page returns by default (and at most). It holds
 * every plan's `maxAgents`, so the dashboard reads a single page.
 */
export const AGENT_PAGE_LIMIT = 100;

/** Newest releases `GET /agents/:agentId` returns. */
export const AGENT_RELEASE_HISTORY_LIMIT = 20;

/** Newest versions `GET /agents/:agentId/versions` returns (issue #494). */
export const AGENT_VERSION_HISTORY_LIMIT = 20;

/**
 * Allowed widget domains per agent: adding past it is refused, and the
 * domains list returns at most this many.
 */
export const MAX_ALLOWED_DOMAINS_PER_AGENT = 50;
