"use client";

import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { parseAddParam, SOURCE_TABS } from "../lib/knowledge";
import { panelQuery } from "../lib/knowledge-url";

import type { SourceTab } from "../lib/knowledge";
import type { KnowledgePanel } from "../lib/knowledge-url";

/** What is open, read from the address, and the ways to change it. */
export function useKnowledgePanel() {
  const searchParams = useSearchParams();
  const add = parseAddParam(searchParams.get("add"));
  // The tab it was on last, so it does not switch while the sheet slides out.
  const [lastTab, setLastTab] = useState<SourceTab>(SOURCE_TABS[0]);
  if (add && add !== lastTab) setLastTab(add);

  return {
    add,
    source: searchParams.get("source"),
    lastTab,
    /** Back closes it again. */
    open: (panel: KnowledgePanel) => go(panel, "pushState"),
    replace: (panel: KnowledgePanel) => go(panel, "replaceState"),
  };
}

export const closePanel = () => go(null, "replaceState");

/** Changes what is open. Next.js follows the browser's own history. */
function go(
  panel: KnowledgePanel | null,
  how: "pushState" | "replaceState",
): void {
  const { pathname, search } = window.location;
  window.history[how](null, "", pathname + panelQuery(search, panel));
}
