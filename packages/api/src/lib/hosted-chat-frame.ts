import { and, eq, inArray } from "@workspace/db";
import { agent, allowedDomain, organization } from "@workspace/db/schema";
import {
  createTimedDatabase,
  IS_TRANSACTION_POOLED,
  withStatementTimeouts,
} from "@workspace/db/server";

import { REACHABLE_AGENT_STATUSES } from "../modules/agents/status";

import type { DatabaseTransaction } from "@workspace/db/server";

/**
 * The agent a hosted chat page renders and its allowed domains, for the
 * page's `frame-ancestors`. Called from the Next.js proxy, so it imports only the
 * database (not the Hono app) and uses its own small pool: the proxy bundle
 * does not share module state with the route handlers.
 *
 * The agent is resolved exactly as the page's API call resolves it
 * (`/api/widget/by-workspace/...`): live and paused agents only, and a bare slug
 * (no workspace) resolves to nothing. Every failure resolves to no agent and no domains, which the
 * caller turns into "only the app may frame this page". Nothing is cached,
 * so a removed domain stops framing on the next request.
 */

const LOOKUP_TIMEOUT_MS = 2_000;
const TIMEOUTS = { statementMs: LOOKUP_TIMEOUT_MS };

const POOL_SIZE = 5;
/** Lookups admitted at once, counting ones whose caller already timed out. */
const MAX_IN_FLIGHT = 20;

let pool: ReturnType<typeof createTimedDatabase> | undefined;
// Bounded so a slow database cannot pile up work behind timed-out lookups:
// connects and statements give up on their own shortly after the caller has,
// and at most MAX_IN_FLIGHT lookups ever wait for the pool.
const database = () =>
  (pool ??= createTimedDatabase(TIMEOUTS, {
    max: POOL_SIZE,
    connect_timeout: 2,
  }));

/**
 * Runs `task` only while fewer than `limit` admitted tasks are unsettled;
 * otherwise answers `fallback` at once. A task frees its slot when it
 * settles, not when its caller stops waiting.
 */
export const createAdmission = (limit: number) => {
  let inFlight = 0;
  return async <T>(task: () => Promise<T>, fallback: T): Promise<T> => {
    if (inFlight >= limit) return fallback;
    inFlight += 1;
    try {
      return await task();
    } finally {
      inFlight -= 1;
    }
  };
};

const admit = createAdmission(MAX_IN_FLIGHT);

export interface HostedChatFrame {
  readonly agentId: string | null;
  readonly domains: string[];
}

const NO_FRAME: HostedChatFrame = { agentId: null, domains: [] };

interface HostedChatTarget {
  readonly agentSlug: string;
  readonly workspaceSlug?: string;
}

type Reader = Pick<DatabaseTransaction, "select">;

const resolveAgentId = async (
  reader: Reader,
  { agentSlug, workspaceSlug }: HostedChatTarget,
) => {
  // A bare slug is not unique across workspaces and never resolves (#47).
  if (workspaceSlug === undefined) return null;
  const [match] = await reader
    .select({ id: agent.id })
    .from(agent)
    .innerJoin(organization, eq(organization.id, agent.workspaceId))
    .where(
      and(
        eq(organization.slug, workspaceSlug),
        eq(agent.slug, agentSlug),
        inArray(agent.status, REACHABLE_AGENT_STATUSES),
      ),
    )
    .limit(1);
  return match?.id ?? null;
};

const read = async (
  reader: Reader,
  target: HostedChatTarget,
): Promise<HostedChatFrame> => {
  const agentId = await resolveAgentId(reader, target);
  if (!agentId) return NO_FRAME;
  const rows = await reader
    .select({ domain: allowedDomain.domain })
    .from(allowedDomain)
    .where(eq(allowedDomain.agentId, agentId));
  return { agentId, domains: rows.map((row) => row.domain) };
};

const lookup = (target: HostedChatTarget) =>
  IS_TRANSACTION_POOLED
    ? withStatementTimeouts(database(), TIMEOUTS, (tx) => read(tx, target))
    : read(database(), target);

export const getHostedChatFrame = async (
  target: HostedChatTarget,
): Promise<HostedChatFrame> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      admit(() => lookup(target), NO_FRAME),
      new Promise<HostedChatFrame>((resolve) => {
        timer = setTimeout(() => resolve(NO_FRAME), LOOKUP_TIMEOUT_MS);
      }),
    ]);
  } catch {
    return NO_FRAME;
  } finally {
    clearTimeout(timer);
  }
};
