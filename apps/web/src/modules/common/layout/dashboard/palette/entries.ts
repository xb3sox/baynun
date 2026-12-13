import type { Item, Menu } from "../sidebar/types";

export interface PaletteEntry {
  readonly id: string;
  readonly label: string;
  readonly href: string;
  /** `macros` run on the open inbox conversation instead of navigating. */
  readonly group: "navigate" | "agents" | "macros";
  /** Parent name shown beside nested destinations ("Customers" for Leads). */
  readonly hint?: string;
}

/**
 * Arabic and Latin text compared without case, diacritics, tatweel or the
 * common letter variants (أ إ آ -> ا, ى -> ي, ة -> ه), so a query typed on
 * any keyboard finds the same entry.
 */
export const normalizeSearchText = (value: string) =>
  value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[̀-ًͯ-ٰٟـ​-‏]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/\s+/g, " ")
    .trim();

const score = (entry: PaletteEntry, tokens: string[]) => {
  const label = normalizeSearchText(entry.label);
  const haystack = `${label} ${normalizeSearchText(entry.hint ?? "")}`;
  if (!tokens.every((token) => haystack.includes(token))) return null;

  const first = tokens[0] ?? "";
  if (label.startsWith(first)) return 0;
  if (label.split(" ").some((word) => word.startsWith(first))) return 1;
  return label.includes(first) ? 2 : 3;
};

/** Entries matching every word of the query, best match first (stable). */
export const filterPaletteEntries = (
  entries: readonly PaletteEntry[],
  query: string,
): PaletteEntry[] => {
  const tokens = normalizeSearchText(query).split(" ").filter(Boolean);
  if (tokens.length === 0) return [...entries];

  return entries
    .map((entry, index) => ({ entry, index, rank: score(entry, tokens) }))
    .filter(
      (match): match is typeof match & { rank: number } => match.rank !== null,
    )
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((match) => match.entry);
};

/**
 * Every page the sidebar menu offers (the server already dropped what the
 * role cannot use), flattened. A group that only drills into its children is
 * not a destination of its own.
 */
export const menuToEntries = (
  menu: Menu,
  translate: (title: string) => string,
): PaletteEntry[] => {
  const entries: PaletteEntry[] = [];

  const visit = (items: readonly Item[], parent?: Item) => {
    for (const item of items) {
      if (item.menu) {
        for (const group of item.menu) visit(group.items, item);
        continue;
      }
      if (item.pages) {
        visit(item.pages, item);
        continue;
      }
      entries.push({
        id: `nav:${item.href}`,
        label: translate(item.title),
        href: item.href,
        group: "navigate",
        hint: parent ? translate(parent.title) : undefined,
      });
    }
  };

  for (const group of menu) visit(group.items);
  return entries;
};
