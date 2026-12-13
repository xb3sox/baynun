/**
 * Bulk selection in the conversation list (issue #517). Pure: the server
 * checks every id, these rules only drive the checkboxes and the bar.
 */

/** Most conversations one bulk request may change (the API's cap). */
export const BULK_MAX = 50;

export type SelectionState = "none" | "some" | "all";

/** The selection with one conversation checked or unchecked. */
export function toggleSelected(
  selected: ReadonlySet<string>,
  id: string,
  checked: boolean,
): Set<string> {
  const next = new Set(selected);
  if (checked) next.add(id);
  else next.delete(id);
  return next;
}

/**
 * The selected conversations the list still shows, in list order: one that
 * left the view (resolved by a teammate, filtered out) is never acted on.
 */
export function shownSelection(
  rowIds: readonly string[],
  selected: ReadonlySet<string>,
): string[] {
  return rowIds.filter((id) => selected.has(id));
}

/** The "select all shown" checkbox: none, some (indeterminate) or all. */
export function selectionState(
  rowIds: readonly string[],
  selected: ReadonlySet<string>,
): SelectionState {
  const count = shownSelection(rowIds, selected).length;
  if (count === 0) return "none";
  return count === rowIds.length ? "all" : "some";
}

/** Updated and skipped counts of a bulk response, for its toast. */
export function bulkSummary(results: readonly { ok: boolean }[]): {
  done: number;
  skipped: number;
} {
  const done = results.filter((result) => result.ok).length;
  return { done, skipped: results.length - done };
}
