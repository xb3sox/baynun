import { claimAndProcessNextJob } from "../modules/knowledge/indexer";

import type {
  IndexerDependencies,
  IngestionOutcome,
} from "../modules/knowledge/indexer";

/**
 * Runs the worker for one workspace until its queue is empty, as the worker
 * process would after a request queued the work (crawl, inline, file,
 * migrate). Jobs waiting on a retry backoff are left queued.
 */
export async function drainIngestionJobs(
  workspaceId: string,
  deps: IndexerDependencies = {},
): Promise<IngestionOutcome[]> {
  const outcomes: IngestionOutcome[] = [];
  for (;;) {
    const outcome = await claimAndProcessNextJob(deps, { workspaceId });
    if (!outcome) return outcomes;
    outcomes.push(outcome);
  }
}
