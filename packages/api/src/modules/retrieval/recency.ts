import type { VectorSearchResult } from "../core/contracts";

/** Word overlap (Jaccard) at which two chunks cover the same topic. */
export const SAME_TOPIC_MIN_OVERLAP = 0.6;

/**
 * Two chunks cover the same topic when most of their words are shared:
 * e.g. an old and a new version of the same policy (#939). Letters and
 * digits in any script, so Arabic is compared like English.
 */
export function isSameTopic(a: string, b: string): boolean {
  const wordsA = toWords(a);
  const wordsB = toWords(b);
  if (wordsA.size === 0 || wordsB.size === 0) return false;
  let shared = 0;
  for (const word of wordsA) if (wordsB.has(word)) shared += 1;
  const union = wordsA.size + wordsB.size - shared;
  return shared / union >= SAME_TOPIC_MIN_OVERLAP;
}

/**
 * Ranks an outdated chunk below a newer one on the same topic (#939): the
 * newer chunk takes the older one's place and the older follows it. Chunks
 * without a date, from the same source or on other topics keep their order.
 * Pass the whole ranked pool and `limit`, so a newer chunk ranked just past
 * the cut can still replace an outdated one inside it.
 */
export function demoteOutdatedChunks(
  chunks: ReadonlyArray<VectorSearchResult>,
  limit: number = chunks.length,
): VectorSearchResult[] {
  const ranked = [...chunks];
  // Each move fixes one inversion; the cap guards against any cycle.
  const maxMoves = ranked.length * ranked.length;
  for (let moves = 0; moves < maxMoves; moves += 1) {
    const inversion = findInversion(ranked);
    if (!inversion) break;
    const [olderIndex, newerIndex] = inversion;
    const [newer] = ranked.splice(newerIndex, 1);
    if (newer) ranked.splice(olderIndex, 0, newer);
  }
  return ranked.slice(0, limit);
}

function findInversion(
  ranked: ReadonlyArray<VectorSearchResult>,
): [number, number] | null {
  for (let i = 0; i < ranked.length; i += 1) {
    const older = ranked[i];
    const olderTime = toTime(older?.sourceDate);
    if (!older || olderTime === null) continue;
    for (let j = i + 1; j < ranked.length; j += 1) {
      const newer = ranked[j];
      const newerTime = toTime(newer?.sourceDate);
      if (
        newer &&
        newerTime !== null &&
        newerTime > olderTime &&
        newer.sourceId !== older.sourceId &&
        isSameTopic(older.content, newer.content)
      ) {
        return [i, j];
      }
    }
  }
  return null;
}

function toTime(date: string | undefined): number | null {
  if (!date) return null;
  const time = Date.parse(date);
  return Number.isNaN(time) ? null : time;
}

function toWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 0),
  );
}
