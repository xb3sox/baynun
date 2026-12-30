import { normalizeSearchText } from "~/modules/common/records/normalize-search-text";

import type { Item, Menu } from "../sidebar/types";

type PaletteGroup =
  | "conversations"
  | "navigate"
  | "agents"
  | "workspaces"
  | "customers"
  | "actions"
  | "macros";

export interface PaletteEntry {
  readonly id: string;
  readonly label: string;
  readonly href: string;
  /** `macros` run on the open inbox conversation instead of navigating. */
  readonly group: PaletteGroup;
  readonly icon?: React.ReactNode;
  /** Parent name shown beside nested destinations ("Customers" for Leads). */
  readonly hint?: string;
  /** Found by its name only, so the window opens on a short list. */
  readonly isTypedOnly?: boolean;
  /** Its name before anything is typed: "Settings", for the first page there. */
  readonly labelAtRest?: string;
}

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

/** With nothing typed, the actions are a hint of what is there, not a list. */
const ACTIONS_AT_REST = 4;

/**
 * What the palette shows, in the order it shows it. The order is fixed: a page
 * always comes before an action, so a page's name and Enter opens the page.
 * Macros lead on an open conversation, unless what is typed names a page.
 * Customers arrive already found, so they are not filtered again.
 *
 * With nothing typed it opens on people, then the main pages: of the pages
 * below settings, only the first is there before a name is typed.
 */
export const arrangePalette = (
  entries: readonly PaletteEntry[],
  query: string,
): { group: PaletteGroup; entries: PaletteEntry[] }[] => {
  const isAtRest = query.trim() === "";
  const found = filterPaletteEntries(
    entries.filter((entry) => entry.group !== "customers"),
    query,
  );
  const of = (group: PaletteGroup): PaletteEntry[] => {
    if (group === "customers") {
      return entries.filter((entry) => entry.group === group);
    }
    // A typed name finds the customer, whose page has every conversation.
    if (group === "conversations" && !isAtRest) return [];
    const all = found.filter(
      (entry) => entry.group === group && !(isAtRest && entry.isTypedOnly),
    );
    if (!isAtRest) return all;
    if (group !== "actions") {
      return all.map((entry) =>
        entry.labelAtRest
          ? { ...entry, label: entry.labelAtRest, hint: undefined }
          : entry,
      );
    }
    // Account settings is a page of its own menu there: listed once.
    const pages = new Set(of("navigate").map((page) => page.href));
    return all
      .filter((action) => !pages.has(action.href))
      .slice(0, ACTIONS_AT_REST);
  };
  const namesPage = !isAtRest && of("navigate").length > 0;
  const order: readonly PaletteGroup[] = namesPage
    ? ["navigate", "agents", "workspaces", "customers", "macros", "actions"]
    : [
        "macros",
        "conversations",
        "navigate",
        "agents",
        "workspaces",
        "customers",
        "actions",
      ];
  return order.map((group) => ({ group, entries: of(group) }));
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

  const visit = (
    items: readonly Item[],
    parent?: Item,
    isBelowPage = false,
  ) => {
    for (const [index, item] of items.entries()) {
      if (item.menu) {
        for (const group of item.menu) visit(group.items, item);
        continue;
      }
      if (item.pages) {
        visit(item.pages, item, true);
        continue;
      }
      entries.push({
        id: `nav:${item.href}`,
        label: translate(item.title),
        href: item.href,
        group: "navigate",
        hint: parent ? translate(parent.title) : undefined,
        icon: item.icon,
        isTypedOnly: isBelowPage && index > 0,
        labelAtRest:
          isBelowPage && index === 0 && parent
            ? translate(parent.title)
            : undefined,
      });
    }
  };

  for (const group of menu) visit(group.items);
  return entries;
};
