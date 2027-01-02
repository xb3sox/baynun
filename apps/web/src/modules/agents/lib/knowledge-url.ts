import type { SourceTab } from "./knowledge";

/** What the page has open, kept in its address: `?add=files`, `?source=…`. */
export type KnowledgePanel =
  | { readonly add: SourceTab }
  | { readonly source: string };

/**
 * The address's query with one panel open, or none. Only these two change, so
 * whatever else is on the address stays, and they are never there together.
 */
export function panelQuery(
  current: string,
  panel: KnowledgePanel | null,
): string {
  const query = new URLSearchParams(current);
  query.delete("add");
  query.delete("source");
  if (panel && "add" in panel) query.set("add", panel.add);
  if (panel && "source" in panel) query.set("source", panel.source);
  const text = query.toString();
  return text ? `?${text}` : "";
}
