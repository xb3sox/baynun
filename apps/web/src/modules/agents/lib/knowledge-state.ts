import {
  failureReasonKey,
  filterSources,
  isSchedulableSource,
  isStalled,
  lastRefreshFailure,
  sourceKind,
  sourceOrigin,
  sourceStatus,
} from "./knowledge";

import type { PollableSource } from "./knowledge";
import type { SourceHealthFlag } from "./knowledge-health";

/**
 * What one source is up to, decided once. The row, its menu, the source's
 * sheet, the Status filter and the notice above the list all read this, so
 * they can never disagree.
 */

/** In the order the Status filter lists them: what needs a person first. */
export const SOURCE_STATES = [
  "attention",
  "failed",
  "processing",
  "ready",
] as const;
export type SourceState = (typeof SOURCE_STATES)[number];

/** The one thing that is wrong with a source. */
export type SourceProblem =
  | {
      readonly kind: "failed";
      readonly reason: string;
      /** False for text and Q&A: they are not kept, so they are added again. */
      readonly canReadAgain: boolean;
    }
  /** Reading takes much longer than it should. */
  | { readonly kind: "slow" }
  /** Its last refresh failed; the reading before that one still answers. */
  | { readonly kind: "refreshFailed"; readonly reason: string }
  | {
      readonly kind: SourceHealthFlag["kind"];
      /** The source it repeats or contradicts. */
      readonly other: SourceHealthFlag["relatedSource"] | null;
    };

/** It was read and holds no text (a scan): reading it again finds none either. */
export const hasNoText = (problem: SourceProblem | null): boolean =>
  problem?.kind === "failed" &&
  problem.canReadAgain &&
  failureReasonKey(problem.reason) === "noText";

/** What this person's role allows; the API enforces it too. */
export interface SourceRights {
  readonly canAdd: boolean;
  readonly canSync: boolean;
  readonly canDelete: boolean;
}

export interface SourceActions {
  /** Read it again after a failure. */
  readonly retry: boolean;
  /** Read the website again; its current text answers until then. */
  readonly refresh: boolean;
  readonly edit: boolean;
  readonly remove: boolean;
}

/** The answers of the health check so far. */
export interface HealthAnswers {
  /** By source. A healthy source has an empty list, an unchecked one none. */
  readonly flags: ReadonlyMap<string, readonly SourceHealthFlag[]>;
  /** The check still runs: a source without an answer is not called ready. */
  readonly isChecking: boolean;
}

interface DescribedSource extends PollableSource {
  readonly id: string;
  readonly type: string;
  readonly metadata: Record<string, unknown> | null;
  readonly storagePath?: string | null;
  readonly lastError?: string | null;
  readonly refreshFailed?: boolean;
  readonly latestJob?: { status: string; error: string | null } | null;
}

export interface SourceDescription {
  /** Null while the health check has not answered for it. */
  readonly state: SourceState | null;
  readonly problem: SourceProblem | null;
  readonly actions: SourceActions;
}

export function describeSource(
  source: DescribedSource,
  {
    now,
    isRetrying,
    health,
    rights,
  }: {
    /** When the list was last read, to tell a stuck source from a live one. */
    now: number;
    /** This person just asked for it to be read again. */
    isRetrying: boolean;
    health: HealthAnswers;
    rights: SourceRights;
  },
): SourceDescription {
  const kind = sourceKind(source.type);
  const status = isRetrying ? "processing" : sourceStatus(source.status);
  // Only a file, a website or something imported can be read again.
  const canReadAgain =
    kind === "file" || kind === "url" || isSchedulableSource(source);
  const problem = isRetrying
    ? null
    : problemOf(source, { now, canReadAgain, health });

  return {
    state: stateOf(source.id, { status, problem, health }),
    problem,
    actions: {
      // The API refuses to process a source that claims to be indexing, so a
      // stuck one is only offered when it never started.
      retry:
        rights.canAdd &&
        canReadAgain &&
        !isRetrying &&
        (status === "failed" ||
          (problem?.kind === "slow" && source.status === "pending")),
      refresh:
        rights.canAdd &&
        status === "ready" &&
        (kind === "url" || problem?.kind === "refreshFailed"),
      // The pairs are read back from the indexed set, so only a ready one.
      edit: rights.canSync && kind === "qa" && status === "ready",
      remove: rights.canDelete && !isRetrying,
    },
  };
}

function problemOf(
  source: DescribedSource,
  {
    now,
    canReadAgain,
    health,
  }: { now: number; canReadAgain: boolean; health: HealthAnswers },
): SourceProblem | null {
  const status = sourceStatus(source.status);
  if (status === "failed") {
    return { kind: "failed", reason: source.lastError ?? "", canReadAgain };
  }
  if (status === "processing") {
    return isStalled(source, now) ? { kind: "slow" } : null;
  }
  // First the failed refresh: reading it again may cure the rest.
  const refresh = lastRefreshFailure(source);
  if (refresh) return { kind: "refreshFailed", reason: refresh.reason };
  const flag = health.flags.get(source.id)?.[0];
  return flag ? { kind: flag.kind, other: flag.relatedSource ?? null } : null;
}

function stateOf(
  id: string,
  {
    status,
    problem,
    health,
  }: {
    status: ReturnType<typeof sourceStatus>;
    problem: SourceProblem | null;
    health: HealthAnswers;
  },
): SourceState | null {
  if (status !== "ready") return status;
  if (problem) return "attention";
  return health.isChecking && !health.flags.has(id) ? null : "ready";
}

interface ListedRow {
  readonly source: {
    readonly name: string;
    readonly type: string;
    readonly metadata: Record<string, unknown> | null;
  };
  readonly description: Pick<SourceDescription, "state">;
}

/** The rows that a search and the Type and Status filters leave. */
export function filterRows<T extends ListedRow>(
  rows: readonly T[],
  {
    query,
    origin,
    states,
  }: {
    readonly query: string;
    /** A `SourceOrigin`; undefined for every type. */
    readonly origin: string | undefined;
    /** Any of these `SourceState`s; none for every status. */
    readonly states: readonly string[];
  },
): T[] {
  const named = new Set(
    filterSources(
      rows.map((row) => row.source),
      { query, kind: "all" },
    ),
  );
  return rows.filter(
    ({ source, description }) =>
      named.has(source) &&
      (origin === undefined || sourceOrigin(source) === origin) &&
      (states.length === 0 ||
        (description.state !== null && states.includes(description.state))),
  );
}
